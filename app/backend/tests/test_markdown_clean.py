"""NS-17 item 15: a model that is told to return only bullets wraps a '## ' heading in a bullet and bold ("*   **## Title**"); the
heading splitter then left "*   **" alone on a line and "Title**" as the heading. clean_markdown_artifacts repairs those lines and
touches nothing else. Texts here are synthetic copies of the first lines of the stored summaries (no real user text)."""
import pytest

from services import text_summarizer
from services.text_utils import clean_markdown_artifacts as clean, normalize_chapter_headings as normalize

# as stored on the two videos: the "*   **" line, a blank line, then the heading with its closing "**"
STORED_MANY = (
    "*   **\n\n## Intro title**\n\n*   First point about the topic.\n    *   A sub point.\n"
    "*   **\n\n## Second chapter title**\n\n*   Another point.\n*   **\n\n## Third chapter**\n\n*   Last point."
)
STORED_ONE = "*   **\n\n## Single chapter title**\n\n*   A point.\n    *   A sub point.\n*   Another point."
# what the model most likely wrote before the splitter cut it
RAW_MODEL = "*   **## Intro title**\n\n*   First point.\n\n*   **## Second chapter title**\n\n*   Another point."
# the third video: a plain bullet list, valid Markdown (it only looked odd because the list markers were hidden by the CSS reset)
PLAIN_BULLETS = "* First point.\n* Second point.\n* Third point."


def test_the_stored_summary_with_many_chapters_is_repaired():
    assert clean(STORED_MANY) == (
        "## Intro title\n\n*   First point about the topic.\n    *   A sub point.\n\n## Second chapter title\n\n"
        "*   Another point.\n\n## Third chapter\n\n*   Last point.")


def test_the_stored_summary_with_one_chapter_is_repaired():
    assert clean(STORED_ONE) == "## Single chapter title\n\n*   A point.\n    *   A sub point.\n*   Another point."


def test_the_model_line_itself_gives_clean_headings_through_the_whole_normalizer():
    assert normalize(RAW_MODEL) == "## Intro title\n\n*   First point.\n\n## Second chapter title\n\n*   Another point."


@pytest.mark.parametrize("line, expected", [
    ("**## Title**", "## Title"),
    ("*   **## Title**", "## Title"),
    ("- **## Title**", "## Title"),
    ("## **Title**", "## Title"),
    ("## Title**", "## Title"),
    ("**## Title", "## Title"),
    ("__## Title__", "## Title"),
    ("### **Title**", "### Title"),
    ("## A **bold** word", "## A **bold** word"),                  # a balanced bold inside the title is the model's own
])
def test_each_heading_shape_becomes_a_clean_heading(line, expected):
    assert clean(f"Before.\n\n{line}\n\nAfter.") == f"Before.\n\n{expected}\n\nAfter."


@pytest.mark.parametrize("marker", ["**", "__", "-   **", "-", "*"])
def test_a_line_holding_only_a_marker_is_dropped(marker):
    assert clean(f"First.\n{marker}\nSecond.") == "First.\nSecond."


def test_star_space_star_star_before_plain_text_is_a_valid_rule_and_stays():
    text = "First.\n*   **\nSecond."
    assert clean(text) == text                          # only in front of a heading is it an artifact


def test_the_first_lines_lose_leading_markers_and_blank_lines():
    assert clean("\n\n**\n\n## Title\n\nBody.") == "## Title\n\nBody."


def test_a_bold_marker_glued_in_front_of_a_heading_inside_a_line_goes():
    assert normalize("Some body text. **## Next title** more body.") == "Some body text.\n\n## Next title more body."


VALID = [
    "## Title\n\nBody with **bold** and *italic*.\n\n*   item **one**\n*   item two\n    *   nested\n\n1. first\n2. second",
    "* **Term:** the meaning.\n* **Other term:** its meaning.",
    "Intro.\n\n---\n\n***\n\n* * *\n\n___\n\nEnd.",
    "**Bold line on its own**\n\nText.",
    "> quote\n\n- [ ] task\n- [x] done\n\n#hashtag is not a heading",
    PLAIN_BULLETS,
    "| Name | Qty |\n| --- | ---: |\n| **Apples** | 3 |\n| ## x** | 4 |",
    "```\n*   **\n## Title**\n**\n```",
    "Text.\n\n~~~\n**## not a heading**\n~~~\n\nMore.",
    "",
]


@pytest.mark.parametrize("text", VALID)
def test_valid_markdown_tables_and_code_are_left_as_they_are(text):
    assert clean(text) == text


@pytest.mark.parametrize("text", VALID + [STORED_MANY, STORED_ONE, RAW_MODEL, "a\n\n\n\n\nb\n\n"])
def test_cleaning_and_normalizing_twice_changes_nothing(text):
    assert clean(clean(text)) == clean(text)
    assert normalize(normalize(text)) == normalize(text)


def test_runs_of_blank_lines_collapse_but_a_single_one_stays():
    assert clean("a\n\n\n\nb\n\nc") == "a\n\nb\n\nc"


def test_a_single_pass_summary_comes_out_clean(monkeypatch):
    async def fake(*args, **kwargs):
        return RAW_MODEL
    monkeypatch.setattr(text_summarizer, "_call_ollama", fake)
    import asyncio
    out = asyncio.run(text_summarizer._single_pass(None, "text", None, None, "m", "http://x"))
    assert out.startswith("## Intro title\n\n*   First point.")
    assert "**" not in out


# ---- review fixes: time, "***", stacked junk, ordered lists, indented code, and parity with the TypeScript port ---------------------------

import json
import os
import random
import time
from pathlib import Path

BIG = 200_000


SLOW = {
    "spaces": " " * BIG, "bullet then spaces": "* " + " " * BIG + "x", "heading then spaces": "## a" + " " * BIG + "b",
    "spaces between words": "x" + " " * BIG + "y", "chain of bold markers": "** " * 60_000 + "## y", "stars": "*" * BIG,
    "hashes": "#" * BIG, "empty bullets": "* " * 100_000, "tabs": "\t" * BIG,
    "lone markers then heading": "*   **\n" * 50_000 + "## T**",
    "digits": "1" * BIG + ". x", "empty headings": "## " * 60_000, "table row": "|" + " " * BIG + "x", "dash then bold": "- " + " " * BIG + "**",
}


@pytest.mark.parametrize("name", list(SLOW))
def test_a_long_run_of_junk_is_cleaned_in_well_under_a_second(name):
    text = SLOW[name]
    start = time.perf_counter()
    clean(text)
    normalize(text)
    assert time.perf_counter() - start < 1.0


def test_a_real_rule_is_kept_even_in_front_of_a_heading():
    text = "text\n\n***\n\n## H"
    assert clean(text) == text
    assert clean("text\n\n* * *\n\n## H") == "text\n\n* * *\n\n## H"


def test_stacked_junk_in_front_of_a_heading_is_cleaned_in_one_go():
    stacked = "*   **\n**\n*   **\n\n## T**"
    assert clean(stacked) == "## T"
    assert clean("***\n**\n\n## H") == "***\n\n## H"                      # the rule stays, the lone marker goes
    assert clean("** ** ** ## y") == "## y"


@pytest.mark.parametrize("line, expected", [
    ("1. **## T**", "## T"), ("12) **## T**", "## T"), ("1. ## T", "## T"), ("2024 ## x", "2024 ## x"),
    ("   ## indented a little", "## indented a little"),
    ("    ## indented like code", "    ## indented like code"), ("\t## tab indented", "\t## tab indented"),
    ("    *   **## nested artifact**", "    *   **## nested artifact**"),
])
def test_ordered_markers_and_indentation(line, expected):
    assert clean(f"Before.\n\n{line}\n\nAfter.") == f"Before.\n\n{expected}\n\nAfter."


# Seeded random text; the same cases and their expected outputs are in tests/data/markdown_clean_cases.json, and the TypeScript test
# checks cleanMarkdown() against that file: the two cleaners cannot drift apart. (UPDATE_MD_FIXTURE=1 rewrites the file.)
FIXTURE = Path(__file__).with_name("data") / "markdown_clean_cases.json"
_TOKENS = ["**", "__", "*", "-", "+", "#", "##", "### ", "1.", "1) ", " ", "   ", "    ", "\t", "Title", "word", "\n", "\n\n", "```\n",
           "|", "* * *", "***", "---", "**## ", "## ", "Привет", "- ", "* ", "~~~\n", "> "]


def _cases(count: int = 2000, seed: int = 20261208) -> list[str]:
    rnd = random.Random(seed)
    return ["".join(rnd.choice(_TOKENS) for _ in range(rnd.randint(1, 16))) for _ in range(count)]


if os.environ.get("UPDATE_MD_FIXTURE") == "1":
    def test_update_the_fixture():
        FIXTURE.parent.mkdir(exist_ok=True)
        FIXTURE.write_text(json.dumps([[t, clean(t)] for t in _cases()], ensure_ascii=False, separators=(",", ":")), encoding="utf8")


def test_the_shared_fixture_is_what_the_cleaner_gives():
    recorded = json.loads(FIXTURE.read_text(encoding="utf8"))
    assert [r[0] for r in recorded] == _cases()                         # same generator, same seed
    assert [r[1] for r in recorded] == [clean(r[0]) for r in recorded]


def test_cleaning_twice_changes_nothing_on_the_seeded_random_texts():
    for text in _cases(5000, seed=7):
        once = clean(text)
        assert clean(once) == once, repr(text)
