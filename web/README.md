# claude-remote — interface

L'interface web de claude-remote, une console d'administration : vue d'ensemble et alertes, un environnement
par cluster (tableau de bord, réseau, logiciels, services, graphe et documentation, équipe Claude, agents et
skills), machines et clés SSH, terminal de secours, sessions et arbre des sessions, catalogue de plugins et skills,
journal des actions, diagnostic de sécurité. React + TypeScript + Vite, thème clair et sombre, animations en CSS
et SVG (réduites si le système le demande). Présentation du produit : [README](../README.md).

Elle ne parle qu'au serveur claude-remote (`../server`), qui la sert une fois construite.

## Développer

```bash
cd claude-remote/web
npm ci
# dans un autre terminal : (cd ../server && uv run claude-remote serve --fake)
npm run dev          # http://localhost:5173, l'API est relayée vers le serveur sur :8790
```

## Vérifier

```bash
npm run lint && npm run typecheck
npm test             # composants (Vitest), sans navigateur
npm run build
npm run e2e          # parcours complets (Playwright) contre le vrai serveur avec le faux Claude
```

Les tests de bout en bout lancent eux-mêmes `claude-remote serve --fake` avec une base neuve :
rien n'est envoyé à Anthropic.

## Mot de passe

Si le serveur a un `CLAUDE_REMOTE_TOKEN`, l'interface le demande au premier accès et le garde dans
le navigateur. Ce n'est pas le mot de passe du compte Claude : l'app n'y a jamais accès.
