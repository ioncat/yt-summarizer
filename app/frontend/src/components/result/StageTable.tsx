import { ResultResponse, StageName, StageRun, StageRunDetail } from '../../api'
import { formatDate, formatDuration } from './helpers'

const ORDER: StageName[] = ['extract', 'transcribe', 'cleanup', 'summary', 'mindmap', 'download']
const LABEL: Record<string, string> = {
  extract: 'Subtitles', transcribe: 'Speech-to-text', cleanup: 'Cleanup', summary: 'Summary', mindmap: 'Mind map', download: 'Download',
}
const STATUS: Record<string, { text: string; cls: string }> = {
  processing: { text: 'running', cls: 'text-secondary' },
  done: { text: 'done', cls: 'text-tertiary' },
  failed: { text: 'failed', cls: 'text-error' },
  cancelled: { text: 'stopped', cls: 'text-on-surface-variant' },
}
// reason codes (services/stage_codes.py) in plain words
const REASON: Record<string, string> = {
  empty_answer: 'the model returned nothing',
  context_too_small: 'the answer was cut off: the context is too small',
  model_missing: 'no model or Ollama address is set',
  timeout: 'timed out',
  no_subtitles: 'no subtitles',
  ollama_down: 'Ollama is not reachable',
  cancelled: 'stopped',
  unexpected: 'unexpected error',
  no_text: 'no text to work on',
  not_found: 'the video is not in History',
  upstream_failed: 'an earlier step failed',
  no_speech: 'no speech was found in the file',
  file_missing: 'the uploaded file is no longer on disk',
  download_failed: 'the download failed',
}

function seconds(run: StageRunDetail): number | null {
  if (!run.started_at || !run.finished_at) return null
  const s = (Date.parse(run.finished_at) - Date.parse(run.started_at)) / 1000
  return Number.isFinite(s) && s >= 0 ? Math.round(s) : null
}

function megabytes(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** "MP4, best" for the note that a stored file was made with other settings than the ones chosen now. */
function describeChoice(format: unknown, quality: unknown): string {
  return `${String(format).toUpperCase()}, ${String(quality)}`
}

export interface DownloadChoice { format: string; quality: string }

function Row({ stage, run, videoId, chosen, downloadName }:
  { stage: string; run: StageRun; videoId: string; chosen?: DownloadChoice; downloadName?: string | null }) {
  const stored = stage === 'download' && run.status === 'done' && typeof run.meta.file === 'string' ? run.meta.file : null
  const file = stored && (downloadName || stored)                 // NS-23: the name it is sent under, "<title> [<id>].<ext>"
  const fileSize = typeof run.meta.size === 'number' ? run.meta.size : null
  const kind = file && typeof run.meta.format === 'string' && typeof run.meta.quality === 'string'
    ? `${run.meta.format} ${run.meta.quality}` : null              // "mp4 720p": what it was made as (older runs have none)
  // The file is kept as it was made; if the format / quality chosen now differ, say so (it is not downloaded again by itself)
  const madeAs = file && chosen && typeof run.meta.format === 'string' && typeof run.meta.quality === 'string'
    && (run.meta.format !== chosen.format || run.meta.quality !== chosen.quality)
    ? { made: describeChoice(run.meta.format, run.meta.quality), now: describeChoice(chosen.format, chosen.quality) } : null
  const st = STATUS[run.status] ?? { text: run.status, cls: 'text-on-surface-variant' }
  const shown = run.last_done            // the run the saved result came from
  const made: StageRunDetail = shown ?? run
  const took = seconds(made)
  return (
    <tr className="border-t border-outline-variant/40 align-top">
      <td className="py-2 pr-4 font-medium text-on-surface">{LABEL[stage] ?? stage}</td>
      <td className={`py-2 pr-4 font-semibold ${st.cls}`}>{st.text}</td>
      <td className="py-2 pr-4 text-on-surface-variant">{(shown?.model ?? run.model) || '—'}</td>
      <td className="py-2 pr-4 text-on-surface-variant whitespace-nowrap">
        {made.finished_at ? formatDate(made.finished_at) : '—'}
        {took != null && <> · {formatDuration(took)}</>}
      </td>
      <td className="py-2 text-on-surface-variant">
        {run.status === 'processing' && run.progress_total != null && (
          <span>{typeof run.meta.unit === 'string' ? `${run.meta.unit} ` : ''}{run.progress_done ?? 0} / {run.progress_total}</span>
        )}
        {run.status === 'failed' && (
          <span className="text-error">
            {run.error_code ? (REASON[run.error_code] ?? run.error_code) : 'failed'}
            {run.error_text && <span className="block text-label-sm font-mono break-words opacity-80">{run.error_text}</span>}
          </span>
        )}
        {run.status === 'failed' && shown && <span className="block text-label-sm">Showing the earlier successful run{shown.model ? ` (${shown.model})` : ''}.</span>}
        {run.status === 'cancelled' && shown && <span>Showing the earlier successful run.</span>}
        {file && (
          <a href={`/api/downloads/${encodeURIComponent(videoId)}`} download={file}
             className="font-semibold text-primary underline">
            Get the saved file ({file}{kind && `, ${kind}`}{fileSize != null && `, ${megabytes(fileSize)}`})
          </a>
        )}
        {madeAs && (
          <span className="block text-label-sm">Made as {madeAs.made}; the choice now is {madeAs.now} (not downloaded again by itself).</span>
        )}
        {run.runs > 1 && <span className="block text-label-sm opacity-70">{run.runs} runs so far</span>}
      </td>
    </tr>
  )
}

export function StageTable({ result, chosenDownload }: { result: ResultResponse; chosenDownload?: DownloadChoice }) {
  const stages = result.stages ?? {}
  const present = ORDER.flatMap((s): Array<[StageName, StageRun]> => { const run = stages[s]; return run ? [[s, run]] : [] })
  if (present.length === 0) return null
  const anyFailed = present.some(([, run]) => run.status === 'failed')
  return (
    <details open={anyFailed} className="px-6 py-3 border-t border-outline-variant text-body-sm">
      <summary className="cursor-pointer text-label-md font-semibold text-secondary select-none">
        Processing steps ({present.length}){anyFailed && <span className="text-error"> · something failed</span>}
      </summary>
      <div className="overflow-x-auto mt-2">
        <table className="w-full text-left">
          <thead>
            <tr className="text-label-sm text-secondary">
              <th className="pb-1 pr-4 font-medium">Step</th>
              <th className="pb-1 pr-4 font-medium">Now</th>
              <th className="pb-1 pr-4 font-medium" title="The model of the saved result">Model</th>
              <th className="pb-1 pr-4 font-medium" title="When the saved result was made, and how long it took">Result made</th>
              <th className="pb-1 font-medium">Details</th>
            </tr>
          </thead>
          <tbody>{present.map(([s, run]) => <Row key={s} stage={s} run={run} videoId={result.video_id} chosen={chosenDownload}
                                                                    downloadName={result.download_name} />)}</tbody>
        </table>
      </div>
    </details>
  )
}
