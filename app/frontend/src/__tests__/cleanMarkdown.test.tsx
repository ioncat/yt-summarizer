import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRef } from 'react'
import { cleanMarkdown as clean } from '../utils/cleanMarkdown'
import { TabContent } from '../components/result/TabContent'
import type { ResultResponse } from '../api'

// Synthetic copies of the first lines of the stored summaries (no real user text). The same cases run on the backend
// (tests/test_markdown_clean.py): the two cleaners must agree.
const STORED_MANY =
  '*   **\n\n## Intro title**\n\n*   First point about the topic.\n    *   A sub point.\n' +
  '*   **\n\n## Second chapter title**\n\n*   Another point.\n*   **\n\n## Third chapter**\n\n*   Last point.'
const STORED_ONE = '*   **\n\n## Single chapter title**\n\n*   A point.\n    *   A sub point.\n*   Another point.'
const RAW_MODEL = '*   **## Intro title**\n\n*   First point.\n\n*   **## Second chapter title**\n\n*   Another point.'

describe('cleanMarkdown (display only)', () => {
  it('repairs a stored summary with many chapters', () => {
    expect(clean(STORED_MANY)).toBe(
      '## Intro title\n\n*   First point about the topic.\n    *   A sub point.\n\n## Second chapter title\n\n' +
      '*   Another point.\n\n## Third chapter\n\n*   Last point.')
  })

  it('repairs a stored summary with one chapter', () => {
    expect(clean(STORED_ONE)).toBe('## Single chapter title\n\n*   A point.\n    *   A sub point.\n*   Another point.')
  })

  it('repairs the line as the model wrote it', () => {
    expect(clean(RAW_MODEL)).toBe('## Intro title\n\n*   First point.\n\n## Second chapter title\n\n*   Another point.')
  })

  it.each([
    ['**## Title**', '## Title'], ['*   **## Title**', '## Title'], ['- **## Title**', '## Title'], ['## **Title**', '## Title'],
    ['## Title**', '## Title'], ['**## Title', '## Title'], ['__## Title__', '## Title'], ['### **Title**', '### Title'],
    ['## A **bold** word', '## A **bold** word'],
  ])('heading shape %s', (line, expected) => {
    expect(clean(`Before.\n\n${line}\n\nAfter.`)).toBe(`Before.\n\n${expected}\n\nAfter.`)
  })

  it.each(['**', '__', '-   **', '-', '*'])('a line holding only "%s" is dropped', (marker) => {
    expect(clean(`First.\n${marker}\nSecond.`)).toBe('First.\nSecond.')
  })

  it('"*   **" before plain text is a valid rule and stays', () => {
    expect(clean('First.\n*   **\nSecond.')).toBe('First.\n*   **\nSecond.')
  })

  it('the first lines lose leading markers and blank lines; blank runs collapse', () => {
    expect(clean('\n\n**\n\n## Title\n\nBody.')).toBe('## Title\n\nBody.')
    expect(clean('a\n\n\n\nb\n\nc')).toBe('a\n\nb\n\nc')
  })

  const VALID = [
    '## Title\n\nBody with **bold** and *italic*.\n\n*   item **one**\n*   item two\n    *   nested\n\n1. first\n2. second',
    '* **Term:** the meaning.\n* **Other term:** its meaning.',
    'Intro.\n\n---\n\n***\n\n* * *\n\n___\n\nEnd.',
    '**Bold line on its own**\n\nText.',
    '> quote\n\n- [ ] task\n- [x] done\n\n#hashtag is not a heading',
    '* First point.\n* Second point.\n* Third point.',
    '| Name | Qty |\n| --- | ---: |\n| **Apples** | 3 |\n| ## x** | 4 |',
    '```\n*   **\n## Title**\n**\n```',
    'Text.\n\n~~~\n**## not a heading**\n~~~\n\nMore.',
    '',
  ]

  it.each(VALID)('valid Markdown, tables and code are left as they are: %#', (text) => {
    expect(clean(text)).toBe(text)
  })

  it.each([...VALID, STORED_MANY, STORED_ONE, RAW_MODEL, 'a\n\n\n\n\nb\n\n'])('cleaning twice changes nothing: %#', (text) => {
    expect(clean(clean(text))).toBe(clean(text))
  })
})

describe('an old stored summary looks right on the page', () => {
  it('shows clean headings and no stray bold markers, and does not change the stored text', () => {
    const result = { video_id: 'abc', summary_text: STORED_MANY, summary_status: 'done', cleaned_text: null, formatted_text: 'x' } as unknown as ResultResponse
    const { container } = render(
      <TabContent result={result} activeTab="summary" markdownEnabled setMarkdownEnabled={() => {}} chatBarVisible={false}
        mindmapError="" handleMindmap={() => {}} chatHistory={[]} isChatting={false} deleteChatMessage={() => {}}
        chatEndRef={createRef<HTMLDivElement>()} displayText={null} />)
    expect(Array.from(container.querySelectorAll('h2')).map(h => h.textContent)).toEqual(['Intro title', 'Second chapter title', 'Third chapter'])
    expect(container.textContent).not.toContain('**')
    expect(container.querySelectorAll('hr')).toHaveLength(0)            // the "*   **" lines no longer render as rules
    expect(result.summary_text).toBe(STORED_MANY)                         // display only
  })
})

// ---- review fixes, the same cases as tests/test_markdown_clean.py -----------------------------------------------------------------------

const BIG = 200_000
const SLOW: Record<string, string> = {
  'spaces': ' '.repeat(BIG), 'bullet then spaces': '* ' + ' '.repeat(BIG) + 'x', 'heading then spaces': '## a' + ' '.repeat(BIG) + 'b',
  'spaces between words': 'x' + ' '.repeat(BIG) + 'y', 'chain of bold markers': '** '.repeat(60_000) + '## y', 'stars': '*'.repeat(BIG),
  'hashes': '#'.repeat(BIG), 'empty bullets': '* '.repeat(100_000), 'tabs': '\t'.repeat(BIG),
  'lone markers then heading': '*   **\n'.repeat(50_000) + '## T**', 'digits': '1'.repeat(BIG) + '. x', 'empty headings': '## '.repeat(60_000),
  'table row': '|' + ' '.repeat(BIG) + 'x', 'dash then bold': '- ' + ' '.repeat(BIG) + '**',
}

describe('cleanMarkdown on long runs of junk', () => {
  it.each(Object.keys(SLOW))('%s is cleaned in well under a second', (name) => {
    const start = performance.now()
    clean(SLOW[name])
    expect(performance.now() - start).toBeLessThan(1000)
  })
})

describe('cleanMarkdown review fixes', () => {
  it('a real rule is kept even in front of a heading', () => {
    expect(clean('text\n\n***\n\n## H')).toBe('text\n\n***\n\n## H')
    expect(clean('text\n\n* * *\n\n## H')).toBe('text\n\n* * *\n\n## H')
  })

  it('stacked junk in front of a heading is cleaned in one go', () => {
    expect(clean('*   **\n**\n*   **\n\n## T**')).toBe('## T')
    expect(clean('***\n**\n\n## H')).toBe('***\n\n## H')
    expect(clean('** ** ** ## y')).toBe('## y')
  })

  it.each([
    ['1. **## T**', '## T'], ['12) **## T**', '## T'], ['1. ## T', '## T'], ['2024 ## x', '2024 ## x'],
    ['   ## indented a little', '## indented a little'],
    ['    ## indented like code', '    ## indented like code'], ['\t## tab indented', '\t## tab indented'],
    ['    *   **## nested artifact**', '    *   **## nested artifact**'],
  ])('ordered markers and indentation: %s', (line, expected) => {
    expect(clean(`Before.\n\n${line}\n\nAfter.`)).toBe(`Before.\n\n${expected}\n\nAfter.`)
  })
})

describe('cleanMarkdown agrees with the Python cleaner on the shared seeded cases', () => {
  const recorded: Array<[string, string]> = JSON.parse(
    readFileSync(resolve(process.cwd(), '../backend/tests/data/markdown_clean_cases.json'), 'utf8'))

  it('has the cases', () => {
    expect(recorded.length).toBe(2000)
  })

  it('gives the recorded output for every case', () => {
    const wrong = recorded.filter(([input, expected]) => clean(input) !== expected).map(([input]) => input)
    expect(wrong.slice(0, 3)).toEqual([])
  })

  it('is idempotent on every case', () => {
    const wrong = recorded.filter(([input]) => clean(clean(input)) !== clean(input)).map(([input]) => input)
    expect(wrong.slice(0, 3)).toEqual([])
  })
})
