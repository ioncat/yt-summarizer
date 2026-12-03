// Safety checks of the e2e run (PLAN.md section 2). A failed guard stops the run before any test.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { LIVE_BACKEND_PORT, LIVE_DATA, LIVE_FRONTEND_PORT, RUN_ROOT, isInside } from './env';

export function portOpen(port: number, host = '127.0.0.1', timeoutMs = 700): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    const done = (v: boolean) => { s.destroy(); resolve(v); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

export async function assertTestPortsFree(ports: number[]): Promise<void> {
  for (const p of ports) {
    if (p === LIVE_BACKEND_PORT || p === LIVE_FRONTEND_PORT) throw new Error(`e2e guard: port ${p} is the owner's live app port`);
    if (await portOpen(p)) throw new Error(`e2e guard: port ${p} is busy; the run never adopts a running server. Free it and run again.`);
  }
}

export function assertUnderRun(label: string, p: string): void {
  if (!isInside(RUN_ROOT, p)) throw new Error(`e2e guard: ${label} ${p} is not inside ${RUN_ROOT}`);
}

/** Names and sizes of the live uploads/downloads folders (mtimes are left out: the owner's app may touch them). */
export function snapshotLive(): Record<string, [string, number][]> {
  const out: Record<string, [string, number][]> = {};
  for (const sub of ['uploads', 'downloads']) {
    const dir = path.join(LIVE_DATA, sub);
    out[sub] = fs.existsSync(dir)
      ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile())
          .map((e) => [e.name, fs.statSync(path.join(dir, e.name)).size] as [string, number]).sort()
      : [];
  }
  return out;
}

export function diffSnapshots(before: Record<string, [string, number][]>, after: Record<string, [string, number][]>): string {
  const lines: string[] = [];
  for (const sub of Object.keys(before)) {
    const b = new Map(before[sub]); const a = new Map(after[sub] || []);
    const added = [...a.keys()].filter((k) => !b.has(k));
    const removed = [...b.keys()].filter((k) => !a.has(k));
    const changed = [...a.keys()].filter((k) => b.has(k) && b.get(k) !== a.get(k));
    if (added.length || removed.length || changed.length) lines.push(`${sub}: added ${added}, removed ${removed}, changed ${changed}`);
  }
  return lines.join('; ');
}
