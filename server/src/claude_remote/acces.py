"""Accès SSH aux machines, depuis le nœud de contact : la clé de l'app, la pose de cette clé avec le mot de
passe de la machine (une seule fois), le test de connexion et le terminal de secours.

- La clé de l'app (`cle_ssh`, ed25519) est créée au premier lancement à côté de la base. Toutes les
  commandes `ssh` de l'app l'utilisent, en plus des clés habituelles du compte.
- Poser la clé : on se connecte une fois avec le mot de passe, on ajoute la clé publique de l'app à
  `~/.ssh/authorized_keys`, et le mot de passe est oublié. Rien n'est gardé.
- Clés d'hôte : la première connexion à une machine enregistre sa clé dans `~/.ssh/known_hosts` (comme
  `ssh` avec `StrictHostKeyChecking=accept-new`). Ensuite, une clé différente bloque tout, avant que le
  mot de passe ne parte.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import re
import shlex
from collections.abc import AsyncIterator, Callable, Iterator, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import asyncssh

from .models import Machine, MachineCheck
from .relay import ssh_destination

# Ajoute la clé lue sur l'entrée standard, sans doublon, avec les droits attendus par sshd.
POSE_CLE = (
    "umask 077; mkdir -p ~/.ssh && k=$(cat) && touch ~/.ssh/authorized_keys && "
    '(grep -qxF "$k" ~/.ssh/authorized_keys || printf \'%s\\n\' "$k" >> ~/.ssh/authorized_keys)'
)
# Installation de claude-remote en mode relais, par le script publié du dépôt ; sudo sans mot de passe si besoin.
SCRIPT_INSTALLATION = "https://raw.githubusercontent.com/Alkatrazz24/claude-remote/main/scripts/installer.sh"
DOSSIER = r"^/[A-Za-z0-9._/-]{0,200}$"


def commande_installation(conteneur: bool = False, dossier: str | None = None) -> str:
    """La commande lancée sur la machine. `dossier` : où cloner claude-remote (sur l'hôte seulement)."""
    if dossier is not None and (not re.fullmatch(DOSSIER, dossier) or ".." in dossier.split("/")):
        raise AccesError(f"dossier d'installation invalide : {dossier}")
    options = ["--relais"]
    if conteneur:
        options.append("--conteneur")
    elif dossier:
        options += ["--dossier", shlex.quote(dossier)]
    return (
        f's=; [ "$(id -u)" = 0 ] || s="sudo -n"; curl -fsSL {SCRIPT_INSTALLATION} | $s bash -s -- {" ".join(options)}'
    )


# Versions de claude-remote et de Claude Code sur la machine ; « absent » si l'un manque.
VERSIONS = "claude-remote --version 2>/dev/null || echo absent; claude --version 2>/dev/null || echo absent"


class AccesError(Exception):
    pass


@dataclass
class Acces:
    """Ce qu'il faut à l'API pour joindre les machines : la commande ssh complète (`ssh_app`), la clé de
    l'app et le fichier des clés d'hôte."""

    ssh: list[str]
    cle: Path
    known_hosts: Path | None = None


def cle_app(dossier: str | Path) -> Path:
    """La clé privée de l'app, créée si besoin (et sa clé publique, `.pub`)."""
    privee = Path(dossier) / "cle_ssh"
    if not privee.is_file():
        privee.parent.mkdir(parents=True, exist_ok=True)
        cle = asyncssh.generate_private_key("ssh-ed25519", comment="claude-remote")
        cle.write_private_key(str(privee))
        with contextlib.suppress(OSError):  # sous Windows, les droits POSIX n'ont pas de sens
            os.chmod(privee, 0o600)
        cle.write_public_key(str(privee) + ".pub")
    return privee


def cle_publique(privee: Path) -> str:
    return Path(str(privee) + ".pub").read_text().strip()


def ssh_app(ssh: Sequence[str], cle: Path | None) -> list[str]:
    """La commande ssh de l'app : celle de la personne, plus la clé de l'app et l'acceptation de la clé
    d'hôte à la première connexion (une clé qui change reste refusée)."""
    extra = ["-i", str(cle)] if cle is not None else []
    return [*ssh, *extra, "-o", "StrictHostKeyChecking=accept-new"]


def rebond(machine: Machine, lookup: Callable[[str], Machine | None]) -> str | None:
    """Le rebond d'une machine : le sien, sinon la cible de son serveur."""
    if machine.ssh_via:
        return machine.ssh_via
    if machine.parent_id:
        parent = lookup(machine.parent_id)
        if parent is not None and parent.ssh_target:
            return parent.ssh_target
    return None


def decouper(dest: str) -> tuple[str | None, str, int]:
    """`utilisateur@hôte[:port]` → (utilisateur, hôte, port)."""
    user, _, reste = dest.rpartition("@")
    hote, port = reste, 22
    if reste.startswith("["):  # [IPv6]:port
        h, _, p = reste[1:].partition("]")
        hote, port = h, int(p[1:]) if p.startswith(":") else 22
    elif reste.count(":") == 1:
        h, _, p = reste.partition(":")
        hote, port = h, int(p)
    return (user or None), hote, port


async def verifier(ssh: Sequence[str], machine: Machine, via: str | None, secondes: float = 20) -> MachineCheck:
    """Se connecte avec les clés (jamais de mot de passe) et lit les versions installées."""
    if not machine.ssh_target:
        return MachineCheck(ok=False, erreur="pas de cible SSH")
    cmd = [*ssh, "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10"]
    if via:
        cmd += ["-J", via]
    cmd += ["--", ssh_destination(machine.ssh_target), VERSIONS]
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
        )
    except OSError as exc:
        return MachineCheck(ok=False, erreur=f"impossible de lancer {cmd[0]} : {exc.strerror or exc}")
    try:
        out, err = await asyncio.wait_for(proc.communicate(), secondes)
    except TimeoutError:
        proc.kill()
        return MachineCheck(ok=False, erreur="pas de réponse de la machine")
    if proc.returncode != 0:
        lignes = [x for x in err.decode(errors="replace").splitlines() if x.strip()]
        return MachineCheck(ok=False, erreur=lignes[-1] if lignes else f"ssh a échoué (code {proc.returncode})")
    lignes = [x.strip() for x in out.decode(errors="replace").splitlines() if x.strip()]
    versions = [None if x == "absent" else x for x in [*lignes, "absent", "absent"][:2]]
    return MachineCheck(ok=True, claude_remote=versions[0], claude_code=versions[1])


async def _cle_hote(
    hote: str, port: int, tunnel: asyncssh.SSHClientConnection | None, known_hosts: Path
) -> asyncssh.SSHKey:
    """La clé d'hôte de confiance : celle déjà connue (et la machine doit la présenter), ou, à la première
    connexion, celle qu'elle présente, enregistrée aussitôt."""
    connues: Sequence[asyncssh.SSHKey] = ()
    if known_hosts.is_file():
        connues = asyncssh.read_known_hosts(str(known_hosts)).match(hote, "", port)[0]
    algs = sorted({k.get_algorithm() for k in connues}) or ()
    cle = await asyncssh.get_server_host_key(
        hote, port, tunnel=tunnel if tunnel is not None else (), server_host_key_algs=algs
    )
    if cle is None:
        raise AccesError(f"{hote} n'a présenté aucune clé d'hôte")
    if connues:
        if not any(k.public_data == cle.public_data for k in connues):
            raise AccesError(
                f"la clé d'hôte de {hote} a changé depuis la dernière connexion : rien n'est envoyé. "
                "Vérifie la machine, puis retire l'ancienne clé de known_hosts."
            )
        return cle
    known_hosts.parent.mkdir(parents=True, exist_ok=True)
    nom = hote if port == 22 else f"[{hote}]:{port}"
    with known_hosts.open("a") as f:
        f.write(f"{nom} {cle.export_public_key('openssh').decode().strip()}\n")
    return cle


@contextlib.contextmanager
def _erreurs(refus: str) -> Iterator[None]:
    """Traduit les erreurs de connexion en `AccesError` lisibles."""
    try:
        yield
    except AccesError:
        raise
    except asyncssh.PermissionDenied as exc:
        raise AccesError(refus) from exc
    except TimeoutError as exc:
        raise AccesError("pas de réponse de la machine") from exc
    except (OSError, asyncssh.Error) as exc:
        raise AccesError(f"connexion impossible : {exc}") from exc


@contextlib.asynccontextmanager
async def _connecter(
    machine: Machine, via: str | None, cle: Path, known_hosts: Path | None, **auth: Any
) -> AsyncIterator[asyncssh.SSHClientConnection]:
    """Connexion à la machine, par son rebond s'il y en a un (joint avec la clé de l'app), clés d'hôte vérifiées.
    `auth` : comment s'authentifier sur la machine elle-même (mot de passe ou clé)."""
    if not machine.ssh_target:
        raise AccesError("pas de cible SSH")
    known_hosts = known_hosts or Path.home() / ".ssh" / "known_hosts"
    user, hote, port = decouper(machine.ssh_target)
    tunnel: asyncssh.SSHClientConnection | None = None
    try:
        if via:
            vuser, vhote, vport = decouper(via)
            vcle = await _cle_hote(vhote, vport, None, known_hosts)
            tunnel = await asyncssh.connect(
                vhote, vport, username=vuser, client_keys=[str(cle)], known_hosts=([vcle], [], []), agent_path=None
            )
        hcle = await _cle_hote(hote, port, tunnel, known_hosts)
        async with asyncssh.connect(
            hote,
            port,
            tunnel=tunnel if tunnel is not None else (),
            username=user,
            agent_path=None,
            known_hosts=([hcle], [], []),
            **auth,
        ) as conn:
            yield conn
    finally:
        if tunnel is not None:
            tunnel.close()


async def poser_cle(
    machine: Machine,
    via: str | None,
    password: str,
    cle: Path,
    known_hosts: Path | None = None,
    secondes: float = 20,
) -> None:
    """Ajoute la clé publique de l'app sur la machine, en se connectant une fois avec son mot de passe.
    Le rebond, lui, doit déjà accepter la clé de l'app (on pose la clé du serveur avant celle de ses nœuds)."""
    refus = "mot de passe refusé" + (" (ou clé de l'app refusée par le rebond)" if via else "")
    auth = {"password": password, "client_keys": None, "preferred_auth": ["password", "keyboard-interactive"]}
    with _erreurs(refus):
        async with asyncio.timeout(secondes), _connecter(machine, via, cle, known_hosts, **auth) as conn:
            r = await conn.run(POSE_CLE, input=cle_publique(cle) + "\n", check=False)
            if r.exit_status != 0:
                raise AccesError(f"la clé n'a pas pu être ajoutée : {str(r.stderr or '').strip() or r.exit_status}")


@contextlib.asynccontextmanager
async def terminal(
    machine: Machine,
    via: str | None,
    cle: Path,
    known_hosts: Path | None = None,
    taille: tuple[int, int] = (80, 24),
    secondes: float = 20,
) -> AsyncIterator[asyncssh.SSHClientProcess[str]]:
    """Un shell interactif sur la machine (terminal de secours), avec la clé de l'app. `taille` : (colonnes, lignes)."""
    async with contextlib.AsyncExitStack() as pile:
        with _erreurs("clé de l'app refusée : pose d'abord la clé sur cette machine"):
            async with asyncio.timeout(secondes):
                auth = {"client_keys": [str(cle)], "password": None, "preferred_auth": ["publickey"]}
                conn = await pile.enter_async_context(_connecter(machine, via, cle, known_hosts, **auth))
                proc = await conn.create_process(
                    term_type="xterm-256color", term_size=taille, stderr=asyncssh.STDOUT, encoding="utf-8"
                )
        pile.callback(proc.close)
        yield proc


@contextlib.asynccontextmanager
async def executer(
    machine: Machine, via: str | None, cle: Path, commande: str, known_hosts: Path | None = None, secondes: float = 20
) -> AsyncIterator[asyncssh.SSHClientProcess[str]]:
    """Lance une commande sur la machine (sans terminal), avec la clé de l'app ; sortie d'erreur mêlée à la sortie."""
    async with contextlib.AsyncExitStack() as pile:
        with _erreurs("clé de l'app refusée : pose d'abord la clé sur cette machine"):
            async with asyncio.timeout(secondes):
                auth = {"client_keys": [str(cle)], "password": None, "preferred_auth": ["publickey"]}
                conn = await pile.enter_async_context(_connecter(machine, via, cle, known_hosts, **auth))
                proc = await conn.create_process(commande, stderr=asyncssh.STDOUT, encoding="utf-8")
                proc.stdin.write_eof()  # rien à lire : la commande ne doit pas attendre l'entrée
        pile.callback(proc.close)
        yield proc
