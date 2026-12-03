import { ResultResponse } from '../../api'
import { formatDate, formatDuration } from './helpers'

function sizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** The result page of a download-only entry: a video with no subtitles whose file the Download step saved. There is no text, so no
 *  tabs, no actions and no steps table: the title, what is known about the file, and the link to get it. */
export function DownloadOnlyResult({ result }: { result: ResultResponse }) {
  const run = result.stages?.download
  const meta = run?.status === 'done' ? run.meta : (run?.last_done?.meta ?? null)
  const stored = meta && typeof meta.file === 'string' ? meta.file : null
  const file = stored && (result.download_name || stored)          // NS-23: the name it is sent under, "<title> [<id>].<ext>"
  const size = meta && typeof meta.size === 'number' ? meta.size : null
  const format = meta && typeof meta.format === 'string' ? meta.format : null
  const quality = meta && typeof meta.quality === 'string' ? meta.quality : null
  const savedAt = (run?.status === 'done' ? run.finished_at : run?.last_done?.finished_at) ?? null

  return (
    <div className="p-6 md:p-8 max-w-[1200px] mx-auto">
      <div className="bg-surface-container-lowest border border-outline-variant rounded-xl shadow-sm overflow-hidden">
        <div className="p-6 border-b border-outline-variant">
          <div className="flex items-start gap-3 mb-4">
            <h2 className="text-headline-xl font-bold text-on-surface flex-1 leading-tight">{result.title ?? 'Untitled'}</h2>
            <span className="bg-surface-container-high px-2 py-0.5 rounded text-tag-uppercase font-bold tracking-wider text-on-surface-variant flex-shrink-0">
              download only
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-secondary text-body-sm">
            {result.author && <div><span className="font-semibold text-on-surface">Channel:</span> {result.author}</div>}
            <div><span className="font-semibold text-on-surface">Duration:</span> {formatDuration(result.duration)}</div>
            <div><span className="font-semibold text-on-surface">Added:</span> {formatDate(result.created_at)}</div>
            {result.url && (
              <div>
                <a href={result.url} target="_blank" rel="noreferrer" className="text-primary underline">Open on YouTube</a>
              </div>
            )}
          </div>
        </div>

        <div className="p-6 space-y-4">
          <p className="text-body-md text-on-surface">
            This video has no subtitles, so there is no text to read, clean up, summarize or draw. Only the video file was saved.
            If subtitles appear later, add the link again: the same entry gets its text.
          </p>

          {file ? (
            <div className="p-4 bg-surface-container-low rounded-lg border border-outline-variant space-y-1 text-body-sm">
              <p className="text-label-sm text-on-surface-variant uppercase tracking-wider font-bold">Saved file</p>
              <p><span className="font-semibold text-on-surface">Name:</span> {file}</p>
              {format && <p><span className="font-semibold text-on-surface">Format:</span> {format}{quality ? `, ${quality}` : ''}</p>}
              {size != null && <p><span className="font-semibold text-on-surface">Size:</span> {sizeLabel(size)}</p>}
              {savedAt && <p><span className="font-semibold text-on-surface">Saved:</span> {formatDate(savedAt)}</p>}
              <p className="pt-1">
                <a href={`/api/downloads/${encodeURIComponent(result.video_id)}`} download={file}
                   className="font-semibold text-primary underline">
                  Get the saved file
                </a>
              </p>
            </div>
          ) : (
            <p className="text-body-sm text-secondary">The saved file is not available any more.</p>
          )}
        </div>
      </div>
    </div>
  )
}
