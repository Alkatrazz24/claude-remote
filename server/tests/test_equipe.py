"""Équipe Claude (sessions dédiées par domaine), clôture des sessions et review ponytail."""

from __future__ import annotations

from collections.abc import AsyncIterator

import httpx
import pytest
from test_systeme import SORTIE

from claude_remote.app import create_app
from claude_remote.equipe import MEMOIRE_MAX, ajouter_memoire, consignes, membre_defaut
from claude_remote.manager import SessionManager
from claude_remote.models import EtatMachine, EventType, Machine, MachineKind, MachineRole, SessionStatus
from claude_remote.runner import demo_runner
from claude_remote.store import Store
from claude_remote.systeme import analyser_systeme


@pytest.fixture
async def equipe() -> AsyncIterator[tuple[httpx.AsyncClient, SessionManager]]:
    store = Store()
    store.add_machine(Machine(id="poste", name="poste", role=MachineRole.CONTACT))
    store.add_machine(
        Machine(id="cluster-a", name="cluster-a", role=MachineRole.RELAY, kind=MachineKind.SERVEUR, ssh_target="root@a")
    )
    store.add_machine(
        Machine(
            id="gpu-1",
            name="gpu-1",
            role=MachineRole.RELAY,
            kind=MachineKind.NOEUD,
            parent_id="cluster-a",
            ssh_target="root@gpu-1",
        )
    )
    store.add_machine(Machine(id="worker-1", name="worker-1", role=MachineRole.RELAY, ssh_target="root@w"))
    runner = demo_runner(delay=0)
    manager = SessionManager(store, lambda _m: runner)
    app = create_app(manager)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        yield c, manager


def test_consignes() -> None:
    srv = Machine(id="a", name="cluster-a", role=MachineRole.RELAY, kind=MachineKind.SERVEUR, ssh_target="root@a")
    m = membre_defaut("a", "reseau").model_copy(
        update={"contexte": "VLAN 20 = stockage", "memoire": "## hier\nDNS réparé"}
    )
    etat = EtatMachine(machine_id="a", joignable=True, systeme=analyser_systeme("a", SORTIE))
    texte = consignes(m, srv, [srv], {"a": etat})
    assert "Claude « Réseau » du cluster cluster-a" in texte and "VLAN 20 = stockage" in texte and "DNS réparé" in texte
    assert "cluster-a (root@a) : Debian" in texte and "en échec : backup, grafana-server" in texte
    assert "network-diagnostics" in texte
    assert len(ajouter_memoire("x" * MEMOIRE_MAX, "2026-11-29T10:00:00", "t", "fin")) == MEMOIRE_MAX
    longue = m.model_copy(
        update={"memoire": ajouter_memoire("x" * MEMOIRE_MAX, "2026-11-29T10:00", "t", "le plus récent")}
    )
    texte = consignes(longue, srv, [srv], {"a": etat})
    assert texte.endswith("le plus récent") and len(texte) <= 10_000  # la mémoire coupée garde les derniers


async def test_equipe(equipe: tuple[httpx.AsyncClient, SessionManager]) -> None:
    c, manager = equipe
    membres = (await c.get("/api/equipe")).json()
    assert [(m["serveur_id"], m["domaine"]) for m in membres] == [
        ("cluster-a", d) for d in ("reseau", "logiciels", "monitoring", "stockage", "graphe")
    ]
    r = await c.put("/api/equipe/cluster-a/reseau", json={"contexte": "VLAN 20 = stockage", "skills": ["dns"]})
    assert r.status_code == 200 and r.json()["skills"] == ["dns"]
    assert (await c.put("/api/equipe/cluster-a/reseau", json={"skills": ["a b"]})).status_code == 422
    assert (await c.put("/api/equipe/cluster-a/cuisine", json={})).status_code == 422
    assert (await c.put("/api/equipe/gpu-1/reseau", json={})).status_code == 409  # un nœud n'a pas d'équipe

    s = (await c.post("/api/equipe/cluster-a/reseau/ouvrir", json={})).json()
    assert s["title"] == "Réseau · cluster-a" and s["machine_id"] == "cluster-a"
    assert "VLAN 20 = stockage" in s["reglages"]["consignes"] and "gpu-1" in s["reglages"]["consignes"]
    await manager.drain()
    # Rouvrir reprend la même session ; un message lui est envoyé.
    s2 = (await c.post("/api/equipe/cluster-a/reseau/ouvrir", json={"message": "Et le DNS ?"})).json()
    assert s2["id"] == s["id"]
    await manager.drain()
    assert (await c.get("/api/equipe")).json()[0]["session_id"] == s["id"]

    # Clore la session dédiée : son compte rendu entre dans sa mémoire ; la suivante repart avec.
    r = await c.post(f"/api/sessions/{s['id']}/clore", json={"compte_rendu": "DNS : resolv.conf corrigé"})
    assert r.status_code == 200 and r.json()["status"] == "done"
    assert "resolv.conf corrigé" in (await c.get("/api/equipe")).json()[0]["memoire"]
    s3 = (await c.post("/api/equipe/cluster-a/reseau/ouvrir", json={})).json()
    assert s3["id"] != s["id"] and "resolv.conf corrigé" in s3["reglages"]["consignes"]


async def test_clore(equipe: tuple[httpx.AsyncClient, SessionManager]) -> None:
    c, manager = equipe
    p = (await c.post("/api/sessions", json={"kind": "principal", "machine_id": "poste", "prompt": "Bonjour"})).json()
    await manager.drain()
    # Une sous-session proposée puis lancée, une autre proposée et laissée en attente.
    await c.post(f"/api/sessions/{p['id']}/messages", json={"text": "Lance une sous-session"})
    await manager.drain()
    a = (await c.get("/api/approvals?pending=true")).json()[0]
    await c.post(f"/api/approvals/{a['id']}", json={"decision": "approved"})
    await manager.drain()
    await c.post(f"/api/sessions/{p['id']}/messages", json={"text": "Encore une sous-session"})
    await manager.drain()
    enfant = next(s for s in (await c.get("/api/sessions")).json() if s["parent_id"] == p["id"])
    manager.store.update_session(enfant["id"], status=SessionStatus.WAITING_INPUT)  # rouverte

    r = await c.post(f"/api/sessions/{p['id']}/clore", json={"compte_rendu": "Fini.", "enfants": "clore"})
    assert r.status_code == 200 and r.json()["status"] == "done"
    assert manager.get(enfant["id"]).status is SessionStatus.DONE
    assert (await c.get("/api/approvals?pending=true")).json() == []  # la proposition en attente est refusée
    evs = manager.store.list_events(p["id"])
    assert evs[-1].type is EventType.CLOTURE and evs[-1].payload["compte_rendu"] == "Fini."
    await manager.drain()
    assert manager.store.list_events(p["id"])[-1].type is EventType.CLOTURE  # aucun tour relancé
    assert (await c.post(f"/api/sessions/{p['id']}/messages", json={"text": "x"})).status_code == 409
    # Mémoire : la principale tourne sur le poste, hors cluster.
    q = (await c.post("/api/sessions", json={"kind": "independent", "machine_id": "poste", "prompt": "x"})).json()
    await manager.drain()
    r = await c.post(f"/api/sessions/{q['id']}/clore", json={"compte_rendu": "ok", "memoire": "reseau"})
    assert r.status_code == 409 and manager.get(q["id"]).status is not SessionStatus.DONE


async def test_clore_rattache_et_review(equipe: tuple[httpx.AsyncClient, SessionManager]) -> None:
    c, manager = equipe
    # Une session de nœud : son compte rendu peut aller à la mémoire du cluster.
    n = (await c.post("/api/sessions", json={"kind": "independent", "machine_id": "gpu-1", "prompt": "RAID"})).json()
    await manager.drain()
    r = await c.post(f"/api/sessions/{n['id']}/review")
    assert (
        r.status_code == 201 and r.json()["title"].startswith("Review ponytail · ") and r.json()["parent_id"] == n["id"]
    )
    await manager.drain()
    texte = manager.store.list_events(r.json()["id"])[-2].payload["text"]  # la dernière : le contexte
    assert "- [important]" in texte and "- [détail]" in texte
    r = await c.post(
        f"/api/sessions/{n['id']}/clore",
        json={"compte_rendu": "RAID sain", "enfants": "rattacher", "memoire": "stockage"},
    )
    assert r.status_code == 200
    stockage = next(m for m in (await c.get("/api/equipe")).json() if m["domaine"] == "stockage")
    assert "RAID sain" in stockage["memoire"]
    assert manager.get(r.json()["id"]).status is SessionStatus.DONE
    # La review (fork de la session close) est rattachée à la parente de celle-ci : aucune ici.
    revue = next(s for s in (await c.get("/api/sessions")).json() if s["title"].startswith("Review ponytail"))
    assert revue["parent_id"] is None and revue["status"] != "done"
