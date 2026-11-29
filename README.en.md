# claude-remote

[Français](README.md) · **English**

An admin console, opened in your workstation's browser, that puts **Claude Code** to work on every machine of
your clusters, with **your own Claude subscription** (never an API key).

> The interface is in French for now.

![Overview: the clusters, what needs your attention and what Claude is doing](docs/captures/vue-ensemble.png)

## The idea

- **Everything starts from your workstation's browser.** You add your machines there, install SSH keys, open a
  Claude session on any machine, and approve what Claude wants to change. When Claude is not enough, a
  **fallback SSH terminal** opens in the same page.
- **Each server is the relay of its cluster.** Your workstation reaches each server over SSH; the server reaches
  its nodes. A server keeps its own Claude Code setup (skills, plugins, agents, documentation) and its knowledge of
  the cluster (network, software, services). Two clusters on networks that cannot see each other are managed from
  the same page.
- **Claude breaks nothing without you.** Every tool call goes through a guard: reading is free, anything that
  changes the machine waits for your approval, and irreversible actions (formatting a disk, `rm -rf /`, reading
  Claude credentials) are refused outright.
- **Your subscription, your credentials.** Claude Code runs with the account logged in on each machine. The app
  never reads, stores or sends those credentials, and refuses to start if an API key is set.

### The three kinds of machines

| Machine | Role | What gets installed |
|---|---|---|
| **Workstation** (client) | Your computer. It serves the interface and the main session, and reaches the servers over SSH. | claude-remote, Claude Code |
| **Server** | The relay of a cluster: reaches its nodes, keeps the cluster's Claude team, skills and documentation. | claude-remote and Claude Code, on the host or in a container |
| **Node** | A machine of the cluster, reached through its server. | nothing required; claude-remote and Claude Code to run Claude on it directly |

By default, a session "on a node" runs on its server, which acts on the node over SSH. When opening the session,
you can choose to run Claude on the node itself, with the skills and documentation you put there.

## What you can do

![A cluster: Claude team, load and heat map](docs/captures/cluster.png)

- **Overview.** All clusters, reachable machines, alerts to handle now (unreachable machine, failed service, full
  disk, security updates, reboot required) and requests waiting for approval.
- **Machines.** Add a server or a node in four steps (the machine, the SSH key, the check, the installation),
  install the app's key with the machine's password (once, never stored), install claude-remote and Claude Code on
  one or many machines at once, log Claude Code in with your subscription, open the fallback terminal.
- **SSH keys** (Settings › Security). The app's key and a bank of public keys, to add to or remove from the
  machines you pick.
- **One environment per cluster.** Dashboard, network, software, services (systemd, containers, ports),
  dependency graph and documentation, the server's agents, skills and `CLAUDE.md`.
- **A cluster's Claude team.** One dedicated session per domain (network, software, monitoring, storage, graph),
  which keeps its skills, the context you give it and its memory from one time to the next.
- **Sessions.** A main session splits the work into sub-sessions on the right machine; you approve each launch.
  Forks copy a session to try another approach; the session tree shows who started what, where, and how far each
  branch got. A closed session leaves a report, which can go into a dedicated Claude's memory.
- **Monitoring.** Every machine is read every minute, read-only: CPU, memory, disks, network, GPU, failed services,
  updates. Actions from the interface, all recorded in the action log: start or stop a service or a container,
  reboot the machine, install updates.
- **Plugins and skills.** A catalogue of skills, agents and plugins, to install on several machines at once.
- **Security.** A security check of a machine (exposed secrets, permissions, ports, SSH keys, accounts, updates),
  done by Claude in read-only mode.

![Machines: a workstation, a cluster (server and nodes) and a standalone machine](docs/captures/machines.png)

## Getting started

The full installation (workstation, server, node; on the host or in a container; Linux, macOS, Windows) is in
**[docs/installation.en.md](docs/installation.en.md)**. In short:

1. **On your workstation**: Git, [uv](https://docs.astral.sh/uv/), Node.js 22 and Claude Code, logged in with your
   subscription (`claude` then `/login`). Then:

   ```bash
   git clone https://github.com/Alkatrazz24/claude-remote && cd claude-remote
   cd web && npm ci && npm run build && cd ../server
   uv run claude-remote serve --contact workstation
   ```

   Open http://127.0.0.1:8790.
2. **In the interface, Machines screen** ("Machines"): "Ajouter une machine" (add a machine) for each server, then
   for its nodes. The wizard installs the SSH key, checks the connection and installs claude-remote (on the host or
   in a container).
3. On each server, **"Se connecter"** (log in) connects Claude Code with your subscription (open the link, log in,
   paste the code).
4. **"Nouvelle session"** (new session) on any machine, or **"Ouvrir"** (open) a member of a cluster's Claude team.

### Try it without installing anything else (demo)

A fake Claude and made-up machines; nothing is sent to Anthropic:

```bash
(cd web && npm ci && npm run build)
cd server && uv run claude-remote serve --fake      # http://127.0.0.1:8790
```

## Day-to-day use

- **An alert on the overview**: "Demander à Claude" (ask Claude) opens a session that inspects the machine
  read-only and proposes a fix; every command that changes something shows up under "À valider" (to approve).
- **Approving a request**: the card shows the tool, the command or the file change, and the guard's reason. Allow
  or deny unblocks the session.
- **Growing a server's setup**: the "Agents, skills et documentation" tab of its environment. Edit it yourself, or
  ask the server's Claude ("add the cluster's VLANs to the network agent"): its write goes through the guard, and
  the approval request shows the change.
- **When Claude is not enough**: "Terminal" opens an SSH shell on the machine with the app's key. The guard does
  not apply there: you are the one typing.
- **Several clusters**: each server shows up as an environment in the left bar. If each cluster already runs its
  own claude-remote, **client mode** groups them on your workstation
  (see [the installation guide](docs/installation.en.md#several-servers-already-installed-client-mode)).

## Security

- The interface listens on the machine itself only (`127.0.0.1`). Opening it to the network requires a password
  (`CLAUDE_REMOTE_TOKEN`). Other websites open in your browser can reach neither the API nor the terminals.
- No port is opened on the machines: everything goes over SSH, with the app's key (created on first start, next to
  the database).
- The guard runs on every machine where Claude runs; its approval requests come to your workstation. Claude Code
  settings on disk (hooks, permission rules) are not loaded, so nothing bypasses it.
- Details (in French): [server/README.md](server/README.md#garde-fou-et-demandes-daccord).

## Repository layout

| Folder | Role |
|---|---|
| [`server/`](server/README.md) | Python server: API, SQLite database, Claude Code driver (Claude Agent SDK), guard, SSH, monitoring |
| [`web/`](web/README.md) | React + TypeScript interface, served by the server once built |
| [`scripts/`](scripts/) | `installer.sh` (server and node), `outillage.sh` / `.ps1` (development tooling) |
| [`deploy/`](deploy/) | systemd unit for the container (Podman Quadlet) |
| [`docs/`](docs/) | [Installation](docs/installation.en.md), [end-to-end acceptance test](docs/recette.md) (French) |

## Development

```bash
cd server && uv sync && uv run pytest -q && uv run ruff check . && uv run mypy
cd web && npm ci && npm run lint && npm run typecheck && npm test && npm run build && npm run e2e
```

Tests only use a fake Claude: nothing is sent to Anthropic. Repository rules and Claude Code tooling (ponytail,
graphify, official plugins) are described in [CLAUDE.md](CLAUDE.md) (French). Code, comments and commits are in
French.

## License

[GPL-3.0](LICENSE)
