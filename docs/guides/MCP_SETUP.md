# MCP server setup

Connect YT Summarizer to Claude Desktop, Claude Code or another MCP client. Then you can write "summarize this video" in the chat and get the result without opening the browser.

## Before you start

- The YT Summarizer backend is running on http://localhost:9010.
- You know the full path to the Python of the backend's virtual environment:
  - Windows: `C:/path/to/yt-summarizer/app/backend/.venv/Scripts/python.exe`
  - Linux / macOS: `/path/to/yt-summarizer/app/backend/.venv/bin/python`

## Claude Desktop

The app can write the configuration itself: **Settings → Connections**. Close Claude Desktop completely first.

To do it by hand, open the configuration file:

- Windows: `%APPDATA%\Claude\claude_desktop_config.json`
- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`

and add:

```json
{
  "mcpServers": {
    "yt-summarizer": {
      "command": "C:/path/to/yt-summarizer/app/backend/.venv/Scripts/python.exe",
      "args": ["C:/path/to/yt-summarizer/app/mcp_server.py"],
      "env": { "YT_SUMMARIZER_URL": "http://localhost:9010" }
    }
  }
}
```

Quit Claude Desktop completely and start it again.

## Claude Code

```bash
claude mcp add yt-summarizer -- /path/to/yt-summarizer/app/backend/.venv/bin/python /path/to/yt-summarizer/app/mcp_server.py
```

## Tools

| Tool | What it does |
|---|---|
| `process_video(url, language?)` | Extracts the subtitles. A video that was already processed is returned at once |
| `get_result(video_id, parts?, offset?, limit?)` | Returns chosen parts: `summary`, `transcript`, `cleaned`, `mindmap`, `status`. Long texts are read in pieces |
| `search_history(query?, limit?, in_text?)` | Searches titles and channels, or the words inside the texts |
| `run_cleanup(video_id)` | Runs the AI cleanup and waits for it |
| `run_summary(video_id)` | Runs the summary and waits for it |

Long jobs wait in the app's queue. If a call times out, the job is not lost: ask for `get_result(video_id, parts=["status"])` later.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `YT_SUMMARIZER_URL` | `http://localhost:9010` | Address of the backend |

## Problems

- **"Cannot connect to YT Summarizer"**: the backend is not running.
- **Cleanup or summary fails at once**: Ollama is not running, or no model is chosen in Settings.
- **The tools do not appear**: both paths must be absolute; then restart the client completely.
