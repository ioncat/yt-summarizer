"""Queue page: the ✕ on a finished row removes only the queue item (the record). The video, its text, its stage runs and its files
stay; a running item still cannot be deleted. Rows and videos here are synthetic (rule 19)."""
import pytest
from sqlalchemy import text

from models.database import AsyncSessionLocal
from services import stage_runs
from tests.baseline_helpers import VIDEO_ID, fmt_count, reset_queue


async def add_item(status: str, video_id: str = VIDEO_ID) -> int:
    async with AsyncSessionLocal() as db:
        res = await db.execute(
            text("INSERT INTO processing_queue (url, video_id, status, pipeline_stages, added_at, sort_order, error_message) "
                 "VALUES (:u, :v, :s, '[\"extract\",\"cleanup\"]', datetime('now'), 1, :e)"),
            {"u": f"https://www.youtube.com/watch?v={video_id}", "v": video_id, "s": status, "e": "boom" if status == "failed" else None})
        await db.commit()
        return res.lastrowid


async def count(table: str, video_id: str = VIDEO_ID) -> int:
    async with AsyncSessionLocal() as db:
        if table == "videos":
            q = "SELECT COUNT(*) FROM videos WHERE video_id = :v"
        elif table == "processing_stages":
            q = "SELECT COUNT(*) FROM processing_stages WHERE video_id = :v"
        else:
            q = "SELECT COUNT(*) FROM processing_queue WHERE video_id = :v"
        return (await db.execute(text(q), {"v": video_id})).scalar()


@pytest.fixture(autouse=True)
async def _clean(client):
    await reset_queue()
    async with AsyncSessionLocal() as db:
        await db.execute(text("DELETE FROM processing_stages WHERE video_id = :v"), {"v": VIDEO_ID})
        await db.commit()
    yield
    await reset_queue()


@pytest.mark.parametrize("status", ["failed", "partial", "skipped", "done"])
async def test_a_finished_row_is_removed_and_nothing_else(client, seeded_video, status):
    async with AsyncSessionLocal() as db:
        await stage_runs.begin(db, VIDEO_ID, "cleanup")
        await stage_runs.finish(db, VIDEO_ID, "cleanup")
        await db.commit()
    item = await add_item(status)
    texts, videos, runs = await fmt_count(), await count("videos"), await count("processing_stages")
    assert texts == 1 and videos == 1 and runs == 1

    r = await client.delete(f"/api/queue/{item}")
    assert r.status_code == 200 and r.json() == {"deleted": item}
    assert await count("queue") == 0
    assert (await fmt_count(), await count("videos"), await count("processing_stages")) == (texts, videos, runs)
    assert (await client.get(f"/api/result/{VIDEO_ID}")).status_code == 200           # the video and its text are still there


async def test_a_running_row_cannot_be_deleted(client, seeded_video):
    item = await add_item("processing")
    r = await client.delete(f"/api/queue/{item}")
    assert r.status_code == 409
    assert await count("queue") == 1


async def test_a_missing_row_is_a_404(client):
    assert (await client.delete("/api/queue/987654")).status_code == 404
