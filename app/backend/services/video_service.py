from __future__ import annotations

import json
from datetime import datetime

from sqlalchemy import select, delete, insert, text
from sqlalchemy.ext.asyncio import AsyncSession

from models.models import Video, SubtitleRaw, SubtitleFormatted, ProcessingTask, PipelineSettings, AppSetting
from models.models import generate_id
from services.download_only import is_download_only
from services import stage_runs
from services.stage_view import legacy_fields, load_runs, stages_view
from services.text_cleaner import DEFAULT_SYSTEM_PROMPT, DEFAULT_USER_PROMPT_TEMPLATE
from services.text_summarizer import (
    DEFAULT_SYSTEM_PROMPT as DEFAULT_SUMMARY_SYSTEM_PROMPT,
    DEFAULT_USER_PROMPT_TEMPLATE as DEFAULT_SUMMARY_USER_PROMPT_TEMPLATE,
    DEFAULT_MAP_SYSTEM_PROMPT,
    DEFAULT_MAP_USER_PROMPT,
    DEFAULT_REDUCE_SYSTEM_PROMPT,
    DEFAULT_REDUCE_USER_PROMPT,
)

# ---------------------------------------------------------------------------
# Pipeline settings — defaults (source of truth is text_cleaner/text_summarizer constants)
# Model has no default: user must select one via the web Settings page.
# ---------------------------------------------------------------------------

STAGE_DEFAULTS: dict[str, dict] = {
    "cleanup": {
        "system_prompt": DEFAULT_SYSTEM_PROMPT,
        "user_prompt_template": DEFAULT_USER_PROMPT_TEMPLATE,
        "model": None,
    },
    "summarization": {
        "system_prompt": DEFAULT_SUMMARY_SYSTEM_PROMPT,
        "user_prompt_template": DEFAULT_SUMMARY_USER_PROMPT_TEMPLATE,
        "model": None,
    },
    "summarization_extract": {
        "system_prompt": DEFAULT_MAP_SYSTEM_PROMPT,
        "user_prompt_template": DEFAULT_MAP_USER_PROMPT,
        "model": None,
    },
    "summarization_combine": {
        "system_prompt": DEFAULT_REDUCE_SYSTEM_PROMPT,
        "user_prompt_template": DEFAULT_REDUCE_USER_PROMPT,
        "model": None,
    },
}
from services.subtitle_extractor import ExtractionResult, subtitles_to_json


async def _pending_task(db: AsyncSession, video_id: str) -> ProcessingTask | None:
    stmt = (
        select(ProcessingTask)
        .join(Video, ProcessingTask.video_id == Video.id)
        .where(Video.video_id == video_id, ProcessingTask.status == "pending")
        .order_by(ProcessingTask.started_at.desc())
    )
    return (await db.execute(stmt)).scalars().first()


async def create_pending_task(db: AsyncSession, url: str, video_id: str) -> ProcessingTask:
    """The pending task of a video that is being extracted / transcribed; an existing one is returned (no double processing).

    Simultaneous callers for the same video (twins) all get the SAME task: the placeholder video (url "__pending__<id>", unique) is
    inserted with OR IGNORE and the task only when the video has no pending one, in single statements, so no caller meets a unique
    conflict. A placeholder left behind by an earlier FAILED task is cleaned first, but never one that has a pending task."""
    existing = await _pending_task(db, video_id)
    if existing:
        return existing

    placeholder = f"__pending__{video_id}"
    # clean up the placeholder left over from a previous failed task (its tasks are all over; a pending one is never touched)
    await db.execute(
        text("DELETE FROM processing_tasks WHERE video_id IN (SELECT id FROM videos WHERE url = :ph) AND status != 'pending'"),
        {"ph": placeholder},
    )
    await db.execute(
        text("DELETE FROM videos WHERE url = :ph AND NOT EXISTS (SELECT 1 FROM processing_tasks t WHERE t.video_id = videos.id)"),
        {"ph": placeholder},
    )
    now = datetime.utcnow()
    await db.execute(
        insert(Video).prefix_with("OR IGNORE").values(
            id=generate_id(), url=placeholder, video_id=video_id, is_favorite=False, created_at=now, updated_at=now),
    )
    placeholder_id = (await db.execute(select(Video.id).where(Video.url == placeholder))).scalar_one()
    await db.execute(
        text("INSERT INTO processing_tasks (id, video_id, status, progress, started_at) "
             "SELECT :id, :vid, 'pending', 0, :now WHERE NOT EXISTS "
             "(SELECT 1 FROM processing_tasks WHERE video_id = :vid AND status = 'pending')"),
        {"id": generate_id(), "vid": placeholder_id, "now": now},
    )
    await db.commit()
    task = await _pending_task(db, video_id)
    assert task is not None
    return task


async def complete_task(
    db: AsyncSession,
    task_id: str,
    url: str,
    extraction_result: ExtractionResult,
    formatted: dict,
    subtitle_source: str | None = None,
    transcription_started_at: "datetime | None" = None,
    transcription_model: str | None = None,
    transcription_device: str | None = None,
) -> None:
    # Find pending task and its placeholder video
    task_stmt = select(ProcessingTask).where(ProcessingTask.id == task_id)
    task = (await db.execute(task_stmt)).scalar_one_or_none()
    if not task:
        return

    video_stmt = select(Video).where(Video.id == task.video_id)
    video = (await db.execute(video_stmt)).scalar_one_or_none()
    if not video:
        return

    # If a completed video with same video_id exists, reuse it and discard the placeholder
    dup_stmt = select(Video).where(Video.video_id == extraction_result.metadata.video_id, Video.id != video.id)
    dup = (await db.execute(dup_stmt)).scalars().first()
    if dup and dup.id != video.id:
        # Reassign task to existing video first, flush so FK points away from placeholder
        task.video_id = dup.id
        await db.flush()
        # Now safe to delete the placeholder
        await db.delete(video)
        await db.flush()
        video = dup

    # Update placeholder video with real metadata
    m = extraction_result.metadata
    video.url = url
    video.video_id = m.video_id
    video.title = m.title
    video.author = m.author
    video.duration = m.duration
    video.channel_id = m.channel_id
    video.channel_name = m.channel_name
    video.upload_date = m.upload_date
    video.view_count = m.view_count
    video.description = m.description
    video.thumbnail_url = m.thumbnail_url
    video.language_detected = extraction_result.language
    video.has_subtitles = True
    video.subtitles_type = extraction_result.source_type.value if extraction_result.source_type else None
    video.chapters = extraction_result.metadata.chapters

    db.add(SubtitleRaw(
        id=generate_id(),
        video_id=video.id,
        language=extraction_result.language,
        original_subtitles=subtitles_to_json(extraction_result.subtitles),
        source_type=extraction_result.source_type.value if extraction_result.source_type else None,
    ))

    db.add(SubtitleFormatted(
        id=generate_id(),
        video_id=video.id,
        language=extraction_result.language,
        formatted_text=formatted["formatted_text"],
        text_length=formatted["char_count"],
        processing_status="success",
        subtitle_source=subtitle_source,
        transcription_started_at=transcription_started_at,
        transcription_finished_at=datetime.utcnow() if transcription_started_at else None,
        transcription_model=transcription_model,
        transcription_device=transcription_device,
    ))

    task.status = "completed"
    task.progress = 100
    task.completed_at = datetime.utcnow()

    await stage_runs.forget_results(db, m.video_id)  # a new text row starts with no cleanup / summary / mind map
    await db.commit()


async def update_task_failed(
    db: AsyncSession, task_id: str, error: str, available_languages: list[str] | None = None
) -> None:
    stmt = select(ProcessingTask).where(ProcessingTask.id == task_id)
    task = (await db.execute(stmt)).scalar_one_or_none()
    if task:
        task.status = "failed"
        task.error_message = (
            json.dumps({"message": error, "available_languages": available_languages})
            if available_languages is not None
            else error
        )
        task.completed_at = datetime.utcnow()
        await db.commit()


async def get_task(db: AsyncSession, task_id: str) -> ProcessingTask | None:
    stmt = select(ProcessingTask).where(ProcessingTask.id == task_id)
    return (await db.execute(stmt)).scalar_one_or_none()


async def get_result(db: AsyncSession, video_id: str) -> dict | None:
    stmt = select(Video).where(Video.video_id == video_id, ~Video.url.startswith("__pending__"))
    video = (await db.execute(stmt)).scalars().first()
    if not video:
        return None

    fmt_stmt = (
        select(SubtitleFormatted)
        .where(SubtitleFormatted.video_id == video.id)
        .order_by(SubtitleFormatted.created_at.desc())
    )
    fmt = (await db.execute(fmt_stmt)).scalars().first()

    def _duration(finished, started):
        if finished and started:
            return int((finished - started).total_seconds())
        return None

    runs = await load_runs(db, video.video_id)
    result = {
        "video_id": video.video_id,
        "url": video.url,
        "title": video.title,
        "author": video.author,
        "duration": video.duration,
        "language": fmt.language if fmt else None,
        "formatted_text": fmt.formatted_text if fmt else None,
        "cleaned_text": fmt.cleaned_text if fmt else None,
        "cleanup_status": fmt.cleanup_status if fmt else None,
        "cleanup_model": fmt.cleanup_model if fmt else None,
        "cleanup_duration_seconds": _duration(
            fmt.cleanup_finished_at if fmt else None,
            fmt.cleanup_started_at if fmt else None,
        ),
        "summary_text": fmt.summary_text if fmt else None,
        "summary_status": fmt.summary_status if fmt else None,
        "summary_model": fmt.summary_model if fmt else None,
        "summary_mode": fmt.summary_mode if fmt else None,
        "summary_chunks_count": fmt.summary_chunks_count if fmt else None,
        "summary_duration_seconds": _duration(
            fmt.summary_finished_at if fmt else None,
            fmt.summary_started_at if fmt else None,
        ),
        "char_count": fmt.text_length if fmt else None,
        "chapters": video.chapters,
        "transcription_duration_seconds": _duration(
            fmt.transcription_finished_at if fmt else None,
            fmt.transcription_started_at if fmt else None,
        ),
        "created_at": video.created_at.isoformat(),
        "cleanup_finished_at": fmt.cleanup_finished_at.isoformat() if fmt and fmt.cleanup_finished_at else None,
        "summary_finished_at": fmt.summary_finished_at.isoformat() if fmt and fmt.summary_finished_at else None,
        "chat_history": (
            json.loads(fmt.chat_history) if fmt and isinstance(fmt.chat_history, str)
            else fmt.chat_history if fmt else None
        ),
        "mindmap_text": fmt.mindmap_text if fmt else None,
        "mindmap_status": fmt.mindmap_status if fmt else None,
        "cleanup_error": fmt.cleanup_error if fmt else None,
        "summary_error": fmt.summary_error if fmt else None,
        "mindmap_error": fmt.mindmap_error if fmt else None,
        "is_favorite": bool(video.is_favorite),
        "subtitle_source": fmt.subtitle_source if fmt else None,
        "subtitles_type": video.subtitles_type,
        "transcription_model": fmt.transcription_model if fmt else None,
        "transcription_device": fmt.transcription_device if fmt else None,
        "transcription_finished_at": fmt.transcription_finished_at.isoformat() if fmt and fmt.transcription_finished_at else None,
        # no subtitles, only a saved file (services/download_only.py): there is nothing to read, clean, summarize or draw
        "download_only": is_download_only(video, fmt is not None),
    }
    # NS-25: the per-stage table is read first; a stage with no run keeps what the old columns say
    result.update(legacy_fields(runs))
    result["stages"] = stages_view(runs)
    return result


async def get_history(
    db: AsyncSession,
    page: int = 1,
    page_size: int = 20,
    search: str | None = None,
    favorites_only: bool = False,
) -> dict:
    offset = (page - 1) * page_size
    base = select(Video).where(~Video.url.startswith("__pending__"))
    if favorites_only:
        base = base.where(Video.is_favorite == True)  # noqa: E712
    if search:
        # Matched in Python: SQLite's LIKE/ILIKE folds only ASCII, so "борщ" would miss "Борщ". No LIKE
        # either, so "%" and "_" in the query are plain characters.
        from services.text_search import fold
        needle = fold(search)
        cols = base.with_only_columns(Video.id, Video.title, Video.author).order_by(Video.created_at.desc())
        matched = [r.id for r in (await db.execute(cols)).all()
                   if needle in fold(r.title or "") or needle in fold(r.author or "")]
        page_ids = matched[offset:offset + page_size]
        by_id = {v.id: v for v in (await db.execute(select(Video).where(Video.id.in_(page_ids)))).scalars().all()}
        rows = [by_id[i] for i in page_ids if i in by_id]
    else:
        stmt = base.order_by(Video.created_at.desc()).offset(offset).limit(page_size)
        rows = (await db.execute(stmt)).scalars().all()

    items = []
    for v in rows:
        fmt_stmt = (
            select(SubtitleFormatted)
            .where(SubtitleFormatted.video_id == v.id)
            .order_by(SubtitleFormatted.created_at.desc())
        )
        fmt = (await db.execute(fmt_stmt)).scalars().first()
        items.append({
            "video_id": v.video_id,
            "url": v.url,
            "title": v.title,
            "author": v.author,
            "language": v.language_detected,
            "char_count": fmt.text_length if fmt else None,
            "has_chapters": bool(v.chapters),
            "has_cleaned": bool(fmt and fmt.cleaned_text),
            "has_summary": bool(fmt and fmt.summary_text),
            "is_favorite": bool(v.is_favorite),
            "subtitle_source": fmt.subtitle_source if fmt else None,
            "download_only": is_download_only(v, fmt is not None),
            "created_at": v.created_at.isoformat(),
        })

    return {"page": page, "items": items}


async def toggle_favorite(db: AsyncSession, video_id: str) -> bool:
    """Toggle is_favorite for a video. Returns new state."""
    stmt = select(Video).where(
        Video.video_id == video_id,
        ~Video.url.startswith("__pending__"),
    )
    video = (await db.execute(stmt)).scalars().first()
    if not video:
        return False
    video.is_favorite = not bool(video.is_favorite)
    await db.commit()
    return bool(video.is_favorite)


async def get_formatted_subtitle(db: AsyncSession, video_id: str) -> SubtitleFormatted | None:
    """Return the latest SubtitleFormatted row for a video_id."""
    stmt = (
        select(Video)
        .where(Video.video_id == video_id, ~Video.url.startswith("__pending__"))
    )
    video = (await db.execute(stmt)).scalars().first()
    if not video:
        return None
    fmt_stmt = (
        select(SubtitleFormatted)
        .where(SubtitleFormatted.video_id == video.id)
        .order_by(SubtitleFormatted.created_at.desc())
    )
    return (await db.execute(fmt_stmt)).scalars().first()


async def _get_fmt_id(db: AsyncSession, video_id: str) -> str | None:
    """Return the subtitles_formatted.id for a video_id, or None."""
    result = await db.execute(
        text("""
            SELECT sf.id FROM subtitles_formatted sf
            JOIN videos v ON sf.video_id = v.id
            WHERE v.video_id = :vid AND v.url NOT LIKE '__pending__%'
            ORDER BY sf.created_at DESC LIMIT 1
        """),
        {"vid": video_id},
    )
    row = result.first()
    return row[0] if row else None


async def set_cleanup_processing(db: AsyncSession, video_id: str, model: str | None = None,
                                 queue_item_id: int | None = None) -> bool:
    """Mark cleanup as in progress. Returns False if record not found.
    Does NOT touch cleanup_started_at / cleanup_finished_at — those are
    written only by finish_cleanup() so previous run's meta survives cancel.
    """
    fmt_id = await _get_fmt_id(db, video_id)
    if not fmt_id:
        return False
    await db.execute(
        text("""
            UPDATE subtitles_formatted
            SET cleanup_status = 'processing',
                cleanup_error = NULL,
                cleanup_model = :model
            WHERE id = :id
        """),
        {"model": model, "id": fmt_id},
    )
    await stage_runs.begin(db, video_id, "cleanup", model, queue_item_id)
    await db.commit()
    return True


async def finish_cleanup(
    db: AsyncSession, video_id: str, cleaned_text: str | None, started_at: datetime | None = None,
    error: str | None = None,
) -> None:
    """Store cleanup result + both timestamps atomically, AND mirror the
    run into benchmark_runs so it shows up on the Benchmark (cleanup) page.

    A run that produced nothing (cleaned_text empty / None: Ollama unreachable, mostly empty answers) is only a failure:
    the status becomes 'failed' with its error, and the cleaned text saved by an earlier run - with its timestamps - stays
    untouched, exactly as when the stage raises (fail_cleanup_stage). No benchmark row is written for it (NS-11 stage 4a)."""
    fmt_id = await _get_fmt_id(db, video_id)
    if not fmt_id:
        return
    if not cleaned_text:
        await db.execute(
            text("UPDATE subtitles_formatted SET cleanup_status = 'failed', cleanup_error = :error WHERE id = :id"),
            {"error": error, "id": fmt_id},
        )
        await stage_runs.fail(db, video_id, "cleanup", error)
        await db.commit()
        return
    status = "done"
    finished_dt = datetime.utcnow()
    started_dt = started_at or finished_dt
    finished_ts = finished_dt.strftime("%Y-%m-%d %H:%M:%S.%f")
    started_ts = started_dt.strftime("%Y-%m-%d %H:%M:%S.%f")
    duration_seconds = max(0, int((finished_dt - started_dt).total_seconds()))

    await db.execute(
        text("""
            UPDATE subtitles_formatted
            SET cleanup_status = :status,
                cleanup_error = :error,
                cleaned_text = :cleaned,
                cleanup_started_at = :started,
                cleanup_finished_at = :finished
            WHERE id = :id
        """),
        {
            "status": status,
            "error": None if status == "done" else error,
            "cleaned": cleaned_text,
            "started": started_ts,
            "finished": finished_ts,
            "id": fmt_id,
        },
    )

    # Mirror into benchmark_runs as a "main"-triggered cleanup entry.
    row = (await db.execute(
        text("SELECT cleanup_model, formatted_text FROM subtitles_formatted WHERE id = :id"),
        {"id": fmt_id},
    )).first()
    if row:
        model = row[0]
        source_text = row[1] or ""
        input_chars = len(source_text)
        output_chars = len(cleaned_text) if cleaned_text else 0
        if model:
            await db.execute(
                text("""
                    INSERT INTO benchmark_runs
                        (video_id, stage, mode, model, input_chars,
                         output_text, output_chars, duration_seconds, status,
                         triggered_by, created_at)
                    VALUES
                        (:video_id, 'cleanup', 'cleanup', :model, :input_chars,
                         :output_text, :output_chars, :duration, :status,
                         'main', :created_at)
                """),
                {
                    "video_id": video_id,
                    "model": model,
                    "input_chars": input_chars,
                    "output_text": cleaned_text,
                    "output_chars": output_chars,
                    "duration": duration_seconds,
                    "status": status,
                    "created_at": finished_ts,
                },
            )

    await stage_runs.finish(db, video_id, "cleanup", model=row[0] if row else None, started_at=started_dt)
    await db.commit()


async def reset_cleanup_status(db: AsyncSession, video_id: str) -> None:
    """Reset cleanup status to null on cancel. Preserves previous run's
    cleaned_text, cleanup_model, cleanup_started_at, cleanup_finished_at."""
    fmt_id = await _get_fmt_id(db, video_id)
    if not fmt_id:
        return
    await db.execute(
        text("""
            UPDATE subtitles_formatted
            SET cleanup_status = NULL
            WHERE id = :id
        """),
        {"id": fmt_id},
    )
    await stage_runs.cancel(db, video_id, "cleanup")
    await db.commit()


async def set_summary_processing(db: AsyncSession, video_id: str, model: str | None = None,
                                 queue_item_id: int | None = None) -> bool:
    """Mark summarization as in progress. Returns False if record not found.
    Does NOT touch summary_text / started_at / finished_at — those are
    written only by finish_summary() so previous run's meta survives cancel.
    """
    fmt_id = await _get_fmt_id(db, video_id)
    if not fmt_id:
        return False
    await db.execute(
        text("""
            UPDATE subtitles_formatted
            SET summary_status = 'processing',
                summary_error = NULL,
                summary_model = :model
            WHERE id = :id
        """),
        {"model": model, "id": fmt_id},
    )
    await stage_runs.begin(db, video_id, "summary", model, queue_item_id)
    await db.commit()
    return True


async def finish_summary(
    db: AsyncSession,
    video_id: str,
    summary_text: str | None,
    mode: str = "single",
    chunks_count: int = 1,
    started_at: datetime | None = None,
    error: str | None = None,
) -> None:
    """Store summarization result + both timestamps atomically, AND mirror
    the run into benchmark_runs so it shows up on the Benchmark page.

    A run that produced nothing (summary_text empty / None: Ollama unreachable, an empty answer) is only a failure: the
    status becomes 'failed' with its error, and the summary saved by an earlier run - its text, mode, chunk count and
    timestamps - stays untouched, exactly as when the stage raises (fail_summary_stage). No benchmark row is written for
    it (NS-11 stage 3 review)."""
    fmt_id = await _get_fmt_id(db, video_id)
    if not fmt_id:
        return
    if not summary_text:
        await db.execute(
            text("UPDATE subtitles_formatted SET summary_status = 'failed', summary_error = :error WHERE id = :id"),
            {"error": error, "id": fmt_id},
        )
        await stage_runs.fail(db, video_id, "summary", error)
        await db.commit()
        return
    status = "done"
    finished_dt = datetime.utcnow()
    started_dt = started_at or finished_dt
    finished_ts = finished_dt.strftime("%Y-%m-%d %H:%M:%S.%f")
    started_ts = started_dt.strftime("%Y-%m-%d %H:%M:%S.%f")
    duration_seconds = max(0, int((finished_dt - started_dt).total_seconds()))

    # Update primary subtitles_formatted row
    await db.execute(
        text("""
            UPDATE subtitles_formatted
            SET summary_status = :status,
                summary_error = :error,
                summary_text = :summary,
                summary_mode = :mode,
                summary_chunks_count = :chunks,
                summary_started_at = :started,
                summary_finished_at = :finished
            WHERE id = :id
        """),
        {
            "status": status,
            "error": None if status == "done" else error,
            "summary": summary_text,
            "mode": mode,
            "chunks": chunks_count,
            "started": started_ts,
            "finished": finished_ts,
            "id": fmt_id,
        },
    )

    # Mirror into benchmark_runs as a "main"-triggered entry.
    # Fetch model + input_chars to populate the row.
    row = (await db.execute(
        text("""
            SELECT summary_model, cleaned_text, formatted_text
            FROM subtitles_formatted WHERE id = :id
        """),
        {"id": fmt_id},
    )).first()
    if row:
        model = row[0]
        source_text = row[1] or row[2] or ""
        input_chars = len(source_text)
        output_chars = len(summary_text) if summary_text else 0
        if model:
            await db.execute(
                text("""
                    INSERT INTO benchmark_runs
                        (video_id, stage, mode, model, input_chars,
                         output_text, output_chars, duration_seconds, status,
                         triggered_by, created_at)
                    VALUES
                        (:video_id, 'summary', :mode, :model, :input_chars,
                         :output_text, :output_chars, :duration, :status,
                         'main', :created_at)
                """),
                {
                    "video_id": video_id,
                    "mode": mode,
                    "model": model,
                    "input_chars": input_chars,
                    "output_text": summary_text,
                    "output_chars": output_chars,
                    "duration": duration_seconds,
                    "status": status,
                    "created_at": finished_ts,
                },
            )

    await stage_runs.finish(db, video_id, "summary", model=row[0] if row else None, started_at=started_dt,
                            meta={"mode": mode, "chunks": chunks_count})
    await db.commit()


async def reset_summary_status(db: AsyncSession, video_id: str) -> None:
    """Reset summary status to null on cancel. Preserves previous run's
    summary_text, summary_model, summary_mode, summary_chunks_count,
    summary_started_at, summary_finished_at."""
    fmt_id = await _get_fmt_id(db, video_id)
    if not fmt_id:
        return
    await db.execute(
        text("""
            UPDATE subtitles_formatted
            SET summary_status = NULL
            WHERE id = :id
        """),
        {"id": fmt_id},
    )
    await stage_runs.cancel(db, video_id, "summary")
    await db.commit()


async def replace_subtitles_after_reextract(
    db: AsyncSession,
    video_id: str,
    extraction: "ExtractionResult",
    formatted: dict,
    transcription_started_at=None,
    subtitle_source: str | None = None,
    transcription_model: str | None = None,
    transcription_device: str | None = None,
) -> None:
    """Apply a fresh extraction to an existing video: overwrite
    formatted_text, chapters, language fields, and invalidate all derived
    cleanup / summary data (they were produced from the old text).

    Existing subtitles_raw row is replaced with a new one to keep the
    cache in sync. cleanup/summary fields are cleared but the row itself
    is preserved (we only have one subtitles_formatted row per video).
    """
    # Find video
    stmt = select(Video).where(
        Video.video_id == video_id, ~Video.url.startswith("__pending__")
    )
    video = (await db.execute(stmt)).scalars().first()
    if not video:
        return

    m = extraction.metadata
    video.title = m.title
    video.author = m.author
    video.duration = m.duration
    video.chapters = m.chapters
    video.language_detected = extraction.language
    video.has_subtitles = True
    video.subtitles_type = (
        extraction.source_type.value if extraction.source_type else None
    )

    # Replace SubtitleRaw — delete existing, add fresh
    await db.execute(
        text("DELETE FROM subtitles_raw WHERE video_id = :vid"),
        {"vid": video.id},
    )
    db.add(SubtitleRaw(
        id=generate_id(),
        video_id=video.id,
        language=extraction.language,
        original_subtitles=subtitles_to_json(extraction.subtitles),
        source_type=(extraction.source_type.value if extraction.source_type else None),
    ))

    # Overwrite formatted_text and clear all derived cleanup/summary fields
    fmt_id = await _get_fmt_id(db, video_id)
    if fmt_id:
        from datetime import datetime as _dt
        ts_finished = _dt.utcnow().strftime("%Y-%m-%d %H:%M:%S.%f") if transcription_started_at else None
        ts_started = transcription_started_at.strftime("%Y-%m-%d %H:%M:%S.%f") if transcription_started_at else None
        params: dict = {
            "lang": extraction.language,
            "ft": formatted["formatted_text"],
            "tl": formatted["char_count"],
            "id": fmt_id,
            "ts_started": ts_started,
            "ts_finished": ts_finished,
            "sub_src": subtitle_source,
            "tr_model": transcription_model,
            "tr_device": transcription_device,
        }
        await db.execute(
            text("""
                UPDATE subtitles_formatted
                SET language = :lang,
                    formatted_text = :ft,
                    text_length = :tl,
                    cleaned_text = NULL,
                    cleanup_status = NULL,
                    cleanup_started_at = NULL,
                    cleanup_finished_at = NULL,
                    cleanup_model = NULL,
                    cleanup_error = NULL,
                    summary_error = NULL,
                    mindmap_error = NULL,
                    summary_text = NULL,
                    summary_status = NULL,
                    summary_started_at = NULL,
                    summary_finished_at = NULL,
                    summary_model = NULL,
                    summary_mode = NULL,
                    summary_chunks_count = NULL,
                    mindmap_text = NULL,
                    mindmap_status = NULL,
                    transcription_started_at = CASE WHEN :ts_started IS NOT NULL THEN :ts_started ELSE transcription_started_at END,
                    transcription_finished_at = CASE WHEN :ts_finished IS NOT NULL THEN :ts_finished ELSE transcription_finished_at END,
                    subtitle_source = CASE WHEN :sub_src IS NOT NULL THEN :sub_src ELSE subtitle_source END,
                    transcription_model = CASE WHEN :tr_model IS NOT NULL THEN :tr_model ELSE transcription_model END,
                    transcription_device = CASE WHEN :tr_device IS NOT NULL THEN :tr_device ELSE transcription_device END
                WHERE id = :id
            """),
            params,
        )
    else:
        # No existing row — create one (rare edge case)
        db.add(SubtitleFormatted(
            id=generate_id(),
            video_id=video.id,
            language=extraction.language,
            formatted_text=formatted["formatted_text"],
            text_length=formatted["char_count"],
            processing_status="success",
        ))

    await stage_runs.forget_results(db, video_id)  # the derived results above are gone: so are their runs
    await db.commit()


async def start_mindmap_generation(db: AsyncSession, video_id: str, queue_item_id: int | None = None,
                                   model: str | None = None) -> None:
    """Mark mindmap as processing. `model` (the summarization model, which the mind map uses) is recorded on the run."""
    fmt_id = await _get_fmt_id(db, video_id)
    if not fmt_id:
        return
    await db.execute(
        text("UPDATE subtitles_formatted SET mindmap_status = 'processing', mindmap_error = NULL WHERE id = :id"),
        {"id": fmt_id},
    )
    await stage_runs.begin(db, video_id, "mindmap", model, queue_item_id)
    await db.commit()


async def finish_mindmap(db: AsyncSession, video_id: str, mindmap_text: str | None, error: str | None = None,
                         model: str | None = None) -> None:
    """Save mindmap result. A failed run keeps the map that was saved before (NS-11 decision 4: the saved map is what
    the user gets until a regeneration succeeds); only a successful one replaces it."""
    fmt_id = await _get_fmt_id(db, video_id)
    if not fmt_id:
        return
    status = "done" if mindmap_text else "failed"
    await db.execute(
        text("""
            UPDATE subtitles_formatted
            SET mindmap_status = :status, mindmap_text = COALESCE(:mindmap, mindmap_text), mindmap_error = :error
            WHERE id = :id
        """),
        {"status": status, "mindmap": mindmap_text, "error": None if status == "done" else error, "id": fmt_id},
    )
    if status == "done":
        await stage_runs.finish(db, video_id, "mindmap", model=model)
    else:
        await stage_runs.fail(db, video_id, "mindmap", error, model=model)
    await db.commit()


async def reset_mindmap_status(db: AsyncSession, video_id: str) -> None:
    """Reset mindmap status to null on cancel. Preserves mindmap_text."""
    fmt_id = await _get_fmt_id(db, video_id)
    if not fmt_id:
        return
    await db.execute(
        text("UPDATE subtitles_formatted SET mindmap_status = NULL WHERE id = :id"),
        {"id": fmt_id},
    )
    await stage_runs.cancel(db, video_id, "mindmap")
    await db.commit()


async def fail_cleanup_stage(db: AsyncSession, video_id: str, error: str | None = None) -> None:
    fmt_id = await _get_fmt_id(db, video_id)
    if fmt_id:
        await db.execute(
            text("UPDATE subtitles_formatted SET cleanup_status = 'failed', cleanup_error = :error WHERE id = :id"),
            {"id": fmt_id, "error": error},
        )
        await stage_runs.fail(db, video_id, "cleanup", error)
        await db.commit()


async def fail_summary_stage(db: AsyncSession, video_id: str, error: str | None = None) -> None:
    fmt_id = await _get_fmt_id(db, video_id)
    if fmt_id:
        await db.execute(
            text("UPDATE subtitles_formatted SET summary_status = 'failed', summary_error = :error WHERE id = :id"),
            {"id": fmt_id, "error": error},
        )
        await stage_runs.fail(db, video_id, "summary", error)
        await db.commit()


async def fail_mindmap_stage(db: AsyncSession, video_id: str, error: str | None = None) -> None:
    fmt_id = await _get_fmt_id(db, video_id)
    if fmt_id:
        await db.execute(
            text("UPDATE subtitles_formatted SET mindmap_status = 'failed', mindmap_error = :error WHERE id = :id"),
            {"id": fmt_id, "error": error},
        )
        await stage_runs.fail(db, video_id, "mindmap", error)
        await db.commit()


async def delete_video(db: AsyncSession, video_id: str) -> bool:
    """Delete every row of the video: the real one AND the placeholder a later failed extract left next to it
    ("__pending__<id>", with its failed tasks), so a video whose re-extract failed can still be deleted."""
    videos = (await db.execute(select(Video).where(Video.video_id == video_id))).scalars().all()
    if not videos:
        return False
    for video in videos:
        await db.execute(delete(SubtitleRaw).where(SubtitleRaw.video_id == video.id))
        await db.execute(delete(SubtitleFormatted).where(SubtitleFormatted.video_id == video.id))
        await db.execute(delete(ProcessingTask).where(ProcessingTask.video_id == video.id))
    await stage_runs.forget_video(db, video_id)
    for video in videos:
        await db.delete(video)
    await db.commit()
    from services.downloader import remove_leftovers     # the video's downloaded file (and any fragments) goes with it: no orphans
    remove_leftovers(video_id)
    return True


# ---------------------------------------------------------------------------
# Pipeline settings CRUD
# ---------------------------------------------------------------------------

def _stage_to_dict(row: PipelineSettings | None, stage: str) -> dict:
    """Merge DB row with defaults. Missing fields fall back to STAGE_DEFAULTS."""
    defaults = STAGE_DEFAULTS.get(stage, {})
    if row is None:
        return {
            "stage": stage,
            "system_prompt": defaults.get("system_prompt"),
            "user_prompt_template": defaults.get("user_prompt_template"),
            "model": defaults.get("model"),
            "is_default": True,
        }
    return {
        "stage": stage,
        "system_prompt": row.system_prompt if row.system_prompt is not None else defaults.get("system_prompt"),
        "user_prompt_template": row.user_prompt_template if row.user_prompt_template is not None else defaults.get("user_prompt_template"),
        "model": row.model if row.model is not None else defaults.get("model"),
        "is_default": False,
    }


async def _get_stage_row(db: AsyncSession, stage: str) -> PipelineSettings | None:
    stmt = select(PipelineSettings).where(PipelineSettings.stage == stage)
    return (await db.execute(stmt)).scalar_one_or_none()


async def get_all_settings(db: AsyncSession) -> dict:
    """Return settings for all stages, merged with defaults."""
    cleanup_row = await _get_stage_row(db, "cleanup")
    summ_row = await _get_stage_row(db, "summarization")
    extract_row = await _get_stage_row(db, "summarization_extract")
    combine_row = await _get_stage_row(db, "summarization_combine")
    chat_row = await _get_stage_row(db, "chat")
    return {
        "cleanup": _stage_to_dict(cleanup_row, "cleanup"),
        "summarization": _stage_to_dict(summ_row, "summarization"),
        "summarization_extract": _stage_to_dict(extract_row, "summarization_extract"),
        "summarization_combine": _stage_to_dict(combine_row, "summarization_combine"),
        "chat": _stage_to_dict(chat_row, "chat"),
    }


async def get_stage_settings(db: AsyncSession, stage: str) -> dict:
    """Return settings for a single stage, merged with defaults."""
    row = await _get_stage_row(db, stage)
    return _stage_to_dict(row, stage)


async def save_stage_settings(
    db: AsyncSession,
    stage: str,
    system_prompt: str | None,
    user_prompt_template: str | None,
    model: str | None,
) -> dict:
    """Upsert settings for a stage. Returns the saved state."""
    row = await _get_stage_row(db, stage)
    if row is None:
        row = PipelineSettings(id=generate_id(), stage=stage)
        db.add(row)
    row.system_prompt = system_prompt
    row.user_prompt_template = user_prompt_template
    row.model = model
    await db.commit()
    await db.refresh(row)
    return _stage_to_dict(row, stage)


async def reset_stage_settings(db: AsyncSession, stage: str) -> dict:
    """Delete the DB row for a stage, reverting to hardcoded defaults."""
    row = await _get_stage_row(db, stage)
    if row is not None:
        await db.delete(row)
        await db.commit()
    return _stage_to_dict(None, stage)


# ---------------------------------------------------------------------------
# App settings CRUD (key-value: ollama_url, ytdlp_path, cookies_path)
# ---------------------------------------------------------------------------

APP_SETTING_KEYS = (
    "ollama_url", "ytdlp_path", "cookies_path",
    "force_map_reduce", "parallel_workers", "queue_default_pipeline",
    "stt_engine", "stt_model", "stt_device", "stt_cache_path",
    "upload_auto_delete", "upload_auto_delete_mode", "upload_auto_delete_days",
    "chat_num_ctx", "llm_max_num_ctx",
    "download_default_format", "download_default_quality",
)


async def get_all_app_settings(db: AsyncSession) -> dict:
    stmt = select(AppSetting).where(AppSetting.key.in_(APP_SETTING_KEYS))
    rows = (await db.execute(stmt)).scalars().all()
    result = {k: None for k in APP_SETTING_KEYS}
    for row in rows:
        result[row.key] = row.value
    return result


async def save_app_settings(db: AsyncSession, updates: dict) -> dict:
    for key, value in updates.items():
        if key not in APP_SETTING_KEYS:
            continue
        stmt = select(AppSetting).where(AppSetting.key == key)
        row = (await db.execute(stmt)).scalar_one_or_none()
        if row is None:
            row = AppSetting(key=key, value=value)
            db.add(row)
        else:
            row.value = value
    await db.commit()
    return await get_all_app_settings(db)


async def get_app_setting(db: AsyncSession, key: str) -> str | None:
    stmt = select(AppSetting).where(AppSetting.key == key)
    row = (await db.execute(stmt)).scalar_one_or_none()
    return row.value if row else None


async def save_chat_history(db: AsyncSession, video_id: str, messages: list) -> None:
    """Persist full chat history for a video (overwrites previous)."""
    fmt_id = await _get_fmt_id(db, video_id)
    if not fmt_id:
        return
    await db.execute(text(
        "UPDATE subtitles_formatted SET chat_history = :history WHERE id = :id"
    ), {"history": json.dumps(messages, ensure_ascii=False), "id": fmt_id})
    await db.commit()


async def clear_chat_history(db: AsyncSession, video_id: str) -> None:
    """Delete all chat messages for a video."""
    fmt_id = await _get_fmt_id(db, video_id)
    if not fmt_id:
        return
    await db.execute(text(
        "UPDATE subtitles_formatted SET chat_history = NULL WHERE id = :id"
    ), {"id": fmt_id})
    await db.commit()
