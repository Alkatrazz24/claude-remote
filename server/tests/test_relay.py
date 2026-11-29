"""Jalon 6 : une machine relais pilotée depuis le nœud de contact par un canal (SSH en vrai, tuyaux ici)."""

from __future__ import annotations

import asyncio
import sys
from collections.abc import Callable

import pytest

from claude_remote.manager import SessionManager
from claude_remote.models import (
    ApprovalDecision,
    EventType,
    MachineRole,
    Session,
    SessionCreate,
    SessionKind,
    SessionStatus,
)
from claude_remote.relay import Connect, RelayRunner, RelayServer, Writer
from claude_remote.runner import RETURN_RESULT, FakeRunner, Runner, TurnRequest, say, tool, use
from claude_remote.store import Store


def pipe_connect(remote: Runner) -> tuple[Connect, Callable[[], None]]:
    """Un canal en mémoire : chaque connexion démarre un RelayServer neuf. `cut()` coupe la connexion en cours."""
    current: dict[str, Callable[[], None]] = {}
    servers: set[asyncio.Task[None]] = set()

    async def connect() -> tuple[asyncio.StreamReader, Writer, Callable[[], None]]:
        to_relay, to_contact = asyncio.StreamReader(), asyncio.StreamReader()

        async def contact_write(data: bytes) -> None:
            if to_relay.at_eof():
                raise OSError("canal fermé")
            to_relay.feed_data(data)

        async def relay_write(data: bytes) -> None:
            if not to_contact.at_eof():
                to_contact.feed_data(data)

        def close() -> None:
            for r in (to_relay, to_contact):
                if not r.at_eof():
                    r.feed_eof()

        servers.add(asyncio.create_task(RelayServer(remote, relay_write).serve(to_relay)))
        current["close"] = close
        return to_contact, contact_write, close

    def cut() -> None:
        current["close"]()

    return connect, cut


@pytest.fixture
def remote() -> FakeRunner:
    r = FakeRunner()
    r.when("installe", tool("Bash", "dnf install -y htop", "Installé"), say("Fini."))
    r.when("consigne", say("ok"), use(RETURN_RESULT, summary="prêt"))
    r.when("lent", say("je commence"), tool("Bash", "sleep 1", ""))
    return r


@pytest.fixture
def relayed(
    store: Store, runner: FakeRunner, remote: FakeRunner
) -> tuple[SessionManager, RelayRunner, Callable[[], None]]:
    connect, cut = pipe_connect(remote)
    relay = RelayRunner(connect, "worker-1")
    manager = SessionManager(store, lambda m: relay if m.role is MachineRole.RELAY else runner)
    return manager, relay, cut


def on_worker(prompt: str, kind: SessionKind = SessionKind.INDEPENDENT, parent: str | None = None) -> SessionCreate:
    return SessionCreate(kind=kind, machine_id="worker-1", prompt=prompt, parent_id=parent)


async def until(cond: Callable[[], bool]) -> None:
    for _ in range(200):
        if cond():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("condition jamais remplie")


async def test_a_turn_runs_on_the_relay(
    relayed: tuple[SessionManager, RelayRunner, Callable[[], None]], store: Store, remote: FakeRunner
) -> None:
    manager, _, _ = relayed
    s = await manager.create(on_worker("bonjour"))
    await manager.drain()
    assert manager.get(s.id).status is SessionStatus.WAITING_INPUT
    assert store.list_events(s.id)[-1].payload["text"] == "Reçu : bonjour"
    assert manager.get(s.id).sdk_session_id
    assert remote.calls[0].session.id == s.id  # le tour a bien été joué de l'autre côté

    await manager.send(s.id, "encore")
    await manager.drain()
    assert remote.calls[1].resume == manager.get(s.id).sdk_session_id  # reprise de la même session


async def test_permission_on_the_relay_is_asked_on_the_contact(
    relayed: tuple[SessionManager, RelayRunner, Callable[[], None]], store: Store
) -> None:
    manager, _, _ = relayed
    s = await manager.create(on_worker("installe htop"))
    await until(lambda: manager.get(s.id).status is SessionStatus.WAITING_APPROVAL)
    (approval,) = store.list_approvals(pending_only=True)
    assert approval.details["tool"] == "Bash" and approval.session_id == s.id
    await manager.decide(approval.id, ApprovalDecision.APPROVED)
    await manager.drain()
    outputs = [e.payload["output"] for e in store.list_events(s.id) if e.type is EventType.TOOL_RESULT]
    assert outputs == ["Installé"]


async def test_a_sub_on_the_relay_returns_its_result(
    relayed: tuple[SessionManager, RelayRunner, Callable[[], None]], store: Store, runner: FakeRunner
) -> None:
    manager, _, _ = relayed
    runner.when("résultat", say("Bien reçu."))
    p = await manager.create(SessionCreate(kind=SessionKind.PRINCIPAL, machine_id="main", prompt="salut"))
    await manager.drain()
    sub = await manager.create(on_worker("consigne : vérifie", SessionKind.SUB, p.id))
    await manager.drain()
    assert manager.get(sub.id).status is SessionStatus.DONE
    assert any("prêt" in e.payload.get("text", "") for e in store.list_events(p.id) if e.type is EventType.USER_MESSAGE)


async def test_a_cut_channel_fails_the_turn_then_reconnects(
    relayed: tuple[SessionManager, RelayRunner, Callable[[], None]], store: Store, remote: FakeRunner
) -> None:
    manager, _, cut = relayed
    remote.delay = 0.05
    s = await manager.create(on_worker("lent"))
    await until(lambda: any(e.type is EventType.ASSISTANT_MESSAGE for e in store.list_events(s.id)))
    cut()
    await manager.drain()
    assert manager.get(s.id).status is SessionStatus.ERROR
    assert "relais worker-1" in store.list_events(s.id)[-1].payload["message"]

    remote.delay = 0
    await manager.send(s.id, "on reprend")
    await manager.drain()
    assert manager.get(s.id).status is SessionStatus.WAITING_INPUT


async def test_the_relay_cannot_speak_for_another_session(store: Store) -> None:
    calls: list[tuple[str, str]] = []

    class Orch:
        async def return_result(self, session_id: str, summary: str) -> str:
            calls.append((session_id, summary))
            return "ok"

    sent: list[bytes] = []
    reader = asyncio.StreamReader()

    async def write(data: bytes) -> None:
        sent.append(data)

    async def connect() -> tuple[asyncio.StreamReader, Writer, Callable[[], None]]:
        return reader, write, lambda: None

    relay = RelayRunner(connect, "worker-1")
    session = Session(
        id="vraie", title="t", kind=SessionKind.SUB, machine_id="worker-1", parent_id=None, cwd="/",
        permission_mode="default", status=SessionStatus.RUNNING, created_at="2026-01-01T00:00:00Z",
    )  # fmt: skip

    async def emit(_t: EventType, _p: dict[str, object]) -> None: ...

    turn = asyncio.create_task(relay.run_turn(TurnRequest(session, "x", None, False, Orch()), emit))  # type: ignore[arg-type]
    await until(lambda: bool(sent))
    reader.feed_data("bannière SSH sans JSON\n".encode())
    reader.feed_data(b'{"t":"call","turn":1,"req":5,"method":"return_result","args":["autre","fini"]}\n')
    reader.feed_data(b'{"t":"call","turn":1,"req":6,"method":"shutdown","args":[]}\n')
    await until(lambda: len(sent) == 3)
    assert calls == [("vraie", "fini")]
    assert b'"req": 6' in sent[2] and "refusé".encode() in sent[2]
    reader.feed_data(b'{"t":"done","turn":1,"sdk_id":"sdk-9"}\n')
    assert await turn == "sdk-9"


async def test_relay_command_over_real_pipes(store: Store) -> None:
    """La vraie commande `claude-remote relay --fake`, lancée comme le ferait SSH."""

    async def connect() -> tuple[asyncio.StreamReader, Writer, Callable[[], None]]:
        proc = await asyncio.create_subprocess_exec(
            sys.executable, "-m", "claude_remote.cli", "relay", "--fake",
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        )  # fmt: skip
        assert proc.stdin is not None and proc.stdout is not None
        stdin = proc.stdin

        async def write(data: bytes) -> None:
            stdin.write(data)
            await stdin.drain()

        return proc.stdout, write, proc.terminate

    relay = RelayRunner(connect, "worker-1")
    manager = SessionManager(store, lambda _m: relay)
    s = await manager.create(on_worker("état du raid ?"))
    await manager.drain()
    await relay.close()
    events = store.list_events(s.id)
    assert manager.get(s.id).status is SessionStatus.WAITING_INPUT, events[-1].payload
    assert any("md0 est sain" in e.payload.get("text", "") for e in events)


def test_ssh_command_with_and_without_jump_host() -> None:
    from claude_remote.relay import option_rebond, ssh_command

    assert ssh_command("root@10.0.0.2") == [
        "ssh", "-T", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=30", "--", "root@10.0.0.2", "claude-remote relay"
    ]  # fmt: skip
    cmd = ssh_command("root@10.0.0.61", via="root@10.0.0.1:2222", ssh=["ssh", "-i", "C:/a b/cle"])
    assert cmd[:3] == ["ssh", "-i", "C:/a b/cle"]
    assert "-J" not in cmd  # -J ne passerait pas la clé de l'app au rebond
    # Le rebond reçoit la même commande ssh, donc la même clé, et jamais de mot de passe.
    proxy = cmd[cmd.index("-o", cmd.index("ServerAliveInterval=30")) + 1]
    assert proxy == 'ProxyCommand=ssh -i "C:/a b/cle" -o BatchMode=yes -W %h:%p -- ssh://root@10.0.0.1:2222'
    assert cmd[-3:] == ["--", "root@10.0.0.61", "claude-remote relay"]
    # Un % de la commande de la personne est doublé, pour qu'OpenSSH ne le remplace pas.
    assert option_rebond(["ssh", "-o", "ControlPath=~/%r@%h"], "y") == [
        "-o", "ProxyCommand=ssh -o ControlPath=~/%%r@%%h -o BatchMode=yes -W %h:%p -- y"
    ]  # fmt: skip
    assert option_rebond(["ssh"], None) == []


def test_ssh_destination_with_port() -> None:
    from claude_remote.relay import ssh_destination

    assert ssh_destination("root@10.0.0.2") == "root@10.0.0.2"
    assert ssh_destination("root@10.0.0.2:2222") == "ssh://root@10.0.0.2:2222"
    assert ssh_destination("root@[fd00::1]:2222") == "ssh://root@[fd00::1]:2222"


def test_raison_fin_dit_quoi_faire() -> None:
    from claude_remote.relay import raison_fin

    assert raison_fin(127, ["bash: line 1: claude-remote: command not found"]).startswith(
        "claude-remote n'est pas installé sur la machine"
    )
    assert "Poser la clé" in raison_fin(255, ["root@s: Permission denied (publickey,password)."])
    assert "clé d'hôte" in raison_fin(255, ["Host key verification failed."])
    assert raison_fin(255, ["ssh: connect to host x port 22: Connection refused"]) == (
        "connexion SSH impossible (ssh : ssh: connect to host x port 22: Connection refused)"
    )
    assert raison_fin(0, []) == "le relais a fermé le canal (code 0)"


async def test_le_tour_dit_pourquoi_ssh_s_est_arrete(store: Store) -> None:
    """Un relais où claude-remote manque : le message de la session le dit, au lieu de « canal fermé »."""
    from claude_remote.relay import ssh_connect

    faux_ssh = ["sh", "-c", 'echo "bash: claude-remote: command not found" >&2; exit 127', "ssh"]
    relay = RelayRunner(ssh_connect("root@worker-1", ssh=faux_ssh), "worker-1")
    manager = SessionManager(store, lambda _m: relay)
    s = await manager.create(on_worker("état du raid ?"))
    await manager.drain()
    await relay.close()
    textes = " ".join(str(e.payload) for e in store.list_events(s.id))
    assert "claude-remote n'est pas installé sur la machine" in textes, textes


async def test_un_accord_que_plus_rien_n_attend_se_referme(
    relayed: tuple[SessionManager, RelayRunner, Callable[[], None]], store: Store
) -> None:
    """Le canal tombe pendant une demande d'accord : la carte se referme au lieu de rester cliquable."""
    from claude_remote.manager import SessionError

    manager, _, cut = relayed
    s = await manager.create(on_worker("installe htop"))
    await until(lambda: manager.get(s.id).status is SessionStatus.WAITING_APPROVAL)
    (approval,) = store.list_approvals(pending_only=True)
    cut()
    await manager.drain()
    await until(lambda: not store.list_approvals(pending_only=True))
    fin = [e.payload for e in store.list_events(s.id) if e.type is EventType.PERMISSION_DECISION]
    assert fin == [{"approval_id": approval.id, "decision": "denied", "expired": True}]
    with pytest.raises(SessionError) as err:
        await manager.decide(approval.id, ApprovalDecision.APPROVED)
    assert err.value.code == 409
