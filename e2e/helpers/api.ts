// Small helpers over the test backend's API (never the live one: baseURL comes from the config, port 9110).
import { expect, type APIRequestContext } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { readState } from './env';

export const yt = (id: string) => `https://www.youtube.com/watch?v=${id}`;

let counter = 0;
/** A fresh 11-char video id with a scenario word in it (ok, nosubs, fail, slowdl, slowex, slowllm, xss). */
export function vid(kind: 'ok' | 'nosubs' | 'fail' | 'slowdl' | 'slowex' | 'slowllm' | 'xss'): string {
  counter += 1;
  const room = 10 - kind.length;                                     // 11 = kind + "_" + tail
  const tail = `${Date.now().toString(36)}${counter.toString(36).padStart(2, '0')}`.slice(-room);
  const id = `${kind}_${tail}`;
  expect(id).toMatch(/^[A-Za-z0-9_-]{11}$/);
  return id;
}

export type QueueItem = {
  id: number; video_id: string; status: string; pipeline_stages: string[]; error_message: string | null;
};

export async function queueItems(request: APIRequestContext): Promise<QueueItem[]> {
  const r = await request.get('/api/queue');
  expect(r.ok()).toBeTruthy();
  const body = await r.json();
  return body.items ?? body;
}

export async function addBulk(request: APIRequestContext, urls: string[], pipeline_stages?: string[], extra: object = {}) {
  const r = await request.post('/api/queue/bulk', { data: { urls, ...(pipeline_stages ? { pipeline_stages } : {}), ...extra } });
  return { status: r.status(), body: await r.json() };
}

const FINAL = new Set(['done', 'failed', 'partial', 'skipped']);

/** Waits until the queue item ends (the worker sleeps 5 s when idle, so allow for that). */
export async function waitItem(request: APIRequestContext, id: number, timeoutMs = 60_000): Promise<QueueItem> {
  const end = Date.now() + timeoutMs;
  let last: QueueItem | undefined;
  while (Date.now() < end) {
    last = (await queueItems(request)).find((x) => x.id === id);
    if (last && FINAL.has(last.status)) return last;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`queue item ${id} did not end within ${timeoutMs} ms; last: ${JSON.stringify(last)}`);
}

/** Waits until the item is running (status processing). */
export async function waitRunning(request: APIRequestContext, id: number, timeoutMs = 30_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const it = (await queueItems(request)).find((x) => x.id === id);
    if (it?.status === 'processing') return;
    if (it && FINAL.has(it.status)) throw new Error(`item ${id} ended (${it.status}) before it was seen running`);
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`queue item ${id} did not start within ${timeoutMs} ms`);
}

/** Adds one link with these stages and waits for the item to end; returns the item. */
export async function runOne(request: APIRequestContext, id: string, stages: string[], timeoutMs = 60_000): Promise<QueueItem> {
  const { status, body } = await addBulk(request, [yt(id)], stages);
  expect(status, JSON.stringify(body)).toBe(200);
  expect(body.ids?.length, JSON.stringify(body)).toBe(1);
  return waitItem(request, body.ids[0], timeoutMs);
}

export async function result(request: APIRequestContext, id: string) {
  const r = await request.get(`/api/result/${id}`);
  expect(r.status(), `result ${id}`).toBe(200);
  return r.json();
}

/** Polls the result until `check` passes (for stages started from the result page). */
export async function waitResult(request: APIRequestContext, id: string, check: (r: any) => boolean, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < end) {
    last = await result(request, id);
    if (check(last)) return last as any;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`result ${id} did not reach the expected state; last: ${JSON.stringify(last).slice(0, 600)}`);
}

export const downloadsDir = () => path.join(readState().dataDir, 'downloads');
export const listDownloads = () => (fs.existsSync(downloadsDir()) ? fs.readdirSync(downloadsDir()).sort() : []);
export const ytdlpCalls = () => {
  const f = path.join(readState().binDir, 'calls.log');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => l.split(' ␟ ')) : [];
};
