// Part 2: Settings (read, change in the test DB, refused values), cookie upload, storage, download format/quality,
// local file upload. Every change here is in the test DB of the run; settings changed by a test are put back in `finally`.
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { addBulk, listDownloads, queueItems, result, runOne, vid, waitItem, yt, ytdlpCalls } from '../../helpers/api';
import { readState } from '../../helpers/env';

test.describe('settings', () => {
  test('@S6 settings read: app values and the stage prompts', async ({ request }) => {
    const s = await (await request.get('/api/settings')).json();
    expect(path.resolve(s.app.stt_cache_path)).toBe(path.resolve(path.join(readState().runDir, 'hf-cache')));
    expect(s.app).toMatchObject({ download_default_format: 'mp4', download_default_quality: 'best' });
    expect(s.cleanup?.model ?? s.cleanup).toBeTruthy();
    expect((await request.get('/api/settings/storage')).status()).toBe(200);
    const v = await request.get('/api/settings/ytdlp-version');
    expect(v.status()).toBe(200);
    expect(await v.json()).toEqual(expect.objectContaining({ version: expect.any(String), update_status: 'idle' }));
    // (the version shown is the bundled Python yt_dlp package, not the program set as ytdlp_path)
  });

  test('unknown stage and unknown download quality are refused', async ({ request }) => {
    expect((await request.put('/api/settings/nosuchstage', { data: { model: 'x' } })).status()).toBe(400);
    expect((await request.put('/api/settings/app', { data: { download_default_quality: '999p' } })).status()).toBe(422);
    expect((await request.put('/api/settings/app', { data: { download_default_format: 'exe' } })).status()).toBe(422);
  });

  test('download format and quality from Settings reach yt-dlp and the saved run', async ({ request }) => {
    const id = vid('ok');
    expect((await runOne(request, id, ['extract'])).status).toBe('done');
    try {
      expect((await request.put('/api/settings/app', { data: { download_default_quality: '720p' } })).ok()).toBeTruthy();
      // a processed video: Home queues its download by id (downloadForExisting.ts); by link it is reported "processed"
      expect((await addBulk(request, [yt(id)], ['download'])).body.report[0].status).toBe('processed');
      const { body } = await addBulk(request, [], ['download'], { video_ids: [id] });
      expect(body.ids?.length, JSON.stringify(body)).toBe(1);
      expect((await waitItem(request, body.ids[0])).status).toBe('done');
      const r = await result(request, id);
      expect(r.stages.download.meta).toMatchObject({ file: `${id}.mp4`, format: 'mp4', quality: '720p' });
      const call = ytdlpCalls().filter((c) => c.includes('-f') && c.at(-1) === yt(id)).at(-1)!;
      expect(call[call.indexOf('-f') + 1]).toContain('height<=720');

      expect((await request.put('/api/settings/app', { data: { download_default_format: 'mp3', download_default_quality: 'best' } })).ok()).toBeTruthy();
      const again = await addBulk(request, [], ['download'], { video_ids: [id] });
      expect((await waitItem(request, again.body.ids[0])).status).toBe('done');
      expect((await result(request, id)).stages.download.meta).toMatchObject({ file: `${id}.mp3`, format: 'mp3' });
      expect(listDownloads()).toContain(`${id}.mp3`);
      const head = await request.head(`/api/downloads/${id}`);
      expect(head.status()).toBe(200);
      // NS-23: sent as "<title> [<id>].<ext>", plain and UTF-8 (the file on disk keeps the id name, checked above)
      const friendly = `E2E video ${id} [${id}].mp3`;
      const cd = head.headers()['content-disposition'];
      expect(cd).toContain(`filename="${friendly}"`);
      expect(cd).toContain(`filename*=UTF-8''${encodeURIComponent(friendly)}`);
    } finally {
      await request.put('/api/settings/app', { data: { download_default_format: 'mp4', download_default_quality: 'best' } });
    }
  });

  test('cookie upload keeps only the base name and stays in the run data folder; too big is refused', async ({ request }) => {
    const before = (await (await request.get('/api/settings')).json()).app.cookies_path;
    try {
      const r = await request.post('/api/settings/upload-cookies', {
        multipart: { file: { name: '..\\..\\..\\e2e-cookies.txt', mimeType: 'text/plain', buffer: Buffer.from('# Netscape HTTP Cookie File\n') } },
      });
      expect(r.status(), await r.text()).toBe(200);
      const saved = (await r.json()).path as string;
      expect(path.basename(saved)).toBe('e2e-cookies.txt');
      expect(path.resolve(path.dirname(saved))).toBe(path.resolve(readState().dataDir));
      expect(fs.existsSync(saved)).toBeTruthy();

      const big = await request.post('/api/settings/upload-cookies', {
        multipart: { file: { name: 'big.txt', mimeType: 'text/plain', buffer: Buffer.alloc(5 * 1024 * 1024 + 1, 0x41) } },
      });
      expect(big.status()).toBe(413);
    } finally {
      await request.put('/api/settings/app', { data: { cookies_path: before } });
    }
  });
});

test.describe('local file upload', () => {
  test('@S7 a WAV is accepted, saved under a new name in the run uploads folder and queued; a bad type is refused', async ({ request }) => {
    const s = readState();
    const tmp = path.join(s.runDir, 'tmp');
    fs.mkdirSync(tmp, { recursive: true });
    const wav = path.join(tmp, `e2e-${s.runId}-tone.wav`);
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', wav]);
    const uploads = path.join(s.dataDir, 'uploads');
    const before = new Set(fs.readdirSync(uploads));

    const r = await request.post('/api/process/file', {
      multipart: { file: { name: '..\\..\\tone.wav', mimeType: 'audio/wav', buffer: fs.readFileSync(wav) }, language: 'auto' },
    });
    expect(r.status(), await r.text()).toBe(200);
    const { task_id, video_id } = await r.json();
    expect(video_id).toMatch(/^file-[0-9a-f]{8}$/);
    const added = fs.readdirSync(uploads).filter((n) => !before.has(n));
    expect(added).toHaveLength(1);
    expect(added[0]).toMatch(/^[0-9a-f]{12}\.wav$/);

    // the item runs and fails: speech-to-text is offline with an empty model cache of this run (never the owner's cache)
    const q = (await queueItems(request)).find((x) => x.video_id === video_id)!;
    expect(q).toBeTruthy();
    const end = await waitItem(request, q.id, 90_000);
    expect(end.status).toBe('failed');
    expect(end.error_message).toMatch(/cached snapshot/i);
    expect(fs.readdirSync(path.join(s.runDir, 'hf-cache'))).toEqual([]);      // nothing was downloaded into the run's cache
    const st = await (await request.get(`/api/status/${task_id}`)).json();
    expect(st.task_id).toBe(task_id);

    const bad = await request.post('/api/process/file', {
      multipart: { file: { name: 'run.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') } },
    });
    expect(bad.status()).toBe(400);
    expect((await bad.json()).detail).toMatch(/Unsupported file type/);
  });

  test('stopping a file that is not being transcribed answers 404', async ({ request }) => {
    expect((await request.delete('/api/process/file/file-00000000')).status()).toBe(404);
  });
});
