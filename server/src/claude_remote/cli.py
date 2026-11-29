"""Points d'entrée : `claude-remote serve`, `relay`, `client` et `smoke`."""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
from collections.abc import Callable, Sequence
from pathlib import Path

from . import __version__
from .acces import Acces, cle_app, rebond, ssh_app
from .manager import SessionManager
from .models import (
    ApprovalDecision,
    EventType,
    ForkCreate,
    Machine,
    MachineCreate,
    MachineKind,
    MachineRole,
    SessionCreate,
    SessionKind,
    SessionStatus,
)
from .relay import RelayRunner, serve_stdio, ssh_connect
from .runner import Emit, Runner, RunnerError, TurnRequest, demo_runner
from .store import Store

# L'interface construite (claude-remote/web/dist), à côté du dossier server/ dans le dépôt.
DEFAULT_WEB = Path(__file__).resolve().parents[3] / "web" / "dist"


def _runner(fake: bool) -> Runner:
    if fake:
        return demo_runner()
    from .claude_runner import ClaudeRunner

    return ClaudeRunner()


class NoSSH:
    """Un relais sans accès SSH déclaré : la session échoue clairement au lieu de tourner,
    par erreur, sur le nœud de contact."""

    async def run_turn(self, req: TurnRequest, emit: Emit) -> str:
        raise RunnerError(f"la machine {req.session.machine_id} est un relais sans accès SSH (ssh_target vide)")


def _runner_for(
    fake: bool,
    relay_command: str = "claude-remote relay",
    ssh: Sequence[str] = ("ssh",),
    lookup: Callable[[str], Machine | None] = lambda _id: None,
) -> Callable[[Machine], Runner]:
    """Nœud de contact : l'exécuteur local. Relais : un canal SSH par machine, ouvert au premier tour.
    En démo, tout tourne sur le faux Claude local."""
    local = _runner(fake)
    relays: dict[tuple[str, str, str | None], RelayRunner] = {}

    def pick(machine: Machine) -> Runner:
        if fake or machine.role is MachineRole.CONTACT:
            return local
        if not machine.ssh_target:
            return NoSSH()
        via = rebond(machine, lookup)  # le sien, sinon la cible de son serveur
        key = (machine.id, machine.ssh_target, via)
        if key not in relays:
            connect = ssh_connect(machine.ssh_target, relay_command, via, ssh)
            relays[key] = RelayRunner(connect, machine.id)
        return relays[key]

    return pick


def _declare_relay(store: Store, spec: str) -> bool:
    """`--relay id=cible` ou `--relay id=cible,via=rebond` : ajoute le relais, ou met à jour sa cible et
    son rebond SSH s'il existe déjà."""
    machine_id, _, rest = spec.partition("=")
    target, _, via_part = rest.partition(",")
    machine_id, target = machine_id.strip(), target.strip()
    via: str | None = None
    if via_part:
        key, _, value = via_part.partition("=")
        if key.strip() != "via" or not value.strip():
            return False
        via = value.strip()
    try:
        MachineCreate(id=machine_id, name=machine_id, ssh_target=target, ssh_via=via)
    except ValueError:
        return False
    if not target:
        return False
    existing = store.get_machine(machine_id)
    if existing is None:
        store.add_machine(
            Machine(id=machine_id, name=machine_id, role=MachineRole.RELAY, ssh_target=target, ssh_via=via)
        )
    elif existing.role is MachineRole.RELAY and (existing.ssh_target, existing.ssh_via) != (target, via):
        store.set_ssh_target(machine_id, target, via)
    return existing is None or existing.role is MachineRole.RELAY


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
    parser.add_argument("--version", action="version", version=f"claude-remote {__version__}")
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

    serve.add_argument(
        "--relay",
        action="append",
        default=[],
        metavar="ID=CIBLE_SSH[,via=REBOND]",
        help="déclarer un relais au démarrage, ex. worker-1=root@10.0.0.2, ou un nœud joint en rebond par "
        "son serveur : gpu-1=root@10.0.0.61,via=root@10.0.0.1 (répétable)",
    )
    serve.add_argument(
        "--ssh",
        default=os.environ.get("CLAUDE_REMOTE_SSH", "ssh"),
        help='commande ssh vers les relais, ex. "ssh -i ~/.ssh/ma_cle"',
    )
    serve.add_argument(
        "--relay-command",
        default=os.environ.get("CLAUDE_REMOTE_RELAY_COMMAND", "claude-remote relay"),
        help="commande lancée par SSH sur les relais",
    )

    relay = sub.add_parser("relay", help="mode relais : lancé par le nœud de contact via SSH, parle sur stdin/stdout")
    relay.add_argument("--fake", action="store_true", help="faux Claude (tests) : rien n'est envoyé à Anthropic")

    client = sub.add_parser("client", help="mode client, sur ton poste : regroupe plusieurs serveurs")
    client.add_argument(
        "--serveur",
        action="append",
        default=[],
        metavar="ID=CIBLE",
        help="un serveur, ex. cluster-a=root@10.0.0.1 (tunnel SSH) ou cluster-b=http://10.1.0.5:8790 (répétable)",
    )
    client.add_argument("--port", type=int, default=8780, help="port local de l'interface")
    client.add_argument("--port-distant", type=int, default=8790, help="port de l'API sur les serveurs")
    client.add_argument("--ssh", default=os.environ.get("CLAUDE_REMOTE_SSH", "ssh"), help="commande ssh du poste")
    client.add_argument(
        "--web", default=os.environ.get("CLAUDE_REMOTE_WEB", str(DEFAULT_WEB)), help="dossier de l'interface construite"
    )

    smoke = sub.add_parser("smoke", help="essai réel avec Claude Code sur cette machine (lecture seule)")
    smoke.add_argument("--cwd", default=os.getcwd(), help="dossier de travail de l'essai")

    args = parser.parse_args(argv)
    if args.cmd == "serve":
        return _serve(args)
    if args.cmd == "relay":
        if not args.fake and _refuse_api_key():
            return 2
        asyncio.run(serve_stdio(_runner(args.fake)))
        return 0
    if args.cmd == "client":
        return _client(args)
    return asyncio.run(_smoke(args.cwd))


def _contact(store: Store, nom: str) -> str:
    """Le nœud de contact de la base : créé au premier lancement, puis toujours le même. Relancer avec un autre
    `--contact` ne doit pas en créer un second (la session principale ne saurait plus où tourner)."""
    deja = next((m for m in store.list_machines() if m.role is MachineRole.CONTACT), None)
    if deja is None:
        store.add_machine(Machine(id=nom, name=nom, role=MachineRole.CONTACT))
        return nom
    if deja.id != nom:
        print(f"Cette base a déjà son nœud de contact, « {deja.id} » : --contact {nom} est ignoré.", file=sys.stderr)
    return deja.id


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
    _contact(store, args.contact)
    for spec in args.relay:
        if not _declare_relay(store, spec):
            print(f"--relay {spec!r} : attendu ID=CIBLE_SSH[,via=REBOND], ex. worker-1=root@10.0.0.2", file=sys.stderr)
            return 2
    if args.fake and store.get_machine("worker-1") is None:  # démo : un relais pour voir deux machines
        store.add_machine(Machine(id="worker-1", name="worker-1", role=MachineRole.RELAY, ssh_target="root@worker-1"))
    if args.fake and store.get_machine("cluster-a") is None:  # démo : un cluster (serveur et deux nœuds) à superviser
        noeud = (MachineKind.NOEUD, "cluster-a")
        for n, (kind, parent) in {"cluster-a": (MachineKind.SERVEUR, None), "gpu-1": noeud, "gpu-2": noeud}.items():
            store.add_machine(
                Machine(id=n, name=n, role=MachineRole.RELAY, kind=kind, parent_id=parent, ssh_target=f"root@{n}")
            )
    from .client import commande_ssh

    # La clé SSH de l'app vit à côté de la base ; « Poser la clé » la dépose sur chaque machine.
    cle = cle_app(Path(args.db).resolve().parent)
    ssh = ssh_app(commande_ssh(args.ssh), cle)
    manager = SessionManager(store, _runner_for(args.fake, args.relay_command, ssh, store.get_machine))
    manager.recover()
    if not Path(args.web, "index.html").is_file():
        print(f"Interface absente ({args.web}) : seule l'API est servie. Construis-la avec `npm run build`.")
    from .systeme import Supervision, executeur_demo

    # La relève de l'état des machines (lecture seule) ; en démo, des lectures inventées, rien ne sort.
    supervision = Supervision(store, executeur_demo(), manager.bus.publish) if args.fake else None
    app = create_app(
        manager, token=token, web_dir=args.web, acces=Acces(ssh=ssh, cle=cle), supervision=supervision, surveiller=60
    )
    from .origine import proteger

    uvicorn.run(proteger(app, local_seulement=token is None), host=args.host, port=args.port)
    return 0


def _client(args: argparse.Namespace) -> int:
    import uvicorn

    from .client import Client, commande_ssh, create_client_app, parse_serveur

    if not args.serveur:
        print("Indique au moins un serveur : --serveur cluster-a=root@10.0.0.1", file=sys.stderr)
        return 2
    try:
        client = Client([parse_serveur(spec, args.port_distant) for spec in args.serveur], commande_ssh(args.ssh))
    except ValueError as exc:
        print(f"--serveur : {exc}", file=sys.stderr)
        return 2
    if not Path(args.web, "index.html").is_file():
        print(f"Interface absente ({args.web}) : construis-la avec `npm run build`.", file=sys.stderr)
        return 2
    print(f"Interface : http://127.0.0.1:{args.port}")
    for sid in client.serveurs:
        print(f"  {sid} : http://127.0.0.1:{args.port}/s/{sid}/")
    # Toujours sur la boucle locale : le client n'a pas de mot de passe à lui, ceux des serveurs suffisent.
    from .origine import proteger

    app = proteger(create_client_app(client, web_dir=args.web), local_seulement=True)
    uvicorn.run(app, host="127.0.0.1", port=args.port)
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
