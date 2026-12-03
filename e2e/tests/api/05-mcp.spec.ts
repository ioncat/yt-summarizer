// Part 2: what an agent sees through the MCP server. The copied mcp_server.py runs its real tools against the TEST backend.
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { runOne, vid, yt } from '../../helpers/api';
import { E2E_DIR, VENV_PYTHON, readState } from '../../helpers/env';

function mcp(tool: string, args: object): string {
  const s = readState();
  return execFileSync(VENV_PYTHON, ['-I', path.join(E2E_DIR, 'helpers', 'mcp_call.py'), s.mcpServer, tool, JSON.stringify(args)], {
    env: { ...process.env, YT_SUMMARIZER_URL: s.backendUrl, PYTHONDONTWRITEBYTECODE: '1' },
    encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'],     // (its httpx log lines stay out of the report)
  });
}

test('@S8 MCP process_video runs a link and get_result reads it back', async () => {
  const id = vid('ok');
  const out = mcp('process_video', { url: yt(id) });
  expect(out).not.toMatch(/^ERROR/m);
  expect(out).toContain(`E2E video ${id}`);
  const status = mcp('get_result', { video_id: id, parts: ['status'] });
  expect(status).not.toMatch(/^ERROR/m);
  const transcript = mcp('get_result', { video_id: id, parts: ['transcript'] });
  expect(transcript).toContain('synthetic test video');
});

test('MCP run_summary and search_history (title and in-text)', async ({ request }) => {
  const id = vid('ok');
  expect((await runOne(request, id, ['extract'])).status).toBe('done');
  const sum = mcp('run_summary', { video_id: id });
  expect(sum).toContain('E2E summary');
  expect(mcp('search_history', { query: id })).toContain(id);
  expect(mcp('search_history', { query: 'synthetic', in_text: true })).toContain(id);
});

test('MCP get_result of a download-only video says so and offers no text', async ({ request }) => {
  const id = vid('nosubs');
  expect((await runOne(request, id, ['extract', 'download'])).status).toBe('partial');
  const out = mcp('get_result', { video_id: id });
  expect(out).toMatch(/download/i);
  expect(out).not.toMatch(/^ERROR/m);
});

test('MCP refuses a bad part name with a clear error', async () => {
  expect(mcp('get_result', { video_id: 'zzzzzzzzzzz', parts: ['nope'] })).toMatch(/ERROR: unknown part 'nope'/);
});
