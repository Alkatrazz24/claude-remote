# CLAUDE.md

claude-remote : interface web + serveur qui pilotent Claude Code sur les machines d'un cluster, avec
l'abonnement Claude de la personne (jamais de clé d'API). Textes, commentaires et commits en français.

## Commandes

```bash
cd server && uv sync
uv run pytest -q                                   # tests (faux Claude)
uv run ruff check . && uv run ruff format --check . && uv run mypy

cd web && npm ci
npm run lint && npm run typecheck && npm test      # ESLint, TypeScript, Vitest
npm run build && npm run e2e                       # Playwright contre `serve --fake`
```

## Règles

- Rien n'est envoyé à Anthropic dans les tests : utiliser `FakeRunner` / `demo_runner`.
- Le serveur refuse de démarrer si `ANTHROPIC_API_KEY` ou `ANTHROPIC_AUTH_TOKEN` est défini.
- L'app ne lit, ne stocke ni ne transmet jamais les identifiants Claude.
- Tout outil hors lecture est refusé par le hook `PreToolUse` jusqu'aux demandes d'accord (jalon 5).
- Une PR par jalon ; la personne teste et fusionne.
