import { useEffect, useState } from 'react'
import { getDownloadsStorage, deleteDownloadedFile, clearDownloads, DownloadsInfo } from '../../api'
import { SavedToast } from './primitives'

function sizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** The files the queue's download stage saved in data/downloads: what is there, a link to each, and deleting one or all of them. */
export function DownloadsStoragePanel() {
  const [info, setInfo]   = useState<DownloadsInfo | null>(null)
  const [busy, setBusy]   = useState(false)
  const [note, setNote]   = useState('')
  const [error, setError] = useState('')

  useEffect(() => { getDownloadsStorage().then(setInfo) }, [])

  function say(msg: string) { setNote(msg); setTimeout(() => setNote(''), 3500) }

  async function handleDelete(name: string, shown: string) {      // name: on disk (what the API takes); shown: what the user sees
    if (!window.confirm(`Delete ${shown}? This cannot be undone.`)) return
    setBusy(true); setError('')
    try {
      setInfo(await deleteDownloadedFile(name))
      say(`Deleted ${shown}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to delete the file')
    } finally {
      setBusy(false)
    }
  }

  async function handleClear() {
    if (!window.confirm(`Delete all ${info?.file_count ?? 0} downloaded file(s)? This cannot be undone.`)) return
    setBusy(true); setError('')
    try {
      const result = await clearDownloads()
      setInfo(result)
      say(result.skipped.length
        ? `Deleted ${result.deleted} file(s); skipped ${result.skipped.join(', ')} (being downloaded)`
        : `Deleted ${result.deleted} file(s)`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to clear downloads')
    } finally {
      setBusy(false)
    }
  }

  const count = info?.file_count ?? 0
  const totalLabel = info ? (info.total_mb >= 1024 ? `${(info.total_mb / 1024).toFixed(2)} GB` : `${info.total_mb} MB`) : '—'

  return (
    <div className="p-5 bg-surface-container-low rounded-xl border border-outline-variant space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-label-sm text-on-surface-variant uppercase tracking-wider font-bold">Downloads Storage</p>
        <button onClick={() => getDownloadsStorage().then(setInfo)} className="text-[11px] text-primary hover:underline">Refresh</button>
      </div>
      <p className="text-[11px] text-on-surface-variant">Videos and audio saved by the queue's Download step (data/downloads).</p>
      <div className="flex gap-6">
        <div>
          <p className="text-display-sm font-bold text-on-surface">{info ? count : '—'}</p>
          <p className="text-[11px] text-on-surface-variant mt-0.5">files</p>
        </div>
        <div>
          <p className="text-display-sm font-bold text-on-surface">{totalLabel}</p>
          <p className="text-[11px] text-on-surface-variant mt-0.5">used</p>
        </div>
      </div>

      {info && info.files.length > 0 && (
        <ul className="divide-y divide-outline-variant border border-outline-variant rounded-lg">
          {info.files.map(f => (
            <li key={f.name} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                {f.link
                  ? <a href={f.link} className="text-body-sm text-primary hover:underline break-all" download={f.display_name ?? f.name}
                       title={`Kept on disk as ${f.name}`}>{f.display_name ?? f.name}</a>
                  : <span className="text-body-sm text-on-surface break-all" title={`Kept on disk as ${f.name}`}>{f.display_name ?? f.name}</span>}
                <span className="text-[11px] text-on-surface-variant ml-2">{sizeLabel(f.size)}</span>
              </div>
              <button
                onClick={() => handleDelete(f.name, f.display_name ?? f.name)}
                disabled={busy}
                aria-label={`Delete ${f.name}`}
                className="text-[11px] text-error hover:underline disabled:opacity-40"
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center gap-3 pt-1">
        <button
          onClick={handleClear}
          disabled={busy || count === 0}
          className="px-4 py-2 text-label-md font-semibold rounded-lg bg-error-container text-on-error-container hover:opacity-90 active:scale-95 transition-all disabled:opacity-40"
        >
          {busy ? 'Working…' : 'Delete all downloads'}
        </button>
        {info && count === 0 && <span className="text-[11px] text-on-surface-variant">No downloaded files</span>}
        <SavedToast msg={note} />
      </div>
      {error && <p role="alert" className="text-body-sm text-error">{error}</p>}
    </div>
  )
}
