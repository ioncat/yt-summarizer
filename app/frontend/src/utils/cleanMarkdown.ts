/** Repairs the artifacts a model leaves around headings and bullets (NS-17 item 15), for DISPLAY only: the stored text is never changed.
 *  A model told to "return only bullet points" wraps a '## ' heading in a bullet and bold ("*   **## Title**"); older summaries
 *  were stored with the line cut at the '##': "*   **", a blank line, then "## Title**".
 *
 *  The same rules, line for line, as clean_markdown_artifacts() in app/backend/services/text_utils.py (new summaries are cleaned
 *  there before they are stored); keep the two in step. app/backend/tests/data/markdown_clean_cases.json holds seeded cases that
 *  both sides must agree on. Every line is parsed by hand (no regex with neighbouring \s* parts), so a long run of spaces cannot make
 *  it quadratic.
 *    - "**## Title**", "*   **## Title**", "1. **## Title**", "## **Title**", "## Title**"  ->  "## Title"
 *      (not when the line is indented 4+ spaces: that is a code block)
 *    - a line holding only a bold marker or an empty bullet ("**", "-"), and "*   **" in front of a heading  ->  dropped
 *    - a bold marker glued in front of a mid-line "## " is removed
 *    - runs of blank lines collapse to one; none at the start or the end; repeated until nothing changes (a few passes at most)
 *  Fenced code, table rows, indented code, rules such as "***", bold text and valid lists are left as they are. */

const WS = ' \t\r\f\v '                       // what counts as whitespace here (the same set as in the Python version)
const DIGITS = '0123456789'
const MAX_PASSES = 6
const HASH_RUN = /(?<!#)#{1,6}(?=[ \t])/g           // "## " that starts a heading
const BOLD = /\*\*|__/g

function strip(s: string): string {
  let a = 0
  let b = s.length
  while (a < b && WS.includes(s[a])) a++
  while (b > a && WS.includes(s[b - 1])) b--
  return s.slice(a, b)
}

function skipWs(s: string, i: number): number {
  while (i < s.length && WS.includes(s[i])) i++
  return i
}

const isBold = (s: string, i: number) => s.startsWith('**', i) || s.startsWith('__', i)

/** 4 or more leading spaces (or a tab): in Markdown that is a code block, not a heading. */
function indented(line: string): boolean {
  const lead = skipWs(line, 0)
  return lead >= 4 || line.slice(0, lead).includes('\t')
}

/** [level, title] for a stripped line that is a heading, possibly behind a list marker and bold openers; the title still has its
 *  stray markers. */
function parseHeading(s: string): [number, string] | null {
  const n = s.length
  let i = 0
  while (i < n) {                                   // list markers and bold openers, any mix
    const c = s[i]
    if ('*+-'.includes(c) && i + 1 < n && WS.includes(s[i + 1])) {
      i = skipWs(s, i + 1)
    } else if (DIGITS.includes(c)) {
      let j = i
      while (j < n && DIGITS.includes(s[j])) j++
      if (j - i >= 1 && j - i <= 9 && j + 1 < n && '.)'.includes(s[j]) && WS.includes(s[j + 1])) i = skipWs(s, j + 1)
      else break
    } else if (isBold(s, i)) {
      i = skipWs(s, i + 2)
    } else {
      break
    }
  }
  let j = i
  while (j < n && s[j] === '#') j++
  const level = j - i
  if (level < 1 || level > 6 || (j < n && s[j] !== ' ' && s[j] !== '\t')) return null
  return [level, strip(s.slice(j))]
}

/** For a stripped line that holds nothing but a bold marker or an empty bullet: 'drop', or 'rule' when it is also a valid horizontal
 *  rule ("*   **"). null for any other line ("***", "---", "* * *" are rules and are not touched). */
function loneMarker(s: string): 'drop' | 'rule' | null {
  if (s === '**' || s === '__') return 'drop'
  if ('*+-'.includes(s[0])) {
    const rest = s.slice(1)
    if (!rest) return 'drop'                        // an empty bullet
    if (WS.includes(rest[0])) {
      const marker = strip(rest)
      if (marker === '**' || marker === '__') return marker[0] === s[0] ? 'rule' : 'drop'
    }
  }
  return null
}

/** "Title**" -> "Title", "**Title**" -> "Title"; "A **b** c" stays. */
function tidyHeadingText(raw: string): string {
  const title = strip(raw)
  const marks = [...title.matchAll(BOLD)]
  if (title.length >= 4 && marks.length === 2 && ['**', '__'].includes(title.slice(0, 2)) && title.slice(-2) === title.slice(0, 2)) {
    return strip(title.slice(2, -2))                // the whole heading is bold
  }
  if (marks.length % 2 === 1) {                     // one marker left over from the wrapper: drop the last
    const last = marks[marks.length - 1]
    const at = last.index ?? 0
    return strip((title.slice(0, at) + title.slice(at + last[0].length)).replace(/ {2,}/g, ' '))
  }
  return title
}

/** A bold marker glued in front of a mid-line "## " ("text **## Title**") is removed. */
function unwrapInlineHeadings(line: string): string {
  if (!line.includes('#')) return line
  const cuts: Array<[number, number]> = []
  for (const m of line.matchAll(HASH_RUN)) {
    const p = m.index ?? 0
    let first = p
    for (;;) {
      let k = first
      while (k > 0 && (line[k - 1] === ' ' || line[k - 1] === '\t')) k--
      const pair = k >= 2 ? line.slice(k - 2, k) : ''
      if (pair === '**' || pair === '__') first = k - 2
      else break
    }
    if (first < p) cuts.push([first, p])
  }
  if (!cuts.length) return line
  const out: string[] = []
  let at = 0
  for (const [a, b] of cuts) { out.push(line.slice(at, a)); at = b }
  out.push(line.slice(at))
  return out.join('')
}

type Kind = 'code' | 'blank' | 'drop' | 'rule' | 'heading' | 'indented' | 'text'

function cleanOnce(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const kinds: Kind[] = []
  const headings: Array<[number, string] | null> = []
  let inCode = false
  for (const line of lines) {
    const s = strip(line)
    let head: [number, string] | null = null
    let kind: Kind
    let lone: 'drop' | 'rule' | null = null
    if (s.startsWith('```') || s.startsWith('~~~')) { inCode = !inCode; kind = 'code' }
    else if (inCode || s.startsWith('|')) kind = 'code'
    else if (!s) kind = 'blank'
    else if ((lone = loneMarker(s)) !== null) kind = lone
    else if (indented(line)) kind = 'indented'
    else if ((head = parseHeading(s)) !== null) kind = 'heading'
    else kind = 'text'
    kinds.push(kind)
    headings.push(head)
  }

  const keep: boolean[] = lines.map(() => true)    // bottom up: "*   **" goes only when a heading follows the lines that stay
  let nextIsHeading = false
  for (let i = lines.length - 1; i >= 0; i--) {
    const kind = kinds[i]
    if (kind === 'blank') continue
    if (kind === 'drop' || (kind === 'rule' && nextIsHeading)) { keep[i] = false; continue }
    nextIsHeading = kind === 'heading'
  }

  const out: string[] = []
  lines.forEach((line, i) => {
    if (!keep[i]) return
    const kind = kinds[i]
    if (kind === 'heading') {
      const [level, rawTitle] = headings[i]!
      const title = tidyHeadingText(rawTitle)
      out.push(title ? `${'#'.repeat(level)} ${title}` : '')
    } else if (kind === 'blank') out.push('')
    else if (kind === 'text') out.push(unwrapInlineHeadings(line))
    else out.push(line)
  })

  const cleaned: string[] = []
  for (const line of out) {                        // one blank line at most, none at the ends
    if (!strip(line) && (cleaned.length === 0 || !cleaned[cleaned.length - 1])) continue
    cleaned.push(strip(line) ? line : '')
  }
  while (cleaned.length && !cleaned[cleaned.length - 1]) cleaned.pop()
  return cleaned.join('\n')
}

export function cleanMarkdown(text: string): string {
  if (!text) return text
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const cleaned = cleanOnce(text)
    if (cleaned === text) break
    text = cleaned
  }
  return text
}
