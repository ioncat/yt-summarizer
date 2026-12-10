# Quick start guide

## What you need

| Tool | Why |
|---|---|
| Python 3.12+ | the backend |
| Node.js 18+ | the frontend, and yt-dlp uses it to read YouTube pages |
| [ffmpeg](https://ffmpeg.org) on PATH | local files, speech to text, MP3 and MP4 downloads |
| [Ollama](https://ollama.com) | cleanup, summaries, mind maps and chat. Without it you still get transcripts |

yt-dlp is installed together with the backend.

## 1. Get the code

```bash
git clone https://github.com/ioncat/yt-summarizer.git
cd yt-summarizer
cp .env.example .env
```

The defaults in `.env` work for a local run.

## 2. Start the backend

```bash
cd app/backend
python -m venv .venv
.venv\Scripts\activate          # Linux / macOS: source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --host 127.0.0.1 --port 9010
```

Keep the virtual environment active: the app finds `yt-dlp` through it. The first install is large, because the speech-to-text engines bring PyTorch.

## 3. Start the frontend

In a second terminal:

```bash
cd app/frontend
npm install
npm run dev
```

Open http://localhost:3000.

On Linux and macOS, `make install` and then `make dev` do steps 2 and 3 in one go.

## 4. Choose a model

```bash
ollama pull qwen2.5:7b
```

Any instruction-following model works; multilingual models do better on texts that are not in English.

In the app open **Settings** and pick a model on the **AI Cleanup** and **Summarization** tabs. Without a model these stages do not run. The status bar shows whether Ollama answers.

## 5. YouTube cookies (when YouTube asks for a sign-in)

YouTube often refuses requests without cookies, with "sign in to confirm" or error 429.

1. Install the Chrome extension **Get cookies.txt LOCALLY**.
2. Open youtube.com, signed in, and export the cookies.
3. In the app: **Settings → General → Cookies path → Upload**.

The file gives access to your YouTube account. It stays in `app/data/`, which git ignores. Export it again when the errors come back.

## 6. Speech to text (optional)

Open **Settings → STT**, choose an engine and download a model: `small` is a good start, `large-v3` is more accurate and slower. Then use the **Local File** tab on the home page. A CUDA GPU is used when it is available, otherwise the CPU.

## Docker

```bash
cp .env.example .env        # then set OLLAMA_URL=http://host.docker.internal:11434
docker compose up --build
```

The frontend opens on http://localhost:3000. Both ports are published on `127.0.0.1` only. The database and uploads stay in `app/data/` on your machine. The images run speech to text on the CPU.

The local run above is the way the project is developed and tested; the Docker files get less attention.

## Next

- [User guide](USER_GUIDE.md): every feature and setting
- [MCP setup](MCP_SETUP.md): use it from Claude
