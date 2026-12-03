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
from services.download_names import friendly_name, title_of
from services.download_only import download_only_ids


class StorageRefused(Exception):
    """A delete that is not allowed; `status` is the HTTP code (400 bad name, 404 no such file, 409 busy or in use)."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


async def listing(db: AsyncSession, folder: str | None = None) -> dict:
    """{"file_count", "total_mb", "files": [{"name", "video_id", "size", "link", "display_name"}]}. `link` is the serving route when it
    would serve this very file (a done download run names it), else None. `display_name` is the name the user gets the file under
    (NS-23: "<title> [<id>].<ext>"); `name` stays the name on disk, the one a delete takes."""
    files = downloader.list_finals(folder)
    for f in files:
        saved = await downloader.saved_file(db, f["video_id"], folder)
        f["link"] = f"/api/downloads/{f['video_id']}" if saved is not None and saved.name == f["name"] else None
        f["display_name"] = friendly_name(await title_of(db, f["video_id"]), f["video_id"], f["name"].rsplit(".", 1)[-1])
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
    """Delete one finished file and the done run(s) that name it. Raises StorageRefused.

    The name must EXACTLY equal the name of a finished file in the folder (list_finals, the stored case), and the video id is taken from
    that entry, not from the request: on Windows a wrong-case name finds the same file, but the stage runs and the open-run guard are
    keyed by the id's own case, so a wrong-case request would delete the file and leave its run (a dead link) or skip the guard."""
    guess = name.rpartition(".")[0]
    if Path(name).name != name or not downloader.is_final_name(guess, name):
        raise StorageRefused(400, "Not a downloaded file name")
    entry = next((f for f in downloader.list_finals(folder) if f["name"] == name), None)
    if entry is None:
        raise StorageRefused(404, "No such downloaded file")
    video_id = entry["video_id"]
    path = Path(folder or downloader.downloads_dir()) / entry["name"]
    if await stage_runs.has_open_run(db, video_id, "download"):
        raise StorageRefused(409, "This video is being downloaded right now: wait for it to finish")
    try:
        path.unlink()
    except OSError as exc:
        raise StorageRefused(409, f"The file is in use and was not deleted: {exc.strerror or exc}") from exc
    await _forget_runs(db, video_id, name)
    await db.commit()
    # the last file of a download-only History entry was its whole point: the entry goes with it (its runs and tasks too)
    if video_id in await download_only_ids(db, [video_id]) and not any(f["video_id"] == video_id for f in downloader.list_finals(folder)):
        from services.video_service import delete_video
        await delete_video(db, video_id)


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
