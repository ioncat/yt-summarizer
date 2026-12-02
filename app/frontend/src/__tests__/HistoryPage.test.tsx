import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import HistoryPage from '../pages/HistoryPage'
import * as api from '../api'

vi.mock('../api', () => ({
  getHistory: vi.fn(),
  deleteResult: vi.fn(),
  deleteResultsBulk: vi.fn(),
  queueBulkAddByIds: vi.fn(),
  toggleFavorite: vi.fn(),
}))

const LOCAL_ID = 'file-8dd2037a'
const items = [
  { video_id: 'dQw4w9WgXcQ', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'A YouTube video', author: 'Ann',
    language: 'en', char_count: 1000, created_at: '2026-11-01T10:00:00' },
  { video_id: LOCAL_ID, url: 'local://talk.m4a', title: 'talk.m4a', author: null,
    language: 'en', char_count: 800, subtitle_source: 'transcript', created_at: '2026-11-02T10:00:00' },
]

async function renderAndSelectAll() {
  render(<MemoryRouter><HistoryPage /></MemoryRouter>)
  await screen.findByText('A YouTube video')
  fireEvent.click(screen.getByText('Select'))
  fireEvent.click(screen.getByText('Select all'))
}

describe('HistoryPage bulk queue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(api.getHistory).mockResolvedValue({ page: 1, items } as never)
  })

  it('queues the selected rows by video_id, a local file keeps its full id', async () => {
    vi.mocked(api.queueBulkAddByIds).mockResolvedValue({ added: 2, ids: [1, 2], invalid: [], duplicates: [], missing: [] })
    await renderAndSelectAll()
    fireEvent.click(screen.getByText('Queue (2)'))
    await waitFor(() => expect(api.queueBulkAddByIds).toHaveBeenCalledOnce())
    const [ids, stages] = vi.mocked(api.queueBulkAddByIds).mock.calls[0]
    expect([...ids].sort()).toEqual([LOCAL_ID, 'dQw4w9WgXcQ'].sort())
    expect(stages).toEqual(['cleanup', 'summary'])
    expect(await screen.findByText(/Added 2 videos to queue/)).toBeTruthy()
  })

  it('says how many were already queued or not found', async () => {
    vi.mocked(api.queueBulkAddByIds).mockResolvedValue({ added: 1, ids: [3], invalid: [], duplicates: [LOCAL_ID], missing: ['x'] })
    await renderAndSelectAll()
    fireEvent.click(screen.getByText('Queue (2)'))
    expect(await screen.findByText(/Added 1 video to queue \(1 already in the queue\) \(1 not found\)/)).toBeTruthy()
  })

  it('shows a failure message when the request fails', async () => {
    vi.mocked(api.queueBulkAddByIds).mockRejectedValue(new Error('boom'))
    await renderAndSelectAll()
    fireEvent.click(screen.getByText('Queue (2)'))
    expect(await screen.findByText(/Failed to add to queue/)).toBeTruthy()
  })
})

describe('HistoryPage download-only entries', () => {
  const only = { video_id: 'noSubs00001', url: 'https://www.youtube.com/watch?v=noSubs00001', title: 'No subtitles video', author: 'Ann',
    language: null, char_count: null, download_only: true, created_at: '2026-11-03T10:00:00' }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(api.getHistory).mockResolvedValue({ page: 1, items: [items[0], only] } as never)
  })

  it('shows a "download only" badge and a link to the saved file, and no text details, on that row only', async () => {
    render(<MemoryRouter><HistoryPage /></MemoryRouter>)
    await screen.findByText('No subtitles video')
    expect(screen.getAllByText('download only')).toHaveLength(1)
    const link = screen.getByRole('link', { name: 'Get the saved file of No subtitles video' })
    expect(link.getAttribute('href')).toBe('/api/downloads/noSubs00001')
    const row = screen.getByText('No subtitles video').closest('div.group')!
    expect(row.textContent).not.toContain('chars')
    expect(row.querySelector('[title="Summary: not run"]')).toBeNull()                  // no stage checks for a video with no text
    const normal = screen.getByText('A YouTube video').closest('div.group')!
    expect(normal.querySelector('[title="Summary: not run"]')).not.toBeNull()
    expect(screen.queryByRole('link', { name: /Get the saved file of A YouTube video/ })).toBeNull()
  })

  it('the link does not open the result page, the row does', async () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<HistoryPage />} />
          <Route path="/result/:id" element={<div>RESULT PAGE</div>} />
        </Routes>
      </MemoryRouter>,
    )
    await screen.findByText('No subtitles video')
    const link = screen.getByRole('link', { name: 'Get the saved file of No subtitles video' })
    link.addEventListener('click', e => e.preventDefault())               // (jsdom cannot download: only the page's own handling is tested)
    fireEvent.click(link)
    expect(screen.queryByText('RESULT PAGE')).toBeNull()
    fireEvent.click(screen.getByText('No subtitles video'))
    expect(await screen.findByText('RESULT PAGE')).toBeTruthy()
  })
})
