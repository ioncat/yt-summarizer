/** Repairs the artifacts a model leaves around headings and bullets (NS-17 item 15), for DISPLAY only: the stored text is never changed.
 *  A model told to "return only bullet points" wraps a '## ' heading in a bullet and bold ("*   **## Title**"); older summaries
 *  were stored with the line cut at the '##': "*   **", a blank line, then "## Title**".
 *
 *  Same rules as clean_markdown_artifacts() in app/backend/services/text_utils.py (new summaries are cleaned there before they are
 *  stored); keep the two in step. Line based and idempotent; fenced code, table rows, horizontal rules and valid lists are left as
 *  they are.
 *    - "**## Title**", "*   **## Title**", "## **Title**", "## Title**"  ->  "## Title"
 *    - a line holding only a bold marker or an empty bullet ("**", "*   **", "-")  ->  dropped
 *    - a bold marker glued in front of a mid-line "## " is removed
 *    - runs of blank lines collapse to one; none at the start or the end */

const FENCE = /^\s*(```|~~~)/
const HR = /^\s*([*\-_])(\s*\1){2,}\s*$/                      // ---  ***  ___  * * *   (a horizontal rule)
const LONE_MARKER = /^\s*(?:[*+-]\s*)?(?:\*\*|__)?\s*$/       // "**"  "*   **"  "-"  "__"
const HEADING_LINE = /^\s*(?:[*+-]\s+)?(?:\*\*|__)?\s*(#{1,6})[ \t]+(.*?)\s*$/
const MARK_BEFORE_HASHES = /(?:\*\*|__)[ \t]*(?=#{1,6}[ \t])/g
const BOLD = /\*\*|__/g

/** "Title**" -> "Title", "**Title**" -> "Title"; "A **b** c" stays. */
function tidyHeadingText(raw: string): string {
  const title = raw.trim()
  const marks = [...title.matchAll(BOLD)]
  if (title.length >= 4 && marks.length === 2 && ['**', '__'].includes(title.slice(0, 2)) && title.slice(-2) === title.slice(0, 2)) {
    return title.slice(2, -2).trim()                            // the whole heading is bold
  }
  if (marks.length % 2 === 1) {                                 // one marker left over from the wrapper: drop the last
    const last = marks[marks.length - 1]
    const at = last.index ?? 0
    return (title.slice(0, at) + title.slice(at + last[0].length)).replace(/ {2,}/g, ' ').trim()
  }
  return title
}

/** Is the next non-blank line after lines[i] a heading? ("*   **" alone is also a valid rule: an artifact only before a heading.) */
function headingFollows(lines: string[], i: number): boolean {
  for (let j = i + 1; j < lines.length; j++) {
    if (lines[j].trim()) return HEADING_LINE.test(lines[j])
  }
  return false
}

export function cleanMarkdown(text: string): string {
  if (!text) return text
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let inCode = false
  lines.forEach((line, i) => {
    if (FENCE.test(line)) { inCode = !inCode; out.push(line); return }
    if (inCode || line.trimStart().startsWith('|')) { out.push(line); return }
    if (line.trim() && LONE_MARKER.test(line) && (!HR.test(line) || headingFollows(lines, i))) return
    const m = HEADING_LINE.exec(line)
    if (m) {
      const title = tidyHeadingText(m[2])
      out.push(title ? `${m[1]} ${title}` : '')
      return
    }
    out.push(line.includes('#') ? line.replace(MARK_BEFORE_HASHES, '') : line)
  })

  const cleaned: string[] = []
  for (const line of out) {                                     // one blank line at most, none at the ends
    if (!line.trim() && (cleaned.length === 0 || !cleaned[cleaned.length - 1].trim())) continue
    cleaned.push(line.trim() ? line : '')
  }
  while (cleaned.length && !cleaned[cleaned.length - 1].trim()) cleaned.pop()
  return cleaned.join('\n')
}
