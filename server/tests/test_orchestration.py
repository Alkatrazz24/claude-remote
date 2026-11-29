"""Jalon 4 : l'orchestrateur propose des sous-sessions, l'utilisateur décide, le résultat revient une fois."""

from __future__ import annotations

import httpx
import pytest

from claude_remote.manager import SessionError, SessionManager
from claude_remote.models import ApprovalDecision, EventType, SessionCreate, SessionKind, SessionStatus
from claude_remote.runner import (
    LIST_SESSIONS,
    RETURN_RESULT,
    START_SUBSESSION,
    FakeRunner,
    call_tool,
    fail,
    say,
    use,
)
from claude_remote.store import Store

PROPOSE = use(START_SUBSESSION, machine_id="worker-1", cwd="/opt", title="Pilotes GPU", prompt="Installe les pilotes.")


def principal(prompt: str = "prépare worker-1") -> SessionCreate:
    return SessionCreate(kind=SessionKind.PRINCIPAL, machine_id="main", prompt=prompt)


def types(store: Store, sid: str) -> list[EventType]:
    return [e.type for e in store.list_events(sid)]


@pytest.fixture
def scripted(runner: FakeRunner) -> FakeRunner:
    runner.when("consigne de l'orchestrateur", say("ok"), use(RETURN_RESULT, summary="pilotes installés"))
    runner.when("résultat de la sous-session", say("Bien reçu."))
    runner.when("refusé", say("Compris."))
    runner.when("prépare", PROPOSE, say("Proposition envoyée."))
    return runner


async def test_proposal_waits_for_user(manager: SessionManager, store: Store, scripted: FakeRunner) -> None:
    p = await manager.create(principal())
    await manager.drain()
    assert [s.id for s in store.list_sessions()] == [p.id]  # rien n'est lancé
    (approval,) = store.list_approvals(pending_only=True)
    assert approval.session_id == p.id and approval.details["machine_id"] == "worker-1"
    request = next(e for e in store.list_events(p.id) if e.type is EventType.LAUNCH_REQUEST)
    assert request.payload["approval_id"] == approval.id and request.payload["title"] == "Pilotes GPU"
    tool_result = next(e for e in store.list_events(p.id) if e.type is EventType.TOOL_RESULT)
    assert "Rien n'est lancé" in tool_result.payload["output"]


async def test_approved_sub_runs_and_returns_once(manager: SessionManager, store: Store, scripted: FakeRunner) -> None:
    p = await manager.create(principal())
    await manager.drain()
    (approval,) = store.list_approvals(pending_only=True)

    decided = await manager.decide(approval.id, ApprovalDecision.APPROVED)
    await manager.drain()
    sub = manager.get(decided.created_session_id or "")
    assert (sub.kind, sub.parent_id, sub.machine_id, sub.cwd) == (SessionKind.SUB, p.id, "worker-1", "/opt")
    brief = store.list_events(sub.id)[0]
    assert brief.payload["kind"] == "brief" and "Installe les pilotes." in brief.payload["text"]
    assert sub.status is SessionStatus.DONE  # a renvoyé son résultat
    assert EventType.RESULT in types(store, sub.id)

    delivered = [e for e in store.list_events(p.id) if e.payload.get("kind") == "result"]
    assert len(delivered) == 1
    assert delivered[0].payload["from_session"] == sub.id and "pilotes installés" in delivered[0].payload["text"]
    assert manager.get(p.id).status is SessionStatus.WAITING_INPUT

    # Un second renvoi est refusé : le résultat n'arrive qu'une fois.
    assert "déjà renvoyé" in await manager.return_result(sub.id, "encore")
    assert len([e for e in store.list_events(p.id) if e.payload.get("kind") == "result"]) == 1


async def test_denied_proposal_tells_the_orchestrator(
    manager: SessionManager, store: Store, scripted: FakeRunner
) -> None:
    p = await manager.create(principal())
    await manager.drain()
    (approval,) = store.list_approvals(pending_only=True)
    await manager.decide(approval.id, ApprovalDecision.DENIED)
    await manager.drain()
    assert len(store.list_sessions()) == 1
    decision = next(e for e in store.list_events(p.id) if e.type is EventType.LAUNCH_DECISION)
    assert decision.payload == {"approval_id": approval.id, "decision": "denied"}
    told = [e for e in store.list_events(p.id) if e.payload.get("kind") == "denied"]
    assert len(told) == 1 and "refusé" in told[0].payload["text"]
    with pytest.raises(SessionError) as err:
        await manager.decide(approval.id, ApprovalDecision.APPROVED)
    assert err.value.code == 409


async def test_result_waits_while_orchestrator_is_busy(store: Store) -> None:
    runner = FakeRunner(delay=0.05)
    runner.when("consigne de l'orchestrateur", use(RETURN_RESULT, summary="fini"))
    runner.when("prépare", PROPOSE)
    runner.when("longue", say("1"), say("2"), say("3"), say("4"), say("5"), say("6"))
    manager = SessionManager(store, lambda _m: runner)
    p = await manager.create(principal())
    await manager.drain()
    (approval,) = store.list_approvals(pending_only=True)
    await manager.send(p.id, "une longue réflexion")  # la principale est occupée…
    await manager.decide(approval.id, ApprovalDecision.APPROVED)  # …quand la sous-session finit
    await manager.drain()
    events = store.list_events(p.id)
    results = [e for e in events if e.payload.get("kind") == "result"]
    assert len(results) == 1
    long_turn_end = max(e.seq for e in events if e.payload.get("text") == "6")
    assert results[0].seq > long_turn_end  # remis après la fin du tour, pas au milieu


async def test_failed_sub_is_reported_to_the_orchestrator(store: Store) -> None:
    runner = FakeRunner()
    runner.when("consigne de l'orchestrateur", fail("Claude Code injoignable"))
    runner.when("prépare", PROPOSE)
    manager = SessionManager(store, lambda _m: runner)
    p = await manager.create(principal())
    await manager.drain()
    (approval,) = store.list_approvals(pending_only=True)
    await manager.decide(approval.id, ApprovalDecision.APPROVED)
    await manager.drain()
    failed = [e for e in store.list_events(p.id) if e.payload.get("kind") == "failed"]
    assert len(failed) == 1 and "injoignable" in failed[0].payload["text"]


async def test_tools_depend_on_session_kind(manager: SessionManager, store: Store) -> None:
    solo = await manager.create(SessionCreate(kind=SessionKind.INDEPENDENT, machine_id="main", prompt="x"))
    await manager.drain()
    s = manager.get(solo.id)
    assert "indisponible" in await call_tool(manager, s, START_SUBSESSION, {"machine_id": "main", "prompt": "y"})
    assert "indisponible" in await call_tool(manager, s, RETURN_RESULT, {"summary": "y"})
    assert store.list_approvals() == []


async def test_bad_proposals_are_explained(manager: SessionManager, store: Store) -> None:
    p = await manager.create(principal("bonjour"))
    await manager.drain()
    s = manager.get(p.id)
    out = await call_tool(manager, s, START_SUBSESSION, {"machine_id": "compute-01", "prompt": "x", "title": "t"})
    assert "Machine inconnue" in out and "worker-1" in out
    assert "vide" in await call_tool(manager, s, START_SUBSESSION, {"machine_id": "main", "prompt": " "})
    assert store.list_approvals() == []
    listing = await call_tool(manager, s, LIST_SESSIONS, {})
    assert p.id in listing and "worker-1 (relay)" in listing


async def test_approvals_api(client: httpx.AsyncClient, manager: SessionManager, scripted: FakeRunner) -> None:
    await manager.create(principal())
    await manager.drain()
    pending = (await client.get("/api/approvals", params={"pending": "true"})).json()
    assert len(pending) == 1 and pending[0]["kind"] == "launch"
    r = await client.post(f"/api/approvals/{pending[0]['id']}", json={"decision": "approved"})
    assert r.status_code == 200 and r.json()["created_session_id"]
    await manager.drain()
    assert (await client.get("/api/approvals", params={"pending": "true"})).json() == []
    again = await client.post(f"/api/approvals/{pending[0]['id']}", json={"decision": "denied"})
    assert again.status_code == 409
    assert (await client.post("/api/approvals/999", json={"decision": "denied"})).status_code == 404


async def test_modele_choisi_par_tache_et_tokens_par_session(
    manager: SessionManager, store: Store, runner: FakeRunner
) -> None:
    from claude_remote.models import Reglages, ReglagesUpdate

    runner.contexte = True
    runner.when("consigne de l'orchestrateur", say("RAID sain."), use(RETURN_RESULT, summary="md0 sain"))
    runner.when("résultat de la sous-session", say("Bien reçu."))
    runner.when(
        "surveille",
        use(
            START_SUBSESSION,
            machine_id="worker-1",
            title="RAID",
            prompt="Lis /proc/mdstat.",
            model="claude-haiku-5-5",
            effort="low",
        ),
        use(
            START_SUBSESSION, machine_id="worker-1", title="Pilotes", prompt="Installe.", model="-rf /", effort="turbo"
        ),
    )
    reglages = Reglages(model="claude-opus-5-5", effort="high")
    p = await manager.create(
        SessionCreate(kind=SessionKind.PRINCIPAL, machine_id="main", prompt="surveille le RAID", reglages=reglages)
    )
    await manager.drain()
    raid, pilotes = store.list_approvals(pending_only=True)
    assert (raid.details["model"], raid.details["effort"]) == ("claude-haiku-5-5", "low")  # le choix de Claude
    assert (pilotes.details["model"], pilotes.details["effort"]) == ("claude-opus-5-5", "high")  # invalide : hérité
    launches = [e.payload for e in store.list_events(p.id) if e.type is EventType.LAUNCH_REQUEST]
    assert launches[0]["model"] == "claude-haiku-5-5"  # visible sur la carte

    sub = manager.get((await manager.decide(raid.id, ApprovalDecision.APPROVED)).created_session_id or "")
    assert (sub.reglages.model, sub.reglages.effort) == ("claude-haiku-5-5", "low")
    # La personne change le modèle proposé sur la carte avant de lancer.
    choix = ReglagesUpdate(model="claude-sonnet-5-5")
    sub2 = manager.get((await manager.decide(pilotes.id, ApprovalDecision.APPROVED, choix)).created_session_id or "")
    assert (sub2.reglages.model, sub2.reglages.effort) == ("claude-sonnet-5-5", "high")
    await manager.drain()

    (racine,) = [n for n in manager.tree() if n.id == p.id]
    enfants = {n.id: n for n in racine.children}
    assert racine.tokens > 0 and enfants[sub.id].tokens > 0
    contexte = [e.payload for e in store.list_events(sub.id) if e.type is EventType.CONTEXTE]
    assert contexte[0]["modele"] == "claude-haiku-5-5"
    attendu = sum(c["entree"] + c["sortie"] + c["cache_lu"] + c["cache_cree"] for c in contexte)
    assert enfants[sub.id].tokens == attendu


async def test_carte_de_lancement_avec_d_autres_reglages(
    client: httpx.AsyncClient, store: Store, scripted: FakeRunner
) -> None:
    await client.post("/api/sessions", json={"kind": "principal", "machine_id": "main", "prompt": "prépare worker-1"})
    for _ in range(50):
        pending = (await client.get("/api/approvals?pending=true")).json()
        if pending:
            break
        import asyncio

        await asyncio.sleep(0.02)
    r = await client.post(
        f"/api/approvals/{pending[0]['id']}", json={"decision": "approved", "reglages": {"effort": "turbo"}}
    )
    assert r.status_code == 422
    r = await client.post(
        f"/api/approvals/{pending[0]['id']}", json={"decision": "approved", "reglages": {"model": "claude-haiku-5-5"}}
    )
    assert r.status_code == 200, r.text
    assert store.get_session(r.json()["created_session_id"]).reglages.model == "claude-haiku-5-5"  # type: ignore[union-attr]
