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
# code, table rows, indented code, horizontal rules and valid lists alone.
#
# Every line is parsed by hand (no regex with neighbouring \s* parts): a model stuck on a run of spaces must not make this
# quadratic. The same rules, line for line, are in app/frontend/src/utils/cleanMarkdown.ts (old stored summaries are tidied on
# display); keep them in step. tests/data/markdown_clean_cases.json holds seeded cases both sides must agree on.

_WS = " \t\r\f\v "                      # what counts as whitespace here (the same set in the TypeScript port)
_DIGITS = "0123456789"
_MAX_PASSES = 6
_HASH_RUN_RE = re.compile(r"(?<!#)#{1,6}(?=[ \t])")      # "## " that starts a heading
_BOLD_RE = re.compile(r"\*\*|__")


def _strip(s: str) -> str:
    return s.strip(_WS)


def _skip_ws(s: str, i: int) -> int:
    n = len(s)
    while i < n and s[i] in _WS:
        i += 1
    return i


def _is_bold(s: str, i: int) -> bool:
    return s.startswith("**", i) or s.startswith("__", i)


def _indented(line: str) -> bool:
    """4 or more leading spaces (or a tab): in Markdown that is a code block, not a heading."""
    lead = len(line) - len(line.lstrip(_WS))
    return lead >= 4 or "\t" in line[:lead]


def _parse_heading(s: str) -> tuple[int, str] | None:
    """(level, title) for a stripped line that is a heading, possibly behind a list marker and bold openers
    ("## T", "*   **## T**", "1. **## T**", "## **T**"), else None. The title still has its stray markers."""
    n = len(s)
    i = 0
    while i < n:                                                            # list markers and bold openers, any mix
        c = s[i]
        if c in "*+-" and i + 1 < n and s[i + 1] in _WS:
            i = _skip_ws(s, i + 1)
        elif c in _DIGITS:
            j = i
            while j < n and s[j] in _DIGITS:
                j += 1
            if 1 <= j - i <= 9 and j + 1 < n and s[j] in ".)" and s[j + 1] in _WS:
                i = _skip_ws(s, j + 1)
            else:
                break
        elif _is_bold(s, i):
            i = _skip_ws(s, i + 2)
        else:
            break
    j = i
    while j < n and s[j] == "#":
        j += 1
    level = j - i
    if not 1 <= level <= 6 or (j < n and s[j] not in " \t"):
        return None
    return level, s[j:].strip(_WS)


def _lone_marker(s: str) -> str | None:
    """For a stripped line that holds nothing but a bold marker or an empty bullet: "drop", or "rule" when it is also a valid
    horizontal rule ("*   **"). None for any other line ("***", "---", "* * *" are rules and are not touched)."""
    if s in ("**", "__"):
        return "drop"
    if s[0] in "*+-":
        rest = s[1:]
        if not rest:
            return "drop"                                                   # an empty bullet
        if rest[0] in _WS:
            marker = rest.lstrip(_WS)
            if marker in ("**", "__"):
                return "rule" if marker[0] == s[0] else "drop"
    return None


def _tidy_heading_text(title: str) -> str:
    """A heading's own text without a stray bold marker: "Title**" -> "Title", "**Title**" -> "Title"; "A **b** c" stays."""
    title = _strip(title)
    marks = list(_BOLD_RE.finditer(title))
    if len(title) >= 4 and len(marks) == 2 and title[:2] in ("**", "__") and title[-2:] == title[:2]:
        return _strip(title[2:-2])                                          # the whole heading is bold: "## **Title**"
    if len(marks) % 2 == 1:                                                 # one marker left over from the wrapper: drop the last
        last = marks[-1]
        return _strip(re.sub(r" {2,}", " ", title[:last.start()] + title[last.end():]))
    return title


def _unwrap_inline_headings(line: str) -> str:
    """A bold marker glued in front of a mid-line "## " ("text **## Title**") is removed; the splitter then separates the heading."""
    if "#" not in line:
        return line
    cuts: list[tuple[int, int]] = []
    for m in _HASH_RUN_RE.finditer(line):
        p = first = m.start()
        while True:
            k = first
            while k > 0 and line[k - 1] in " \t":
                k -= 1
            if k >= 2 and line[k - 2:k] in ("**", "__"):
                first = k - 2
            else:
                break
        if first < p:
            cuts.append((first, p))
    if not cuts:
        return line
    out, at = [], 0
    for a, b in cuts:
        out.append(line[at:a])
        at = b
    out.append(line[at:])
    return "".join(out)


def _clean_once(text: str) -> str:
    lines = text.replace("\r\n", "\n").split("\n")
    kinds: list[str] = []                       # code | blank | drop | rule | heading | indented | text
    headings: list[tuple[int, str] | None] = []
    in_code = False
    for line in lines:
        s = _strip(line)
        head = None
        if s.startswith("```") or s.startswith("~~~"):
            in_code = not in_code
            kind = "code"
        elif in_code or s.startswith("|"):
            kind = "code"
        elif not s:
            kind = "blank"
        elif (lone := _lone_marker(s)) is not None:
            kind = lone
        elif _indented(line):
            kind = "indented"
        elif (head := _parse_heading(s)) is not None:
            kind = "heading"
        else:
            kind = "text"
        kinds.append(kind)
        headings.append(head)

    keep = [True] * len(lines)                  # bottom up: "*   **" goes only when a heading follows the lines that stay
    next_is_heading = False
    for i in range(len(lines) - 1, -1, -1):
        kind = kinds[i]
        if kind == "blank":
            continue
        if kind == "drop" or (kind == "rule" and next_is_heading):
            keep[i] = False
            continue
        next_is_heading = kind == "heading"

    out: list[str] = []
    for i, line in enumerate(lines):
        if not keep[i]:
            continue
        kind = kinds[i]
        if kind == "heading":
            level, title = headings[i]
            title = _tidy_heading_text(title)
            out.append(f"{'#' * level} {title}" if title else "")
        elif kind == "blank":
            out.append("")
        elif kind == "text":
            out.append(_unwrap_inline_headings(line))
        else:
            out.append(line)

    cleaned: list[str] = []
    for line in out:                                                        # one blank line at most, none at the ends
        if not _strip(line) and (not cleaned or not cleaned[-1]):
            continue
        cleaned.append(line if _strip(line) else "")
    while cleaned and not cleaned[-1]:
        cleaned.pop()
    return "\n".join(cleaned)


def clean_markdown_artifacts(text: str) -> str:
    """Repair the artifacts models leave around headings and bullets, outside code blocks and tables:
      - "**## Title**", "*   **## Title**", "1. **## Title**", "## **Title**", "## Title**"  ->  "## Title"
        (not when the line is indented 4+ spaces: that is a code block)
      - a line holding only a bold marker or an empty bullet ("**", "-"), and "*   **" in front of a heading  ->  dropped
      - a bold marker glued in front of a mid-line "## " is removed (the splitter then separates the heading)
      - runs of blank lines collapse to one, and the text starts and ends without blank lines
    Valid Markdown (lists, bold text, rules such as "***", tables, code) is returned unchanged. Repeated until nothing changes
    (a few passes at most), so cleaning cleaned text changes nothing."""
    if not text:
        return text
    for _ in range(_MAX_PASSES):
        cleaned = _clean_once(text)
        if cleaned == text:
            break
        text = cleaned
    return text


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

    # Split on '## ' (each part is stripped below, which also removes the whitespace in front of the marker; a leading \s* in the
    # pattern would make a long run of spaces quadratic).
    parts = re.split(r"##\s+", text)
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
