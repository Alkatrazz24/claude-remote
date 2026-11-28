"""Jalon 5 : un outil à risque attend l'accord de l'utilisateur ; sans réponse, rien ne s'exécute."""

from __future__ import annotations

import asyncio

import httpx
import pytest

from claude_remote.manager import SessionError, SessionManager
from claude_remote.models import ApprovalDecision, EventType, SessionCreate, SessionKind, SessionStatus
from claude_remote.runner import FakeRunner, Step, say, tool
from claude_remote.store import Store


def start(prompt: str) -> SessionCreate:
    return SessionCreate(kind=SessionKind.INDEPENDENT, machine_id="main", prompt=prompt)


@pytest.fixture
def scripted(runner: FakeRunner) -> FakeRunner:
    runner.when("installe", tool("Bash", "dnf install -y htop", "Installé"), say("Fini."))
    runner.when("formate", tool("Bash", "mkfs.ext4 /dev/sdb1", "jamais"), say("Bloqué."))
    runner.when("lis", tool("Bash", "cat /proc/mdstat", "md0 [UU]"), say("Sain."))
    return runner


async def waiting(manager: SessionManager, store: Store, sid: str) -> int:
    """Attend que la session réclame un accord et renvoie le numéro de la demande."""
    for _ in range(100):
        if manager.get(sid).status is SessionStatus.WAITING_APPROVAL:
            (approval,) = store.list_approvals(pending_only=True)
            return approval.id
        await asyncio.sleep(0.01)
    raise AssertionError("aucune demande d'accord")


def results(store: Store, sid: str) -> list[str]:
    return [e.payload["output"] for e in store.list_events(sid) if e.type is EventType.TOOL_RESULT]


async def test_read_only_runs_without_asking(manager: SessionManager, store: Store, scripted: FakeRunner) -> None:
    s = await manager.create(start("lis le raid"))
    await manager.drain()
    assert results(store, s.id) == ["md0 [UU]"]
    assert store.list_approvals() == []


async def test_risky_command_waits_then_runs(manager: SessionManager, store: Store, scripted: FakeRunner) -> None:
    s = await manager.create(start("installe htop"))
    approval_id = await waiting(manager, store, s.id)
    assert results(store, s.id) == []  # rien ne s'exécute avant la réponse
    request = next(e for e in store.list_events(s.id) if e.type is EventType.PERMISSION_REQUEST)
    assert request.payload == {
        "approval_id": approval_id,
        "tool": "Bash",
        "input": {"command": "dnf install -y htop"},
        "reason": "installation ou mise à jour de paquets",
    }
    with pytest.raises(SessionError, match="accord"):
        await manager.send(s.id, "et alors ?")

    await manager.decide(approval_id, ApprovalDecision.APPROVED)
    await manager.drain()
    assert results(store, s.id) == ["Installé"]
    assert manager.get(s.id).status is SessionStatus.WAITING_INPUT
    decision = next(e for e in store.list_events(s.id) if e.type is EventType.PERMISSION_DECISION)
    assert decision.payload == {"approval_id": approval_id, "decision": "approved"}
    with pytest.raises(SessionError) as again:
        await manager.decide(approval_id, ApprovalDecision.DENIED)
    assert again.value.code == 409


async def test_denied_command_never_runs(manager: SessionManager, store: Store, scripted: FakeRunner) -> None:
    s = await manager.create(start("installe htop"))
    approval_id = await waiting(manager, store, s.id)
    await manager.decide(approval_id, ApprovalDecision.DENIED)
    await manager.drain()
    (out,) = results(store, s.id)
    assert out.startswith("L'utilisateur a refusé Bash")
    assert store.get_approval(approval_id).decision is ApprovalDecision.DENIED  # type: ignore[union-attr]


async def test_destructive_command_is_refused_without_asking(
    manager: SessionManager, store: Store, scripted: FakeRunner
) -> None:
    s = await manager.create(start("formate le disque"))
    await manager.drain()
    assert store.list_approvals() == []
    (out,) = results(store, s.id)
    assert "formatage" in out and "terminal" in out
    denied = [e for e in store.list_events(s.id) if e.type is EventType.TOOL and e.payload.get("denied")]
    assert len(denied) == 1


async def test_approval_through_the_api(
    manager: SessionManager, store: Store, scripted: FakeRunner, client: httpx.AsyncClient
) -> None:
    s = await manager.create(start("installe htop"))
    approval_id = await waiting(manager, store, s.id)
    pending = (await client.get("/api/approvals", params={"pending": True})).json()
    assert [(a["id"], a["kind"]) for a in pending] == [(approval_id, "tool")]
    r = await client.post(f"/api/approvals/{approval_id}", json={"decision": "approved"})
    assert r.status_code == 200 and r.json()["decision"] == "approved"
    await manager.drain()
    assert results(store, s.id) == ["Installé"]


async def test_restart_closes_what_was_waiting(store: Store, scripted: FakeRunner) -> None:
    first = SessionManager(store, lambda _m: scripted)
    s = await first.create(start("installe htop"))
    approval_id = await waiting(first, store, s.id)
    for task in list(first._tasks):  # le serveur s'arrête en plein milieu
        task.cancel()
    await asyncio.sleep(0)

    second = SessionManager(store, lambda _m: scripted)
    second.recover()
    assert second.get(s.id).status is SessionStatus.ERROR
    assert store.get_approval(approval_id).decision is ApprovalDecision.DENIED  # type: ignore[union-attr]
    assert store.list_events(s.id)[-1].payload["message"].startswith("Tour interrompu")
    with pytest.raises(SessionError) as late:
        await second.decide(approval_id, ApprovalDecision.APPROVED)
    assert late.value.code == 409


async def test_plan_mode_never_writes(manager: SessionManager, store: Store, runner: FakeRunner) -> None:
    runner.when("écris", Step("tool", data={"name": "Write", "input": {"file_path": "/root/a"}, "output": "écrit"}))
    s = await manager.create(start("écris").model_copy(update={"permission_mode": "plan"}))
    await manager.drain()
    assert store.list_approvals() == []
    (out,) = results(store, s.id)
    assert "mode plan" in out
