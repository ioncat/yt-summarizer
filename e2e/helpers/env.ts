// Fixed places and ports of the e2e run. Nothing here may point at the owner's live app (3001 / 9010 / app/data).
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

export const E2E_DIR = path.resolve(__dirname, '..');
export const REPO = path.resolve(E2E_DIR, '..');
export const RUN_ROOT = path.join(E2E_DIR, '.run');
export const STATE_FILE = path.join(RUN_ROOT, 'current.json');

export const LIVE_BACKEND_PORT = 9010;
export const LIVE_FRONTEND_PORT = 3001;
export const BACKEND_PORT = 9110;
export const FRONTEND_PORT = 3101;
export const OLLAMA_PORT = 9199;

export const LIVE_DATA = path.join(REPO, 'app', 'data');
export const VENV_PYTHON = path.join(REPO, 'app', 'backend', '.venv', 'Scripts', 'python.exe');
export const CSC = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
export const FAKE_MODEL = 'e2e-fake:latest';

export type RunState = {
  runId: string;
  runDir: string;
  dataDir: string;
  binDir: string;
  ytdlpExe: string;
  dbPath: string;
  mcpServer: string;
  logDir: string;
  backendUrl: string;
  ollamaUrl: string;
  /** Started processes, each with its Windows creation time: teardown kills a PID only if that time still matches. */
  procs: { pid: number; created: string }[];
  liveSnapshot: Record<string, [string, number][]> | null;
  /** app/frontend file names and sizes (without node_modules contents) before the UI run, compared at the end. */
  frontendSnapshot?: [string, number][];
};

export function readState(): RunState {
  return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as RunState;
}

/** The Windows creation time of a process (FILETIME, UTC) or '' when there is no such process. */
export function processCreated(pid: number): string {
  try {
    return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}"; if ($p) { $p.CreationDate.ToFileTimeUtc() }`],
    { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' }).trim();
  } catch { return ''; }
}

/** True when `child` is strictly inside `parent` (after resolving), never equal to it. */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}
