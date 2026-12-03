// Part 2: queue actions (cancel, Stop, retry, clear, delete, re-run by id).
import { expect, test, type APIRequestContext } from '@playwright/test';
import {
  addBulk, listDownloads, queueItems, result, runOne, vid, waitItem, waitRunning, yt, type QueueItem,
} from '../../helpers/api';

async function item(request: APIRequestContext, id: number): Promise<QueueItem | undefined> {
  return (await queueItems(request)).find((x) => x.id === id);
}

/** Waits until the item is running and its live progress text (the queue's `progress`) matches `re`. */
async function waitProgress(request: APIRequestContext, id: number, re: RegExp, timeoutMs = 30_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  let last: (QueueItem & { progress?: string | null }) | undefined;
  while (Date.now() < end) {
    last = await item(request, id);
    if (last?.status === 'processing' && re.test(last.progress ?? '')) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`item ${id} never matched ${re}; last ${JSON.stringify(last)}`);
}

test('queue counts have the shape the nav badge reads', async ({ request }) => {
  const c = await (await request.get('/api/queue/counts')).json();
  expect(c).toEqual(expect.objectContaining({ pending: expect.any(Number), processing: expect.any(Number), active: expect.any(Number) }));
  expect(c.active).toBe(c.pending + c.processing);
  expect(typeof c.counts).toBe('object');
});

test('@stop Stop during an LLM stage ends the item skipped and keeps what was saved', async ({ request }) => {
  const id = vid('slowllm');
  const { body } = await addBulk(request, [yt(id)], ['extract', 'cleanup', 'summary']);
  const qid = body.ids[0];
  await waitProgress(request, qid, /cleanup/i);
  const r = await request.post(`/api/queue/${qid}/cancel`);
  expect(r.status()).toBe(200);
  expect((await r.json()).status).toBe('stopping');
  const done = await waitItem(request, qid);
  expect(done.status).toBe('skipped');
  const res = await result(request, id);
  expect(res.formatted_text).toContain('synthetic test video');          // the extract stays
  expect(res.summary_text).toBeFalsy();                                    // the summary never ran
  expect(res.stages.summary?.status ?? 'none').not.toBe('done');
});

test('@stop Stop during a download: item skipped, run cancelled, no file left, link 404', async ({ request }) => {
  const id = vid('slowdl');
  const { body } = await addBulk(request, [yt(id)], ['extract', 'download']);
  const qid = body.ids[0];
  await waitProgress(request, qid, /download/i);
  expect((await request.post(`/api/queue/${qid}/cancel`)).status()).toBe(200);
  const done = await waitItem(request, qid);
  expect(done.status).toBe('skipped');
  const res = await result(request, id);
  expect(res.stages.download.status).toBe('cancelled');
  expect(listDownloads().filter((n) => n.startsWith(id))).toEqual([]);
  expect((await request.get(`/api/downloads/${id}`)).status()).toBe(404);
});

test('a waiting item: Cancel takes it out, Delete removes another; a running one cannot be deleted', async ({ request }) => {
  const blocker = await addBulk(request, [yt(vid('slowllm'))], ['extract', 'cleanup']);
  const bid = blocker.body.ids[0];
  await waitRunning(request, bid);
  const a = (await addBulk(request, [yt(vid('ok'))], ['extract'])).body.ids[0];
  const b = (await addBulk(request, [yt(vid('ok'))], ['extract'])).body.ids[0];
  expect((await item(request, a))?.status).toBe('pending');

  const c = await request.post(`/api/queue/${a}/cancel`);
  expect(c.status()).toBe(200);
  expect((await c.json()).status).toBe('removed');
  expect(await item(request, a)).toBeUndefined();

  expect((await request.delete(`/api/queue/${b}`)).status()).toBe(200);
  expect(await item(request, b)).toBeUndefined();

  expect((await request.delete(`/api/queue/${bid}`)).status()).toBe(409);
  expect((await request.post(`/api/queue/${bid}/cancel`)).status()).toBe(200);
  expect((await waitItem(request, bid)).status).toBe('skipped');
  expect((await request.post(`/api/queue/${bid}/cancel`)).status()).toBe(409);   // over: nothing to cancel
  expect((await request.post('/api/queue/999999/cancel')).status()).toBe(404);
});

test('Retry re-runs a failed item; a done item cannot be retried; Clean failed removes it', async ({ request }) => {
  const failed = await runOne(request, vid('fail'), ['extract']);
  expect(failed.status).toBe('failed');
  const r = await request.post(`/api/queue/${failed.id}/retry`);
  expect(r.status()).toBe(200);
  expect((await waitItem(request, failed.id)).status).toBe('failed');

  const ok = await runOne(request, vid('ok'), ['extract']);
  expect((await request.post(`/api/queue/${ok.id}/retry`)).status()).toBe(409);
  expect((await request.post('/api/queue/999999/retry')).status()).toBe(404);

  const cleared = await (await request.delete('/api/queue/failed')).json();
  expect(cleared.cleared).toBeGreaterThanOrEqual(1);
  expect(await item(request, failed.id)).toBeUndefined();
  expect((await item(request, ok.id))?.status).toBe('done');               // Clean failed leaves done items alone
});

test('re-run a stage by video id (History selection): summary only', async ({ request }) => {
  const id = vid('ok');
  expect((await runOne(request, id, ['extract'])).status).toBe('done');
  const { status, body } = await addBulk(request, [], ['summary'], { video_ids: [id] });
  expect(status, JSON.stringify(body)).toBe(200);
  expect((await waitItem(request, body.ids[0])).status).toBe('done');
  expect((await result(request, id)).summary_text).toContain('E2E summary');
});

test('an LLM failure ends the stage failed with the reason, and the item partial', async ({ request }) => {
  // the fake Ollama answers 404 "model not found" for any model but e2e-fake:*, like the real one (set in the test DB only)
  const id = vid('ok');
  expect((await runOne(request, id, ['extract'])).status).toBe('done');
  const s = await request.put('/api/settings/summarization', { data: { model: 'missing-model', system_prompt: null, user_prompt_template: null } });
  expect(s.ok()).toBeTruthy();
  try {
    const { body } = await addBulk(request, [], ['summary'], { video_ids: [id] });
    const done = await waitItem(request, body.ids[0]);
    expect(done.status).toBe('partial');                                   // the video stays; only the summary failed
    expect(done.error_message).toMatch(/missing-model.*not found|not found.*missing-model/i);
    const r = await result(request, id);
    expect(r.stages.summary).toMatchObject({ status: 'failed' });
    expect(r.summary_text).toBeFalsy();
  } finally {
    await request.put('/api/settings/summarization', { data: { model: 'e2e-fake:latest', system_prompt: null, user_prompt_template: null } });
  }
});
