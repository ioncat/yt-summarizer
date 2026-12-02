"""The Downloads storage card of Settings: what is in data/downloads, and deleting a file together with the stage run that names it.

Only finished files named exactly <id>.<ext> are listed or deleted (downloader.list_finals / is_final_name), only by their base name, and
never while the video has an open download run. A delete removes the file AND the done download runs that name it, so the stage table
never offers a link to a file that is gone."""
from __future__ import annotations

import json
from pathlib import Path

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from services import downloader, stage_runs


class StorageRefused(Exception):
    """A delete that is not allowed; `status` is the HTTP code (400 bad name, 404 no such file, 409 busy or in use)."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


async def listing(db: AsyncSession, folder: str | None = None) -> dict:
    """{"file_count", "total_mb", "files": [{"name", "video_id", "size", "link"}]}. `link` is the serving route when it would serve this
    very file (a done download run names it), else None."""
    files = downloader.list_finals(folder)
    for f in files:
        saved = await downloader.saved_file(db, f["video_id"], folder)
        f["link"] = f"/api/downloads/{f['video_id']}" if saved is not None and saved.name == f["name"] else None
    total = sum(f["size"] for f in files)
    return {"file_count": len(files), "total_mb": round(total / (1024 * 1024), 1), "files": files}


async def _forget_runs(db: AsyncSession, video_id: str, name: str) -> int:
    """Delete the done download runs of the video whose meta names this file."""
    rows = (await db.execute(
        text("SELECT id, meta FROM processing_stages WHERE video_id = :v AND stage = 'download' AND status = 'done'"),
        {"v": video_id})).fetchall()
    ids = []
    for run_id, raw in rows:
        try:
            if (json.loads(raw) if raw else {}).get("file") == name:
                ids.append(run_id)
        except (TypeError, ValueError, AttributeError):
            continue
    for run_id in ids:
        await db.execute(text("DELETE FROM processing_stages WHERE id = :id"), {"id": run_id})
    return len(ids)


async def delete_file(db: AsyncSession, name: str, folder: str | None = None) -> None:
    """Delete one finished file and the done run(s) that name it. Raises StorageRefused."""
    video_id = name.rpartition(".")[0]
    if Path(name).name != name or not downloader.is_final_name(video_id, name):
        raise StorageRefused(400, "Not a downloaded file name")
    path = Path(folder or downloader.downloads_dir()) / name
    if not path.is_file():
        raise StorageRefused(404, "No such downloaded file")
    if await stage_runs.has_open_run(db, video_id, "download"):
        raise StorageRefused(409, "This video is being downloaded right now: wait for it to finish")
    try:
        path.unlink()
    except OSError as exc:
        raise StorageRefused(409, f"The file is in use and was not deleted: {exc.strerror or exc}") from exc
    await _forget_runs(db, video_id, name)
    await db.commit()


async def delete_all(db: AsyncSession, folder: str | None = None) -> tuple[list[str], list[str]]:
    """Delete every finished file. A file whose video has an open download run, or that cannot be deleted, is skipped. Returns
    (deleted names, skipped names)."""
    deleted: list[str] = []
    skipped: list[str] = []
    for f in downloader.list_finals(folder):
        try:
            await delete_file(db, f["name"], folder)
            deleted.append(f["name"])
        except StorageRefused:
            skipped.append(f["name"])
    return deleted, skipped


async def saved_downloads(db: AsyncSession, video_ids: list[str], folder: str | None = None) -> dict[str, dict]:
    """{video id: {"file", "format", "quality", "size", "title", "link"}} for the videos whose newest done download run names a finished
    file that is still there (what GET /api/downloads/{id} would serve). One query for all of them; the others are left out."""
    ids = [v for v in dict.fromkeys(video_ids) if v]
    if not ids:
        return {}
    marks = ", ".join(f":v{n}" for n in range(len(ids)))
    newest: dict[str, dict] = {}
    for video_id, raw in (await db.execute(
        text(f"SELECT video_id, meta FROM processing_stages WHERE stage = 'download' AND status = 'done' AND video_id IN ({marks}) "
             "ORDER BY id"), {f"v{n}": v for n, v in enumerate(ids)})).fetchall():
        try:
            meta = json.loads(raw) if raw else {}
        except (TypeError, ValueError):
            continue
        newest[video_id] = meta if isinstance(meta, dict) else {}
    root = Path(folder or downloader.downloads_dir())
    out: dict[str, dict] = {}
    for video_id, meta in newest.items():
        name = meta.get("file")
        if isinstance(name, str) and downloader.is_final_name(video_id, name) and (root / name).is_file():
            out[video_id] = {"file": name, "format": meta.get("format"), "quality": meta.get("quality"), "size": meta.get("size"),
                             "title": meta.get("title"), "link": f"/api/downloads/{video_id}"}
    return out
