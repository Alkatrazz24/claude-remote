# claude-remote

Lance et suit des sessions **Claude Code** sur les machines d'un cluster, depuis une interface web,
avec **ton propre abonnement Claude** (aucune clé d'API).

- Une **session principale** (l'orchestrateur) répartit le travail en **sous-sessions** sur la bonne
  machine ; tu acceptes chaque lancement.
- Les **forks** copient l'historique d'une session pour essayer une autre piste sans toucher l'originale.
- L'**arbre des sessions** montre, en direct, qui a lancé quoi, où, et où en est chaque branche.

## Contenu

| Dossier | Rôle |
|---|---|
| [`server/`](server/README.md) | Serveur Python : API, base SQLite, pilotage de Claude Code (Claude Agent SDK), faux Claude pour les tests |
| [`web/`](web/README.md) | Interface React + TypeScript, servie par le serveur une fois construite |

## Essayer en local (faux Claude, rien n'est envoyé à Anthropic)

```bash
(cd web && npm ci && npm run build)
cd server && uv run claude-remote serve --fake      # http://127.0.0.1:8790
```
