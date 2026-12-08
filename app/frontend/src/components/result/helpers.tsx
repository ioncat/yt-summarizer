import type { Dispatch, SetStateAction } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { cleanMarkdown } from '../../utils/cleanMarkdown'

import type { ResultResponse, StageName } from '../../api'

/** After Stop the page shows the stage as stopped at once (the poll is off, and the server ends the run a moment later):
 *  a "running" row in the steps table must not outlive the Stop. Only a running stage changes; its last_done stays. */
export function withStageStopped(prev: ResultResponse, stage: StageName): ResultResponse {
  const run = prev.stages?.[stage]
  if (!run || run.status !== 'processing') return prev
  return { ...prev, stages: { ...prev.stages, [stage]: { ...run, status: 'cancelled', error_code: 'cancelled', error_text: null } } }
}

export type Setter<T> = Dispatch<SetStateAction<T>>
export type Tab = 'subtitles' | 'cleaned' | 'summary' | 'mindmap' | 'chat'
export type ChatMsg = { role: 'user' | 'assistant'; content: string }

// A wide table scrolls sideways inside its own box instead of stretching the page.
const MARKDOWN_COMPONENTS = {
  // (react-markdown passes its syntax-tree `node` too: it is not a DOM attribute, so it is left out)
  table: ({ node: _node, ...props }: React.ComponentProps<'table'> & { node?: unknown }) => <div className="md-table-scroll"><table {...props} /></div>,
}

/** Model output as Markdown with GitHub tables (remark-gfm). Never HTML: no raw-HTML plugin is used, so tags in the text are shown as text. `variant="chat"`
 *  is for a chat answer (it keeps the chat bubble's own spacing); the default is a document (summary, cleaned text). */
export function MarkdownContent({ text, variant = 'document' }: { text: string; variant?: 'document' | 'chat' }) {
  return (
    <div className={variant === 'chat' ? 'chat-markdown' : 'formatted-text markdown-content'}>
      {/* cleanMarkdown: display only; old summaries were stored with a bold marker split off a heading (NS-17 item 15) */}
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>{cleanMarkdown(text)}</ReactMarkdown>
    </div>
  )
}

export function formatDuration(seconds: number | null): string {
  if (seconds === 0) return '0:00'
  if (!seconds) return '—'
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

export function formatDate(iso: string): string {
  const d = new Date(iso.endsWith('Z') ? iso : iso.replace(' ', 'T') + 'Z')
  const dd  = String(d.getDate()).padStart(2, '0')
  const mm  = String(d.getMonth() + 1).padStart(2, '0')
  const yyyy = d.getFullYear()
  const hh  = String(d.getHours()).padStart(2, '0')
  const min = String(d.getMinutes()).padStart(2, '0')
  return `${dd}.${mm}.${yyyy}, ${hh}:${min}`
}

export function MetaDot() {
  return <span className="w-1 h-1 rounded-full bg-outline-variant flex-shrink-0" />
}

  export const selectCls = 'bg-surface-container-low border border-outline-variant rounded-lg px-4 py-2 text-label-md focus:ring-2 focus:ring-primary/20 outline-none appearance-none disabled:opacity-50'
  export const btnSecondary = 'flex items-center gap-2 px-5 py-2 bg-surface-container-lowest text-secondary border border-outline-variant rounded-lg text-label-md font-medium hover:bg-surface-container-low active:scale-[0.98] transition-all'
  export const btnDanger    = 'flex items-center gap-2 px-5 py-2 text-error border border-error/30 rounded-lg text-label-md font-medium hover:bg-error/5 active:scale-[0.98] transition-all'
  export const btnAi        = 'flex items-center gap-2 px-5 py-2 bg-primary-container text-on-primary-container rounded-lg text-label-md font-medium hover:opacity-90 active:scale-[0.98] transition-all shadow-sm'
