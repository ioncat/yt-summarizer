"""Settings -> Downloads storage: the finished files in data/downloads (the queue's download stage), listed and deletable."""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from models.database import get_db
from services import download_storage

router = APIRouter()


@router.get("/settings/storage/downloads")
async def get_downloads_storage(db: Annotated[AsyncSession, Depends(get_db)]):
    """Count, total size and the list of finished downloaded files (name, size, link to GET /api/downloads/{id})."""
    return await download_storage.listing(db)


@router.delete("/settings/storage/downloads/{name}")
async def delete_one_download(name: str, db: Annotated[AsyncSession, Depends(get_db)]):
    """Delete one finished file (by its base name) and the done download run that names it. 409 while that video is being downloaded."""
    try:
        await download_storage.delete_file(db, name)
    except download_storage.StorageRefused as refused:
        raise HTTPException(status_code=refused.status, detail=refused.message) from refused
    return {"deleted": 1, **await download_storage.listing(db)}


@router.delete("/settings/storage/downloads")
async def clear_downloads(db: Annotated[AsyncSession, Depends(get_db)]):
    """Delete every finished file (and the runs that name them). Files of videos being downloaded are skipped and named."""
    deleted, skipped = await download_storage.delete_all(db)
    return {"deleted": len(deleted), "skipped": skipped, **await download_storage.listing(db)}
