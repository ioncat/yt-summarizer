"""A partial item whose download stage is done has a saved file but, when the subtitles failed, no History row to open: the queue row
carries the file's link, format and quality."""
from pathlib import Path
from unittest.mock import patch

import pytest_asyncio

from services import downloader
from services.stage_control import ITEM_CANCEL
from tests import conftest as ct
from tests.baseline_helpers import add_item, get_item, reset_queue, run_worker
from tests.test_download_stage import NEW, NEW_URL, fake_ytdlp, no_subtitles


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


async def queue_row(client, item_id):
    return next(i for i in (await client.get("/api/queue")).json()["items"] if i["id"] == item_id)


async def test_a_partial_item_with_a_saved_file_shows_its_link_format_and_quality(client):
    await client.put("/api/settings/app", json={"download_default_format": "mp4", "download_default_quality": "720p"})
    item = await add_item(["extract", "download"], url=NEW_URL, video_id=NEW)          # no subtitles, and no videos row for it
    with patch("services.subtitle_extractor.extract_subtitles", no_subtitles), patch.object(downloader.subprocess, "run", fake_ytdlp()[0]):
        await run_worker([item])
    assert (await get_item(item))["status"] == "partial"
    row = await queue_row(client, item)
    assert row["download"] == {"file": f"{NEW}.mp4", "format": "mp4", "quality": "720p", "size": 10, "title": None,
                               "link": f"/api/downloads/{NEW}"}
    assert (await client.get(row["download"]["link"])).content == b"x" * 10         # the link serves the file


async def test_no_link_when_the_download_failed_or_the_file_is_gone_or_the_item_is_not_partial(client, seeded_video):
    failed = await add_item(["extract", "download"], url=NEW_URL, video_id=NEW)
    with patch("services.subtitle_extractor.extract_subtitles", no_subtitles), \
            patch.object(downloader.subprocess, "run", fake_ytdlp(returncode=1, stderr=b"ERROR: private video")[0]):
        await run_worker([failed])
    assert (await queue_row(client, failed))["download"] is None                     # partial, but nothing was saved

    await client.delete(f"/api/queue/{failed}")
    again = await add_item(["extract", "download"], url=NEW_URL, video_id=NEW)
    with patch("services.subtitle_extractor.extract_subtitles", no_subtitles), patch.object(downloader.subprocess, "run", fake_ytdlp()[0]):
        await run_worker([again])
    assert (await queue_row(client, again))["download"]["file"] == f"{NEW}.mp4"
    assert (await client.delete(f"/api/settings/storage/downloads/{NEW}.mp4")).status_code == 200      # deleted in Settings
    assert (await queue_row(client, again))["download"] is None                      # no dead link on the row

    done = await add_item(["download"])                                              # a download-only item of a video in History: done
    with patch.object(downloader.subprocess, "run", fake_ytdlp()[0]):
        await run_worker([done])
    row = await queue_row(client, done)
    assert row["status"] == "done" and "download" not in row
