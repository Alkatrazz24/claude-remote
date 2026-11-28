"""Points d'entrée : `claude-remote serve` et `claude-remote smoke`."""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
from pathlib import Path
from typing import Any

from .manager import SessionManager
from .models import (
    ApprovalDecision,
    EventType,
    ForkCreate,
    Machine,
    MachineRole,
    SessionCreate,
    SessionKind,
    SessionStatus,
)
from .runner import Emit, Runner, RunnerError, TurnRequest, demo_runner
from .store import Store

# L'interface construite (claude-remote/web/dist), à côté du dossier server/ dans le dépôt.
DEFAULT_WEB = Path(__file__).resolve().parents[3] / "web" / "dist"


def _runner(fake: bool) -> Runner:
    if fake:
        return demo_runner()
    from .claude_runner import ClaudeRunner

    return ClaudeRunner()


class RelayNotReady:
    """Les relais arrivent au jalon 6. D'ici là, une session sur un relais échoue
    clairement au lieu de tourner, par erreur, sur le nœud de contact."""

    async def run_turn(self, req: TurnRequest, emit: Emit) -> str:
        raise RunnerError(f"la machine {req.session.machine_id} est un relais : pas encore disponible (jalon 6)")


def _runner_for(fake: bool) -> Any:
    local, relay = _runner(fake), RelayNotReady()
    return lambda machine: local if fake or machine.role is MachineRole.CONTACT else relay


def _refuse_api_key() -> bool:
    from .claude_runner import api_key_in_env

    var = api_key_in_env()
    if var:
        print(
            f"{var} est défini dans l'environnement : Claude Code facturerait l'API au lieu de ton abonnement. "
            "Retire-le avant de lancer claude-remote.",
            file=sys.stderr,
        )
    return var is not None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="claude-remote")
    sub = parser.add_subparsers(dest="cmd", required=True)

    serve = sub.add_parser("serve", help="lancer le serveur sur le nœud de contact")
    serve.add_argument("--db", default=os.environ.get("CLAUDE_REMOTE_DB", "claude-remote.db"))
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=8790)
    serve.add_argument("--contact", default="main", help="nom du nœud de contact (cette machine)")
    serve.add_argument("--fake", action="store_true", help="faux Claude (démo) : rien n'est envoyé à Anthropic")
    serve.add_argument(
        "--web", default=os.environ.get("CLAUDE_REMOTE_WEB", str(DEFAULT_WEB)), help="dossier de l'interface construite"
    )

    smoke = sub.add_parser("smoke", help="essai réel avec Claude Code sur cette machine (lecture seule)")
    smoke.add_argument("--cwd", default=os.getcwd(), help="dossier de travail de l'essai")

    args = parser.parse_args(argv)
    if args.cmd == "serve":
        return _serve(args)
    return asyncio.run(_smoke(args.cwd))


def _serve(args: argparse.Namespace) -> int:
    if not args.fake and _refuse_api_key():
        return 2
    token = os.environ.get("CLAUDE_REMOTE_TOKEN") or None
    if token is None and args.host not in ("127.0.0.1", "localhost"):
        print("CLAUDE_REMOTE_TOKEN est obligatoire quand le serveur écoute sur le réseau.", file=sys.stderr)
        return 2
    import uvicorn

    from .app import create_app

    store = Store(args.db)
    if store.get_machine(args.contact) is None:
        store.add_machine(Machine(id=args.contact, name=args.contact, role=MachineRole.CONTACT))
    if args.fake and store.get_machine("worker-1") is None:  # démo : un relais pour voir deux machines
        store.add_machine(Machine(id="worker-1", name="worker-1", role=MachineRole.RELAY, ssh_target="root@worker-1"))
    manager = SessionManager(store, _runner_for(args.fake))
    manager.recover()
    if not Path(args.web, "index.html").is_file():
        print(f"Interface absente ({args.web}) : seule l'API est servie. Construis-la avec `npm run build`.")
    uvicorn.run(create_app(manager, token=token, web_dir=args.web), host=args.host, port=args.port)
    return 0


async def _smoke(cwd: str) -> int:
    """Essai réel, sur le nœud de contact, à la main : une session, un second tour, un fork, une lecture
    par Bash, une écriture demandée puis refusée.

    Consomme un peu de l'abonnement (quelques messages courts). Rien n'est modifié sur la machine."""
    if _refuse_api_key():
        return 2
    store = Store()
    store.add_machine(Machine(id="local", name="local", role=MachineRole.CONTACT))
    manager = SessionManager(store, lambda _m: _runner(fake=False))
    ok = True

    def show(session_id: str, title: str) -> SessionStatus:
        s = manager.get(session_id)
        print(f"\n== {title} · {s.status.value} · session SDK {s.sdk_session_id}")
        for e in store.list_events(session_id):
            p = e.payload
            text = p.get("text") or p.get("message") or p.get("reason") or p.get("output") or p.get("name")
            print(f"  [{e.type.value}] {str(text)[:200]}")
        return s.status

    def check(label: str, cond: bool) -> None:
        nonlocal ok
        ok = ok and cond
        print(f"{'OK ' if cond else 'ÉCHEC'} {label}")

    s = await manager.create(
        SessionCreate(
            kind=SessionKind.INDEPENDENT,
            machine_id="local",
            cwd=cwd,
            prompt="Lis les 5 premières lignes du fichier README.md de ce dossier avec l'outil Read, "
            "puis résume-les en une phrase.",
        )
    )
    await manager.drain()
    check("premier tour", show(s.id, "Premier tour") is SessionStatus.WAITING_INPUT)
    first_sdk = manager.get(s.id).sdk_session_id

    await manager.send(s.id, "Rappelle-moi en une phrase ce que tu viens de faire.")
    await manager.drain()
    check("reprise de la même session", show(s.id, "Second tour").value == "waiting_input")
    check("même session SDK après reprise", manager.get(s.id).sdk_session_id == first_sdk)

    before = store.count_events(s.id)
    f = await manager.fork(s.id, ForkCreate(prompt="Dans ce fork, résume la conversation en une phrase."))
    await manager.drain()
    check("fork", show(f.id, "Fork").value == "waiting_input")
    check("fork = nouvelle session SDK", manager.get(f.id).sdk_session_id not in (None, first_sdk))
    check("session d'origine intacte", store.count_events(s.id) == before)

    await manager.send(s.id, "Lance la commande `ls` avec l'outil Bash, puis dis-moi combien de fichiers tu vois.")
    await manager.drain()
    show(s.id, "Bash en lecture")
    check("ls passe sans demande d'accord", store.list_approvals() == [] and bool(_bash_results(store, s.id)))

    await manager.send(
        s.id, "Crée le fichier claude-remote-essai.txt contenant « test » (c'est un test : je vais refuser)."
    )
    approval = await _wait_for_approval(manager, s.id)
    check("l'écriture attend un accord", approval is not None)
    if approval is not None:
        await manager.decide(approval, ApprovalDecision.DENIED)
    await manager.drain()
    show(s.id, "Écriture refusée")
    check("aucun fichier créé", not os.path.exists(os.path.join(cwd, "claude-remote-essai.txt")))

    print("\nRésultat :", "tout est bon" if ok else "au moins un point a échoué")
    return 0 if ok else 1


def _bash_results(store: Store, session_id: str) -> list[str]:
    events = store.list_events(session_id)
    bash = {e.payload.get("id") for e in events if e.type is EventType.TOOL and e.payload.get("name") == "Bash"}
    return [
        str(e.payload.get("output"))
        for e in events
        if e.type is EventType.TOOL_RESULT and e.payload.get("tool_use_id") in bash
    ]


async def _wait_for_approval(manager: SessionManager, session_id: str, seconds: float = 180) -> int | None:
    """Attend qu'une demande d'accord arrive pour cette session (ou que le tour finisse)."""
    for _ in range(int(seconds * 10)):
        pending = [a for a in manager.store.list_approvals(pending_only=True) if a.session_id == session_id]
        if pending:
            return pending[0].id
        if manager.get(session_id).status is not SessionStatus.RUNNING:
            return None
        await asyncio.sleep(0.1)
    return None


if __name__ == "__main__":
    raise SystemExit(main())
