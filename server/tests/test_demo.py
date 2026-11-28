"""Le faux Claude de la démo, le garde des relais et la date de dernière activité."""

from __future__ import annotations

from claude_remote.cli import RelayNotReady, _runner_for
from claude_remote.manager import SessionManager
from claude_remote.models import EventType, Machine, MachineRole, SessionCreate, SessionKind, SessionStatus
from claude_remote.runner import FakeRunner, demo_runner, tool
from claude_remote.store import Store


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
    ]
    assert store.list_events(s.id)[-1].payload["text"] == "Reçu : bonjour"


async def test_relay_sessions_fail_clearly_until_milestone_6(store: Store) -> None:
    pick = _runner_for(fake=False)
    contact = Machine(id="main", name="main", role=MachineRole.CONTACT)
    relay = Machine(id="worker-1", name="worker-1", role=MachineRole.RELAY)
    assert isinstance(pick(relay), RelayNotReady) and not isinstance(pick(contact), RelayNotReady)
    assert not isinstance(_runner_for(fake=True)(relay), RelayNotReady)  # la démo simule le relais

    manager = SessionManager(store, lambda _m: RelayNotReady())
    s = await manager.create(SessionCreate(kind=SessionKind.INDEPENDENT, machine_id="worker-1", prompt="x"))
    await manager.drain()
    assert manager.get(s.id).status is SessionStatus.ERROR
    assert "jalon 6" in store.list_events(s.id)[-1].payload["message"]


async def test_updated_at_follows_activity(store: Store, manager: SessionManager) -> None:
    s = await manager.create(SessionCreate(kind=SessionKind.INDEPENDENT, machine_id="main", prompt="x"))
    await manager.drain()
    after = manager.get(s.id)
    assert after.updated_at is not None and after.updated_at >= after.created_at
