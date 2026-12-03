// Starts a throwaway copy of YT Summarizer for the tests (PLAN.md section 2):
// own backend source copy, own data folder, own DB, fake Ollama, fake yt-dlp, test ports only.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  BACKEND_PORT, CSC, E2E_DIR, FAKE_MODEL, FRONTEND_PORT, LIVE_BACKEND_PORT, OLLAMA_PORT, REPO, RUN_ROOT, STATE_FILE,
  VENV_PYTHON, processCreated, type RunState,
} from './helpers/env';
import { assertTestPortsFree, assertUnderRun, portOpen, snapshotFrontend, snapshotLive } from './helpers/guards';

const COPY_EXCLUDE_DIRS = new Set(['.venv', 'venv', 'data', '__pycache__', '.pytest_cache', 'node_modules']);
const COPY_EXCLUDE_FILE = /\.(db|sqlite\d?|sqlite-wal|sqlite-shm|log|pyc)$|\.sqlite/i;

async function waitHttp(url: string, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;
  let last = '';
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.ok) return; last = `HTTP ${r.status}`; } catch (e) { last = String(e); }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`e2e setup: ${what} did not answer at ${url} within ${ms} ms (${last})`);
}

function startProcess(cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; log: string }): number {
  const fd = fs.openSync(opts.log, 'a');
  const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, stdio: ['ignore', fd, fd], windowsHide: true });
  if (!child.pid) throw new Error(`e2e setup: could not start ${cmd}`);
  child.unref();
  return child.pid;
}

export default async function globalSetup(): Promise<void> {
  // A state file left by a hard-killed run names PIDs that Windows may have reused: forget it before anything else, so a run
  // that stops at a guard below never hands old PIDs to the teardown. (Leftover processes still hold their ports: the guard sees it.)
  if (fs.existsSync(STATE_FILE)) fs.rmSync(STATE_FILE, { force: true });
  // the UI group needs the frontend; a run of the API project alone skips it
  const projects = process.argv.flatMap((a, i, all) =>
    a.startsWith('--project=') ? [a.slice('--project='.length)] : a === '--project' ? [all[i + 1]] : []);
  const withUi = projects.length === 0 || projects.includes('ui');
  await assertTestPortsFree(withUi ? [BACKEND_PORT, OLLAMA_PORT, FRONTEND_PORT] : [BACKEND_PORT, OLLAMA_PORT]);
  if (!fs.existsSync(VENV_PYTHON)) throw new Error(`e2e setup: backend venv python not found at ${VENV_PYTHON}`);
  if (!fs.existsSync(CSC)) throw new Error(`e2e setup: csc.exe not found at ${CSC} (needed to build the fake yt-dlp)`);

  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const runDir = path.join(RUN_ROOT, runId);
  const backendDir = path.join(runDir, 'app', 'backend');
  const dataDir = path.join(runDir, 'app', 'data');        // = <copied source>/../../data, where the app's folders resolve
  const binDir = path.join(runDir, 'bin');
  const logDir = path.join(runDir, 'logs');
  for (const p of [runDir, backendDir, dataDir, binDir, logDir]) assertUnderRun('folder', p);
  for (const sub of ['db', 'uploads', 'downloads']) fs.mkdirSync(path.join(dataDir, sub), { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });

  // 1. the backend source, without venv, data, caches, databases or logs
  const src = path.join(REPO, 'app', 'backend');
  fs.cpSync(src, backendDir, {
    recursive: true,
    filter: (p) => {
      const rel = path.relative(src, p);
      if (!rel) return true;
      const parts = rel.split(path.sep);
      if (parts.some((x) => COPY_EXCLUDE_DIRS.has(x))) return false;
      return !COPY_EXCLUDE_FILE.test(path.basename(p));
    },
  });

  // the MCP server file too (the tests call its tools against the test backend; never the live one)
  const mcpServer = path.join(runDir, 'app', 'mcp_server.py');
  fs.copyFileSync(path.join(REPO, 'app', 'mcp_server.py'), mcpServer);

  // 2. the fake yt-dlp: a real exe, so no cmd.exe reads its arguments
  const ytdlpExe = path.join(binDir, 'yt-dlp.exe');
  execFileSync(CSC, ['-nologo', `-out:${ytdlpExe}`, path.join(E2E_DIR, 'fakes', 'FakeYtDlp.cs')], { stdio: 'pipe' });

  // 3. live listings, compared at the end (only when the owner's app is not running: it may write there itself)
  const liveSnapshot = (await portOpen(LIVE_BACKEND_PORT)) ? null : snapshotLive();

  const procs: RunState['procs'] = [];
  const track = (pid: number) => {
    const created = processCreated(pid);
    if (!created) {
      // no creation time (the process ended, or the lookup failed): stop it now, just after its start, so it is never left running
      try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'pipe' }); } catch { /* already gone */ }
      throw new Error(`e2e setup: could not read the start time of process ${pid}; it was stopped (see ${logDir})`);
    }
    procs.push({ pid, created });
  };
  const ollamaUrl = `http://127.0.0.1:${OLLAMA_PORT}`;
  const backendUrl = `http://127.0.0.1:${BACKEND_PORT}`;
  const dbPath = path.join(dataDir, 'db', 'e2e.sqlite');
  const state: RunState = { runId, runDir, dataDir, binDir, ytdlpExe, dbPath, mcpServer, logDir, backendUrl, ollamaUrl, procs, liveSnapshot };
  const save = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  save();

  // 4. fake Ollama
  track(startProcess(process.execPath, [path.join(E2E_DIR, 'fakes', 'fake-ollama.mjs'), String(OLLAMA_PORT)],
    { cwd: runDir, env: { ...process.env }, log: path.join(logDir, 'fake-ollama.log') }));
  save();
  await waitHttp(`${ollamaUrl}/api/tags`, 10000, 'fake Ollama');

  // 5. the backend copy. The copied config.py reads <runDir>/.env, which does not exist, so the owner's .env is never read.
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_PATH: dbPath,
    OLLAMA_URL: ollamaUrl,
    YTDLP_PATH: ytdlpExe,
    COOKIES_PATH: path.join(dataDir, 'cookies.txt'),
    YT_SUMMARIZER_LOG_DIR: logDir,
    BACKEND_PORT: String(BACKEND_PORT),
    PYTHONDONTWRITEBYTECODE: '1',
    // speech-to-text never downloads a model and never reads the owner's model cache: an empty cache in the run folder, offline
    HF_HOME: path.join(runDir, 'hf-cache'),
    HF_HUB_OFFLINE: '1',
    TRANSFORMERS_OFFLINE: '1',
  };
  track(startProcess(VENV_PYTHON, ['-m', 'uvicorn', 'main:app', '--host', '127.0.0.1', '--port', String(BACKEND_PORT)],
    { cwd: backendDir, env, log: path.join(logDir, 'backend.log') }));
  save();
  await waitHttp(`${backendUrl}/api/health`, 60000, 'test backend');

  // 6. guards on what the running test backend really uses
  const settings = await (await fetch(`${backendUrl}/api/settings`)).json();
  if (settings.app?.ollama_url !== ollamaUrl) throw new Error(`e2e guard: test backend ollama_url is ${settings.app?.ollama_url}`);
  if (path.resolve(settings.app?.ytdlp_path || '') !== path.resolve(ytdlpExe)) throw new Error(`e2e guard: test backend ytdlp_path is ${settings.app?.ytdlp_path}`);
  if (!fs.existsSync(dbPath)) throw new Error(`e2e guard: the test DB was not created at ${dbPath}`);
  assertUnderRun('database', dbPath);

  // 7. models for the LLM stages (in the test DB only, checked above)
  for (const stage of ['cleanup', 'summarization']) {
    const r = await fetch(`${backendUrl}/api/settings/${stage}`, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: FAKE_MODEL, system_prompt: null, user_prompt_template: null }),
    });
    if (!r.ok) throw new Error(`e2e setup: could not set the ${stage} model: HTTP ${r.status} ${await r.text()}`);
  }

  // 7b. speech-to-text model cache: an explicit empty folder of the run. With stt_cache_path empty the app would use
  // ~/.cache/huggingface/hub (the owner's cache): HF_HOME does not change that. Set it, then check the backend reports it.
  const sttCache = path.join(runDir, 'hf-cache');
  fs.mkdirSync(sttCache, { recursive: true });
  const put = await fetch(`${backendUrl}/api/settings/app`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stt_cache_path: sttCache }),
  });
  if (!put.ok) throw new Error(`e2e setup: could not set stt_cache_path: HTTP ${put.status}`);
  const reported = (await (await fetch(`${backendUrl}/api/settings`)).json()).app?.stt_cache_path;
  if (!reported || path.resolve(reported) !== path.resolve(sttCache)) throw new Error(`e2e guard: test backend stt_cache_path is ${reported}`);
  assertUnderRun('speech-to-text cache', reported);

  // 8. the frontend (UI tests): the app's own Vite and vite.config.ts, run through a small config of the run that changes only
  // the port, the proxy target and the cache folder. Vite bundles that config next to itself (in the run folder), so nothing is
  // written into app/frontend; the run checks that at the end (frontendSnapshot).
  if (withUi) {
    const frontend = path.join(REPO, 'app', 'frontend');
    const viteBin = path.join(frontend, 'node_modules', 'vite', 'bin', 'vite.js');
    if (!fs.existsSync(viteBin)) throw new Error(`e2e setup: Vite not found at ${viteBin} (run npm install in app/frontend)`);
    const cacheDir = path.join(runDir, 'vite-cache');
    const configFile = path.join(runDir, 'vite.e2e.config.mjs');
    assertUnderRun('Vite cache', cacheDir);
    const fwd = (p: string) => JSON.stringify(p.split(path.sep).join('/'));
    fs.writeFileSync(configFile, `// written by e2e/global-setup.ts for run ${runId}
import appConfig from ${fwd(path.join(frontend, 'vite.config.ts'))};
export default async (env) => {
  const c = typeof appConfig === 'function' ? await appConfig(env) : appConfig;
  return {
    ...c,
    root: ${fwd(frontend)},
    cacheDir: ${fwd(cacheDir)},
    clearScreen: false,
    server: { ...(c.server || {}), host: '127.0.0.1', port: ${FRONTEND_PORT}, strictPort: true, hmr: false,
              proxy: { '/api': 'http://127.0.0.1:${BACKEND_PORT}' } },
  };
};
`);
    state.frontendSnapshot = snapshotFrontend(frontend);
    save();
    track(startProcess(process.execPath, [viteBin, '--config', configFile],
      { cwd: runDir, env: { ...process.env, FRONTEND_PORT: String(FRONTEND_PORT), BACKEND_PORT: String(BACKEND_PORT) },
        log: path.join(logDir, 'vite.log') }));
    save();
    await waitHttp(`http://127.0.0.1:${FRONTEND_PORT}/`, 60000, 'test frontend (Vite)');
    const viaProxy = await (await fetch(`http://127.0.0.1:${FRONTEND_PORT}/api/settings`)).json();
    if (viaProxy.app?.ollama_url !== ollamaUrl) throw new Error('e2e guard: the test frontend does not proxy to the test backend');
  }
}
