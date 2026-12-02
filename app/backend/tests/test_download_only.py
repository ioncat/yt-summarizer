"""A video with no subtitles whose file the Download step saved becomes a download-only History entry: a real row with no text, which is
not "processed" (its link extracts it normally), takes no text stage, and is upgraded in place by an extract or a re-extract."""
from pathlib import Path
from unittest.mock import patch

import pytest_asyncio
from sqlalchemy import text

from models.database import AsyncSessionLocal
from services import downloader
from services.stage_control import ITEM_CANCEL
from services.subtitle_extractor import ExtractionErrorType, ExtractionResult, SubtitleEntry, VideoMetadata
from tests import conftest as ct
from tests.baseline_helpers import add_item, get_item, reset_queue, run_reextract_items, run_worker
from tests.test_download_stage import NEW, NEW_URL, fake_ytdlp

TITLE = "A video with no subtitles"


def meta(video_id=NEW, title=TITLE):
    return VideoMetadata(video_id=video_id, title=title, author="Some Author", duration=95, channel_id="UC1", channel_name="Some Channel",
                         upload_date="20240102", view_count=7, description="d", thumbnail_url="http://t", chapters=None)


def no_subtitles(metadata="default", error_type=ExtractionErrorType.NO_SUBTITLES):
    def run(*a, **k):
        return ExtractionResult(success=False, metadata=meta() if metadata == "default" else metadata, available_languages=[],
                                error_type=error_type, error_message="This video has no subtitles available.")
    return run


def with_subtitles(*a, **k):
    return ExtractionResult(success=True, metadata=meta(title="Now with subtitles"), subtitles=[SubtitleEntry(timestamp="00:00:01", text="Hello there.")],
                            language="en", source_type=None)


@pytest_asyncio.fixture(autouse=True)
async def _setup(client):
    ITEM_CANCEL.clear()
    await reset_queue()
    for f in Path(ct.TEST_DOWNLOADS).iterdir():
        f.unlink()
    yield
    ITEM_CANCEL.clear()
    for f in Path(ct.TEST_DOWNLOADS).iterdir():
        f.unlink()


async def make_entry(extract=None, ytdlp=None, stages=("extract", "download")):
    """Run an "extract + download" item for NEW whose extract finds no subtitles. Returns the queue item id."""
    item = await add_item(list(stages), url=NEW_URL, video_id=NEW)
    with patch("services.subtitle_extractor.extract_subtitles", extract or no_subtitles()), \
            patch.object(downloader.subprocess, "run", ytdlp or fake_ytdlp()[0]):
        await run_worker([item])
    return item


async def rows(video_id=NEW):
    async with AsyncSessionLocal() as db:
        return (await db.execute(text(
            "SELECT v.url, v.title, v.author, v.has_subtitles, (SELECT COUNT(*) FROM subtitles_formatted sf WHERE sf.video_id = v.id), "
            "(SELECT COUNT(*) FROM subtitles_raw sr WHERE sr.video_id = v.id) FROM videos v "
            "WHERE v.video_id = :v AND v.url NOT LIKE '__pending__%'"), {"v": video_id})).fetchall()


async def history_item(client, video_id=NEW):
    items = (await client.get("/api/history")).json()["items"]
    return next((i for i in items if i["video_id"] == video_id), None)


# --- the entry is created ------------------------------------------------------------------------------------------------------

async def test_no_subtitles_plus_a_saved_file_makes_a_download_only_entry(client):
    item = await make_entry()
    assert (await get_item(item))["status"] == "partial"                       # the item itself is as before: partial, with both facts
    (row,) = await rows()
    assert row == (NEW_URL, TITLE, "Some Author", 0, 0, 0)                      # canonical url, title and author, no text rows
    entry = await history_item(client)
    assert entry["download_only"] is True and entry["title"] == TITLE and entry["char_count"] is None
    result = (await client.get(f"/api/result/{NEW}")).json()
    assert result["download_only"] is True and result["formatted_text"] is None and result["stages"]["download"]["status"] == "done"
    assert (await client.get(f"/api/downloads/{NEW}")).status_code == 200


async def test_without_metadata_the_title_is_the_video_id(client):
    await make_entry(extract=no_subtitles(metadata=None))
    (row,) = await rows()
    assert row[1] == NEW and row[2] is None and row[3] == 0




async def test_no_entry_when_the_download_failed(client):
    item = await make_entry(ytdlp=fake_ytdlp(returncode=1, stderr=b"ERROR: private video")[0])
    assert (await get_item(item))["status"] == "partial"
    assert await rows() == [] and await history_item(client) is None            # nothing was saved: nothing to show


async def test_no_entry_when_the_subtitles_are_only_missing_in_that_language(client):
    await make_entry(extract=no_subtitles(error_type=ExtractionErrorType.LANGUAGE_NOT_AVAILABLE))
    assert await rows() == []                                                   # other languages exist: this is not a video without text


async def test_no_entry_without_the_download_stage(client):
    item = await make_entry(stages=("extract",))
    assert (await get_item(item))["status"] == "failed" and await rows() == []


# --- not processed ---------------------------------------------------------------------------------------------------------------

async def test_the_link_of_a_download_only_entry_is_not_processed_but_a_real_one_is(client, seeded_video):
    await make_entry()
    again = (await client.post("/api/queue/bulk", json={"urls": [NEW_URL, "https://www.youtube.com/watch?v=dQw4w9WgXcQ"]})).json()
    assert [r["status"] for r in again["report"]] == ["added", "processed"]       # the download-only video is queued, the processed one is not
    assert again["added"] == 1


async def test_process_queues_a_download_only_video_and_refuses_a_processed_one(client, seeded_video):
    await make_entry()
    r = await client.post("/api/process", json={"url": NEW_URL})
    assert r.status_code == 200 and r.json()["video_id"] == NEW and r.json()["task_id"]
    assert (await client.post("/api/process", json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"})).status_code == 409


# --- no text stage -----------------------------------------------------------------------------------------------------------------

async def test_by_id_text_stages_are_refused_with_a_reason_but_the_download_still_goes_in(client):
    await make_entry()
    refused = (await client.post("/api/queue/bulk", json={"video_ids": [NEW], "pipeline_stages": ["cleanup", "summary", "mindmap"]})).json()
    assert refused["added"] == 0 and refused["duplicates"] == [NEW]
    (detail,) = refused["duplicate_details"]
    assert detail["reason"] == "download_only" and "only downloaded" in detail["message"]
    assert refused["refused"] == [{"video_id": NEW, "stages": ["cleanup", "summary", "mindmap"], "message": detail["message"]}]
    mixed = (await client.post("/api/queue/bulk", json={"video_ids": [NEW], "pipeline_stages": ["summary", "download"]})).json()
    assert mixed["added"] == 1 and mixed["refused"][0]["stages"] == ["summary"]
    (queued,) = [i for i in (await client.get("/api/queue")).json()["items"] if i["status"] == "pending"]
    assert queued["pipeline_stages"] == ["download"]                            # only the stage that can run


async def test_the_single_stage_buttons_are_refused_too(client):
    await make_entry()
    await client.put("/api/settings/app", json={"ollama_url": "http://localhost:11434"})
    await client.put("/api/settings/cleanup", json={"model": "m-clean"})
    await client.put("/api/settings/summarization", json={"model": "m-sum"})
    for stage in ("cleanup", "summary", "mindmap"):
        r = await client.post(f"/api/result/{NEW}/{stage}")
        assert r.status_code == 409 and "only downloaded" in r.json()["detail"], stage


async def test_a_download_only_entry_is_not_counted_in_the_text_search(client, seeded_video):
    await make_entry()
    body = (await client.get("/api/history/text-search", params={"q": "python"})).json()
    assert body["total_videos"] == 1 and [v["video_id"] for v in body["videos"]] == ["dQw4w9WgXcQ"]


async def test_a_normal_video_is_not_download_only(client, seeded_video):
    entry = await history_item(client, "dQw4w9WgXcQ")
    assert entry["download_only"] is False
    assert (await client.get("/api/result/dQw4w9WgXcQ")).json()["download_only"] is False


# --- upgrade in place ------------------------------------------------------------------------------------------------------------

async def test_an_extract_that_finds_subtitles_upgrades_the_same_row(client):
    await make_entry()
    item = await add_item(["extract"], url=NEW_URL, video_id=NEW)
    with patch("services.subtitle_extractor.extract_subtitles", with_subtitles):
        await run_worker([item])
    assert (await get_item(item))["status"] == "done"
    (row,) = await rows()                                                        # still one row
    assert row[1] == "Now with subtitles" and row[3] == 1 and row[4] == 1 and row[5] == 1
    entry = await history_item(client)
    assert entry["download_only"] is False and entry["char_count"] > 0
    result = (await client.get(f"/api/result/{NEW}")).json()
    assert "Hello there." in result["formatted_text"] and result["stages"]["download"]["status"] == "done"   # the saved file is still its


async def test_a_re_extract_upgrades_it_too(client):
    await make_entry()
    with patch("services.reextract.extract_subtitles", with_subtitles):
        r = await client.post(f"/api/result/{NEW}/reextract", json={"language": "en"})
        assert r.status_code == 200
        (done,) = await run_reextract_items(NEW)
    assert done["status"] == "done"
    (row,) = await rows()
    assert row[3] == 1 and row[4] == 1 and (await history_item(client))["download_only"] is False


async def test_the_partial_item_can_be_retried_now_that_the_video_has_a_row(client):
    item = await make_entry()
    assert (await get_item(item))["retryable"] is True                          # before: no row, so "nothing left to retry"
    assert (await client.post(f"/api/queue/{item}/retry")).status_code == 200
    with patch("services.subtitle_extractor.extract_subtitles", with_subtitles):
        await run_worker([item])
    assert (await get_item(item))["status"] == "done" and len(await rows()) == 1


# --- delete -------------------------------------------------------------------------------------------------------------------------

async def test_deleting_the_entry_removes_the_file_and_the_stage_runs_together(client):
    await make_entry()
    assert (Path(ct.TEST_DOWNLOADS) / f"{NEW}.mp4").exists()
    assert (await client.delete(f"/api/result/{NEW}")).status_code == 200
    assert not (Path(ct.TEST_DOWNLOADS) / f"{NEW}.mp4").exists() and await rows() == []
    async with AsyncSessionLocal() as db:
        left = (await db.execute(text("SELECT COUNT(*) FROM processing_stages WHERE video_id = :v"), {"v": NEW})).scalar()
    assert left == 0


async def test_bulk_delete_does_the_same(client):
    await make_entry()
    r = await client.post("/api/history/delete-bulk", json={"video_ids": [NEW]})
    assert r.status_code == 200
    assert not (Path(ct.TEST_DOWNLOADS) / f"{NEW}.mp4").exists() and await rows() == []


async def test_deleting_the_last_file_in_settings_removes_the_entry_but_a_normal_video_stays(client, seeded_video):
    await make_entry()
    assert (await client.delete(f"/api/settings/storage/downloads/{NEW}.mp4")).status_code == 200
    assert await rows() == [] and await history_item(client) is None
    # a video with text keeps its entry when its file goes
    vid = seeded_video["video_id"]
    (Path(ct.TEST_DOWNLOADS) / f"{vid}.mp4").write_bytes(b"x")
    async with AsyncSessionLocal() as db:
        from services import stage_runs
        await stage_runs.begin(db, vid, "download")
        await stage_runs.finish(db, vid, "download", meta={"file": f"{vid}.mp4", "size": 1, "format": "mp4", "quality": "best"})
        await db.commit()
    assert (await client.delete(f"/api/settings/storage/downloads/{vid}.mp4")).status_code == 200
    assert (await client.get(f"/api/result/{vid}")).status_code == 200


# --- delete after a second extract that finds no subtitles again (a placeholder next to the real row) ----------------------------------

async def failed_extract_again(video_id=NEW, url=NEW_URL):
    item = await add_item(["extract"], url=url, video_id=video_id)
    with patch("services.subtitle_extractor.extract_subtitles", no_subtitles()):
        await run_worker([item])
    assert (await get_item(item))["status"] == "failed"


async def all_rows(video_id):
    async with AsyncSessionLocal() as db:
        return (await db.execute(text("SELECT url FROM videos WHERE video_id = :v"), {"v": video_id})).fetchall()


async def test_a_download_only_entry_can_be_deleted_after_a_second_extract_found_no_subtitles_again(client):
    await make_entry()
    await failed_extract_again()
    assert len(await all_rows(NEW)) == 2                                        # the real row and the placeholder the failed extract left
    assert (await client.delete(f"/api/result/{NEW}")).status_code == 200
    assert await all_rows(NEW) == [] and not (Path(ct.TEST_DOWNLOADS) / f"{NEW}.mp4").exists()
    async with AsyncSessionLocal() as db:
        tasks = (await db.execute(text("SELECT COUNT(*) FROM processing_tasks WHERE video_id NOT IN (SELECT id FROM videos)"))).scalar()
    assert tasks == 0                                                           # no failed task is left pointing at a deleted row


async def test_the_card_delete_of_the_last_file_works_in_that_state_too(client):
    await make_entry()
    await failed_extract_again()
    assert (await client.delete(f"/api/settings/storage/downloads/{NEW}.mp4")).status_code == 200
    assert await all_rows(NEW) == [] and await history_item(client) is None


async def test_a_normal_video_whose_forced_re_extract_failed_can_be_deleted(client, seeded_video):
    vid = seeded_video["video_id"]
    await failed_extract_again(vid, f"https://www.youtube.com/watch?v={vid}")
    assert len(await all_rows(vid)) == 2
    assert (await client.delete(f"/api/result/{vid}")).status_code == 200
    assert await all_rows(vid) == []


# --- no chat on an entry with no text ------------------------------------------------------------------------------------------------

async def test_saving_a_chat_on_a_download_only_entry_is_refused_but_a_normal_video_takes_it(client, seeded_video):
    await make_entry()
    r = await client.put(f"/api/result/{NEW}/chat", json={"messages": [{"role": "user", "content": "hi"}]})
    assert r.status_code == 409 and "no text" in r.json()["detail"]
    ok = await client.put("/api/result/dQw4w9WgXcQ/chat", json={"messages": [{"role": "user", "content": "hi"}]})
    assert ok.status_code == 200
