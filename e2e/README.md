# End-to-end tests

Playwright tests of the whole app: the API and the web pages. They run offline, without a GPU, a model or YouTube, and never touch your own data.

## How it stays isolated

- The setup copies the backend to `e2e/.run/<run id>/` and starts the copy there, with its own database, uploads and downloads.
- It uses its own ports: backend 9110, frontend 3101, fake Ollama 9199. If one is busy, the run stops.
- Two fakes replace the outside world: `fakes/fake-ollama.mjs` answers like Ollama, `fakes/FakeYtDlp.cs` like yt-dlp.
- Guards check the ports, the paths and the settings of the copy before the first test. If anything points at the real app, no test runs.
- The teardown stops every process it started and deletes only its own run folder. A failed run keeps its folder, so you can read the logs.

## Run

The backend's virtual environment (`app/backend/.venv`) and `app/frontend/node_modules` must exist. The fake yt-dlp is compiled with the .NET Framework compiler that ships with Windows, so this suite runs on Windows only.

```bash
cd e2e
npm install
npx playwright install chromium
npm test              # everything
npm run test:api      # API only
npm run test:ui       # web pages only
```

A full run takes about three minutes. The HTML report is written to `e2e/playwright-report/`.
