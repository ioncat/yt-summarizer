"""NS-23: a downloaded file reaches the user as "<title> [<id>].<ext>"; the file on disk keeps its name <id>.<ext>. Titles and files here
are synthetic, the files live in the per-run temp folder (rule 19)."""
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import unquote

import pytest
import pytest_asyncio
from sqlalchemy import text

from models.database import AsyncSessionLocal
from models.models import Video
from routers import result_download
from services import stage_runs
from services.download_names import MAX_TITLE_CHARS, content_disposition, friendly_name, safe_title
from tests import conftest as ct

A, B = "nameTestA01", "nameTestB02"


@pytest_asyncio.fixture(autouse=True)
async def _clean(client):
    yield
    async with AsyncSessionLocal() as db:
        await db.execute(text("DELETE FROM processing_stages WHERE video_id IN (:a, :b)"), {"a": A, "b": B})
        await db.execute(text("DELETE FROM videos WHERE video_id IN (:a, :b)"), {"a": A, "b": B})
        await db.commit()
    for vid in (A, B):
        for f in Path(ct.TEST_DOWNLOADS).glob(f"{vid}.*"):
            f.unlink()


async def saved(video_id: str, title: str | None, ext: str = "mp4", meta_title: str | None = None, url: str | None = None):
    """A video row with this title (None: no row) and a finished download run naming <id>.<ext>, with the file on disk."""
    async with AsyncSessionLocal() as db:
        if title is not None:
            db.add(Video(url=url or f"https://www.youtube.com/watch?v={video_id}", video_id=video_id, title=title))
        meta = {"file": f"{video_id}.{ext}", "size": 5, "format": ext, "quality": "best"}
        if meta_title is not None:
            meta["title"] = meta_title
        await stage_runs.begin(db, video_id, "download")
        await stage_runs.finish(db, video_id, "download", meta=meta)
        await db.commit()
    (Path(ct.TEST_DOWNLOADS) / f"{video_id}.{ext}").write_bytes(b"x" * 5)


def full_name(disposition: str) -> str:
    """The UTF-8 name from filename*=UTF-8''..."""
    return unquote(disposition.split("filename*=UTF-8''", 1)[1])


# ---- the name rule ---------------------------------------------------------------------------------------------------------------------

def test_a_cyrillic_title_is_kept_in_full_and_the_ascii_name_falls_back_to_the_id():
    value = content_disposition("Как работает Python", "abc123", ".mp4")
    assert full_name(value) == "Как работает Python [abc123].mp4"
    assert 'filename="abc123.mp4"' in value
    assert value.isascii()                                   # a header value must be plain ASCII: the title is percent-encoded


def test_a_mixed_title_keeps_its_ascii_letters_in_the_plain_name():
    value = content_disposition("Café über Python", "abc123", "mp3")
    assert 'filename="Cafe uber Python [abc123].mp3"' in value
    assert full_name(value) == "Café über Python [abc123].mp3"


def test_characters_windows_forbids_become_spaces():
    assert friendly_name('a<b>c:d"e/f\\g|h?i*j', "id1", "mp4") == "a b c d e f g h i j [id1].mp4"


def test_control_characters_and_runs_of_spaces_collapse_and_trailing_dots_go():
    assert safe_title("  one\ttwo\x00three\n\nfour ...  ") == "one two three four"


def test_a_very_long_title_is_cut_on_a_whole_character():
    title = "Ж" * 300
    assert safe_title(title) == "Ж" * MAX_TITLE_CHARS
    assert friendly_name(title, "id1", "mp4") == "Ж" * MAX_TITLE_CHARS + " [id1].mp4"
    assert safe_title("a" * 119 + " b") == "a" * 119        # cut at 120 leaves a trailing space, and it goes


@pytest.mark.parametrize("title, expected", [
    ("CON", "_CON"), ("nul", "_nul"), ("COM1", "_COM1"), ("lpt9.part two", "_lpt9.part two"),
    ("CONSOLE", "CONSOLE"), ("Con game", "Con game"),
])
def test_reserved_windows_device_names_get_an_underscore(title, expected):
    assert safe_title(title) == expected


@pytest.mark.parametrize("title", [None, "", "   ", "...", "\r\n", '<>:"/\\|?*'])
def test_an_empty_title_gives_the_id_alone(title):
    assert friendly_name(title, "id1", ".mp4") == "id1.mp4"
    assert content_disposition(title, "id1", "mp4") == "attachment; filename=\"id1.mp4\"; filename*=UTF-8''id1.mp4"


def test_two_videos_with_the_same_title_get_different_names():
    assert friendly_name("Same title", A, "mp4") != friendly_name("Same title", B, "mp4")


def test_a_title_cannot_add_a_header_or_end_the_quoted_name():
    value = content_disposition('Bad" name\r\nX-Injected: 1\r\n\r\n<b>', "id1", "mp4")
    assert "\r" not in value and "\n" not in value
    assert value.count('"') == 2                                       # only the two quotes around the plain name
    assert value.startswith('attachment; filename="Bad name X-Injected 1 b [id1].mp4"; filename*=UTF-8\'\'')


# ---- the serving route -----------------------------------------------------------------------------------------------------------------

async def test_the_saved_file_is_sent_under_the_video_title(client):
    await saved(A, "Как работает Python: часть 1/2")
    r = await client.get(f"/api/downloads/{A}")
    assert r.status_code == 200 and r.content == b"x" * 5
    disposition = r.headers["content-disposition"]
    assert disposition.startswith(f'attachment; filename="{A}.mp4"')
    assert full_name(disposition) == f"Как работает Python часть 1 2 [{A}].mp4"
    assert (Path(ct.TEST_DOWNLOADS) / f"{A}.mp4").is_file()             # the file on disk keeps its own name


async def test_head_and_get_send_the_same_headers(client):
    await saved(A, "Song: title", ext="mp3")
    got, head = await client.get(f"/api/downloads/{A}"), await client.head(f"/api/downloads/{A}")
    assert head.status_code == 200 and head.content == b""
    for name in ("content-disposition", "content-type", "content-length"):
        assert head.headers[name] == got.headers[name], name
    assert got.headers["content-type"] == "audio/mpeg"
    assert full_name(got.headers["content-disposition"]) == f"Song title [{A}].mp3"


async def test_two_videos_with_the_same_title_are_sent_under_different_names(client):
    await saved(A, "Same title")
    await saved(B, "Same title")
    names = {full_name((await client.get(f"/api/downloads/{v}")).headers["content-disposition"]) for v in (A, B)}
    assert names == {f"Same title [{A}].mp4", f"Same title [{B}].mp4"}


async def test_a_title_with_a_line_break_adds_no_header(client):
    await saved(A, 'Bad" one\r\nX-Injected: 1')
    r = await client.get(f"/api/downloads/{A}")
    assert "x-injected" not in r.headers
    assert full_name(r.headers["content-disposition"]) == f"Bad one X-Injected 1 [{A}].mp4"


async def test_without_a_history_row_the_run_title_is_used_and_then_the_id(client):
    await saved(A, None, meta_title="From the run")
    await saved(B, None)
    assert full_name((await client.get(f"/api/downloads/{A}")).headers["content-disposition"]) == f"From the run [{A}].mp4"
    assert (await client.get(f"/api/downloads/{B}")).headers["content-disposition"] == \
        f"attachment; filename=\"{B}.mp4\"; filename*=UTF-8''{B}.mp4"


async def test_a_placeholder_row_title_is_not_used(client):
    await saved(A, "Placeholder title", url=f"__pending__{A}")
    assert (await client.get(f"/api/downloads/{A}")).headers["content-disposition"].endswith(f"''{A}.mp4")


# ---- where the name is shown -----------------------------------------------------------------------------------------------------------

async def test_the_storage_list_shows_the_friendly_name_and_keeps_the_disk_name(client):
    await saved(A, "Лекция 1")
    files = {f["video_id"]: f for f in (await client.get("/api/settings/storage/downloads")).json()["files"]}
    assert files[A]["name"] == f"{A}.mp4" and files[A]["display_name"] == f"Лекция 1 [{A}].mp4"


async def test_the_result_carries_the_name_of_its_saved_file(client):
    await saved(A, "Лекция 2", ext="mp3")
    assert (await client.get(f"/api/result/{A}")).json()["download_name"] == f"Лекция 2 [{A}].mp3"


async def test_a_result_without_a_saved_file_has_no_download_name(client, seeded_video):
    assert (await client.get(f"/api/result/{seeded_video['video_id']}")).json()["download_name"] is None


# ---- the result page's browser download (yt-dlp into a temp folder) --------------------------------------------------------------------

async def test_the_browser_download_uses_the_same_name_rule(client, monkeypatch):
    async with AsyncSessionLocal() as db:
        db.add(Video(url=f"https://www.youtube.com/watch?v={A}", video_id=A, title='Видео "один": финал'))
        await db.commit()

    def fake_run(args, **kwargs):
        out = Path(args[args.index("-o") + 1]).parent / "whatever yt-dlp named it.mp4"
        out.write_bytes(b"video")
        assert args[-2:] == ["--", f"https://www.youtube.com/watch?v={A}"]
        return SimpleNamespace(returncode=0, stderr=b"")

    monkeypatch.setattr(result_download, "subprocess", SimpleNamespace(run=fake_run))
    r = await client.get(f"/api/result/{A}/download?format=mp4")
    assert r.status_code == 200 and r.content == b"video"
    assert r.headers["content-disposition"].startswith(f'attachment; filename="{A}.mp4"')
    assert full_name(r.headers["content-disposition"]) == f"Видео один финал [{A}].mp4"
