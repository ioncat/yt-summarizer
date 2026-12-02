"""Settings -> Downloads storage: list the finished files in data/downloads, delete one or all together with the stage run that names
them. Files here are synthetic and live in the per-run temp folder (rule 19)."""
import json
from pathlib import Path

import pytest
import pytest_asyncio
from sqlalchemy import text

from models.database import AsyncSessionLocal
from services import stage_runs
from tests import conftest as ct
from tests.baseline_helpers import VIDEO_ID, reset_queue

OTHER = "otherVideo1"
URL = "/api/settings/storage/downloads"


def folder() -> Path:
    return Path(ct.TEST_DOWNLOADS)


def put(name: str, size: int = 10) -> Path:
    p = folder() / name
    p.write_bytes(b"x" * size)
    return p


@pytest_asyncio.fixture(autouse=True)
async def _clean(client):
    await reset_queue()
    for f in folder().iterdir():
        f.unlink()
    yield
    for f in folder().iterdir():
        f.unlink()


async def done_run(file: str, video_id: str = VIDEO_ID, size: int = 10):
    async with AsyncSessionLocal() as db:
        await stage_runs.begin(db, video_id, "download")
        await stage_runs.finish(db, video_id, "download", meta={"file": file, "size": size, "format": "mp4", "quality": "best"})
        await db.commit()


async def open_run(video_id: str = VIDEO_ID):
    async with AsyncSessionLocal() as db:
        await stage_runs.begin(db, video_id, "download")
        await db.commit()


async def runs(video_id: str = VIDEO_ID) -> list[tuple[str, str | None]]:
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(text("SELECT status, meta FROM processing_stages WHERE video_id = :v AND stage = 'download' ORDER BY id"),
                                 {"v": video_id})).fetchall()
    return [(r[0], (json.loads(r[1]).get("file") if r[1] else None)) for r in rows]


async def test_an_empty_folder_lists_nothing(client):
    body = (await client.get(URL)).json()
    assert body == {"file_count": 0, "total_mb": 0.0, "files": []}


async def test_the_list_has_names_sizes_and_links_and_ignores_fragments(client):
    put(f"{VIDEO_ID}.mp4", 2 * 1024 * 1024)
    put(f"{OTHER}.mp3", 1024 * 1024)
    put(f"{VIDEO_ID}.f137.mp4", 5000)                     # a fragment
    put(f"{VIDEO_ID}.mp4.part", 5000)
    put("notes.txt", 5000)
    await done_run(f"{VIDEO_ID}.mp4")                     # only this video has a run that names its file
    body = (await client.get(URL)).json()
    assert body["file_count"] == 2 and body["total_mb"] == 3.0
    by_name = {f["name"]: f for f in body["files"]}
    assert sorted(by_name) == sorted([f"{OTHER}.mp3", f"{VIDEO_ID}.mp4"])
    assert by_name[f"{VIDEO_ID}.mp4"]["size"] == 2 * 1024 * 1024 and by_name[f"{VIDEO_ID}.mp4"]["video_id"] == VIDEO_ID
    assert by_name[f"{VIDEO_ID}.mp4"]["link"] == f"/api/downloads/{VIDEO_ID}"
    assert by_name[f"{OTHER}.mp3"]["link"] is None        # the serving route would refuse it, so no link is offered


async def test_deleting_one_file_removes_it_and_the_run_that_names_it(client):
    put(f"{VIDEO_ID}.mp4")
    put(f"{OTHER}.mp4")
    await done_run(f"{VIDEO_ID}.mp4")
    await done_run(f"{OTHER}.mp4", OTHER)
    r = await client.delete(f"{URL}/{VIDEO_ID}.mp4")
    assert r.status_code == 200 and r.json()["deleted"] == 1
    assert [f["name"] for f in r.json()["files"]] == [f"{OTHER}.mp4"]
    assert not (folder() / f"{VIDEO_ID}.mp4").exists() and (folder() / f"{OTHER}.mp4").exists()
    assert await runs() == []                             # the stage table no longer offers a dead link
    assert await runs(OTHER) == [("done", f"{OTHER}.mp4")]
    assert (await client.get(f"/api/downloads/{VIDEO_ID}")).status_code == 404


async def test_a_run_that_names_another_file_stays(client):
    put(f"{VIDEO_ID}.mp3")
    await done_run(f"{VIDEO_ID}.mp4")                     # an older run, for a file that is no longer there
    await done_run(f"{VIDEO_ID}.mp3")
    assert (await client.delete(f"{URL}/{VIDEO_ID}.mp3")).status_code == 200
    assert await runs() == [("done", f"{VIDEO_ID}.mp4")]


async def test_clear_all_deletes_every_finished_file_and_leaves_fragments(client):
    put(f"{VIDEO_ID}.mp4")
    put(f"{OTHER}.webm")
    put(f"{VIDEO_ID}.f251.webm")
    put(f"{OTHER}.mp4.part")
    await done_run(f"{VIDEO_ID}.mp4")
    r = await client.delete(URL)
    assert r.status_code == 200 and r.json()["deleted"] == 2 and r.json()["skipped"] == [] and r.json()["file_count"] == 0
    assert sorted(p.name for p in folder().iterdir()) == sorted([f"{OTHER}.mp4.part", f"{VIDEO_ID}.f251.webm"])
    assert await runs() == []


@pytest.mark.parametrize("name", [f"{VIDEO_ID}.f137.mp4", f"{VIDEO_ID}.mp4.part", f"{VIDEO_ID}.ytdl", "notes.txt", "..", ".mp4",
                                  "..%5C..%5Cx.mp4", "a%2Fb.mp4", f"{VIDEO_ID}.exe", f"{VIDEO_ID}.MP4x"])
async def test_names_that_are_not_final_files_are_refused(client, name):
    put(f"{VIDEO_ID}.f137.mp4")
    put(f"{VIDEO_ID}.mp4.part")
    put(f"{VIDEO_ID}.ytdl")
    put("notes.txt")
    before = sorted(p.name for p in folder().iterdir())
    r = await client.delete(f"{URL}/{name}")
    assert r.status_code in (400, 404, 405)
    assert sorted(p.name for p in folder().iterdir()) == before          # nothing was deleted


async def test_a_missing_file_is_a_404(client):
    assert (await client.delete(f"{URL}/{VIDEO_ID}.mp4")).status_code == 404


async def test_a_file_of_a_video_being_downloaded_is_refused_and_kept(client):
    put(f"{VIDEO_ID}.mp4")
    put(f"{OTHER}.mp4")
    await done_run(f"{VIDEO_ID}.mp4")
    await open_run()                                      # a new download of the same video is running
    r = await client.delete(f"{URL}/{VIDEO_ID}.mp4")
    assert r.status_code == 409 and "right now" in r.json()["detail"]
    assert (folder() / f"{VIDEO_ID}.mp4").exists() and ("done", f"{VIDEO_ID}.mp4") in await runs()
    both = (await client.delete(URL)).json()              # clear all: the busy one is skipped and named, the other goes
    assert both["deleted"] == 1 and both["skipped"] == [f"{VIDEO_ID}.mp4"] and [f["name"] for f in both["files"]] == [f"{VIDEO_ID}.mp4"]


async def test_deleting_a_video_deletes_its_downloaded_file_and_fragments_too(client, seeded_video):
    vid = seeded_video["video_id"]
    put(f"{vid}.mp4")
    put(f"{vid}.f137.mp4")
    put(f"{OTHER}.mp4")                                    # another video's file stays
    await done_run(f"{vid}.mp4", vid)
    assert (await client.delete(f"/api/result/{vid}")).status_code in (200, 204)
    assert sorted(p.name for p in folder().iterdir()) == [f"{OTHER}.mp4"]
    assert await runs(vid) == []


async def test_a_wrong_case_name_is_a_404_and_touches_neither_the_file_nor_its_run_nor_the_open_run_guard(client):
    real = "AbCdEfGhIjK"                                  # on Windows the wrong-case name finds the same file: only the exact name may delete it
    put(f"{real}.mp4")
    await done_run(f"{real}.mp4", real)
    for wrong in ("abcdefghijk.mp4", "ABCDEFGHIJK.mp4", "AbCdEfGhIjk.mp4"):
        assert (await client.delete(f"{URL}/{wrong}")).status_code == 404, wrong
    assert (folder() / f"{real}.mp4").exists() and await runs(real) == [("done", f"{real}.mp4")]
    await open_run(real)                                 # a download of that video is running: the exact name is refused (409) ...
    assert (await client.delete(f"{URL}/{real}.mp4")).status_code == 409
    assert (await client.delete(f"{URL}/abcdefghijk.mp4")).status_code == 404        # ... and the wrong-case one is still not let through
    assert (folder() / f"{real}.mp4").exists()
    # the exact name works as before, and takes its run with it
    async with AsyncSessionLocal() as db:
        await stage_runs.cancel(db, real, "download")
        await db.commit()
    assert (await client.delete(f"{URL}/{real}.mp4")).status_code == 200
    assert not (folder() / f"{real}.mp4").exists() and ("done", f"{real}.mp4") not in await runs(real)
