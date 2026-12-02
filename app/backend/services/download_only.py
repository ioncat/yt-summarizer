"""A download-only History entry: a video that has no subtitles but whose file the queue's Download step saved.

It is a real `videos` row (canonical https url, the title and author yt-dlp gave, has_subtitles False) with no subtitles_formatted row,
so there is nothing to clean, summarize or draw. "Download only" is not stored: it is computed (has_subtitles is False and there is no
text row), so a later successful extract or re-extract that adds the text turns the very same row into a normal entry. The video is
NOT "processed": adding its link again queues a normal extract (complete_task merges into this row), and by-id text stages are refused.
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import exists, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from models.models import SubtitleFormatted, Video, generate_id

# SQL for raw queries over `videos v`: the row is a normal (processed) entry. A NULL has_subtitles (old rows) counts as normal.
PROCESSED_SQL = "(v.has_subtitles IS NOT 0 OR EXISTS (SELECT 1 FROM subtitles_formatted sf WHERE sf.video_id = v.id))"

REFUSED_TEXT_STAGES = "This video was only downloaded: it has no subtitles, so there is nothing to clean, summarize or draw."


def is_download_only(video: Video, has_text_row: bool) -> bool:
    return video.has_subtitles is False and not has_text_row


def has_text_clause():
    """SQLAlchemy condition on Video: a normal entry (the opposite of download-only)."""
    return or_(Video.has_subtitles.is_(None), Video.has_subtitles.is_(True),
               exists().where(SubtitleFormatted.video_id == Video.id))


async def download_only_ids(db: AsyncSession, video_ids: list[str]) -> set[str]:
    """Which of these video ids are download-only entries."""
    ids = [v for v in dict.fromkeys(video_ids) if v]
    if not ids:
        return set()
    marks = ", ".join(f":v{n}" for n in range(len(ids)))
    rows = (await db.execute(
        text(f"SELECT v.video_id FROM videos v WHERE v.video_id IN ({marks}) AND v.url NOT LIKE '__pending__%' "
             f"AND NOT {PROCESSED_SQL}"), {f"v{n}": v for n, v in enumerate(ids)})).fetchall()
    return {r[0] for r in rows}


async def promote(db: AsyncSession, video_id: str, url: str, metadata) -> bool:
    """Make the video a download-only History entry: the placeholder the failed extract left (url "__pending__<id>") becomes the real
    row, or a new row is added when there is none. `metadata` is what yt-dlp told (a VideoMetadata, or None); the title falls back to
    the video id. Does nothing and returns False when the video already has a real row. Commits."""
    if (await db.execute(select(Video.id).where(Video.video_id == video_id, ~Video.url.startswith("__pending__")))).first():
        return False
    row = (await db.execute(select(Video).where(Video.url == f"__pending__{video_id}"))).scalars().first()
    if row is None:
        now = datetime.utcnow()
        row = Video(id=generate_id(), video_id=video_id, url=url, is_favorite=False, created_at=now, updated_at=now)
        db.add(row)
    row.url = url
    row.video_id = video_id
    row.has_subtitles = False
    row.title = (metadata.title if metadata is not None and metadata.title else None) or video_id
    if metadata is not None:
        row.author = metadata.author
        row.duration = metadata.duration
        row.channel_id = metadata.channel_id
        row.channel_name = metadata.channel_name
        row.upload_date = metadata.upload_date
        row.view_count = metadata.view_count
        row.description = metadata.description
        row.thumbnail_url = metadata.thumbnail_url
        row.chapters = metadata.chapters
    await db.commit()
    return True
