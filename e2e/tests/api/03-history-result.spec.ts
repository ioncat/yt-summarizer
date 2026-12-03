// Part 2: History (list, search, favorites, text search, bulk delete) and the result page's API (stages, re-run, Stop, delete).
import { expect, test } from '@playwright/test';
import { result, runOne, vid, waitResult } from '../../helpers/api';

type HistoryItem = { video_id: string; title: string; is_favorite: boolean; has_summary: boolean; has_cleaned: boolean };

test.describe('History', () => {
  test('@S4 search by title, favorite toggle and the favorites filter', async ({ request }) => {
    const id = vid('ok');
    expect((await runOne(request, id, ['extract'])).status).toBe('done');

    const found = await (await request.get(`/api/history?page=1&search=${encodeURIComponent(`E2E video ${id}`)}`)).json();
    expect(found.items.map((x: HistoryItem) => x.video_id)).toEqual([id]);
    const none = await (await request.get('/api/history?page=1&search=no-such-title-e2e')).json();
    expect(none.items).toEqual([]);

    const fav = await (await request.post(`/api/result/${id}/favorite`)).json();
    expect(fav).toEqual({ video_id: id, is_favorite: true });
    const favs = await (await request.get('/api/history?page=1&favorites_only=true')).json();
    expect(favs.items.map((x: HistoryItem) => x.video_id)).toContain(id);
    expect(favs.items.every((x: HistoryItem) => x.is_favorite)).toBeTruthy();

    expect((await (await request.post(`/api/result/${id}/favorite`)).json()).is_favorite).toBe(false);
    const favs2 = await (await request.get('/api/history?page=1&favorites_only=true')).json();
    expect(favs2.items.map((x: HistoryItem) => x.video_id)).not.toContain(id);
  });

  test('pages: page 1 has items, a page far past the end is empty', async ({ request }) => {
    const p1 = await (await request.get('/api/history?page=1')).json();
    expect(p1.page).toBe(1);
    expect(p1.items.length).toBeGreaterThan(0);
    const far = await (await request.get('/api/history?page=999')).json();
    expect(far.items).toEqual([]);
  });

  test('text search finds a word inside the transcripts; too short a query is refused', async ({ request }) => {
    const id = vid('ok');
    expect((await runOne(request, id, ['extract'])).status).toBe('done');
    const r = await (await request.get('/api/history/text-search?q=synthetic&limit=50')).json();
    expect(r.videos.map((v: { video_id: string }) => v.video_id)).toContain(id);
    expect((await request.get('/api/history/text-search?q=a')).status()).toBe(400);
  });

  test('bulk delete removes only the named videos', async ({ request }) => {
    const a = vid('ok'); const b = vid('ok'); const keep = vid('ok');
    for (const id of [a, b, keep]) expect((await runOne(request, id, ['extract'])).status).toBe('done');
    const r = await request.post('/api/history/delete-bulk', { data: { video_ids: [a, b, 'zzzzzzzzzzz'] } });
    expect(r.status()).toBe(200);
    expect(await r.json()).toMatchObject({ deleted: 2, not_found: 1 });
    expect((await request.get(`/api/result/${a}`)).status()).toBe(404);
    expect((await request.get(`/api/result/${b}`)).status()).toBe(404);
    expect((await request.get(`/api/result/${keep}`)).status()).toBe(200);
    expect((await request.post('/api/history/delete-bulk', { data: { video_ids: [] } })).status()).toBe(400);
  });
});

test.describe('result page API', () => {
  test('@S5 stages table data, then Summarize and Mind map from the result page', async ({ request }) => {
    const id = vid('ok');
    expect((await runOne(request, id, ['extract', 'cleanup'])).status).toBe('done');
    const r1 = await result(request, id);
    expect(r1.stages.extract).toMatchObject({ status: 'done' });
    expect(r1.stages.cleanup).toMatchObject({ status: 'done', model: 'e2e-fake:latest' });
    expect(r1.summary_text).toBeFalsy();

    expect((await (await request.post(`/api/result/${id}/summary`)).json()).status).toBe('processing');
    await waitResult(request, id, (r) => r.summary_status === 'done' || r.stages?.summary?.status === 'done');
    expect((await result(request, id)).summary_text).toContain('E2E summary');

    expect((await (await request.post(`/api/result/${id}/mindmap`)).json()).status).toBe('processing');
    const r3 = await waitResult(request, id, (r) => !!r.mindmap_text && r.stages?.mindmap?.status === 'done');
    expect(r3.mindmap_text).toContain('# E2E mind map');
  });

  test('a stage of an unknown video answers 404; Stop with nothing running is not an error', async ({ request }) => {
    for (const stage of ['cleanup', 'summary', 'mindmap']) {
      expect((await request.post(`/api/result/zzzzzzzzzzz/${stage}`)).status(), stage).toBe(404);
    }
    const id = vid('ok');
    expect((await runOne(request, id, ['extract'])).status).toBe('done');
    const stop = await (await request.post(`/api/result/${id}/cancel`)).json();
    expect(stop.status).toBe('idle');
  });

  test('Re-extract is queued and keeps the entry; a second one at once is refused', async ({ request }) => {
    const id = vid('ok');
    expect((await runOne(request, id, ['extract'])).status).toBe('done');
    const first = await request.post(`/api/result/${id}/reextract`, { data: {} });
    expect(first.status(), await first.text()).toBe(200);
    expect((await first.json()).status).toBe('reextracting');
    const second = await request.post(`/api/result/${id}/reextract`, { data: {} });
    expect(second.status()).toBe(409);
    await waitResult(request, id, (r) => r.stages?.extract?.attempt >= 2 && r.stages?.extract?.status === 'done', 60_000);
    expect((await result(request, id)).formatted_text).toContain('synthetic test video');
  });

  test('delete one result: gone from History, a second delete answers 404', async ({ request }) => {
    const id = vid('ok');
    expect((await runOne(request, id, ['extract'])).status).toBe('done');
    expect((await request.delete(`/api/result/${id}`)).status()).toBe(200);
    expect((await request.get(`/api/result/${id}`)).status()).toBe(404);
    const h = await (await request.get(`/api/history?page=1&search=${id}`)).json();
    expect(h.items).toEqual([]);
    expect((await request.delete(`/api/result/${id}`)).status()).toBe(404);
  });
});
