from pathlib import Path

from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    # Infrastructure — not user-facing, required to start the server
    backend_host: str = "127.0.0.1"
    backend_port: int = 9010
    debug: bool = True

    database_path: str = "../data/db/yt_summarizer.sqlite"

    cors_origins: list[str] = ["http://localhost:3000"]

    # Seed values — written to DB on first launch, then managed via web UI
    ollama_url: str = "http://localhost:11434"
    ytdlp_path: str = "yt-dlp"  # the one installed with requirements.txt (active venv)
    cookies_path: str = "../data/www.youtube.com_cookies.txt"

    subtitle_extraction_timeout: int = 30
    text_formatting_timeout: int = 10
    max_retries: int = 3

    class Config:
        env_file = Path(__file__).resolve().parents[2] / ".env"
        env_file_encoding = "utf-8"
        extra = "ignore"


settings = Settings()
