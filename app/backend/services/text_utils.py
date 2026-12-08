"""Shared text helpers across formatter / cleaner / summarizer."""
from __future__ import annotations

import re

# Sentence terminator followed by whitespace + capital letter (RU/EN).
# Used to detect end-of-heading when an LLM glues "## Title body..." together.
_SENT_BREAK_RE = re.compile(r"[.!?…]\s+(?=[A-ZА-ЯЁ])")

# Heading length cap when no clean break is found. Keeps a runaway "heading"
# from swallowing an entire paragraph.
_HEADING_MAX = 120


# --- clean-up of Markdown artifacts in model output (NS-17 item 15) -------------------------------------------------------------------
#
# A model told to "return only bullet points" often turns a '## ' chapter heading into a bullet and bolds it:
#     *   **## Title**
# The splitter below then cut the line at the '##', which left "*   **" alone on a line and "Title**" on the heading.
# clean_markdown_artifacts() runs first and repairs these lines; it is line based, deterministic and idempotent, and it leaves fenced
# code, table rows, horizontal rules and valid lists alone.
# (The same rules are in app/frontend/src/utils/cleanMarkdown.ts, which tidies old stored summaries on display; keep them in step.)

_FENCE_RE = re.compile(r"^\s*(```|~~~)")
_HR_RE = re.compile(r"^\s*([*\-_])(\s*\1){2,}\s*$")                       # ---  ***  ___  (a horizontal rule, not a marker)
_LONE_MARKER_RE = re.compile(r"^\s*(?:[*+\-]\s*)?(?:\*\*|__)?\s*$")      # "**"  "*   **"  "-"  "__"  (nothing else on the line)
_HEADING_LINE_RE = re.compile(r"^\s*(?:[*+\-]\s+)?(?:\*\*|__)?\s*(#{1,6})[ \t]+(.*?)\s*$")
_MARK_BEFORE_HASHES_RE = re.compile(r"(?:\*\*|__)[ \t]*(?=#{1,6}[ \t])")
_BOLD_RE = re.compile(r"\*\*|__")


def _tidy_heading_text(title: str) -> str:
    """A heading's own text without a stray bold marker: "Title**" -> "Title", "**Title**" -> "Title"; "A **b** c" stays."""
    title = title.strip()
    if len(title) >= 4 and title[:2] in ("**", "__") and title[-2:] == title[:2] and len(_BOLD_RE.findall(title)) == 2:
        return title[2:-2].strip()                                         # the whole heading is bold: "## **Title**"
    marks = list(_BOLD_RE.finditer(title))
    if len(marks) % 2 == 1:                                                # one marker left over from the wrapper: drop the last
        last = marks[-1]
        return re.sub(r" {2,}", " ", title[:last.start()] + title[last.end():]).strip()
    return title


def _heading_follows(lines: list[str], i: int) -> bool:
    """Is the next non-blank line after lines[i] a '## ' heading? ("*   **" alone is also a valid horizontal rule: it is an
    artifact only in front of a heading.)"""
    for nxt in lines[i + 1:]:
        if nxt.strip():
            return bool(_HEADING_LINE_RE.match(nxt))
    return False


def clean_markdown_artifacts(text: str) -> str:
    """Repair the artifacts models leave around headings and bullets, outside code blocks and tables:
      - "**## Title**", "*   **## Title**", "## **Title**", "## Title**"  ->  "## Title"
      - a line holding only a bold marker or an empty bullet ("**", "*   **", "-")  ->  dropped
      - a bold marker glued in front of a mid-line "## " is removed (the splitter then separates the heading)
      - runs of blank lines collapse to one, and the text starts and ends without blank lines
    Valid Markdown (lists, bold text, rules, tables, code) is returned unchanged; running it twice changes nothing."""
    if not text:
        return text
    out: list[str] = []
    in_code = False
    lines = text.replace("\r\n", "\n").split("\n")
    for i, line in enumerate(lines):
        if _FENCE_RE.match(line):
            in_code = not in_code
            out.append(line)
            continue
        if in_code or line.lstrip().startswith("|"):
            out.append(line)
            continue
        if line.strip() and _LONE_MARKER_RE.match(line) and (not _HR_RE.match(line) or _heading_follows(lines, i)):
            continue                                                       # "**" / "*   **" on a line of its own
        m = _HEADING_LINE_RE.match(line)
        if m:
            title = _tidy_heading_text(m.group(2))
            out.append(f"{m.group(1)} {title}" if title else "")
            continue
        out.append(_MARK_BEFORE_HASHES_RE.sub("", line) if "#" in line else line)

    cleaned: list[str] = []
    for line in out:                                                       # one blank line at most, none at the ends
        if not line.strip() and (not cleaned or not cleaned[-1].strip()):
            continue
        cleaned.append(line.rstrip() if not line.strip() else line)
    while cleaned and not cleaned[-1].strip():
        cleaned.pop()
    return "\n".join(cleaned)


def normalize_chapter_headings(text: str) -> str:
    """
    Ensure '## Heading' blocks are surrounded by blank lines and that the
    heading itself is separated from its body by a blank line.

    LLM outputs often glue everything together as one line:
        "...end of body. ## Next Title body body body."
    The frontend renderText() splits on '\\n\\n', so without normalization
    the whole document renders as a single <p>.

    This function:
      1. Splits the text on every '## ' marker (regardless of surrounding
         whitespace).
      2. For each section, separates heading from body using the first of:
            - explicit newline,
            - sentence terminator + space + capital letter (within first
              ~250 chars),
            - forced word-boundary cut at _HEADING_MAX.
      3. Re-emits 'pre\\n\\n## Heading\\n\\nbody\\n\\n## Heading2\\n\\nbody'.

    Artifacts around the headings ("**## Title**", "*   **" lines, ...) are repaired first (clean_markdown_artifacts).
    Safe to call on text without any '## ' — returns input unchanged, apart from that clean-up.
    """
    text = clean_markdown_artifacts(text)
    if not text or "##" not in text:
        return text

    # Split on '## ' with any surrounding whitespace consumed.
    parts = re.split(r"\s*##\s+", text)
    blocks: list[str] = []

    pre = parts[0].strip()
    if pre:
        blocks.append(pre)

    for section in parts[1:]:
        section = section.strip()
        if not section:
            continue

        nl = section.find("\n")
        sent_m = _SENT_BREAK_RE.search(section[:250])

        cut: int | None = None
        if nl >= 0:
            cut = nl
        if sent_m:
            sent_cut = sent_m.end() - 1  # keep terminator with heading, drop space
            cut = sent_cut if cut is None else min(cut, sent_cut)

        if cut is None and len(section) > _HEADING_MAX:
            ws = section.rfind(" ", 0, _HEADING_MAX)
            if ws > 0:
                cut = ws

        if cut is None:
            heading = section
            body = ""
        else:
            heading = section[:cut].strip()
            body = section[cut:].strip()

        if not heading:
            # Degenerate '## ' with nothing usable — skip.
            if body:
                blocks.append(body)
            continue

        heading = _tidy_heading_text(heading) or heading
        block = f"## {heading}"
        if body:
            block += f"\n\n{body}"
        blocks.append(block)

    return "\n\n".join(blocks)
