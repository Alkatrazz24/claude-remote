"""Accès SSH aux machines, depuis le nœud de contact : la clé de l'app, la pose de cette clé avec le mot de
passe de la machine (une seule fois), le test de connexion et le terminal de secours.

- La clé de l'app (`cle_ssh`, ed25519) est créée au premier lancement à côté de la base. Toutes les
  commandes `ssh` de l'app l'utilisent, en plus des clés habituelles du compte.
- Poser la clé : on se connecte une fois avec le mot de passe, on ajoute la clé publique de l'app à
  `~/.ssh/authorized_keys`, et le mot de passe est oublié. Rien n'est gardé.
- Clés d'hôte : la première connexion à une machine enregistre sa clé dans `~/.ssh/known_hosts` (comme
  `ssh` avec `StrictHostKeyChecking=accept-new`). Ensuite, une clé différente bloque tout, avant que le
  mot de passe ne parte.
- Atelier : les agents, skills et la documentation Claude Code d'un serveur se lisent et s'écrivent par SFTP,
  dans `~/.claude/agents`, `~/.claude/skills` et `~/.claude/CLAUDE.md`, et nulle part ailleurs (jamais les
  identifiants Claude, qui sont dans le même dossier). La mémoire que Claude Code tient sur la machine
  (`~/.claude/projects/*/memory/*.md`) se lit aussi, sans jamais s'écrire d'ici.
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

from .etat_claude import ETAT, analyser
from .models import NOM_ATELIER, Atelier, AtelierItem, Conteneur, Machine, MachineCheck, Service, Services
from .relay import option_rebond, ssh_destination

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
    """Se connecte avec les clés (jamais de mot de passe), lit les versions installées et si Claude Code est
    connecté."""
    if not machine.ssh_target:
        return MachineCheck(ok=False, erreur="pas de cible SSH")
    cmd = [*ssh, "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", *option_rebond(ssh, via)]
    cmd += ["--", ssh_destination(machine.ssh_target), ETAT]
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
    return analyser(out.decode(errors="replace"))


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


async def poser_cle_par_rebond(
    machine: Machine, via: str, cle: Path, known_hosts: Path | None = None, secondes: float = 30
) -> None:
    """Ajoute la clé de l'app sur un nœud sans mot de passe : depuis son serveur, avec les propres clés SSH du serveur
    (celles qui lui servent déjà à joindre le nœud). Le serveur doit accepter la clé de l'app."""
    if not machine.ssh_target:
        raise AccesError("pas de cible SSH")
    user, hote, port = decouper(machine.ssh_target)
    serveur = Machine(id="rebond", name=via, role=machine.role, ssh_target=via)
    cible = f"{user}@{hote}" if user else hote
    cmd = (
        f"ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 -p {port} "
        f"{shlex.quote(cible)} {shlex.quote(POSE_CLE)}"
    )
    auth = {"client_keys": [str(cle)], "password": None, "preferred_auth": ["publickey"]}
    with _erreurs(f"le serveur {decouper(via)[1]} refuse la clé de l'app : pose d'abord la clé sur le serveur"):
        async with asyncio.timeout(secondes), _connecter(serveur, None, cle, known_hosts, **auth) as conn:
            r = await conn.run(cmd, input=cle_publique(cle) + "\n", check=False)
            if r.exit_status != 0:
                detail = str(r.stderr or "").strip().splitlines()
                raise AccesError(
                    f"le serveur ne joint pas {hote} avec ses propres clés"
                    f" ({detail[-1] if detail else r.exit_status}) : donne le mot de passe du nœud"
                )


# Retire de authorized_keys les lignes qui portent ce corps de clé (base64), quelles que soient leurs options.
RETIRE_CLE = (
    'k=$(cat); [ -n "$k" ] || exit 2; f=~/.ssh/authorized_keys; [ -f "$f" ] || exit 0; '
    'grep -vF -- "$k" "$f" > "$f.claude-remote"; cat "$f.claude-remote" > "$f"; rm -f "$f.claude-remote"'
)


def empreinte(publique: str) -> str:
    """L'empreinte SHA256 d'une clé publique OpenSSH, comme l'affiche `ssh-keygen -l`."""
    try:
        return str(asyncssh.import_public_key(publique).get_fingerprint("sha256"))
    except (asyncssh.KeyImportError, ValueError) as exc:
        raise AccesError(f"clé publique illisible : {exc}") from exc


async def _commande(
    machine: Machine, via: str | None, cle: Path, known_hosts: Path | None, cmd: str, entree: str, secondes: float
) -> str:
    """Lance une commande sur la machine avec la clé de l'app ; renvoie sa sortie."""
    auth = {"client_keys": [str(cle)], "password": None, "preferred_auth": ["publickey"]}
    with _erreurs("clé de l'app refusée : pose d'abord la clé sur cette machine"):
        async with asyncio.timeout(secondes), _connecter(machine, via, cle, known_hosts, **auth) as conn:
            r = await conn.run(cmd, input=entree, check=False)
    if r.exit_status != 0:
        raise AccesError(f"échec sur {machine.name} : {str(r.stderr or '').strip() or r.exit_status}")
    return str(r.stdout or "")


async def lire_cles(
    machine: Machine, via: str | None, cle: Path, known_hosts: Path | None = None, secondes: float = 20
) -> list[str]:
    """Les clés de ~/.ssh/authorized_keys de la machine (lignes non vides, hors commentaires)."""
    sortie = await _commande(
        machine, via, cle, known_hosts, "cat ~/.ssh/authorized_keys 2>/dev/null; true", "\n", secondes
    )
    return [ligne.strip() for ligne in sortie.splitlines() if ligne.strip() and not ligne.lstrip().startswith("#")]


async def ajouter_cle(
    machine: Machine, via: str | None, cle: Path, publique: str, known_hosts: Path | None = None, secondes: float = 20
) -> None:
    """Ajoute une clé publique à ~/.ssh/authorized_keys (sans doublon)."""
    await _commande(machine, via, cle, known_hosts, POSE_CLE, publique.strip() + "\n", secondes)


async def retirer_cle(
    machine: Machine, via: str | None, cle: Path, publique: str, known_hosts: Path | None = None, secondes: float = 20
) -> None:
    """Retire une clé de ~/.ssh/authorized_keys. Jamais celle de l'app : l'app perdrait l'accès."""
    corps = publique.split()[1] if len(publique.split()) > 1 else ""
    if not corps:
        raise AccesError("clé publique illisible")
    if corps == cle_publique(cle).split()[1]:
        raise AccesError("la clé de l'app ne se retire pas d'ici : l'app perdrait l'accès à la machine")
    await _commande(machine, via, cle, known_hosts, RETIRE_CLE, corps + "\n", secondes)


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
            try:
                tunnel = await asyncssh.connect(
                    vhote, vport, username=vuser, client_keys=[str(cle)], known_hosts=([vcle], [], []), agent_path=None
                )
            except asyncssh.PermissionDenied as exc:
                raise AccesError(
                    f"le serveur {vhote} refuse la clé de l'app : pose d'abord la clé sur le serveur, puis sur ce nœud"
                ) from exc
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
    hote = decouper(machine.ssh_target or "")[1]
    refus = (
        f"{hote} refuse le mot de passe. S'il est bon, la machine interdit sans doute la connexion par mot de passe "
        "(PermitRootLogin prohibit-password pour root) : copie la clé de l'app et ajoute-la à la main dans "
        "~/.ssh/authorized_keys"
    )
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
    commande: str | None = None,
) -> AsyncIterator[asyncssh.SSHClientProcess[str]]:
    """Un shell interactif sur la machine (terminal de secours), avec la clé de l'app, ou `commande` dans un
    terminal (connexion de Claude Code…). `taille` : (colonnes, lignes)."""
    async with contextlib.AsyncExitStack() as pile:
        with _erreurs("clé de l'app refusée : pose d'abord la clé sur cette machine"):
            async with asyncio.timeout(secondes):
                auth = {"client_keys": [str(cle)], "password": None, "preferred_auth": ["publickey"]}
                conn = await pile.enter_async_context(_connecter(machine, via, cle, known_hosts, **auth))
                proc = await conn.create_process(
                    commande, term_type="xterm-256color", term_size=taille, stderr=asyncssh.STDOUT, encoding="utf-8"
                )
        pile.callback(proc.close)
        yield proc


class CanalSsh:
    """Le terminal SSH vu comme un `etat_claude.Canal`, pour le pont avec le navigateur."""

    def __init__(self, proc: asyncssh.SSHClientProcess[str]) -> None:
        self.proc = proc

    async def lire(self) -> str:
        return await self.proc.stdout.read(4096)

    def ecrire(self, data: str) -> None:
        self.proc.stdin.write(data)

    def taille(self, cols: int, rows: int) -> None:
        self.proc.change_terminal_size(cols, rows)

    async def attendre(self) -> int | None:
        await self.proc.wait()
        return self.proc.exit_status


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


# Atelier : chemins relatifs au dossier personnel du compte SSH.
AGENTS, SKILLS, DOCUMENTATION = ".claude/agents", ".claude/skills", ".claude/CLAUDE.md"
PROJETS = ".claude/projects"  # la mémoire de Claude Code : PROJETS/<projet>/memory/<fichier>.md
NOM_FICHIER = r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}"
NOM_PROJET = r"[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}"  # le chemin du projet, « / » remplacés par « - »
MEMOIRE_FICHIERS = 80  # au-delà, le reste n'est pas lu (la page resterait illisible de toute façon)
TAILLE_MAX = 256 * 1024  # au-delà, le fichier n'est pas un agent ni une skill : on ne le charge pas


def chemin_atelier(genre: str, nom: str | None = None) -> str:
    """Le fichier d'un élément de l'atelier ; refuse tout nom qui sortirait de son dossier."""
    if genre == "documentation":
        return DOCUMENTATION
    if genre not in ("agents", "skills") or nom is None or not re.fullmatch(NOM_ATELIER, nom) or ".." in nom:
        raise AccesError(f"élément d'atelier invalide : {genre}/{nom}")
    return f"{AGENTS}/{nom}.md" if genre == "agents" else f"{SKILLS}/{nom}/SKILL.md"


@contextlib.asynccontextmanager
async def _sftp(
    machine: Machine, via: str | None, cle: Path, known_hosts: Path | None, secondes: float
) -> AsyncIterator[asyncssh.SFTPClient]:
    with _erreurs("clé de l'app refusée : pose d'abord la clé sur cette machine"):
        async with asyncio.timeout(secondes):
            auth = {"client_keys": [str(cle)], "password": None, "preferred_auth": ["publickey"]}
            async with _connecter(machine, via, cle, known_hosts, **auth) as conn, conn.start_sftp_client() as sftp:
                yield sftp


async def _lire(sftp: asyncssh.SFTPClient, chemin: str) -> str | None:
    """Le texte d'un fichier, ou None s'il n'existe pas, n'est pas un fichier ou est trop gros."""
    try:
        attrs = await sftp.stat(chemin)
        if attrs.type != asyncssh.FILEXFER_TYPE_REGULAR or (attrs.size or 0) > TAILLE_MAX:
            return None
        async with sftp.open(chemin, "rb") as f:
            data: bytes = await f.read()
    except asyncssh.SFTPNoSuchFile:
        return None
    return data.decode("utf-8", errors="replace")


async def _noms(sftp: asyncssh.SFTPClient, dossier: str) -> list[str]:
    try:
        noms = await sftp.listdir(dossier)
    except asyncssh.SFTPNoSuchFile:
        return []
    return sorted(str(n) for n in noms if str(n) not in (".", ".."))


async def lire_atelier(
    machine: Machine, via: str | None, cle: Path, known_hosts: Path | None = None, secondes: float = 20
) -> Atelier:
    async with _sftp(machine, via, cle, known_hosts, secondes) as sftp:
        agents, skills = [], []
        for n in await _noms(sftp, AGENTS):
            nom = n[:-3]
            if n.endswith(".md") and re.fullmatch(NOM_ATELIER, nom):
                texte = await _lire(sftp, f"{AGENTS}/{n}")
                if texte is not None:
                    agents.append(AtelierItem(nom=nom, contenu=texte))
        for nom in await _noms(sftp, SKILLS):
            if re.fullmatch(NOM_ATELIER, nom):
                texte = await _lire(sftp, f"{SKILLS}/{nom}/SKILL.md")
                if texte is not None:
                    skills.append(AtelierItem(nom=nom, contenu=texte))
        return Atelier(agents=agents, skills=skills, documentation=await _lire(sftp, DOCUMENTATION) or "")


async def lire_memoire(
    machine: Machine, via: str | None, cle: Path, known_hosts: Path | None = None, secondes: float = 20
) -> list[AtelierItem]:
    """Les fichiers de mémoire que Claude Code a écrits sur la machine, nommés `<projet>/<fichier>.md`."""
    fichiers: list[AtelierItem] = []
    async with _sftp(machine, via, cle, known_hosts, secondes) as sftp:
        for projet in await _noms(sftp, PROJETS):
            if not re.fullmatch(NOM_PROJET, projet):
                continue
            for n in await _noms(sftp, f"{PROJETS}/{projet}/memory"):
                if len(fichiers) >= MEMOIRE_FICHIERS:
                    return fichiers
                chemin = f"{PROJETS}/{projet}/memory/{n}"
                # Pas de lien symbolique : il pourrait mener aux identifiants Claude, à côté.
                if n.endswith(".md") and re.fullmatch(NOM_FICHIER, n) and not await sftp.islink(chemin):
                    texte = await _lire(sftp, chemin)
                    if texte is not None:
                        fichiers.append(AtelierItem(nom=f"{projet}/{n}", contenu=texte))
    return fichiers


async def ecrire_atelier(
    machine: Machine,
    via: str | None,
    cle: Path,
    genre: str,
    nom: str | None,
    contenu: str,
    known_hosts: Path | None = None,
    secondes: float = 20,
) -> None:
    """Écrit un agent, une skill ou la documentation (dossiers créés au besoin), en remplaçant l'ancien."""
    chemin = chemin_atelier(genre, nom)
    async with _sftp(machine, via, cle, known_hosts, secondes) as sftp:
        dossier = chemin.rpartition("/")[0]
        await sftp.makedirs(dossier, exist_ok=True)
        async with sftp.open(chemin, "wb") as f:
            await f.write(contenu.encode())


async def supprimer_atelier(
    machine: Machine,
    via: str | None,
    cle: Path,
    genre: str,
    nom: str,
    known_hosts: Path | None = None,
    secondes: float = 20,
) -> None:
    """Retire un agent (son fichier) ou une skill (tout son dossier)."""
    chemin = chemin_atelier(genre, nom)
    if genre == "documentation":
        raise AccesError("la documentation ne se retire pas : vide-la")
    async with _sftp(machine, via, cle, known_hosts, secondes) as sftp:
        try:
            if genre == "agents":
                await sftp.remove(chemin)
            else:
                await sftp.rmtree(chemin.rpartition("/")[0])
        except asyncssh.SFTPNoSuchFile as exc:
            raise AccesError(f"{genre}/{nom} n'existe pas sur la machine") from exc


async def dossier_personnel(
    machine: Machine, via: str | None, cle: Path, known_hosts: Path | None = None, secondes: float = 20
) -> str:
    """Le dossier personnel du compte SSH sur la machine (là où est son ~/.claude)."""
    async with _sftp(machine, via, cle, known_hosts, secondes) as sftp:
        return str(await sftp.realpath("."))


def consigne_atelier(genre: str, nom: str | None, consigne: str, maison: str) -> str:
    """Le premier message de la session qui fait modifier l'atelier par le Claude du serveur."""
    chemin = f"{maison.rstrip('/')}/{chemin_atelier(genre, nom)}"
    quoi = {
        "agents": f"l'agent Claude Code « {nom} »",
        "skills": f"la skill Claude Code « {nom} »",
        "documentation": "la documentation Claude Code (CLAUDE.md) de ce compte",
    }[genre]
    forme = {
        "agents": "un frontmatter YAML (name, description, et tools ou model au besoin), puis les consignes de l'agent",
        "skills": "un frontmatter YAML (name, description), puis les instructions de la skill",
        "documentation": "du Markdown, lu par Claude Code au début de chaque session sur cette machine",
    }[genre]
    return (
        f"[claude-remote · atelier] Modifie {quoi} de cette machine, dans `{chemin}` (crée-le s'il n'existe pas). "
        f"Format : {forme}. Lis d'abord le fichier actuel, et examine la machine en lecture seule si la demande "
        "l'exige. Ne modifie aucun autre fichier de ~/.claude, puis résume ce que tu as changé.\n\n"
        f"Demande : {consigne}"
    )


# Services : une seule commande en lecture seule, par sections. Rien n'y modifie la machine.
LECTURE_SERVICES = """\
echo @@systemd; command -v systemctl >/dev/null 2>&1 && echo oui
echo @@unites; systemctl list-units --type=service --all --no-legend --no-pager --plain 2>/dev/null
echo @@fichiers; systemctl list-unit-files --type=service --no-legend --no-pager 2>/dev/null
echo @@conteneurs
for c in podman docker; do
  command -v $c >/dev/null 2>&1 && $c ps -a --format "$c\t{{.Names}}\t{{.Image}}\t{{.Status}}" 2>/dev/null
done
echo @@ports; ss -Htln 2>/dev/null
true
"""

# Services suivis, reconnus par le nom de l'unité (sans `.service`) : nom lisible.
CONNUS = {
    "grafana-server": "Grafana",
    "grafana": "Grafana",
    "prometheus": "Prometheus",
    "prometheus-node-exporter": "Node exporter",
    "node_exporter": "Node exporter",
    "node-exporter": "Node exporter",
    "alertmanager": "Alertmanager",
    "prometheus-alertmanager": "Alertmanager",
    "loki": "Loki",
    "promtail": "Promtail",
    "telegraf": "Telegraf",
    "influxdb": "InfluxDB",
    "nginx": "nginx",
    "apache2": "Apache",
    "httpd": "Apache",
    "postgresql": "PostgreSQL",
    "mariadb": "MariaDB",
    "mysql": "MySQL",
    "redis-server": "Redis",
    "redis": "Redis",
    "docker": "Docker",
    "podman": "Podman",
    "containerd": "containerd",
    "kubelet": "Kubernetes (kubelet)",
    "k3s": "k3s",
    "slurmctld": "Slurm (contrôleur)",
    "slurmd": "Slurm (nœud)",
    "munge": "MUNGE",
    "nfs-server": "Serveur NFS",
    "zfs-zed": "ZFS",
    "ceph": "Ceph",
    "tailscaled": "Tailscale",
    "wireguard": "WireGuard",
    "sshd": "SSH",
    "ssh": "SSH",
    "chronyd": "chrony",
    "chrony": "chrony",
    "claude-remote": "claude-remote",
}


def analyser_services(sortie: str) -> Services:
    """Lit la sortie de `LECTURE_SERVICES`."""
    sections: dict[str, list[str]] = {}
    courante = ""
    for ligne in sortie.splitlines():
        if ligne.startswith("@@"):
            courante = ligne[2:].strip()
            sections.setdefault(courante, [])
        elif courante and ligne.strip():
            sections[courante].append(ligne.rstrip())
    services: dict[str, Service] = {}
    for ligne in sections.get("unites", []):
        champs = ligne.split()
        if champs and champs[0] in ("●", "*"):  # marque des unités en échec ou introuvables
            champs = champs[1:]
        if len(champs) < 4 or not champs[0].endswith(".service") or champs[1] == "not-found":
            continue
        nom = champs[0].removesuffix(".service")
        services[nom] = Service(nom=nom, actif=champs[2], detail=champs[3], description=" ".join(champs[4:]))
    for ligne in sections.get("fichiers", []):
        champs = ligne.split()
        if len(champs) < 2 or not champs[0].endswith(".service") or champs[0].endswith("@.service"):
            continue
        nom = champs[0].removesuffix(".service")
        if nom in services:
            services[nom].etat = champs[1]
        elif champs[1] in ("enabled", "disabled"):  # installé mais pas chargé
            services[nom] = Service(nom=nom, etat=champs[1])
    for nom, sv in services.items():
        sv.connu = CONNUS.get(nom)
    conteneurs = []
    for ligne in sections.get("conteneurs", []):
        champs = ligne.split("\t")
        if len(champs) == 4:
            conteneurs.append(Conteneur(moteur=champs[0], nom=champs[1], image=champs[2], statut=champs[3]))
    ports = sorted({c[3] for c in (x.split() for x in sections.get("ports", [])) if len(c) >= 4})
    liste = sorted(services.values(), key=lambda x: (x.connu is None, x.nom))
    return Services(
        systemd=bool(sections.get("systemd")),
        services=liste,
        conteneurs=conteneurs,
        ports=ports,
        en_echec=[x.nom for x in liste if x.actif == "failed"],
    )


async def lire_services(
    machine: Machine, via: str | None, cle: Path, known_hosts: Path | None = None, secondes: float = 30
) -> Services:
    async with executer(machine, via, cle, LECTURE_SERVICES, known_hosts, secondes) as proc:
        with _erreurs("clé de l'app refusée"):
            async with asyncio.timeout(secondes):
                sortie = await proc.stdout.read()
    return analyser_services(sortie)
