"""Claude Code sur une machine : installé, connecté, et les deux actions que l'interface lance pour la personne
(installer Claude Code, se connecter avec son abonnement).

- L'état se lit avec `claude --version` et `claude auth status`. De la réponse, on ne garde que « connecté ou
  non » et la méthode (abonnement ou clé d'API) : ni adresse, ni organisation, ni jeton. L'app ne lit jamais
  les fichiers d'identifiants de Claude Code.
- La connexion lance `claude auth login` dans un terminal (le terminal de secours de l'interface) : la personne
  ouvre le lien, se connecte avec son abonnement et colle le code si on le lui demande. Les identifiants sont
  écrits par Claude Code lui-même, sur la machine, et ne passent jamais par l'app.
- Sur une machine jointe par SSH, ces commandes passent par la clé de l'app (`acces.terminal`). Sur le nœud de
  contact (cette machine), elles tournent en local : dans un vrai terminal (pty) sous Linux et macOS, dans une
  fenêtre de console ouverte sur le poste sous Windows.
"""

from __future__ import annotations

import asyncio
import codecs
import contextlib
import os
import re
import shutil
import signal
import struct
import subprocess
import sys
from collections.abc import AsyncIterator
from enum import StrEnum
from pathlib import Path
from typing import Protocol

from .models import MachineCheck

MARQUE = "@@claude-auth@@"
# Le `claude` du compte : dans le PATH, ou là où l'installateur officiel le pose (~/.local/bin), que les
# commandes SSH sans shell de connexion ne voient pas toujours.
CLAUDE = 'c="$(command -v claude || echo "$HOME/.local/bin/claude")"'
# Versions de claude-remote et de Claude Code (« absent » si l'un manque), puis l'état de connexion.
ETAT = (
    f'claude-remote --version 2>/dev/null || echo absent; {CLAUDE}; "$c" --version 2>/dev/null || echo absent; '
    f'echo {MARQUE}; "$c" auth status 2>/dev/null || true'  # sans Claude Code : 127, mais la machine répond
)
# Installateur officiel de Claude Code (binaire natif, sans Node.js), pour le compte qui le lance.
INSTALLER_SH = "curl -fsSL https://claude.ai/install.sh | bash"
INSTALLER_PS1 = "irm https://claude.ai/install.ps1 | iex"


class Action(StrEnum):
    """Ce que le terminal de l'interface lance à la place d'un shell."""

    CONNEXION = "connexion"
    INSTALLER_CLAUDE = "installer-claude"


def commande_ssh(action: Action) -> str:
    if action is Action.CONNEXION:
        return f'{CLAUDE}; exec "$c" auth login'
    return INSTALLER_SH


def methode(brute: str) -> str:
    """La méthode de connexion en clair : claude-remote ne marche qu'avec l'abonnement."""
    b = brute.lower()
    if "api" in b or "key" in b or "console" in b:
        return "clé d'API"
    if "claude.ai" in b or "oauth" in b or "subscription" in b:
        return "abonnement"
    return re.sub(r"[^\w .-]", "", brute)[:40]


def lire_connexion(sortie: str) -> tuple[bool | None, str | None]:
    """« connecté ? » et la méthode, tirés de la réponse de `claude auth status` (JSON, ou texte selon la
    version) ; (None, None) si elle ne dit rien d'exploitable (Claude Code absent ou trop ancien)."""
    m = re.search(r'"loggedIn"\s*:\s*(true|false)', sortie)
    if m is None:
        return None, None
    connecte = m.group(1) == "true"
    meth = re.search(r'"authMethod"\s*:\s*"([^"]{1,60})"', sortie)
    return connecte, (methode(meth.group(1)) if connecte and meth else None)


def analyser(sortie: str) -> MachineCheck:
    """Lit la sortie de `ETAT` sur une machine joignable."""
    versions, _, auth = sortie.partition(MARQUE)
    lignes = [x.strip() for x in versions.splitlines() if x.strip()]
    v = [None if x == "absent" else x for x in [*lignes, "absent", "absent"][:2]]
    connecte, meth = lire_connexion(auth) if v[1] else (None, None)
    return MachineCheck(ok=True, claude_remote=v[0], claude_code=v[1], claude_connecte=connecte, claude_methode=meth)


def claude_local() -> str | None:
    """Le `claude` de cette machine (claude.cmd sous Windows), ou None."""
    trouve = shutil.which("claude")
    if trouve:
        return trouve
    local = Path.home() / ".local" / "bin" / ("claude.exe" if os.name == "nt" else "claude")
    return str(local) if local.is_file() else None


async def _sortie(cmd: list[str], secondes: float) -> str:
    proc = await asyncio.create_subprocess_exec(
        *cmd, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL
    )
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), secondes)
    except TimeoutError:
        proc.kill()
        return ""
    return out.decode(errors="replace")


async def etat_local(version_app: str, secondes: float = 20) -> MachineCheck:
    """L'état de Claude Code sur cette machine (le nœud de contact), pour le compte qui fait tourner l'app."""
    exe = claude_local()
    if exe is None:
        return MachineCheck(ok=True, claude_remote=version_app)
    try:
        version = (await _sortie([exe, "--version"], secondes)).strip() or None
        connecte, meth = lire_connexion(await _sortie([exe, "auth", "status"], secondes)) if version else (None, None)
    except OSError as exc:
        return MachineCheck(ok=True, claude_remote=version_app, erreur=f"claude ne se lance pas : {exc}")
    return MachineCheck(
        ok=True, claude_remote=version_app, claude_code=version, claude_connecte=connecte, claude_methode=meth
    )


def commande_locale(action: Action) -> list[str]:
    """La commande lancée sur cette machine pour l'action ; AccesLocalError si Claude Code manque."""
    if action is Action.INSTALLER_CLAUDE:
        if os.name == "nt":
            return ["powershell", "-NoProfile", "-Command", INSTALLER_PS1]
        return ["bash", "-c", INSTALLER_SH]
    exe = claude_local()
    if exe is None:
        raise AccesLocalError("Claude Code n'est pas installé sur cette machine : installe-le d'abord")
    return [exe, "auth", "login"]


class AccesLocalError(Exception):
    pass


class Canal(Protocol):
    """Un programme qui tourne pour le terminal de l'interface, en local ou par SSH."""

    async def lire(self) -> str: ...  # "" à la fin
    def ecrire(self, data: str) -> None: ...
    def taille(self, cols: int, rows: int) -> None: ...
    async def attendre(self) -> int | None: ...


class _Pty:
    """Un programme local dans un vrai terminal (Linux, macOS)."""

    def __init__(self, proc: asyncio.subprocess.Process, maitre: int) -> None:
        self.proc, self.maitre = proc, maitre
        self.decodeur = codecs.getincrementaldecoder("utf-8")(errors="replace")

    async def lire(self) -> str:
        try:
            data = await asyncio.get_running_loop().run_in_executor(None, os.read, self.maitre, 4096)
        except OSError:  # EIO : le programme est fini et le terminal fermé
            return ""
        return self.decodeur.decode(data) if data else ""

    def ecrire(self, data: str) -> None:
        with contextlib.suppress(OSError):
            os.write(self.maitre, data.encode())

    def taille(self, cols: int, rows: int) -> None:
        import fcntl
        import termios

        with contextlib.suppress(OSError):
            fcntl.ioctl(self.maitre, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

    async def attendre(self) -> int | None:
        return await self.proc.wait()


class _Fenetre:
    """Sous Windows, pas de pty : le programme s'ouvre dans sa propre fenêtre de console, sur cette machine (le
    poste de la personne), et le terminal de l'interface attend qu'il se termine."""

    def __init__(self, proc: asyncio.subprocess.Process) -> None:
        self.proc, self.dit = proc, False

    async def lire(self) -> str:
        if not self.dit:
            self.dit = True
            return "Une fenêtre s'est ouverte sur cette machine : termine dedans, elle se fermera seule.\r\n"
        await self.proc.wait()
        return ""

    def ecrire(self, data: str) -> None:
        pass

    def taille(self, cols: int, rows: int) -> None:
        pass

    async def attendre(self) -> int | None:
        return await self.proc.wait()


@contextlib.asynccontextmanager
async def lancer_local(cmd: list[str], taille: tuple[int, int] = (80, 24)) -> AsyncIterator[Canal]:
    """Lance `cmd` sur cette machine pour le terminal de l'interface ; l'arrête en sortant."""
    if sys.platform == "win32":
        proc = await asyncio.create_subprocess_exec(*cmd, creationflags=subprocess.CREATE_NEW_CONSOLE)
        try:
            yield _Fenetre(proc)
        finally:
            if proc.returncode is None:
                proc.kill()
        return
    import pty

    env = {**os.environ, "TERM": "xterm-256color"}
    maitre, esclave = pty.openpty()
    canal: _Pty | None = None
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd, stdin=esclave, stdout=esclave, stderr=esclave, env=env, start_new_session=True
        )
        os.close(esclave)
        esclave = -1
        canal = _Pty(proc, maitre)
        canal.taille(*taille)
        yield canal
    finally:
        if esclave >= 0:
            os.close(esclave)
        if canal is not None and canal.proc.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(canal.proc.pid, signal.SIGTERM)
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(canal.proc.wait(), 5)
        os.close(maitre)
