// Stops what the setup started (process trees) and deletes only this run's folder under e2e/.run/.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { RUN_ROOT, STATE_FILE, isInside, processCreated, readState } from './helpers/env';
import { diffSnapshots, snapshotLive } from './helpers/guards';

export default async function globalTeardown(): Promise<void> {
  if (!fs.existsSync(STATE_FILE)) return;
  const state = readState();
  for (const { pid, created } of [...(state.procs ?? [])].reverse()) {
    const now = processCreated(pid);
    if (!now) continue;                                          // already gone
    if (!created || now !== created) {                           // the PID now belongs to another process: never kill it
      console.warn(`e2e teardown: PID ${pid} is not the process this run started (created ${now}, expected ${created}); left alone`);
      continue;
    }
    try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'pipe' }); } catch { /* ended meanwhile */ }
  }
  await new Promise((r) => setTimeout(r, 800));                 // let Windows release the DB and log files

  let liveError = '';
  if (state.liveSnapshot) {
    const diff = diffSnapshots(state.liveSnapshot, snapshotLive());
    if (diff) liveError = `e2e guard: the live app/data changed during the run: ${diff}`;
  }

  if (process.env.E2E_KEEP === '1') {
    console.log(`e2e: kept ${state.runDir}`);
  } else {
    if (!isInside(RUN_ROOT, state.runDir)) throw new Error(`e2e teardown: refusing to delete ${state.runDir}: not inside ${RUN_ROOT}`);
    if (fs.lstatSync(state.runDir).isSymbolicLink()) throw new Error(`e2e teardown: refusing to delete ${state.runDir}: it is a link`);
    fs.rmSync(state.runDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 });
  }
  fs.rmSync(STATE_FILE, { force: true });
  if (liveError) throw new Error(liveError);
}
