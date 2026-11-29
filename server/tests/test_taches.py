"""Tâches d'un environnement : catégories, lancement en session avec son modèle, planificateur, tokens."""

from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from claude_remote.app import create_app
from claude_remote.manager import SessionError, SessionManager
from claude_remote.models import Machine, MachineKind, MachineRole, SessionStatus, TacheCreate, TacheUpdate
from claude_remote.runner import FakeRunner
from claude_remote.store import Store
from claude_remote.taches import Planificateur


@pytest.fixture
def env(store: Store, manager: SessionManager) -> Planificateur:
    store.add_machine(
        Machine(id="cluster-a", name="cluster-a", role=MachineRole.RELAY, kind=MachineKind.SERVEUR, ssh_target="r@a")
    )
    store.add_machine(
        Machine(
            id="nas-1",
            name="nas-1",
            role=MachineRole.RELAY,
            kind=MachineKind.NOEUD,
            parent_id="cluster-a",
            ssh_target="r@n",
        )
    )
    return Planificateur(store, manager)


RAID = TacheCreate(
    machine_id="nas-1",
    titre="Surveiller le RAID",
    consigne="cat /proc/mdstat",
    categorie="repetitive",
    intervalle_min=60,
    model="claude-haiku-5-5",
    effort="low",
)


async def test_repetitive_part_tout_de_suite_avec_son_modele(env: Planificateur, runner: FakeRunner) -> None:
    t = await env.creer("cluster-a", RAID)
    await env.manager.drain()
    assert len(runner.calls) == 1
    req = runner.calls[0]
    assert req.session.reglages.model == "claude-haiku-5-5" and req.session.reglages.effort == "low"
    assert "cat /proc/mdstat" in req.prompt and "toutes les 60 min" in req.prompt
    assert t.prochaine is not None
    (vue,) = env.vues("cluster-a")
    assert len(vue.executions) == 1
    s = env.store.get_session(vue.executions[0].session_id)
    assert s is not None and s.tache_id == t.id and s.machine_id == "nas-1" and s.runs_on == "cluster-a"


async def test_attente_ne_part_pas(env: Planificateur, runner: FakeRunner) -> None:
    t = await env.creer("cluster-a", RAID.model_copy(update={"categorie": "attente", "intervalle_min": None}))
    assert runner.calls == [] and t.prochaine is None
    await env.lancer(t.id)
    await env.manager.drain()
    assert len(runner.calls) == 1


async def test_categorie_de_la_personne(env: Planificateur, runner: FakeRunner) -> None:
    t = await env.creer("cluster-a", RAID.model_copy(update={"categorie": "Sauvegardes", "intervalle_min": None}))
    assert t.categorie == "Sauvegardes" and runner.calls == []


async def test_planificateur_relance_a_echeance_et_clot_la_precedente(env: Planificateur, runner: FakeRunner) -> None:
    t = await env.creer("cluster-a", RAID)
    await env.manager.drain()
    assert await env.tick() == []  # pas encore l'heure
    plus_tard = datetime.now(UTC) + timedelta(minutes=61)
    (nouvelle,) = await env.tick(plus_tard)
    await env.manager.drain()
    vue = env.vues("cluster-a")[0]
    assert vue.executions[0].session_id == nouvelle
    assert vue.executions[1].status is SessionStatus.DONE
    assert datetime.fromisoformat(env.get(t.id).prochaine or "") > plus_tard


async def test_en_pause_ne_repart_pas(env: Planificateur) -> None:
    t = await env.creer("cluster-a", RAID)
    await env.manager.drain()
    env.modifier(t.id, TacheUpdate(actif=False))
    assert await env.tick(datetime.now(UTC) + timedelta(days=1)) == []


async def test_execution_en_cours_bloque_la_suivante(env: Planificateur, runner: FakeRunner) -> None:
    runner.delay = 0.05
    t = await env.creer("cluster-a", RAID.model_copy(update={"categorie": "attente", "intervalle_min": None}))
    await env.lancer(t.id)
    with pytest.raises(SessionError) as e:
        await env.lancer(t.id)
    assert e.value.code == 409
    await env.manager.drain()


async def test_tokens_par_tache(env: Planificateur, runner: FakeRunner) -> None:
    runner.contexte = True
    await env.creer("cluster-a", RAID)
    await env.manager.drain()
    vue = env.vues("cluster-a")[0]
    assert vue.tokens > 0 and vue.tokens == vue.executions[0].tokens


async def test_refus(env: Planificateur) -> None:
    with pytest.raises(SessionError, match="intervalle"):
        await env.creer("cluster-a", RAID.model_copy(update={"intervalle_min": None}))
    with pytest.raises(SessionError, match="pas une machine de cet environnement"):
        await env.creer("cluster-a", RAID.model_copy(update={"machine_id": "worker-1"}))
    with pytest.raises(SessionError, match="environnement inconnu"):
        await env.creer("nas-1", RAID)


@pytest.fixture
async def api(env: Planificateur) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(env.manager)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        yield c


async def test_api(api: httpx.AsyncClient, env: Planificateur) -> None:
    corps = RAID.model_dump() | {"categorie": "attente", "intervalle_min": None}
    r = await api.post("/api/env/cluster-a/taches", json=corps)
    assert r.status_code == 201, r.text
    tid = r.json()["id"]
    r = await api.patch(f"/api/taches/{tid}", json={"categorie": "repetitive", "intervalle_min": 30})
    assert r.status_code == 200 and r.json()["prochaine"]
    r = await api.post(f"/api/taches/{tid}/lancer")
    assert r.status_code == 201 and r.json()["tache_id"] == tid
    await env.manager.drain()
    r = await api.get("/api/env/cluster-a/taches")
    assert len(r.json()[0]["executions"]) == 1
    assert (await api.patch(f"/api/taches/{tid}", json={"intervalle_min": 1})).status_code == 422
    assert (await api.delete(f"/api/taches/{tid}")).status_code == 204
    assert (await api.get("/api/env/cluster-a/taches")).json() == []
