"""Règles de l'arbre des sessions et déroulé des tours, avec le faux Claude."""

import pytest

from claude_remote.manager import SessionError, SessionManager
from claude_remote.models import EventType, ForkCreate, SessionCreate, SessionKind, SessionStatus
from claude_remote.runner import FakeRunner, fail, say, tool


def principal(prompt: str = "Prépare worker-1 et vérifie le RAID") -> SessionCreate:
    return SessionCreate(kind=SessionKind.PRINCIPAL, machine_id="main", prompt=prompt)


async def test_principal_turn_runs_and_waits_for_input(manager: SessionManager, runner: FakeRunner) -> None:
    runner.when("raid", tool("Bash", "cat /proc/mdstat", "md0 [UU]"), say("RAID sain."))
    s = await manager.create(principal())
    assert s.status is SessionStatus.RUNNING
    await manager.drain()
    s = manager.get(s.id)
    assert s.status is SessionStatus.WAITING_INPUT
    assert s.sdk_session_id and s.sdk_session_id.startswith("fake-")
    types = [e.type for e in manager.store.list_events(s.id)]
    assert types == [EventType.USER_MESSAGE, EventType.TOOL, EventType.TOOL_RESULT, EventType.ASSISTANT_MESSAGE]
    assert s.title == "Prépare worker-1 et vérifie le RAID"


async def test_second_turn_resumes_same_sdk_session(manager: SessionManager, runner: FakeRunner) -> None:
    s = await manager.create(principal())
    await manager.drain()
    sdk = manager.get(s.id).sdk_session_id
    await manager.send(s.id, "et ensuite ?")
    await manager.drain()
    assert runner.calls[-1].resume == sdk and runner.calls[-1].fork is False
    assert manager.get(s.id).sdk_session_id == sdk


async def test_only_one_open_principal(manager: SessionManager) -> None:
    first = await manager.create(principal())
    with pytest.raises(SessionError) as e:
        await manager.create(principal())
    assert e.value.code == 409
    manager.store.update_session(first.id, status=SessionStatus.DONE)
    await manager.create(principal())  # la précédente est close : on peut en rouvrir une


async def test_session_claude_remote(manager: SessionManager) -> None:
    from claude_remote.manager import DEPOT

    s, cree = await manager.app()
    assert cree and s.kind is SessionKind.APP and s.title == "Claude Remote" and s.machine_id == "main"
    assert s.cwd == str(DEPOT) and (DEPOT / "CLAUDE.md").is_file()  # le dépôt de claude-remote
    assert (await manager.app()) == (manager.get(s.id), False)  # déjà ouverte : la même
    principale = await manager.create(principal())  # elle ne prend pas la place de la session principale
    assert principale.kind is SessionKind.PRINCIPAL


@pytest.mark.parametrize(
    ("kind", "with_parent", "code"),
    [
        (SessionKind.SUB, False, 400),
        (SessionKind.FORK, False, 400),
        (SessionKind.INDEPENDENT, True, 400),
        (SessionKind.PRINCIPAL, True, 400),
        (SessionKind.APP, True, 400),
    ],
)
async def test_parent_rules(manager: SessionManager, kind: SessionKind, with_parent: bool, code: int) -> None:
    root = await manager.create(SessionCreate(kind=SessionKind.INDEPENDENT, machine_id="main", prompt="x"))
    await manager.drain()
    with pytest.raises(SessionError) as e:
        await manager.create(
            SessionCreate(kind=kind, machine_id="main", prompt="y", parent_id=root.id if with_parent else None)
        )
    assert e.value.code == code


async def test_unknown_machine_and_parent(manager: SessionManager) -> None:
    with pytest.raises(SessionError) as e:
        await manager.create(SessionCreate(kind=SessionKind.INDEPENDENT, machine_id="nope", prompt="x"))
    assert e.value.code == 404
    with pytest.raises(SessionError) as e:
        await manager.create(SessionCreate(kind=SessionKind.SUB, machine_id="main", prompt="x", parent_id="nope"))
    assert e.value.code == 404


async def test_sub_session_on_relay_machine(manager: SessionManager) -> None:
    p = await manager.create(principal())
    sub = await manager.create(
        SessionCreate(kind=SessionKind.SUB, machine_id="worker-1", prompt="Pilotes GPU", parent_id=p.id, cwd="/opt")
    )
    await manager.drain()
    assert (sub.machine_id, sub.parent_id, sub.cwd) == ("worker-1", p.id, "/opt")
    tree = manager.tree()
    assert [n.id for n in tree] == [p.id]
    assert [c.id for c in tree[0].children] == [sub.id]


async def test_fork_needs_a_finished_turn(manager: SessionManager, runner: FakeRunner) -> None:
    runner.delay = 0.05
    p = await manager.create(principal())
    with pytest.raises(SessionError) as e:  # le premier tour n'a pas encore rendu d'identifiant SDK
        await manager.fork(p.id, ForkCreate(prompt="autre piste"))
    assert e.value.code == 409
    await manager.drain()


async def test_fork_copies_history_without_touching_parent(manager: SessionManager, runner: FakeRunner) -> None:
    p = await manager.create(principal())
    await manager.drain()
    parent_before = manager.get(p.id)
    events_before = manager.store.list_events(p.id)

    f = await manager.fork(p.id, ForkCreate(prompt="Et si on changeait le câble ?"))
    await manager.drain()
    f = manager.get(f.id)

    call = runner.calls[-1]
    assert (call.resume, call.fork) == (parent_before.sdk_session_id, True)
    assert f.kind is SessionKind.FORK and f.parent_id == p.id
    assert f.fork_point == len(events_before)
    assert f.sdk_session_id and f.sdk_session_id != parent_before.sdk_session_id
    # la session d'origine n'a pas bougé
    assert manager.get(p.id) == parent_before
    assert manager.store.list_events(p.id) == events_before


async def test_fork_without_prompt_forks_on_first_message(manager: SessionManager, runner: FakeRunner) -> None:
    p = await manager.create(principal())
    await manager.drain()
    f = await manager.fork(p.id, ForkCreate())
    assert f.status is SessionStatus.WAITING_INPUT and f.title.startswith("Fork de ")
    assert len(runner.calls) == 1  # rien n'est lancé tant que l'utilisateur n'écrit pas

    await manager.send(f.id, "autre piste")
    await manager.drain()
    assert runner.calls[-1].fork is True
    own = manager.get(f.id).sdk_session_id
    await manager.send(f.id, "suite")
    await manager.drain()
    assert (runner.calls[-1].resume, runner.calls[-1].fork) == (own, False)


async def test_fork_stays_on_parent_machine(manager: SessionManager) -> None:
    p = await manager.create(principal())
    await manager.drain()
    f = await manager.create(SessionCreate(kind=SessionKind.FORK, machine_id="main", prompt="x", parent_id=p.id))
    assert f.machine_id == "main"


async def test_cannot_send_while_running(manager: SessionManager, runner: FakeRunner) -> None:
    runner.delay = 0.05
    p = await manager.create(principal())
    with pytest.raises(SessionError) as e:
        await manager.send(p.id, "encore")
    assert e.value.code == 409
    await manager.drain()


async def test_runner_failure_is_visible(manager: SessionManager, runner: FakeRunner) -> None:
    runner.when("casse", say("je regarde"), fail("Claude Code injoignable sur worker-1"))
    s = await manager.create(SessionCreate(kind=SessionKind.INDEPENDENT, machine_id="worker-1", prompt="ça casse"))
    await manager.drain()
    assert manager.get(s.id).status is SessionStatus.ERROR
    last = manager.store.list_events(s.id)[-1]
    assert last.type is EventType.ERROR and "injoignable" in last.payload["message"]


async def test_bus_sees_session_and_events(manager: SessionManager) -> None:
    q = manager.bus.subscribe()
    s = await manager.create(principal())
    await manager.drain()
    seen = []
    while not q.empty():
        seen.append(q.get_nowait())
    statuses = [m["session"]["status"] for m in seen if m["type"] == "session" and m["session"]["id"] == s.id]
    assert statuses == ["waiting_input", "running", "waiting_input"]
    assert [m["event"]["type"] for m in seen if m["type"] == "event"] == ["user_message", "assistant_message"]


async def test_node_session_runs_on_its_server_by_default() -> None:
    from claude_remote.models import Machine, MachineKind, MachineRole
    from claude_remote.store import Store

    store = Store()
    store.add_machine(Machine(id="main", name="main", role=MachineRole.CONTACT))
    serveur = Machine(id="cluster-a", name="cluster-a", role=MachineRole.RELAY, kind=MachineKind.SERVEUR)
    store.add_machine(serveur.model_copy(update={"ssh_target": "root@10.0.0.1"}))
    noeud = Machine(id="gpu-1", name="gpu-1", role=MachineRole.RELAY, kind=MachineKind.NOEUD, parent_id="cluster-a")
    store.add_machine(noeud.model_copy(update={"ssh_target": "root@10.0.0.61:2222"}))
    runners = {"main": FakeRunner(), "cluster-a": FakeRunner(), "gpu-1": FakeRunner()}
    manager = SessionManager(store, lambda m: runners[m.id])

    s = await manager.create(SessionCreate(kind=SessionKind.INDEPENDENT, machine_id="gpu-1", prompt="Vérifie le GPU"))
    await manager.drain()
    assert (s.machine_id, s.runs_on) == ("gpu-1", "cluster-a")
    premier = runners["cluster-a"].calls[0].prompt
    assert "nœud gpu-1" in premier and "ssh ssh://root@10.0.0.61:2222" in premier and premier.endswith("Vérifie le GPU")
    # Le message affiché reste celui de la personne ; le second tour n'a plus la consigne.
    assert store.list_events(s.id)[0].payload["text"] == "Vérifie le GPU"
    await manager.send(s.id, "Et la mémoire ?")
    await manager.drain()
    assert runners["cluster-a"].calls[1].prompt == "Et la mémoire ?"
    assert store.get_session(s.id).runs_on == "cluster-a"  # type: ignore[union-attr]

    # Un fork reste là où l'historique vit : sur le serveur.
    f = await manager.fork(s.id, ForkCreate(prompt="Autre piste"))
    await manager.drain()
    assert f.runs_on == "cluster-a" and len(runners["cluster-a"].calls) == 3

    # Sur demande, Claude tourne sur le nœud lui-même.
    n = await manager.create(
        SessionCreate(kind=SessionKind.INDEPENDENT, machine_id="gpu-1", prompt="Sur place", on_node=True)
    )
    await manager.drain()
    assert n.runs_on is None and runners["gpu-1"].calls[0].prompt == "Sur place"


async def test_tree_shows_agents_skills_and_settings(manager: SessionManager, runner: FakeRunner) -> None:
    from claude_remote.models import Reglages
    from claude_remote.runner import Step

    runner.when(
        "réseau",
        Step("tool", data={"name": "Agent", "input": {"subagent_type": "reseau-serveur-a", "prompt": "VLAN ?"}}),
        Step("tool", data={"name": "Task", "input": {"prompt": "sans type"}}),
        Step("tool", data={"name": "Skill", "input": {"skill": "atelier:sauvegarde"}}),
        tool("Bash", "ip -br a", "eth0 UP"),
        say("Fait."),
    )
    reglages = Reglages(model="opus", effort="high", consignes="Réponds en français.")
    s = await manager.create(
        SessionCreate(kind=SessionKind.INDEPENDENT, machine_id="main", prompt="Fais le réseau", reglages=reglages)
    )
    await manager.drain()
    assert runner.calls[-1].session.reglages == reglages  # transmis à l'exécuteur
    assert manager.get(s.id).reglages == reglages  # gardé en base
    (node,) = [n for n in manager.tree() if n.id == s.id]
    assert node.agents == ["general-purpose", "reseau-serveur-a"]
    assert node.skills == ["atelier:sauvegarde"]
    assert node.outils == 4 and node.en_attente == 0

    f = await manager.fork(s.id, ForkCreate(prompt="Autre piste"))
    assert f.reglages == reglages  # un fork garde les réglages


async def test_setup_principal_creates_once(manager: SessionManager, runner: FakeRunner) -> None:
    from claude_remote.manager import PRINCIPAL_BRIEF
    from claude_remote.models import PrincipalCreate, Reglages

    s, cree = await manager.principal(PrincipalCreate(reglages=Reglages(model="opus")))
    await manager.drain()
    assert cree and s.kind is SessionKind.PRINCIPAL and s.machine_id == "main" and s.title == "Session principale"
    from pathlib import Path

    assert s.cwd == str(Path.home())  # pas « /root » : le poste peut être sous Windows
    assert runner.calls[-1].prompt == PRINCIPAL_BRIEF and s.reglages.model == "opus"
    encore, cree = await manager.principal(PrincipalCreate(prompt="autre"))
    assert not cree and encore.id == s.id and len(runner.calls) == 1  # rien de relancé


async def test_sub_session_on_node_runs_on_its_server() -> None:
    from claude_remote.models import Machine, MachineKind, MachineRole, Reglages
    from claude_remote.runner import use
    from claude_remote.store import Store

    store = Store()
    store.add_machine(Machine(id="main", name="main", role=MachineRole.CONTACT))
    store.add_machine(
        Machine(
            id="serveur-a",
            name="serveur-a",
            role=MachineRole.RELAY,
            kind=MachineKind.SERVEUR,
            ssh_target="root@10.0.0.1",
        )
    )
    store.add_machine(
        Machine(
            id="n1",
            name="n1",
            role=MachineRole.RELAY,
            kind=MachineKind.NOEUD,
            parent_id="serveur-a",
            ssh_target="root@n1",
        )
    )
    runners = {"main": FakeRunner(), "serveur-a": FakeRunner(), "n1": FakeRunner()}
    runners["main"].when("disques", use("start_subsession", machine_id="n1", prompt="Vérifie les disques", title="n1"))
    manager = SessionManager(store, lambda m: runners[m.id])
    reglages = Reglages(model="opus", consignes="Seulement pour l'orchestrateur")
    p = await manager.create(
        SessionCreate(kind=SessionKind.PRINCIPAL, machine_id="main", prompt="Les disques de n1", reglages=reglages)
    )
    await manager.drain()
    (demande,) = store.list_approvals(pending_only=True)
    assert manager.tree()[0].en_attente == 1
    from claude_remote.models import ApprovalDecision

    await manager.decide(demande.id, ApprovalDecision.APPROVED)
    await manager.drain()
    (sub,) = [s for s in store.list_sessions() if s.parent_id == p.id]
    assert (sub.machine_id, sub.runs_on) == ("n1", "serveur-a")
    assert sub.reglages.model == "opus" and sub.reglages.consignes is None
    assert runners["serveur-a"].calls and not runners["n1"].calls
    assert "n1 (nœud du serveur serveur-a)" in await manager.list_sessions()


async def test_supprimer_une_session_et_ses_descendantes(manager: SessionManager) -> None:
    s = await manager.create(principal())
    await manager.drain()
    f = await manager.fork(s.id, ForkCreate())
    await manager.drain()
    autre = await manager.create(SessionCreate(kind=SessionKind.INDEPENDENT, machine_id="main", prompt="ailleurs"))
    await manager.drain()
    q = manager.bus.subscribe()

    manager.store.update_session(f.id, status=SessionStatus.RUNNING)
    with pytest.raises(SessionError) as e:  # un tour en cours dans la descendance : refusé
        manager.delete(s.id)
    assert e.value.code == 409
    manager.store.update_session(f.id, status=SessionStatus.WAITING_INPUT)

    assert sorted(manager.delete(s.id)) == sorted([s.id, f.id])
    assert [x.id for x in manager.store.list_sessions()] == [autre.id]
    assert manager.store.list_events(s.id) == []
    assert q.get_nowait() == {"type": "sessions_deleted", "ids": [s.id, f.id]}
    with pytest.raises(SessionError) as e:
        manager.delete(s.id)
    assert e.value.code == 404


async def test_changer_de_modele_et_d_effort_en_cours_de_session(manager: SessionManager, runner: FakeRunner) -> None:
    from claude_remote.models import Reglages, ReglagesUpdate

    reglages = Reglages(model="claude-opus-5-5", effort="high", consignes="En français.")
    s = await manager.create(
        SessionCreate(kind=SessionKind.INDEPENDENT, machine_id="main", prompt="x", reglages=reglages)
    )
    # Pendant le tour : accepté, vaut au tour suivant ; un champ absent ne change pas.
    s = await manager.regler(s.id, ReglagesUpdate(model="claude-haiku-5-5"))
    assert s.reglages == reglages.model_copy(update={"model": "claude-haiku-5-5"})
    await manager.drain()
    assert runner.calls[-1].session.reglages.model == "claude-opus-5-5"  # le tour déjà lancé garde son modèle
    s = await manager.regler(s.id, ReglagesUpdate(effort=None))  # null : retour au réglage par défaut
    assert s.reglages.effort is None and s.reglages.model == "claude-haiku-5-5"
    await manager.send(s.id, "suite")
    await manager.drain()
    assert runner.calls[-1].session.reglages.model == "claude-haiku-5-5" and runner.calls[-1].resume  # même fil
    changes = [e.payload for e in manager.store.list_events(s.id) if e.type is EventType.REGLAGES]
    assert changes == [
        {"model": "claude-haiku-5-5", "effort": "high"},
        {"model": "claude-haiku-5-5", "effort": None},
    ]
    await manager.regler(s.id, ReglagesUpdate(effort=None))  # rien ne change : aucun événement
    assert len([e for e in manager.store.list_events(s.id) if e.type is EventType.REGLAGES]) == 2
    manager.store.update_session(s.id, status=SessionStatus.DONE)
    with pytest.raises(SessionError) as e:
        await manager.regler(s.id, ReglagesUpdate(model="claude-sonnet-5-5"))
    assert e.value.code == 409


async def test_le_faux_claude_rend_compte_du_contexte(manager: SessionManager, runner: FakeRunner) -> None:
    from claude_remote.runner import compacte

    runner.contexte = True
    runner.when("compacte", say("Je résume."), compacte(), say("Repris."))
    s = await manager.create(SessionCreate(kind=SessionKind.INDEPENDENT, machine_id="main", prompt="bonjour"))
    await manager.drain()
    (premier,) = [e.payload for e in manager.store.list_events(s.id) if e.type is EventType.CONTEXTE]
    assert premier["fenetre"] == 200_000 and premier["occupe"] > 0 and premier["modele"] == "claude-opus-5-5"
    await manager.send(s.id, "compacte")
    await manager.drain()
    events = manager.store.list_events(s.id)
    (compaction,) = [e.payload for e in events if e.type is EventType.COMPACTION]
    assert compaction == {"declencheur": "auto", "avant": premier["occupe"] + 1_500 + 4 * len("Je résume.")}
    dernier = [e.payload for e in events if e.type is EventType.CONTEXTE][-1]
    assert dernier["occupe"] < compaction["avant"]
