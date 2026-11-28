# Image du serveur claude-remote (Podman ou Docker).
#
#   podman build -t claude-remote .
#   podman run -d --name claude-remote -p 127.0.0.1:8790:8790 \
#     -v claude-remote-claude:/root/.claude -v claude-remote-data:/data \
#     -e CLAUDE_REMOTE_TOKEN=<mot-de-passe> claude-remote
#   podman exec -it claude-remote claude      # puis /login, une seule fois
#
# Dans le conteneur, Claude Code n'agit que sur le conteneur : pour piloter des machines, déclare-les
# en relais SSH (voir server/README.md). Les identifiants Claude restent dans le volume /root/.claude.

# 1. Interface web
FROM docker.io/library/node:22-bookworm-slim AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund --loglevel=error
COPY web/ ./
RUN npm run build

# 2. Serveur
FROM docker.io/library/python:3.12-slim-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends git openssh-client ca-certificates curl procps ripgrep \
 && rm -rf /var/lib/apt/lists/* \
 && pip install --no-cache-dir uv==0.11.32

ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never UV_PROJECT_ENVIRONMENT=/app/server/.venv
WORKDIR /app/server
COPY server/pyproject.toml server/uv.lock ./
RUN uv sync --locked --no-dev --no-install-project
COPY server/ ./
RUN uv sync --locked --no-dev
COPY --from=web /src/web/dist /app/web/dist

# Le Claude Agent SDK embarque Claude Code : la commande `claude` sert à se connecter (/login).
RUN ln -s "$(/app/server/.venv/bin/python -c 'import claude_agent_sdk, pathlib; print(pathlib.Path(claude_agent_sdk.__file__).parent / "_bundled" / "claude")')" /usr/local/bin/claude \
 && claude --version

# Toute la configuration de Claude Code (identifiants compris) dans un seul volume.
ENV PATH=/app/server/.venv/bin:$PATH \
    HOME=/root \
    CLAUDE_CONFIG_DIR=/root/.claude \
    CLAUDE_REMOTE_DB=/data/claude-remote.db
RUN mkdir -p /data /work /root/.claude && chmod 0700 /root/.claude
VOLUME ["/root/.claude", "/data"]
WORKDIR /work
EXPOSE 8790
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD curl -fsS http://127.0.0.1:8790/api/health || exit 1

# Écoute sur toutes les interfaces du conteneur : CLAUDE_REMOTE_TOKEN est alors obligatoire (le serveur
# refuse de démarrer sans). Publie le port sur 127.0.0.1 de l'hôte et passe par un tunnel SSH.
CMD ["claude-remote", "serve", "--host", "0.0.0.0", "--port", "8790"]
