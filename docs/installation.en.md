# Installing claude-remote

[Français](installation.md) · **English**

claude-remote installs on its own, with nothing but the tools listed here. Three kinds of machines:

| Machine | What it does | How to install it |
|---|---|---|
| **Workstation** (client) | Serves the interface in your browser, keeps the database and the app's SSH key, reaches the servers | [By hand](#1-the-workstation), Linux, macOS or Windows |
| **Server** | Relay of its cluster: reaches its nodes, keeps the cluster's Claude Code setup | [From the interface](#2-a-server), or [with the script](#installing-by-hand-with-the-script), on the host or in a container |
| **Node** | A machine of the cluster, reached through its server | [From the interface](#3-a-node), like a server; optional |

Every machine where Claude runs needs **Claude Code logged in with your subscription**. The app never reads,
stores or sends those credentials, and refuses to start if `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` is set
(Claude Code would bill the API instead of your subscription).

The interface is in French for now; button names are given in French below, with their meaning.

To check an installation end to end on real machines: [the acceptance test](recette.md) (French).

---

## 1. The workstation

### Requirements

- Git and OpenSSH (`ssh` ships with Windows 10 and later).
- [uv](https://docs.astral.sh/uv/getting-started/installation/), which provides Python 3.12.
- [Node.js 22](https://nodejs.org/) and npm.
- [Claude Code](https://docs.claude.com/en/docs/claude-code/setup), logged in once: `claude`, then `/login`.

| System | Install the requirements |
|---|---|
| Windows | `winget install Git.Git astral-sh.uv OpenJS.NodeJS.LTS` (Node 22 or later); `ssh` is already there |
| macOS | `brew install git uv node@22` |
| Linux | `git` and `curl` from your packages, `curl -LsSf https://astral.sh/uv/install.sh \| sh`, Node.js 22 |

Claude Code: `npm install -g @anthropic-ai/claude-code`, then `claude` and `/login` with your subscription.

### Install and run

Linux and macOS:

```bash
git clone https://github.com/Alkatrazz24/claude-remote && cd claude-remote
cd web && npm ci && npm run build && cd ../server
uv run claude-remote serve --contact workstation
```

Windows (PowerShell): one command per line, and `npm.cmd` instead of `npm` if the execution policy blocks
scripts (or `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`).

```powershell
git clone https://github.com/Alkatrazz24/claude-remote
cd claude-remote\web
npm.cmd ci
npm.cmd run build
cd ..\server
uv run claude-remote serve --contact workstation
```

Open **http://127.0.0.1:8790**. The server listens on your workstation only; without a password it accepts
loopback addresses only, and refuses WebSockets opened by other websites.

`--contact workstation` names the workstation in the interface (on first start only). The database
`claude-remote.db` and the app's SSH key (`cle_ssh`, `cle_ssh.pub`) are created next to it, in `server/` (elsewhere:
`--db`). Git ignores both.

### Update

```bash
git pull
cd web && npm ci && npm run build && cd ../server
uv run claude-remote serve --contact workstation
```

### Useful options

| Option | Role |
|---|---|
| `--db <file>` | the database (and, next to it, the app's key); variable `CLAUDE_REMOTE_DB` |
| `--port <n>` | interface port (8790) |
| `--ssh "ssh -i ~/.ssh/my_key"` | the ssh command to the machines, if you want another key than the app's |
| `--relay id=user@host[,via=user@server]` | declare a machine at startup, without the interface |
| `--host 0.0.0.0` | listen on the network: `CLAUDE_REMOTE_TOKEN` (the interface password) becomes mandatory |
| `--fake` | demo with a fake Claude and made-up machines: nothing is sent to Anthropic |

---

## 2. A server

A server is a Linux machine reachable over SSH from the workstation. Everything happens in the interface,
**Machines** screen → **Ajouter une machine** (add a machine) → **Serveur**:

1. **The machine**: its name and SSH access (`root@server-a`, or `admin@server-a:2222`).
2. **The SSH key**: the machine's password, once, to add the app's public key to `~/.ssh/authorized_keys`. It is
   never stored. You can also copy the public key yourself ("Copier la clé", copy the key) and skip this step.
3. **Check**: the app connects with its key and looks at what is installed.
4. **Installation**: claude-remote in relay mode, **on the host** or **in a container**, in the folder of your
   choice (`/opt/claude-remote` by default). The output shows live.

Then, on the server's row: **Se connecter** (log in) opens `claude auth login` in a terminal in the interface (open
the link, log in, paste the code). The "Claude Code" column then tells whether it is installed and logged in. If
it is missing, **Installer Claude Code** runs its official installer.

### On the host or in a container

| | On the host | In a container |
|---|---|---|
| What gets installed | uv, Node.js 22, claude-remote in `/opt/claude-remote`, the `claude-remote` command | only a container engine (Podman, or Docker if present); the image `ghcr.io/alkatrazz24/claude-remote:main` |
| What Claude sees | the whole machine, through the guard | the container, the host network and the account's SSH keys (read-only) |
| Claude credentials | the account's `~/.claude` | a `claude-remote-claude` volume |
| Agents, skills, `CLAUDE.md` | the account's `~/.claude` | on the host, mounted into the container |

Unattended installation (the **Installer** button, or several checked machines then **Installer sur N**) needs a
root login, or passwordless `sudo`. Otherwise the **Terminal** button opens a shell on the machine to do it by
hand.

### Installing by hand, with the script

As root, on the machine:

```bash
# Server or node driven over SSH (the command only, no interface, no service)
curl -fsSL https://raw.githubusercontent.com/Alkatrazz24/claude-remote/main/scripts/installer.sh | sudo bash -s -- --relais

# The same, inside the image (Podman or Docker)
curl -fsSL https://raw.githubusercontent.com/Alkatrazz24/claude-remote/main/scripts/installer.sh | sudo bash -s -- --relais --conteneur
```

Then Claude Code, once: `claude` then `/login` (in a container: `podman exec -it claude-remote claude`).

| Script option | Role |
|---|---|
| `--relais` | machine driven over SSH: the `claude-remote` command only, no interface, no service |
| `--conteneur` | with `--relais`: inside the image instead of on the host |
| `--dossier <path>` | another folder than `/opt/claude-remote` |
| `--ref <commit>` | a specific version (branch, tag or commit) |
| `--host`, `--port` | interface address and port (without `--relais`) |
| `--sans-service` | build only, no systemd service |
| `--desinstaller` | remove the service (database and code stay) |

Running the script again updates the installation.

---

## 3. A node

A node is attached to a server and reached **through it** (like `ssh -J`): it does not need to be reachable from
the workstation. **Machines** screen → **Ajouter une machine** → **Nœud**, then pick its server. The steps are the
same as for a server; the app's key is installed by going through the server.

Installing anything on a node is **optional**: by default, a session "on a node" runs on its server, which acts on
the node over SSH. The server must then reach its nodes with its own keys. To run Claude on the node itself (your
choice, when opening a session), install claude-remote and Claude Code there as on a server.

---

## A server with its own interface

If you would rather open a server's interface than the workstation's (a single cluster, or a machine that stays
on), install it in service mode:

```bash
curl -fsSL https://raw.githubusercontent.com/Alkatrazz24/claude-remote/main/scripts/installer.sh | sudo bash
```

The script installs uv and Node.js 22 if missing, clones the repository into `/opt/claude-remote`, builds the
interface and the server, creates the interface password in `/etc/claude-remote/env` (0600) and starts the
`claude-remote` service, which listens on the machine itself only. From your workstation:

```bash
ssh -L 8790:127.0.0.1:8790 root@server-a
# then http://127.0.0.1:8790; password: sudo grep CLAUDE_REMOTE_TOKEN /etc/claude-remote/env
```

Then log Claude Code in: Machines screen, **Tester** (test) then **Se connecter** on the server's row, or as root
`claude` then `/login`.

### In a container

The image is built from the `Containerfile` and published as `ghcr.io/alkatrazz24/claude-remote:main`:

```bash
podman run -d --name claude-remote -p 127.0.0.1:8790:8790 \
  -v claude-remote-claude:/root/.claude -v claude-remote-data:/data \
  -e CLAUDE_REMOTE_TOKEN="$(openssl rand -hex 24)" ghcr.io/alkatrazz24/claude-remote:main
podman exec -it claude-remote claude                      # then /login, once
podman exec claude-remote printenv CLAUDE_REMOTE_TOKEN    # interface password
```

As a systemd service: [`deploy/claude-remote.container`](../deploy/claude-remote.container) (Podman Quadlet),
password in `/etc/claude-remote/env`. Inside a container, Claude Code only acts on the container: to drive
machines (the host included), declare them in the Machines screen with an SSH key mounted on `/root/.ssh`.

---

## Several servers already installed (client mode)

If each cluster already runs its own claude-remote in service mode, client mode groups them on your workstation.
It has no database or session of its own: it opens an SSH tunnel to each server (with your keys and your
`~/.ssh/config`), reopens it if it drops, and shows their interfaces.

```bash
cd web && npm ci && npm run build && cd ../server
uv run claude-remote client --serveur cluster-a=root@server-a --serveur cluster-b=admin@server-b
# then http://127.0.0.1:8780: the "Serveurs" screen
```

A server already reachable directly (private network, VPN) is written `cluster-c=http://server-c:8790`. Each
server keeps its sessions, its guard and its password, which the browser remembers separately.

---

## Uninstalling

- **Workstation**: stop `claude-remote serve` and delete the clone (the database and the app's key are inside).
- **Server or node, on the host**: `sudo /opt/claude-remote/scripts/installer.sh --desinstaller`, then
  `rm -rf /opt/claude-remote /var/lib/claude-remote /etc/claude-remote`.
- **In a container**: `podman rm -f claude-remote` (or `docker`), then `podman volume rm claude-remote-claude
  claude-remote-data` to also erase the credentials and the database.
- The app's key stays in the machines' `~/.ssh/authorized_keys`: remove it from Paramètres › Sécurité › Clés SSH
  (Settings › Security › SSH keys), or by hand.

To start really from scratch (commands placed in `/usr/local/bin`, image, volumes): the "Repartir de zéro" part of
[the acceptance test](recette.md#0-repartir-de-zéro) (French).
