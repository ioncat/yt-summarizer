# YT Summarizer

Turns any YouTube video or local recording into a clean transcript, a short summary and a mind map, and lets you ask questions about it. Everything runs on your own computer with a local LLM. Use it in the browser, or straight from Claude through its MCP server.

## Watch or skip

Video is expensive to evaluate:

- a 10-minute video can take 10 minutes just to judge;
- titles and thumbnails rarely show the real substance;
- intros, pacing, filler and repetition add cognitive load.

YT Summarizer turns that guess into a quick, informed decision: read the core idea first, then decide whether the full video deserves your time. It works for your own recordings, podcasts and lectures too.

<img src="docs/screenshots/yt-main.png" width="800" alt="Main screen: add a link and choose what to run">

<img src="docs/screenshots/yt-summary.png" width="800" alt="Result page: the summary of a video, with the chat bar">

<img src="docs/screenshots/yt-diagram.png" width="800" alt="Result page: the mind map of a video">

## How it works

```mermaid
flowchart LR
    URL([YouTube link]) --> E["Subtitles<br>yt-dlp"]
    FILE([Local audio or video]) --> W["Speech to text<br>Whisper or Qwen3-ASR"]
    E --> F["Paragraphs<br>and chapters"]
    W --> F
    F --> C["AI cleanup"]
    C --> S["Summary"]
    S --> M["Mind map"]
    S --> Q["Chat"]
```

Every stage is one step of a single durable queue. Its output is stored separately in SQLite and shown in its own tab, so any stage can be repeated without redoing the others.

Long texts need a different approach than short ones, so the app picks the mode itself:

| Text | Mode | What you get |
|---|---|---|
| Under 24,000 characters | Single pass | 5 to 7 bullet points |
| Longer, no chapters | Map-Reduce | Thematic sections, condensed |
| Longer, with chapters | Full Extract | Every chapter kept, nothing merged away |

## Features

- **Local AI** through [Ollama](https://ollama.com): no API keys, no cloud
- **Speech to text** for MP3, MP4, WAV, MKV and more, on GPU or CPU
- **Queue**: one link or a list, live progress, stop, retry, resume after a restart
- **Chapters** from the video are kept through cleanup and summary
- **Mind map** generated from the summary
- **Chat** about the video, with the full text as context
- **Benchmark**: 2 to 4 models side by side on the same text
- **History** with search by title, channel or words inside the texts
- **Download** of video (MP4) or audio (MP3)
- **MCP server**: Claude and other AI agents work with your videos directly, see below

## Use it from Claude (MCP)

The app includes an MCP server, so Claude Desktop, Claude Code or any other MCP client can use it as a tool. Ask in plain words:

- "Is this video worth watching?", with a link to it
- "Which of my saved videos talk about pricing? Show the exact place."
- "Summarize it with my local model."

| Tool | What it does |
|---|---|
| `process_video` | extracts the transcript of a YouTube video |
| `get_result` | returns the summary, transcript, cleaned text or mind map, long texts in pieces |
| `search_history` | finds saved videos by title, channel or words inside the texts |
| `run_cleanup` | cleans the transcript with the local LLM |
| `run_summary` | writes the summary with the local LLM |

What the agent reads goes to its own model, so a cloud agent such as Claude sees the texts you ask it about.

Claude Desktop is connected in one click: **Settings → Connections**. For other clients see [MCP setup](docs/guides/MCP_SETUP.md).

## Quick start

You need Python 3.12+, Node.js 18+, [ffmpeg](https://ffmpeg.org) and [Ollama](https://ollama.com) with at least one model.

```bash
git clone https://github.com/ioncat/yt-summarizer.git
cd yt-summarizer
cp .env.example .env

# terminal 1: backend, http://localhost:9010
cd app/backend
python -m venv .venv
.venv\Scripts\activate          # Linux / macOS: source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --host 127.0.0.1 --port 9010

# terminal 2: frontend, http://localhost:3000
cd app/frontend
npm install
npm run dev
```

Then open http://localhost:3000, go to **Settings** and choose a model for cleanup and for summaries.

- [Quick start guide](docs/guides/quick-start-guide.md): the same with YouTube cookies, speech to text and Docker
- [User guide](docs/guides/USER_GUIDE.md): every feature and setting, troubleshooting, FAQ
- [MCP setup](docs/guides/MCP_SETUP.md): connect it to Claude
- [System behavior](docs/engineering/system-behavior.md): pipeline and state diagrams

## Tech stack

| Part | Technology |
|---|---|
| Frontend | React, TypeScript, Vite, Tailwind CSS |
| Backend | Python, FastAPI, SQLAlchemy (async) |
| Storage | SQLite |
| LLM | Ollama |
| Video | yt-dlp, ffmpeg |
| Speech to text | faster-whisper, Qwen3-ASR |
| Agents | MCP server (stdio) |

```
app/backend/        API, the queue worker, all processing stages, tests
app/frontend/       the web app and its tests
app/mcp_server.py   the MCP server
app/data/           your data: database, uploads, cookies (never committed)
e2e/                end-to-end tests
tools/              database backup and diagnostics
```

The API is described at http://localhost:9010/docs while the backend runs.

## Tests

```bash
cd app/backend && python -m pytest -q          # backend
cd app && python -m pytest -q tests            # MCP server
cd app/frontend && npm test                    # frontend
cd e2e && npm install && npm test              # end to end, Windows; see e2e/README.md
```

None of them needs a GPU, a model or YouTube, and none touches your data.

## Privacy and safety

- The backend listens on `127.0.0.1` only. It has no sign-in: do not expose it to a network.
- Your texts stay on your computer, unless you connect a cloud agent through MCP. The app goes online for the video you asked for, for the models you download, to check for a newer yt-dlp, and for its web fonts (Google Fonts).
- Your cookies file gives access to your YouTube account. It stays in `app/data/`, which git ignores.
- Use the tool for content you have the right to access, within the terms of the site it comes from.

## Related

**[llm-onpage-summarizer](https://github.com/ioncat/llm-onpage-summarizer)**: summarize any web page with a local LLM, right in the browser.

## License

[MIT](LICENSE)
