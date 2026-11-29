"""Relais : faire tourner Claude Code sur une autre machine, pilotée depuis le nœud de contact par SSH.

Le nœud de contact lance `ssh <machine> claude-remote relay` et garde le canal ouvert. Aucun port n'est
ouvert sur le relais : tout passe par l'entrée et la sortie standard de cette commande, une ligne JSON
par message.

Messages du nœud de contact vers le relais :
- `{"t": "turn", "turn": n, "session": {...}, "prompt": …, "resume": …, "fork": …, "tools": bool}`
- `{"t": "reply", "req": k, "value": …}` : réponse à un appel du relais

Messages du relais vers le nœud de contact :
- `{"t": "emit", "turn": n, "type": …, "payload": {...}}` : un événement du tour
- `{"t": "call", "turn": n, "req": k, "method": …, "args": [...]}` : un outil de claude-remote ou une
  demande d'accord ; la réponse revient par `reply`
- `{"t": "done", "turn": n, "sdk_id": …}` ou `{"t": "fail", "turn": n, "message": …}`

Le garde-fou tourne sur le relais, dans l'exécuteur réel : une demande d'accord remonte au nœud de
contact, qui la montre dans l'interface et renvoie la réponse. Les identifiants Claude restent sur le
relais, dans le stockage de Claude Code ; ils ne passent jamais par le canal.
"""

from __future__ import annotations

import asyncio
import contextlib
import itertools
import json
import sys
from collections import deque
from collections.abc import Awaitable, Callable, Sequence
from typing import Any

from .models import EventType, Session
from .runner import Orchestrator, Runner, RunnerError, TurnRequest

# Méthodes de l'orchestrateur qu'un relais peut appeler.
METHODS = frozenset({"propose_subsession", "list_sessions", "return_result", "request_permission"})
MAX_LINE = 16 * 1024 * 1024  # un message JSON par ligne, sorties d'outils comprises

Reader = asyncio.StreamReader
Writer = Callable[[bytes], Awaitable[None]]
Connect = Callable[[], Awaitable[tuple[Reader, Writer, Callable[[], None]]]]


def _line(message: dict[str, Any]) -> bytes:
    return (json.dumps(message, ensure_ascii=False) + "\n").encode()


# --- côté nœud de contact ---------------------------------------------------------------


class RelayRunner:
    """Exécuteur d'une machine relais. Une seule connexion SSH par relais, partagée par ses sessions ;
    elle s'ouvre au premier tour et se rouvre au suivant si elle est tombée."""

    def __init__(self, connect: Connect, name: str) -> None:
        self._connect = connect
        self.name = name
        self._writer: Writer | None = None
        self._close: Callable[[], None] | None = None
        self._reader_task: asyncio.Task[None] | None = None
        self._lock = asyncio.Lock()
        self._turns: dict[int, _Turn] = {}
        self._ids = itertools.count(1)

    async def run_turn(self, req: TurnRequest, emit: Callable[[EventType, dict[str, Any]], Awaitable[None]]) -> str:
        await self._ensure()
        turn_id = next(self._ids)
        turn = _Turn(req, emit)
        self._turns[turn_id] = turn
        try:
            await self._send(
                {
                    "t": "turn",
                    "turn": turn_id,
                    "session": req.session.model_dump(mode="json"),
                    "prompt": req.prompt,
                    "resume": req.resume,
                    "fork": req.fork,
                    "tools": req.orchestrator is not None,
                }
            )
            return await turn.result
        finally:
            self._turns.pop(turn_id, None)

    async def close(self) -> None:
        if self._reader_task is not None:
            self._reader_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._reader_task
        self._drop("canal fermé")

    async def _ensure(self) -> None:
        async with self._lock:
            if self._reader_task is not None and not self._reader_task.done():
                return
            try:
                reader, self._writer, self._close = await self._connect()
            except OSError as exc:
                raise RunnerError(f"relais {self.name} injoignable : {exc}") from exc
            self._reader_task = asyncio.create_task(self._read(reader))

    async def _send(self, message: dict[str, Any]) -> None:
        if self._writer is None:
            raise RunnerError(f"relais {self.name} : canal fermé")
        try:
            await self._writer(_line(message))
        except (OSError, RuntimeError) as exc:
            raise RunnerError(f"relais {self.name} : canal coupé ({exc})") from exc

    async def _read(self, reader: Reader) -> None:
        reason = "le relais a fermé le canal"
        try:
            while line := await reader.readline():
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue  # une ligne parasite (bannière SSH…) n'arrête pas le canal
                if isinstance(msg, dict) and msg.get("t") == "fin":
                    reason = str(msg.get("message") or reason)  # posé par ssh_connect : pourquoi ssh s'est arrêté
                elif isinstance(msg, dict):
                    await self._dispatch(msg)
        except (OSError, ValueError) as exc:
            reason = f"canal coupé ({exc})"
        finally:
            self._drop(reason)

    async def _dispatch(self, msg: dict[str, Any]) -> None:
        turn = self._turns.get(int(msg.get("turn", 0)))
        if turn is None:
            return
        kind = msg.get("t")
        if kind == "emit":
            await turn.emit(EventType(str(msg["type"])), dict(msg.get("payload") or {}))
        elif kind == "call":
            # Un appel peut attendre longtemps (demande d'accord) : il ne bloque pas la lecture du canal.
            task = asyncio.create_task(self._answer(turn, msg))
            turn.calls.add(task)
            task.add_done_callback(turn.calls.discard)
        elif kind == "done" and not turn.result.done():
            turn.result.set_result(str(msg.get("sdk_id") or ""))
        elif kind == "fail" and not turn.result.done():
            turn.result.set_exception(RunnerError(str(msg.get("message") or "échec sur le relais")))

    async def _answer(self, turn: _Turn, msg: dict[str, Any]) -> None:
        method, args = str(msg.get("method")), list(msg.get("args") or [])
        orch = turn.req.orchestrator
        if orch is None or method not in METHODS:
            value: Any = False if method == "request_permission" else f"appel refusé : {method}"
        elif method == "list_sessions":
            value = await orch.list_sessions()
        else:
            # La session qui appelle est toujours celle du tour : le relais ne peut pas parler pour une autre.
            try:
                value = await getattr(orch, method)(turn.req.session.id, *args[1:])
            except TypeError:
                value = False if method == "request_permission" else f"appel mal formé : {method}"
        with contextlib.suppress(RunnerError):
            await self._send({"t": "reply", "req": msg.get("req"), "value": value})

    def _drop(self, reason: str) -> None:
        for turn in list(self._turns.values()):
            for task in list(turn.calls):
                task.cancel()
            if not turn.result.done():
                turn.result.set_exception(RunnerError(f"relais {self.name} : {reason}"))
        if self._close is not None:
            with contextlib.suppress(Exception):
                self._close()
        self._writer = self._close = None


class _Turn:
    def __init__(self, req: TurnRequest, emit: Callable[[EventType, dict[str, Any]], Awaitable[None]]) -> None:
        self.req = req
        self.emit = emit
        self.result: asyncio.Future[str] = asyncio.get_running_loop().create_future()
        self.calls: set[asyncio.Task[None]] = set()


def ssh_command(
    target: str, command: str = "claude-remote relay", via: str | None = None, ssh: Sequence[str] = ("ssh",)
) -> list[str]:
    """`ssh -T [-J <rebond>] -- <cible> <commande>`, sans mot de passe (clé SSH uniquement). Le rebond
    joint un nœud que seul un autre voit (un nœud derrière son serveur). `--` empêche une cible de passer
    pour une option."""
    args = [*ssh, "-T", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=30", *option_rebond(ssh, via)]
    return [*args, "--", ssh_destination(target), command]


def option_rebond(ssh: Sequence[str], via: str | None) -> list[str]:
    """Le passage par `via` (comme `ssh -J`), mais avec la même commande ssh, donc la clé de l'app : `-J`
    ne transmet ni `-i` ni les `-o` au rebond, qui ne reçoit alors que les clés par défaut du compte.
    Les guillemets doubles et `%%` sont compris par OpenSSH sous Linux, macOS et Windows."""
    if not via:
        return []
    mots = [m.replace("%", "%%") for m in ssh]
    texte = " ".join(f'"{m}"' if " " in m else m for m in mots)
    return ["-o", f"ProxyCommand={texte} -o BatchMode=yes -W %h:%p -- {ssh_destination(via)}"]


def ssh_destination(target: str) -> str:
    """`utilisateur@hôte:port` n'est pas compris par `ssh` : il devient `ssh://utilisateur@hôte:port`."""
    hote = target.rpartition("@")[2]
    a_un_port = hote.count(":") == 1 or (hote.startswith("[") and "]:" in hote)
    return f"ssh://{target}" if a_un_port else target


_POMPES: set[asyncio.Task[None]] = set()  # garde les tâches de lecture en vie jusqu'à la fin de ssh


def ssh_connect(
    target: str, command: str = "claude-remote relay", via: str | None = None, ssh: Sequence[str] = ("ssh",)
) -> Connect:
    """Ouvre le canal vers le relais avec `ssh_command`. Quand ssh s'arrête, une dernière ligne
    `{"t": "fin", "message": …}` dit pourquoi (code de sortie, fin de son erreur standard)."""

    async def connect() -> tuple[Reader, Writer, Callable[[], None]]:
        proc = await asyncio.create_subprocess_exec(
            *ssh_command(target, command, via, ssh),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            limit=MAX_LINE,
        )
        assert proc.stdin is not None and proc.stdout is not None and proc.stderr is not None
        stdin, stdout, stderr = proc.stdin, proc.stdout, proc.stderr
        reader = asyncio.StreamReader(limit=MAX_LINE)
        erreurs: deque[str] = deque(maxlen=20)

        async def lire_erreurs() -> None:
            while ligne := await stderr.readline():
                if texte := ligne.decode(errors="replace").strip():
                    erreurs.append(texte)

        async def relayer() -> None:
            erreurs_lues = asyncio.create_task(lire_erreurs())
            try:
                while bloc := await stdout.read(65536):
                    reader.feed_data(bloc)
            except OSError:
                pass
            await erreurs_lues
            code = await proc.wait()
            reader.feed_data(_line({"t": "fin", "message": raison_fin(code, list(erreurs), command)}))
            reader.feed_eof()

        pompe = asyncio.create_task(relayer())
        _POMPES.add(pompe)
        pompe.add_done_callback(_POMPES.discard)

        async def write(data: bytes) -> None:
            stdin.write(data)
            await stdin.drain()

        def close() -> None:
            if proc.returncode is None:
                proc.terminate()

        return reader, write, close

    return connect


def raison_fin(code: int, erreurs: list[str], command: str = "claude-remote relay") -> str:
    """Pourquoi le canal SSH s'est fermé, en clair : la cause la plus probable d'abord, puis la fin de
    l'erreur standard de ssh pour qui veut le détail."""
    texte = " ".join(erreurs[-3:])[-400:]
    bas = texte.lower()
    programme = command.split()[0] if command.split() else command
    if code == 127 or "command not found" in bas or ("not found" in bas and programme in bas):
        cause = f"{programme} n'est pas installé sur la machine : « Installer » sur l'écran Machines"
    elif "permission denied" in bas:
        cause = "clé SSH refusée : « Poser la clé » sur l'écran Machines"
    elif "host key verification failed" in bas or "remote host identification has changed" in bas:
        cause = "clé d'hôte inconnue ou différente de celle connue : vérifie la machine avant de continuer"
    elif code == 255:
        cause = "connexion SSH impossible"
    else:
        cause = f"le relais a fermé le canal (code {code})"
    return f"{cause} (ssh : {texte})" if texte else cause


# --- côté relais ------------------------------------------------------------------------


class RelayServer:
    """Ce qui tourne sur le relais (`claude-remote relay`) : reçoit les tours, les joue avec l'exécuteur
    local et renvoie tout par le canal."""

    def __init__(self, runner: Runner, write: Writer) -> None:
        self._runner = runner
        self._write = write
        self._pending: dict[int, asyncio.Future[Any]] = {}
        self._ids = itertools.count(1)
        self._tasks: set[asyncio.Task[None]] = set()
        self._write_lock = asyncio.Lock()

    async def serve(self, reader: Reader) -> None:
        try:
            while line := await reader.readline():
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(msg, dict):
                    continue
                if msg.get("t") == "turn":
                    task = asyncio.create_task(self._turn(msg))
                    self._tasks.add(task)
                    task.add_done_callback(self._tasks.discard)
                elif msg.get("t") == "reply":
                    fut = self._pending.pop(int(msg.get("req", 0)), None)
                    if fut is not None and not fut.done():
                        fut.set_result(msg.get("value"))
        finally:
            # Le nœud de contact est parti : les tours en cours s'arrêtent, aucune demande ne reste ouverte.
            for fut in self._pending.values():
                if not fut.done():
                    fut.set_exception(RunnerError("nœud de contact parti"))
            for task in list(self._tasks):
                task.cancel()
            await asyncio.gather(*self._tasks, return_exceptions=True)

    async def _send(self, message: dict[str, Any]) -> None:
        async with self._write_lock:
            await self._write(_line(message))

    async def _turn(self, msg: dict[str, Any]) -> None:
        turn_id = int(msg["turn"])
        session = Session.model_validate(msg["session"])
        orch = _RemoteOrchestrator(self, turn_id) if msg.get("tools") else None
        req = TurnRequest(session, str(msg["prompt"]), msg.get("resume"), bool(msg.get("fork")), orch)

        async def emit(type_: EventType, payload: dict[str, Any]) -> None:
            await self._send({"t": "emit", "turn": turn_id, "type": type_.value, "payload": payload})

        try:
            sdk_id = await self._runner.run_turn(req, emit)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # tout échec remonte au nœud de contact
            await self._send({"t": "fail", "turn": turn_id, "message": str(exc) or exc.__class__.__name__})
            return
        await self._send({"t": "done", "turn": turn_id, "sdk_id": sdk_id})

    async def call(self, turn_id: int, method: str, args: list[Any]) -> Any:
        req = next(self._ids)
        fut: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
        self._pending[req] = fut
        await self._send({"t": "call", "turn": turn_id, "req": req, "method": method, "args": args})
        return await fut


class _RemoteOrchestrator:
    """L'orchestrateur vu depuis le relais : chaque méthode est un appel au nœud de contact."""

    def __init__(self, server: RelayServer, turn_id: int) -> None:
        self._server = server
        self._turn = turn_id

    async def propose_subsession(
        self,
        parent_id: str,
        machine_id: str,
        cwd: str,
        prompt: str,
        title: str,
        model: str | None = None,
        effort: str | None = None,
    ) -> str:
        args = [parent_id, machine_id, cwd, prompt, title, model, effort]
        return str(await self._server.call(self._turn, "propose_subsession", args))

    async def list_sessions(self) -> str:
        return str(await self._server.call(self._turn, "list_sessions", []))

    async def return_result(self, session_id: str, summary: str) -> str:
        return str(await self._server.call(self._turn, "return_result", [session_id, summary]))

    async def request_permission(
        self, session_id: str, tool_name: str, tool_input: dict[str, Any], reason: str
    ) -> bool:
        return bool(
            await self._server.call(self._turn, "request_permission", [session_id, tool_name, tool_input, reason])
        )


_check: type[Orchestrator] = _RemoteOrchestrator  # le relais offre bien toute l'interface


async def serve_stdio(runner: Runner) -> None:
    """`claude-remote relay` : le canal est l'entrée et la sortie standard de la commande lancée par SSH."""
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader(limit=MAX_LINE)
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
    out = sys.stdout.buffer

    async def write(data: bytes) -> None:
        out.write(data)
        out.flush()

    await RelayServer(runner, write).serve(reader)
