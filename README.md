# claude-remote

**Français** · [English](README.en.md)

Une console d'administration, ouverte dans le navigateur de ton poste, qui fait travailler **Claude Code** sur
toutes les machines de tes clusters, avec **ton abonnement Claude** (jamais de clé d'API).

![Vue d'ensemble : les clusters, ce qui demande ton attention et ce que fait Claude](docs/captures/vue-ensemble.png)

## L'idée

- **Tout part du navigateur de ton poste.** Tu y ajoutes tes machines, tu y poses les clés SSH, tu y ouvres une
  session Claude sur n'importe quelle machine, et tu y valides ce que Claude veut modifier. Si Claude ne suffit
  pas, un **terminal SSH de secours** s'ouvre dans la même page.
- **Chaque serveur est le relais de son cluster.** Ton poste joint chaque serveur par SSH ; le serveur joint ses
  nœuds. Un serveur garde sa propre configuration Claude Code (skills, plugins, agents, documentation) et sa
  connaissance du cluster (réseau, logiciels, services). Deux clusters sur des réseaux qui ne se voient pas se
  gèrent depuis la même page.
- **Claude ne casse rien sans toi.** Chaque outil passe par un garde-fou : la lecture est libre, tout ce qui
  modifie attend ton accord, et l'irréversible (formater un disque, `rm -rf /`, lire les identifiants Claude) est
  refusé sans appel.
- **Ton abonnement, tes identifiants.** Claude Code tourne avec le compte connecté sur chaque machine. L'app ne
  lit, ne garde et ne transmet jamais ces identifiants, et refuse de démarrer si une clé d'API est définie.

### Les trois types de machines

| Machine | Rôle | Ce qu'on y installe |
|---|---|---|
| **Poste** (client) | Ton ordinateur. Il sert l'interface et la session principale, et joint les serveurs par SSH. | claude-remote, Claude Code |
| **Serveur** | Le relais d'un cluster : il joint ses nœuds, garde l'équipe Claude, les skills et la documentation du cluster. | claude-remote et Claude Code, sur l'hôte ou en conteneur |
| **Nœud** | Une machine du cluster, jointe à travers son serveur. | rien d'obligatoire ; claude-remote et Claude Code pour y faire tourner Claude lui-même |

Par défaut, une session « sur un nœud » tourne sur son serveur, qui agit sur le nœud par SSH. À l'ouverture, tu
peux choisir de faire tourner Claude sur le nœud lui-même, avec les skills et la documentation que tu y mets.

## Ce que tu peux faire

![Un cluster : équipe Claude, charge et carte de chaleur](docs/captures/cluster.png)

- **Vue d'ensemble.** Tous les clusters, les machines joignables, les alertes à traiter maintenant (machine
  injoignable, service en échec, disque plein, mises à jour de sécurité, redémarrage requis) et les demandes à
  valider.
- **Machines.** Ajouter un serveur ou un nœud en quatre étapes (la machine, la clé SSH, la vérification,
  l'installation), poser la clé de l'app avec le mot de passe de la machine (une fois, jamais gardé), installer
  claude-remote et Claude Code sur une ou plusieurs machines d'un coup, connecter Claude Code avec ton abonnement,
  ouvrir le terminal de secours.
- **Clés SSH** (Paramètres › Sécurité). La clé de l'app et une banque de clés publiques, à poser ou retirer sur
  les machines choisies.
- **Un environnement par cluster.** Tableau de bord, réseau, logiciels, services (systemd, conteneurs, ports),
  graphe des dépendances et documentation, agents, skills et `CLAUDE.md` du serveur.
- **L'équipe Claude d'un cluster.** Une session dédiée par domaine (réseau, logiciels, monitoring, stockage,
  graphe), qui garde ses skills, le contexte que tu lui donnes et sa mémoire d'une fois sur l'autre.
- **Sessions.** Une session principale répartit le travail en sous-sessions sur la bonne machine ; tu acceptes
  chaque lancement. Les forks copient une session pour essayer une autre piste ; l'arbre des sessions montre qui
  a lancé quoi, où, et où en est chaque branche. Une session close laisse un compte rendu, qui peut entrer dans la
  mémoire d'un Claude dédié.
- **Supervision.** Chaque machine est relevée toutes les minutes, en lecture seule : CPU, mémoire, disques, réseau,
  GPU, services en échec, mises à jour. Actions possibles depuis l'interface, toutes notées dans le journal :
  démarrer ou arrêter un service ou un conteneur, redémarrer la machine, installer les mises à jour.
- **Plugins et skills.** Un catalogue de skills, d'agents et de plugins, à installer sur plusieurs machines d'un
  coup.
- **Sécurité.** Un diagnostic de sécurité d'une machine (secrets exposés, permissions, ports, clés SSH, comptes,
  mises à jour), fait par Claude en lecture seule.

![Machines : un poste, un cluster (serveur et nœuds) et une machine hors cluster](docs/captures/machines.png)

## Démarrer

L'installation complète (poste, serveur, nœud ; sur l'hôte ou en conteneur ; Linux, macOS, Windows) est dans
**[docs/installation.md](docs/installation.md)**. En bref :

1. **Sur ton poste** : Git, [uv](https://docs.astral.sh/uv/), Node.js 22 et Claude Code, connecté avec ton
   abonnement (`claude` puis `/login`). Puis :

   ```bash
   git clone https://github.com/Alkatrazz24/claude-remote && cd claude-remote
   cd web && npm ci && npm run build && cd ../server
   uv run claude-remote serve --contact poste
   ```

   Ouvre http://127.0.0.1:8790.
2. **Dans l'interface, écran Machines** : « Ajouter une machine » pour chaque serveur puis pour ses nœuds. L'assistant
   pose la clé SSH, vérifie la connexion et installe claude-remote (sur l'hôte ou en conteneur).
3. Sur chaque serveur, **« Se connecter »** connecte Claude Code avec ton abonnement (ouvre le lien, connecte-toi,
   colle le code).
4. **« Nouvelle session »** sur n'importe quelle machine, ou **« Ouvrir »** un membre de l'équipe Claude d'un cluster.

### Essayer sans rien installer d'autre (démo)

Un faux Claude et des machines inventées, rien n'est envoyé à Anthropic :

```bash
(cd web && npm ci && npm run build)
cd server && uv run claude-remote serve --fake      # http://127.0.0.1:8790
```

## Utiliser au quotidien

- **Une alerte dans la vue d'ensemble** : « Demander à Claude » ouvre une session qui examine la machine en
  lecture seule et propose une correction ; chaque commande qui modifie s'affiche dans « À valider ».
- **Valider une demande** : la carte montre l'outil, la commande ou le changement de fichier, et la raison du
  garde-fou. Autoriser ou refuser débloque la session.
- **Enrichir un serveur** : onglet « Agents, skills et documentation » de son environnement. Tu modifies toi-même,
  ou tu demandes au Claude du serveur (« ajoute les VLAN du cluster à l'agent réseau ») : son écriture passe par le
  garde-fou, et la demande d'accord montre le changement.
- **Quand Claude ne suffit pas** : « Terminal » ouvre un shell SSH sur la machine, avec la clé de l'app. Le
  garde-fou ne s'y applique pas : c'est toi qui tapes.
- **Plusieurs clusters** : chaque serveur apparaît comme un environnement dans la barre de gauche. Si chaque
  cluster a déjà son propre claude-remote, le **mode client** les regroupe sur ton poste
  (voir [l'installation](docs/installation.md#plusieurs-serveurs-déjà-installés-mode-client)).

## Sécurité

- L'interface n'écoute que sur la machine elle-même (`127.0.0.1`). Pour l'ouvrir sur le réseau, un mot de passe
  (`CLAUDE_REMOTE_TOKEN`) est obligatoire. Les autres sites ouverts dans ton navigateur n'atteignent ni l'API ni
  les terminaux.
- Aucun port n'est ouvert sur les machines : tout passe par SSH, avec la clé de l'app (créée au premier lancement,
  à côté de la base).
- Le garde-fou tourne sur chaque machine où tourne Claude ; ses demandes d'accord arrivent sur ton poste. Les
  réglages Claude Code du disque (hooks, règles d'autorisation) ne sont pas chargés : rien ne le contourne.
- Détails : [server/README.md](server/README.md#garde-fou-et-demandes-daccord).

## Contenu du dépôt

| Dossier | Rôle |
|---|---|
| [`server/`](server/README.md) | Serveur Python : API, base SQLite, pilotage de Claude Code (Claude Agent SDK), garde-fou, SSH, supervision |
| [`web/`](web/README.md) | Interface React + TypeScript, servie par le serveur une fois construite |
| [`scripts/`](scripts/) | `installer.sh` (serveur et nœud), `outillage.sh` / `.ps1` (outils de développement) |
| [`deploy/`](deploy/) | Service systemd du conteneur (Podman Quadlet) |
| [`docs/`](docs/) | [Installation](docs/installation.md), [recette de A à Z](docs/recette.md) |

## Développer

```bash
cd server && uv sync && uv run pytest -q && uv run ruff check . && uv run mypy
cd web && npm ci && npm run lint && npm run typecheck && npm test && npm run build && npm run e2e
```

Les tests n'utilisent qu'un faux Claude : rien n'est envoyé à Anthropic. Les règles du dépôt et l'outillage Claude
Code (ponytail, graphify, plugins officiels) sont décrits dans [CLAUDE.md](CLAUDE.md).

## Licence

[GPL-3.0](LICENSE)
