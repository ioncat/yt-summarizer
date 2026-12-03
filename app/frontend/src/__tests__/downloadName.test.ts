import { describe, it, expect, vi, afterEach } from 'vitest'
import { fileNameFrom } from '../utils/downloadName'
import { downloadDirect, downloadVideo } from '../api'

const CYR = 'Пять законов в мире [koJmog3I9qI].mp3'
const ENC = encodeURIComponent(CYR)

describe('fileNameFrom (NS-23)', () => {
  it('filename* only: the UTF-8 name is decoded', () => {
    expect(fileNameFrom(`attachment; filename*=UTF-8''${ENC}`, 'video.mp3')).toBe(CYR)
  })

  it('both: filename* wins over the ASCII stand-in, whatever the order', () => {
    expect(fileNameFrom(`attachment; filename="koJmog3I9qI.mp3"; filename*=UTF-8''${ENC}`, 'video.mp3')).toBe(CYR)
    expect(fileNameFrom(`attachment; filename*=UTF-8''${ENC}; filename="koJmog3I9qI.mp3"`, 'video.mp3')).toBe(CYR)
  })

  it('tolerates case, spaces and quotes around filename*', () => {
    expect(fileNameFrom(`Attachment; FILENAME*= utf-8'ru'${ENC}`, 'x')).toBe(CYR)
    expect(fileNameFrom(`attachment; filename*="UTF-8''${ENC}"`, 'x')).toBe(CYR)
  })

  it('plain filename only: quoted or bare', () => {
    expect(fileNameFrom('attachment; filename="Song title [abc].mp3"', 'video.mp3')).toBe('Song title [abc].mp3')
    expect(fileNameFrom('attachment; filename=abc.mp4', 'video.mp4')).toBe('abc.mp4')
  })

  it('malformed percent-encoding or another charset falls back to the plain name', () => {
    expect(fileNameFrom(`attachment; filename="abc.mp3"; filename*=UTF-8''%E0%A4%A`, 'video.mp3')).toBe('abc.mp3')
    expect(fileNameFrom(`attachment; filename="abc.mp3"; filename*=ISO-8859-1''caf%E9.mp3`, 'video.mp3')).toBe('abc.mp3')
  })

  it('no usable name: the fallback', () => {
    expect(fileNameFrom(null, 'video.mp4')).toBe('video.mp4')
    expect(fileNameFrom('attachment', 'video.mp4')).toBe('video.mp4')
    expect(fileNameFrom(`attachment; filename*=UTF-8''%ZZ`, 'video.mp4')).toBe('video.mp4')
  })
})

describe('the download functions save under the UTF-8 name', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

  function captureSavedName() {
    const disposition = `attachment; filename="koJmog3I9qI.mp3"; filename*=UTF-8''${ENC}`
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('x', { headers: { 'content-disposition': disposition } })))
    URL.createObjectURL = vi.fn(() => 'blob:x') as never
    URL.revokeObjectURL = vi.fn() as never
    const names: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
    return names
  }

  it('downloadVideo', async () => {
    const names = captureSavedName()
    await downloadVideo('koJmog3I9qI', 'mp3')
    expect(names).toEqual([CYR])
  })

  it('downloadDirect', async () => {
    const names = captureSavedName()
    await downloadDirect('https://www.youtube.com/watch?v=koJmog3I9qI', 'mp3')
    expect(names).toEqual([CYR])
  })
})
