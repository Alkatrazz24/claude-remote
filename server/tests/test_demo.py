"""Le faux Claude de la démo, le garde des relais et la date de dernière activité."""

from __future__ import annotations

import pytest

from claude_remote.cli import NoSSH, _runner_for
from claude_remote.manager import SessionManager
from claude_remote.models import EventType, Machine, MachineRole, SessionCreate, SessionKind, SessionStatus
from claude_remote.relay import RelayRunner
from claude_remote.runner import FakeRunner, demo_runner, tool
from claude_remote.store import Store


def test_un_seul_noeud_de_contact(capsys: pytest.CaptureFixture[str]) -> None:
    """Relancer avec un autre --contact garde le nœud de contact de la base, sans en créer un second."""
    from claude_remote.cli import _contact
    from claude_remote.models import MachineRole
    from claude_remote.store import Store

    store = Store()
    assert _contact(store, "main") == "main"
    assert _contact(store, "poste") == "main"
    assert "--contact poste est ignoré" in capsys.readouterr().err
    assert [m.id for m in store.list_machines() if m.role is MachineRole.CONTACT] == ["main"]


async def test_fake_tool_emits_call_then_result(store: Store) -> None:
    runner = FakeRunner().when("raid", tool("Bash", "cat /proc/mdstat", "[UU]"))
    manager = SessionManager(store, lambda _m: runner)
    s = await manager.create(SessionCreate(kind=SessionKind.INDEPENDENT, machine_id="main", prompt="raid ?"))
    await manager.drain()
    events = store.list_events(s.id)
    call, result = events[1], events[2]
    assert call.type is EventType.TOOL and call.payload["name"] == "Bash"
    assert result.type is EventType.TOOL_RESULT
    assert result.payload == {"tool_use_id": call.payload["id"], "output": "[UU]", "is_error": False}


async def test_demo_runner_reads_then_answers(store: Store) -> None:
    manager = SessionManager(store, lambda _m: demo_runner(delay=0))
    s = await manager.create(SessionCreate(kind=SessionKind.PRINCIPAL, machine_id="main", prompt="bonjour"))
    await manager.drain()
    types = [e.type for e in store.list_events(s.id)]
    assert types == [
        EventType.USER_MESSAGE,
        EventType.ASSISTANT_MESSAGE,
        EventType.TOOL,
        EventType.TOOL_RESULT,
        EventType.ASSISTANT_MESSAGE,
        EventType.CONTEXTE,  # comme le vrai Claude Code : la fenêtre de contexte en fin de tour
    ]
    assert store.list_events(s.id)[-2].payload["text"] == "Reçu : bonjour"


async def test_relay_machines_get_an_ssh_channel(store: Store) -> None:
    pick = _runner_for(fake=False)
    contact = Machine(id="main", name="main", role=MachineRole.CONTACT)
    relay = Machine(id="worker-1", name="worker-1", role=MachineRole.RELAY, ssh_target="root@10.0.0.2")
    assert isinstance(pick(relay), RelayRunner) and not isinstance(pick(contact), RelayRunner)
    assert pick(relay) is pick(relay)  # un seul canal par relais
    assert not isinstance(_runner_for(fake=True)(relay), RelayRunner)  # la démo simule le relais
    no_ssh = relay.model_copy(update={"ssh_target": None})
    assert isinstance(pick(no_ssh), NoSSH)

    manager = SessionManager(store, lambda _m: NoSSH())
    s = await manager.create(SessionCreate(kind=SessionKind.INDEPENDENT, machine_id="worker-1", prompt="x"))
    await manager.drain()
    assert manager.get(s.id).status is SessionStatus.ERROR
    assert "sans accès SSH" in store.list_events(s.id)[-1].payload["message"]


async def test_updated_at_follows_activity(store: Store, manager: SessionManager) -> None:
    s = await manager.create(SessionCreate(kind=SessionKind.INDEPENDENT, machine_id="main", prompt="x"))
    await manager.drain()
    after = manager.get(s.id)
    assert after.updated_at is not None and after.updated_at >= after.created_at


def test_relays_declared_at_startup(store: Store) -> None:
    from claude_remote.cli import _declare_relay

    assert _declare_relay(store, "worker-2=root@10.0.0.3")
    assert store.get_machine("worker-2").ssh_target == "root@10.0.0.3"  # type: ignore[union-attr]
    assert _declare_relay(store, "worker-2=admin@10.0.0.4")  # relancé avec une autre cible : mise à jour
    assert store.get_machine("worker-2").ssh_target == "admin@10.0.0.4"  # type: ignore[union-attr]
    assert not _declare_relay(store, "main=root@10.0.0.9")  # le nœud de contact n'est pas un relais
    assert not _declare_relay(store, "sans-cible")
    assert not _declare_relay(store, "Pas Bon=root@x")


def test_relay_reached_through_a_jump_host(store: Store) -> None:
    from claude_remote.cli import _declare_relay

    assert _declare_relay(store, "gpu-1=root@10.0.0.61,via=root@10.0.0.1")
    m = store.get_machine("gpu-1")
    assert m is not None and (m.ssh_target, m.ssh_via) == ("root@10.0.0.61", "root@10.0.0.1")
    assert _declare_relay(store, "gpu-1=root@10.0.0.61")  # sans rebond : le rebond est retiré
    assert store.get_machine("gpu-1").ssh_via is None  # type: ignore[union-attr]
    assert not _declare_relay(store, "gpu-1=root@10.0.0.61,via=")
    assert not _declare_relay(store, "gpu-1=root@10.0.0.61,par=root@x")
    assert not _declare_relay(store, "gpu-1=-oProxyCommand=x")  # une cible ne passe jamais pour une option
    assert not _declare_relay(store, "gpu-1=root@x,via=-oProxyCommand=x")
