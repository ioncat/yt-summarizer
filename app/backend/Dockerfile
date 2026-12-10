FROM python:3.12-slim

# Node.js: yt-dlp uses it to read YouTube pages; ffmpeg: speech to text and downloads
RUN apt-get update && apt-get install -y nodejs ffmpeg && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

EXPOSE 9010

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "9010"]
