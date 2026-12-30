# Built from the repository root (Railway: RAILWAY_DOCKERFILE_PATH=services/call-archie/Dockerfile).
FROM ghcr.io/astral-sh/uv:python3.13-bookworm-slim

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 PYTHONUNBUFFERED=1

# ffmpeg compresses call recordings; libgomp is what the local speech models run on.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg libgomp1 && rm -rf /var/lib/apt/lists/*

# This service has its own lock file and is not part of Archie's workspace.
COPY services/call-archie/pyproject.toml services/call-archie/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY services/call-archie/call_archie ./call_archie
COPY services/call-archie/page ./page
RUN uv sync --frozen --no-dev

CMD ["uv", "run", "--no-sync", "call-archie"]
