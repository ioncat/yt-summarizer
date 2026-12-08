import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { createRef } from 'react'
import { TabContent } from '../components/result/TabContent'
import type { Tab, ChatMsg } from '../components/result/helpers'
import type { ResultResponse } from '../api'

// The real react-markdown here (the page tests mock it): what the user sees for Markdown in the summary and in the chat.

function view(over: { tab: Tab; md: boolean; summary?: string; chat?: ChatMsg[] }) {
  const setMd = vi.fn()
  const result = { video_id: 'abc', summary_text: over.summary ?? null, summary_status: 'done', cleaned_text: null, formatted_text: 'x' } as unknown as ResultResponse
  const utils = render(
    <TabContent result={result} activeTab={over.tab} markdownEnabled={over.md} setMarkdownEnabled={setMd} chatBarVisible={false}
      mindmapError="" handleMindmap={() => {}} chatHistory={over.chat ?? []} isChatting={false} deleteChatMessage={() => {}}
      chatEndRef={createRef<HTMLDivElement>()} displayText={null} />)
  return { ...utils, setMd }
}

const assistant = (content: string): ChatMsg => ({ role: 'assistant', content })

describe('Markdown in the chat follows the MD toggle', () => {
  it('ON: an answer is rendered as Markdown', () => {
    const { container } = view({ tab: 'chat', md: true, chat: [assistant('Some **bold** words')] })
    expect(container.querySelector('.chat-msg strong')?.textContent).toBe('bold')
  })

  it('OFF: the same answer is plain text, the asterisks stay', () => {
    const { container } = view({ tab: 'chat', md: false, chat: [assistant('Some **bold** words')] })
    expect(container.querySelector('.chat-msg strong')).toBeNull()
    expect(screen.getByText('Some **bold** words')).toBeTruthy()
  })

  it('your own message is plain text either way', () => {
    const { container } = view({ tab: 'chat', md: true, chat: [{ role: 'user', content: 'a **b**' }] })
    expect(container.querySelector('.chat-msg strong')).toBeNull()
    expect(screen.getByText('a **b**')).toBeTruthy()
  })

  it('the MD pill is on the chat tab (once there is a message) and flips the setting', () => {
    const { setMd } = view({ tab: 'chat', md: false, chat: [assistant('hi')] })
    fireEvent.click(screen.getByRole('button', { name: 'MD' }))
    expect(setMd).toHaveBeenCalledWith(true)
  })

  it('no pill on an empty chat', () => {
    view({ tab: 'chat', md: true, chat: [] })
    expect(screen.queryByRole('button', { name: 'MD' })).toBeNull()
  })
})

const TABLE = '| Name | Qty |\n| --- | ---: |\n| Apples | 3 |\n| Pears | 12 |'

function rows(container: HTMLElement) {
  return Array.from(container.querySelectorAll('tr')).map(tr => Array.from(tr.querySelectorAll('th, td')).map(c => c.textContent))
}

describe('Markdown tables (GFM)', () => {
  it.each(['summary', 'chat'] as const)('ON: a table in the %s renders as a <table> with its rows', (tab) => {
    const text = `Before\n\n${TABLE}\n\nAfter`
    const { container } = tab === 'summary'
      ? view({ tab, md: true, summary: text })
      : view({ tab, md: true, chat: [assistant(text)] })
    expect(container.querySelectorAll('table')).toHaveLength(1)
    expect(container.querySelectorAll('thead th')).toHaveLength(2)
    expect(rows(container)).toEqual([['Name', 'Qty'], ['Apples', '3'], ['Pears', '12']])
    expect(container.querySelector('.md-table-scroll > table')).not.toBeNull()          // wrapped, so a wide table scrolls
    expect(screen.getByText('After')).toBeTruthy()
  })

  it.each(['summary', 'chat'] as const)('OFF: the same text in the %s stays plain, pipes and all', (tab) => {
    const { container } = tab === 'summary'
      ? view({ tab, md: false, summary: TABLE })
      : view({ tab, md: false, chat: [assistant(TABLE)] })
    expect(container.querySelector('table')).toBeNull()
    expect(container.textContent).toContain('| Apples | 3 |')
  })

  it('lines with pipes but no delimiter row are text, not a table', () => {
    const text = '| Name | Qty |\n| Apples | 3 |'
    const summary = view({ tab: 'summary', md: true, summary: text })
    expect(summary.container.querySelector('table')).toBeNull()
    expect(summary.container.textContent).toContain('| Apples | 3 |')
    summary.unmount()
    const chat = view({ tab: 'chat', md: true, chat: [assistant(text)] })
    expect(chat.container.querySelector('table')).toBeNull()
  })

  it('a table cell keeps Markdown inside it but never HTML', () => {
    const { container } = view({ tab: 'summary', md: true, summary: '| A |\n| --- |\n| **bold** <img src=x onerror=alert(1)> |' })
    expect(container.querySelector('td strong')?.textContent).toBe('bold')
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('td')?.textContent).toContain('<img src=x onerror=alert(1)>')
  })
})

const DOC = [
  '# One', '## Two', '### Three', '#### Four', '',
  'Intro with `code` and **bold**.', '',
  '- apple', '- pear', '  - green', '  - yellow', '', '1. first', '2. second', '',
  '> quoted', '', '---', '', '```', 'a = 1', '```',
].join('\n')

describe('Markdown structure (headings, lists, quotes, code)', () => {
  it.each(['summary', 'chat'] as const)('the %s renders headings as h1-h4, lists as ul/ol with li, and the rest as tags', (tab) => {
    const { container } = tab === 'summary'
      ? view({ tab, md: true, summary: DOC })
      : view({ tab, md: true, chat: [assistant(DOC)] })
    expect(['h1', 'h2', 'h3', 'h4'].map(t => container.querySelector(t)?.textContent)).toEqual(['One', 'Two', 'Three', 'Four'])
    const lists = container.querySelectorAll('ul, ol')
    expect(Array.from(lists).map(l => l.tagName)).toEqual(['UL', 'UL', 'OL'])                 // the nested list is a ul inside a li
    expect(container.querySelector('ul > li > ul > li')?.textContent).toBe('green')
    expect(Array.from(container.querySelectorAll('ol > li')).map(li => li.textContent)).toEqual(['first', 'second'])
    expect(container.querySelector('blockquote')?.textContent).toContain('quoted')
    expect(container.querySelector('hr')).not.toBeNull()
    expect(container.querySelector('pre code')?.textContent).toContain('a = 1')
    expect(container.querySelector('p code')?.textContent).toBe('code')
  })

  it('the table box and the table carry no react-markdown "node" attribute', () => {
    const { container } = view({ tab: 'summary', md: true, summary: TABLE })
    expect(container.querySelector('table')!.hasAttribute('node')).toBe(false)
    expect(container.querySelector('.md-table-scroll')!.hasAttribute('node')).toBe(false)
  })
})

describe('model output is never HTML', () => {
  const html = 'Look: <img src=x onerror="alert(1)"> and <script>alert(2)</script> and <b>bold</b>'

  it.each(['summary', 'chat'] as const)('raw HTML in the %s stays text, with Markdown ON', (tab) => {
    const { container } = tab === 'summary'
      ? view({ tab, md: true, summary: html })
      : view({ tab, md: true, chat: [assistant(html)] })
    expect(container.querySelector('img, script, b')).toBeNull()
    expect(container.textContent).toContain('<script>alert(2)</script>')
  })
})
