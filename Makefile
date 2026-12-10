# Detect OS
ifeq ($(OS),Windows_NT)
    PYTHON = .venv/Scripts/python
    PIP    = .venv/Scripts/pip
else
    PYTHON = .venv/bin/python
    PIP    = .venv/bin/pip
endif

.PHONY: dev backend frontend install clean help

# Default target
help:
	@echo "YT Summarizer - Available commands:"
	@echo ""
	@echo "  make dev        - Run backend + frontend together"
	@echo "  make backend    - Run backend only (FastAPI)"
	@echo "  make frontend   - Run frontend only (React)"
	@echo "  make install    - Install all dependencies"
	@echo "  make docker-up  - Start with Docker Compose (dev)"
	@echo "  make docker-down - Stop Docker containers"
	@echo "  make clean      - Remove generated files"
	@echo ""

# Run backend + frontend concurrently
dev:
	@echo "Starting YT Summarizer..."
	@$(MAKE) -j2 backend frontend

# Backend: FastAPI
backend:
	@echo "Starting backend on http://localhost:9010"
	cd app/backend && $(PYTHON) -m uvicorn main:app --reload --host 127.0.0.1 --port 9010

# Frontend: React
frontend:
	@echo "Starting frontend on http://localhost:3000"
	cd app/frontend && npm run dev

# Install all dependencies
install:
	@echo "Installing backend dependencies..."
	cd app/backend && python -m venv .venv && $(PIP) install -r requirements.txt
	@echo "Installing frontend dependencies..."
	cd app/frontend && npm install

# Docker
docker-up:
	docker compose -f docker-compose.dev.yml up --build

docker-down:
	docker compose -f docker-compose.dev.yml down

docker-prod:
	docker compose up --build

# Clean
clean:
	find . -type d -name __pycache__ -exec rm -rf {} +
	find . -type f -name "*.pyc" -delete
	rm -rf app/frontend/node_modules app/frontend/dist app/frontend/build
	rm -rf app/backend/.venv
