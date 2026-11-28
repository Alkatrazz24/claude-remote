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

## Installer sur une machine (Linux avec systemd)

Une commande, en root, sur la machine qui servira l'interface :

```bash
curl -fsSL https://raw.githubusercontent.com/Alkatrazz24/claude-remote/main/scripts/installer.sh | sudo bash
```

Le script installe uv (qui fournit Python 3.12) et Node.js 22 s'ils manquent, clone le dépôt dans
`/opt/claude-remote`, construit l'interface et le serveur, crée le mot de passe de l'interface dans
`/etc/claude-remote/env` (0600) et lance le service `claude-remote`. Le relancer met à jour l'installation.
Options : `--ref <commit>`, `--host`, `--port`, `--sans-service`, `--desinstaller` (voir `--help`).

Seule étape à la main, une fois : connecter Claude Code en root avec ton abonnement (`claude` puis `/login`).
Le script ne lit jamais ces identifiants.

Par défaut, l'interface n'écoute que sur la machine elle-même. Depuis ton poste :

```bash
ssh -L 8790:127.0.0.1:8790 root@<machine>
# puis http://127.0.0.1:8790, mot de passe : sudo grep CLAUDE_REMOTE_TOKEN /etc/claude-remote/env
```

## Essayer en local (faux Claude, rien n'est envoyé à Anthropic)

```bash
(cd web && npm ci && npm run build)
cd server && uv run claude-remote serve --fake      # http://127.0.0.1:8790
```
