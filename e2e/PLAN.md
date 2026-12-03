# e2e autotests: plan (step 1, plan only, no code yet)

Owner: QA role. Status: APPROVED by the owner 2026-12-02; built 2026-12-03 in three parts (37 API + 13 UI tests, about 2.5-3 min, no GPU, offline). Only `e2e/` is touched; `app/` is not edited.

**As built, differences from the plan below:** the fake yt-dlp is a C# exe (section 3); the frontend runs through a small Vite config in the run folder that imports the app's own `vite.config.ts` and changes only port, proxy target and `cacheDir`; speech-to-text gets `stt_cache_path` = an empty folder of the run and runs offline; the runtime stayed under 3 minutes, so no short-poll env var was needed.

## 1. Goal

`cd e2e && npm test` drives a **throwaway copy** of the app (own backend, own frontend, own DB, own uploads/downloads) through the critical paths with Playwright (UI) and Playwright's request client (API). Offline, no GPU, no real YouTube, no real Ollama. It never touches the owner's 3001/9010, `app/data/` or the live DB (rule 19).

## 2. Isolation (the safety core)

Facts read from the code:
- DB path: `DATABASE_PATH` (pydantic setting, relative to the backend's cwd). Seeds `ollama_url`, `ytdlp_path`, `cookies_path` into the DB **on first launch**, from `OLLAMA_URL`, `YTDLP_PATH`, `COOKIES_PATH`.
- Uploads, downloads and cookies folders are **hard-coded** as `<source file>/../../data/...` (`services/file_stt.py`, `services/downloader.py`, `routers/settings.py`). No env override.
- Frontend: `vite.config.ts` reads `FRONTEND_PORT` and `BACKEND_PORT` (process env wins over `.env`).

Approach (no app edits needed):
1. `globalSetup` makes `e2e/.run/<runid>/` and **copies `app/backend/` source** to `.run/<runid>/app/backend/`, excluding `.venv`, `data`, `*.db`, `*.sqlite*`, `*.log`, `__pycache__`, `.pytest_cache`. The data folders are `<source file>/../../data`, so the test's own data tree is `.run/<runid>/app/data/{db,uploads,downloads}`.
2. Starts the backend with the existing venv python: `app/backend/.venv/Scripts/python.exe -m uvicorn main:app --host 127.0.0.1 --port 9110` with `cwd` = the copy and env `DATABASE_PATH=../data/db/e2e.sqlite` (resolves to `.run/<runid>/app/data/db/`), `OLLAMA_URL=http://127.0.0.1:9199`, `YTDLP_PATH=<e2e fake yt-dlp>` (never empty: an empty setting falls back to the real `yt-dlp` on PATH), `COOKIES_PATH` inside the run tree, `YT_SUMMARIZER_LOG_DIR` inside the run tree. No `--reload`.
3. Starts the real frontend from `app/frontend` (read-only use): `FRONTEND_PORT=3101 BACKEND_PORT=9110 npx vite`, with Vite's cache dir pointed under `.run/<runid>/vite-cache` (`--cacheDir` / `cacheDir`), so nothing is written into the live `app/frontend`.
4. Ports 9110 / 3101 / 9199 are fixed by config, never 3001/9010/11434. If a port is busy, setup fails (never "adopts" a running server).
5. **Guards** (setup aborts, no test runs), by configured paths, not by the live app's state: the ports are not 3001/9010; `GET /api/settings` of the test backend shows the fake Ollama URL, the fake yt-dlp path and a DB path under `e2e/.run/`; every data folder the backend reports resolves under `e2e/.run/`. The live DB mtime is **not** compared (the owner's app may be running). Only the live `app/data/{uploads,downloads}` listings (names, sizes) are compared before and after, like `conftest.py`, and that check is skipped when the live server answers on 9010.
6. Teardown kills each started process **tree** (`taskkill /PID <pid> /T /F`) and deletes **only** `.run/<runid>/`; before deleting it asserts the resolved path is inside `e2e/.run/` and not a symlink or junction. `.run/` is gitignored. A failed run keeps the tree when `E2E_KEEP=1`.

Optional small app change (Developer, not me): an env var `YT_SUMMARIZER_DATA_DIR` read by the three `*_dir()` functions would replace the copy trick. Not required; the plan works without it.

## 3. Fakes (fast, offline)

| Real thing | Replacement | How |
|---|---|---|
| Ollama (`/api/tags`, `/api/chat`, `/api/generate`) | `fake-ollama.mjs` (node http server, :9199) | Returns a model list and short streamed answers for cleanup, summary and mind map; modes by magic words in the prompt or a control endpoint: slow (to test Stop), empty answer, HTTP 500. |
| yt-dlp | **As built (part 1):** one real executable, `fakes/FakeYtDlp.cs`, compiled at setup with the Windows .NET Framework `csc.exe` (ships with Windows; no package) into `.run/<runid>/bin/yt-dlp.exe` and set as `ytdlp_path`. The backend starts it with CreateProcess, so no cmd.exe ever reads the arguments (`&`, `\|`, `<`, `>` stay plain text; the mp4 format spec has `<=` too, which a `.cmd` would have broken). No `.cmd` fake. Every call is logged to `bin/calls.log` for the tests. | Answers metadata (`--print-json`), subtitles (a small `.vtt`), audio, and a download (a few KB `.mp4`). Scenario by a word in the id: `nosubs`, `fail`, `slowex`, `slowdl` (writes `.part`, sleeps), `slowllm`, `xss`. **Video ids are exactly 11 chars `[a-zA-Z0-9_-]`** (`helpers/api.ts` `vid()`), e.g. `nosubs_ne08`. Honors `--`. |
| ffmpeg / STT models | Not faked. Tests use a small synthetic sine WAV made by the system ffmpeg (named `e2e-<runid>-*.wav`). Real transcription is out of the default run; see section 7. |
| YouTube | Never contacted; the fake yt-dlp has no network. The `@net` group is a **separate run mode** (`npm run test:net`), not part of `npm test`, and uses only the owner-approved short videos. |

## 4. Test list (critical paths first)

**API (`tests/api`, ~35 tests, seconds each)**
- Health, settings read (no PUT of anything outside the test DB; allowed because the DB is ours), `/api/stt/models`.
- Process: add URL, bad URL rejected, duplicate, already processed, `--`-safe URL handling, add with Download flag, download-only for a processed video.
- Queue: counts, run to done (extract, cleanup, summary, mindmap via fake Ollama), Stop running item (skipped), cancel pending, retry failed, bulk actions, partial state, order.
- History: list, pagination, search, favorite toggle, bulk delete (our rows only).
- Result: fields and tabs data, stage table (`stages`), re-run a stage, Stop then reload.
- Downloads: file created in the test folder, `GET` and `HEAD` on the link, 404 after a Stop, link text data (format, quality).
- Local file upload via `POST /api/process/file` (WAV): accepted, base-name only, bad file type rejected, path in the name rejected, queue item created; file removed on delete.
- Security checks from CLAUDE.md: listens on 127.0.0.1, no path or program accepted from the request, model output escaped (mind map text with `<img onerror>`).
- MCP-visible API: the endpoints `app/mcp_server.py` calls (`process`, `result`, `history search`, cleanup, summary) answer with the fields it reads. Contract only; `app/tests` is not run (hard-coded 9010).

**UI (`tests/ui`, ~20 tests, Chromium, desktop 1280 + one 768 pass)**
- Home: add one URL, add many with per-URL report, Enter adds one link, checkboxes (STT, Full pipeline, Download), Local File tab.
- Queue page: live status, Cancel pending/running, Stop, Retry failed, Clean failed.
- History: list, search, favorite, select + bulk, open a result.
- Result page: tabs (text, summary, mind map), stage table rows and links, download link text, Stop, Re-extract (confirm handled by Playwright, not by pane tricks).
- Settings: General (download format and quality), Upload and Downloads storage sections (read, change in the test DB), model fields.
- Console and network: every UI test fails on a console error or a 5xx response, except listed expected ones.

**Smoke S1 to S8 (the old QA set)** are folded into the above as tagged tests (`@S1`..`@S8`) so a run reports them by name.

## 5. Data and naming

- All test videos are fake ids with prefix `e2e_`; all files `e2e-<runid>-*`; one fresh DB per run, so there is nothing to clean in the live system.
- Tests are independent (each makes its own items) and run in one worker for the UI group (one backend, one queue); API read-only tests may run in parallel.
- No test uses `page.route` to hide a real bug; fakes live only at the process boundary (yt-dlp, Ollama).

## 6. Run, runtime, layout

```
e2e/
  package.json   playwright.config.ts   globalSetup.ts   globalTeardown.ts   .gitignore (.run, test-results)
  fakes/         fake-ollama.mjs   FakeYtDlp.cs (compiled at setup)
  helpers/       api.ts (typed client)   waits.ts (poll until queue idle)   guards.ts   wav.ts
  tests/api/*.spec.ts   tests/ui/*.spec.ts
```
- **Owner-approval step (before any code that needs it):** `cd e2e && npm install && npx playwright install chromium` downloads about 150 MB. I run it only after the owner's explicit yes, stating package names and size. It is the only network use.
- Run: `cd e2e && npm test` (all, no `@net`), `npm run test:api`, `npm run test:ui`, `npm run test:stop` (Stop and cancel group), `npm run test:net` (separate, opt-in).
- Expected runtime: the queue worker sleeps about 5 s when idle, so every queue test waits for a poll cycle. With about 40 queue tests, budget **6-10 minutes** for the full run (setup about 10 s, API group 2-4 min, UI group 3-5 min). Mitigation: tests share a run where possible (queue several items at once, then assert each). If the owner wants about 3 minutes, the Developer adds a small env var for a short idle poll (the CTO routes that request); not assumed here.
- Exit code non-zero on any failure or guard breach. HTML report in `e2e/playwright-report/` (gitignored).

## 7. Out of scope (v1)

- Real Ollama quality, real yt-dlp against YouTube, real Whisper/Qwen transcription (an opt-in `@stt` group with the `tiny` model may come later if the model is already cached; never downloaded by tests).
- Mind map visual layout (needs a visible browser; the hidden pane never laid it out). Only the data and "no HTML injected" are checked.
- Docker, `start.vbs`, kill scripts, MCP server over stdio, performance and load, cross-browser (Chromium only), mobile layout beyond one 768 px pass.
- Backend and frontend unit tests (they stay in `app/backend/tests`, `app/frontend`).

## 8. Open points for the Reviewer and owner

1. Copy-the-source trick vs the one-line env var for the data dir (I prefer the copy now, the env var later).
2. The fake yt-dlp is Windows-only (csc.exe); a Linux twin is needed only for Linux CI (not planned).
3. The Developer's in-flight download-only History entry will change History, Result and Settings pages; UI selectors are written against visible text and roles, and the UI group is built after that work lands.
4. Commit policy: I commit only `e2e/`, never push; the CTO pushes.
