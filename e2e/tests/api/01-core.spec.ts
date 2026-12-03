// Part 1: the run is isolated, and the core queue paths work against the fakes.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { addBulk, downloadsDir, listDownloads, queueItems, vid, waitItem, yt, ytdlpCalls } from '../../helpers/api';
import { BACKEND_PORT, LIVE_BACKEND_PORT, RUN_ROOT, isInside, readState } from '../../helpers/env';

test.describe('isolation', () => {
  test('@S1 the test backend is the copy on the test port, wired to the fakes', async ({ request, baseURL }) => {
    const s = readState();
    expect(baseURL).toBe(`http://127.0.0.1:${BACKEND_PORT}`);
    expect(BACKEND_PORT).not.toBe(LIVE_BACKEND_PORT);
    for (const p of [s.runDir, s.dataDir, s.dbPath, s.ytdlpExe]) expect(isInside(RUN_ROOT, p), p).toBeTruthy();
    const health = await (await request.get('/api/health')).json();
    expect(health).toMatchObject({ backend: true, ollama: true });
    const settings = await (await request.get('/api/settings')).json();
    expect(settings.app.ollama_url).toBe(s.ollamaUrl);
    expect(path.resolve(settings.app.ytdlp_path)).toBe(path.resolve(s.ytdlpExe));
    expect(fs.existsSync(s.dbPath)).toBeTruthy();
  });
});

test.describe('queue core', () => {
  test('@S2 one link: added, extracted by the fake yt-dlp, listed in History', async ({ request }) => {
    const id = vid('ok');
    const { status, body } = await addBulk(request, [yt(id)], ['extract']);
    expect(status).toBe(200);
    expect(body.report).toEqual([expect.objectContaining({ video_id: id, status: 'added' })]);
    const item = await waitItem(request, body.ids[0]);
    expect(item.status, item.error_message ?? '').toBe('done');

    const result = await (await request.get(`/api/result/${id}`)).json();
    expect(result.title).toBe(`E2E video ${id}`);
    expect(result.author).toBe('E2E Channel');
    expect(result.formatted_text).toContain('synthetic test video');
    expect(result.download_only).toBe(false);

    const history = await (await request.get('/api/history?page=1')).json();
    expect(history.items.map((x: { video_id: string }) => x.video_id)).toContain(id);
  });

  test('per-link report: invalid, duplicate in the list, added', async ({ request }) => {
    const id = vid('ok');
    const { status, body } = await addBulk(request, ['https://example.com/watch?v=abc', yt(id), yt(id)], ['extract']);
    expect(status).toBe(200);
    expect(body.report.map((r: { status: string }) => r.status)).toEqual(['invalid', 'added', 'in_list']);
    await waitItem(request, body.ids[0]);
  });

  test('a list with no valid link is refused with the reason per link', async ({ request }) => {
    const { status, body } = await addBulk(request, ['not a link', 'http://www.youtube.com/watch?v=abcdefghijk'], ['extract']);
    expect(status).toBe(400);
    expect(body.detail.report.map((r: { status: string }) => r.status)).toEqual(['invalid', 'invalid']);
  });

  test('a processed video is reported, and /api/process answers 409', async ({ request }) => {
    const id = vid('ok');
    const first = await addBulk(request, [yt(id)], ['extract']);
    expect((await waitItem(request, first.body.ids[0])).status).toBe('done');
    const again = await addBulk(request, [yt(id)], ['extract']);
    expect(again.body.report[0].status).toBe('processed');
    const r = await request.post('/api/process', { data: { url: yt(id) } });
    expect(r.status()).toBe(409);
  });

  test('a video without subtitles fails the extract with a clear reason', async ({ request }) => {
    const id = vid('nosubs');
    const { body } = await addBulk(request, [yt(id)], ['extract']);
    const item = await waitItem(request, body.ids[0]);
    expect(item.status).toBe('failed');
    expect(item.error_message).toMatch(/no subtitles/i);
  });

  test('an unavailable video fails with the yt-dlp reason', async ({ request }) => {
    const id = vid('fail');
    const { body } = await addBulk(request, [yt(id)], ['extract']);
    const item = await waitItem(request, body.ids[0]);
    expect(item.status).toBe('failed');
    expect(item.error_message).toMatch(/no longer available/i);
  });

  test('@S3 full pipeline: cleanup, summary and mind map come from the fake Ollama', async ({ request }) => {
    const s = readState();
    const before = (await (await fetch(`${s.ollamaUrl}/__calls`)).json()).chat;
    const id = vid('ok');
    const { body } = await addBulk(request, [yt(id)], ['extract', 'cleanup', 'summary', 'mindmap']);
    const item = await waitItem(request, body.ids[0], 90_000);
    expect(item.status, item.error_message ?? '').toBe('done');
    const result = await (await request.get(`/api/result/${id}`)).json();
    expect(result.cleaned_text).toBeTruthy();
    expect(result.summary_text).toContain('E2E summary');
    expect(result.mindmap_text).toContain('E2E mind map');
    for (const st of ['extract', 'cleanup', 'summary', 'mindmap']) expect(result.stages[st]?.status, st).toBe('done');
    const after = (await (await fetch(`${s.ollamaUrl}/__calls`)).json()).chat;
    expect(after).toBeGreaterThan(before);
  });
});

test.describe('safety of external calls', () => {
  test('a link with shell characters reaches yt-dlp only as the canonical URL, after --', async ({ request }) => {
    const id = vid('ok');
    const hostile = `${yt(id)}&list=x|calc&t=1<x>"y"`;
    const { body } = await addBulk(request, [hostile], ['extract']);
    expect(body.report[0]).toMatchObject({ video_id: id, status: 'added' });
    expect((await waitItem(request, body.ids[0])).status).toBe('done');
    const calls = ytdlpCalls().filter((c) => c.some((a) => a.includes(id)));
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      const dd = c.indexOf('--');
      expect(dd, c.join(' ')).toBeGreaterThan(-1);
      expect(c.slice(dd + 1)).toEqual([yt(id)]);
    }
  });
});

test.describe('download stage', () => {
  test('extract + download on a video without subtitles: partial, file saved in the test folder, download-only entry', async ({ request }) => {
    const id = vid('nosubs');
    const { body } = await addBulk(request, [yt(id)], ['extract', 'download']);
    const item = await waitItem(request, body.ids[0]);
    expect(item.status).toBe('partial');
    expect(item.error_message).toMatch(/no subtitles/i);
    expect(listDownloads()).toContain(`${id}.mp4`);
    expect(fs.statSync(path.join(downloadsDir(), `${id}.mp4`)).size).toBeGreaterThan(4000);

    const entry = (await (await request.get('/api/history?page=1')).json()).items.find((x: { video_id: string }) => x.video_id === id);
    expect(entry).toMatchObject({ download_only: true, has_cleaned: false, has_summary: false });

    const result = await (await request.get(`/api/result/${id}`)).json();
    expect(result.download_only).toBe(true);
    expect(result.stages.download.meta).toMatchObject({ file: `${id}.mp4`, format: 'mp4' });

    const head = await request.head(`/api/downloads/${id}`);
    expect(head.status()).toBe(200);
    expect(head.headers()['content-type']).toBe('video/mp4');
    const get = await request.get(`/api/downloads/${id}`);
    expect(get.status()).toBe(200);
    expect((await get.body()).length).toBe(fs.statSync(path.join(downloadsDir(), `${id}.mp4`)).size);

    for (const stage of ['cleanup', 'summary', 'mindmap']) {
      const r = await request.post(`/api/result/${id}/${stage}`);
      expect(r.status(), stage).toBe(409);
      expect((await r.json()).detail).toMatch(/only downloaded/i);
    }

    const storage = await (await request.get('/api/settings/storage/downloads')).json();
    expect(storage.files).toContainEqual(expect.objectContaining({ name: `${id}.mp4`, link: `/api/downloads/${id}` }));
  });

  test('a link for a video without a saved file answers 404', async ({ request }) => {
    expect((await request.get(`/api/downloads/${vid('ok')}`)).status()).toBe(404);
  });
});

test('the queue is idle at the end of part 1', async ({ request }) => {
  const busy = (await queueItems(request)).filter((x) => x.status === 'pending' || x.status === 'processing');
  expect(busy).toEqual([]);
});
