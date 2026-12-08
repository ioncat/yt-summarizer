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
