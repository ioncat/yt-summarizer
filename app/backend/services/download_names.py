"""The name a downloaded file reaches the user under (NS-23): "<safe title> [<video id>].<ext>".

The file ON DISK keeps its plain name <id>.<ext> (downloader.is_final_name, the delete guards and the stage meta depend on it); only the
name the browser is told changes, through the Content-Disposition header, and the name shown on the pages.
"""
from __future__ import annotations

import re
import unicodedata
from urllib.parse import quote

MAX_TITLE_CHARS = 120
_FORBIDDEN = re.compile(r'[<>:"/\\|?*]')            # not allowed in a Windows file name
_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{n}" for n in range(1, 10)), *(f"LPT{n}" for n in range(1, 10))}


def safe_title(title: str | None, limit: int = MAX_TITLE_CHARS) -> str:
    """The title made safe for a file name on every system: control characters (CR / LF included) and the characters Windows
    forbids (<>:"/, backslash, |?*) become spaces, runs of whitespace become one space, leading spaces and trailing dots / spaces go,
    a reserved Windows device name (CON, NUL, COM1 ...) gets a "_" in front, and it is cut to `limit` characters (whole characters:
    Python counts code points). "" when nothing is left."""
    text = "".join(" " if unicodedata.category(c) in ("Cc", "Cf", "Zl", "Zp") else c for c in str(title or ""))
    text = _FORBIDDEN.sub(" ", text)
    text = " ".join(text.split())
    text = text[:limit].strip().rstrip(". ").strip()
    if text.split(".")[0].strip().upper() in _RESERVED:
        text = "_" + text
    return text


def friendly_name(title: str | None, video_id: str, ext: str) -> str:
    """"<safe title> [<id>].<ext>"; the id keeps two videos with the same title apart. "<id>.<ext>" when the title is empty."""
    ext = ext.lstrip(".")
    safe = safe_title(title)
    return f"{safe} [{video_id}].{ext}" if safe else f"{video_id}.{ext}"


def _ascii(title: str | None) -> str:
    """The title in plain ASCII when it is Latin text (accents dropped: "Café" -> "Cafe"), else "" (a Cyrillic title would keep only
    its few Latin words, which would name the file wrongly)."""
    plain = "".join(c for c in unicodedata.normalize("NFKD", str(title or "")) if not unicodedata.combining(c))
    return plain if plain.isascii() else ""


def content_disposition(title: str | None, video_id: str, ext: str) -> str:
    """The Content-Disposition value: an ASCII `filename` for old clients (the title without accents, or just the id when the title is
    not Latin text, as a Cyrillic one) and the full UTF-8 name in `filename*` (RFC 5987). Nothing from the title can end the header or the
    quoted string: control characters and quotes are gone (safe_title), and filename* is percent-encoded."""
    full = friendly_name(title, video_id, ext)
    fallback = friendly_name(_ascii(title), video_id, ext)
    return f"attachment; filename=\"{fallback}\"; filename*=UTF-8''{quote(full, safe='')}"


async def title_of(db, video_id: str) -> str | None:
    """The video's title: its History row, else the "title" in the meta of its newest finished download run, else None (the name is
    then the id alone)."""
    import json
    from sqlalchemy import text
    row = (await db.execute(text("SELECT title FROM videos WHERE video_id = :v AND url NOT LIKE '__pending__%' LIMIT 1"),
                            {"v": video_id})).scalar()
    if isinstance(row, str) and row.strip():
        return row
    raw = (await db.execute(
        text("SELECT meta FROM processing_stages WHERE video_id = :v AND stage = 'download' AND status = 'done' ORDER BY id DESC LIMIT 1"),
        {"v": video_id})).scalar()
    try:
        title = (json.loads(raw) if raw else {}).get("title")
    except (TypeError, ValueError, AttributeError):
        return None
    return title if isinstance(title, str) and title.strip() else None
