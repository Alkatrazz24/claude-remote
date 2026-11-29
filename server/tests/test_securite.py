"""Rubrique Sécurité : diagnostic d'une machine par Claude, en lecture seule."""

from __future__ import annotations

import re
from collections.abc import AsyncIterator
from pathlib import Path

import httpx
import pytest

from claude_remote import securite
from claude_remote.app import create_app
from claude_remote.catalogue import semer_selection
from claude_remote.manager import SessionManager
from claude_remote.models import VERIFICATION, Machine, MachineKind, MachineRole
from claude_remote.runner import demo_runner
from claude_remote.store import Store


@pytest.fixture
async def client() -> AsyncIterator[httpx.AsyncClient]:
    store = Store()
    store.add_machine(Machine(id="poste", name="poste", role=MachineRole.CONTACT))
    store.add_machine(
        Machine(id="a", name="cluster-a", role=MachineRole.RELAY, kind=MachineKind.SERVEUR, ssh_target="root@a")
    )
    for id_, version in (("gpu-1", "2.1.0"), ("gpu-2", None)):
        store.add_machine(
            Machine(
                id=id_,
                name=id_,
                role=MachineRole.RELAY,
                kind=MachineKind.NOEUD,
                parent_id="a",
                ssh_target=f"root@{id_}",
                claude_code_version=version,
            )
        )
    runner = demo_runner(delay=0)
    app = create_app(SessionManager(store, lambda _m: runner))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        yield c


def test_verifications_et_modele_daccord() -> None:
    assert re.fullmatch(VERIFICATION, "x") is None
    assert all(re.fullmatch(VERIFICATION, k) for k in securite.VERIFICATIONS)
    assert len(securite.VERIFICATIONS) == VERIFICATION.count("|") + 1  # le motif suit la liste


def test_consignes_poste() -> None:
    poste = Machine(id="poste", name="poste", role=MachineRole.CONTACT)
    texte = securite.consignes(poste, ["secrets", "cles-ssh"])
    assert "le poste de la personne" in texte and "Lecture seule" in texte
    assert "1. Fuites et secrets exposés" in texte and "2. Clés SSH" in texte and "Ports" not in texte
    assert "secrets-exposes" in texte and len(texte) <= 10_000
    premier = securite.premier_message(poste, ["ports"], "  surtout le navigateur  ")
    assert premier.endswith("Ne modifie rien.\n\nsurtout le navigateur")


async def test_api(client: httpx.AsyncClient) -> None:
    c = client
    r = await c.get("/api/securite")
    assert r.status_code == 200
    assert [v["id"] for v in r.json()["verifications"]] == list(securite.VERIFICATIONS)
    assert r.json()["agent"] == "securite" and "cles-ssh" in r.json()["skills"]

    r = await c.post("/api/securite/diagnostic", json={"machine_id": "poste", "verifications": ["secrets", "secrets"]})
    assert r.status_code == 201
    s = r.json()
    assert s["title"] == "Diagnostic sécurité · poste" and s["machine_id"] == "poste"
    assert s["kind"] == "independent" and s["permission_mode"] == "default"
    assert "Lecture seule" in (s["reglages"]["consignes"] or "")

    # sur un nœud qui a Claude Code, Claude tourne sur le nœud ; sinon sur son serveur
    n1 = (await c.post("/api/securite/diagnostic", json={"machine_id": "gpu-1", "verifications": ["ports"]})).json()
    n2 = (await c.post("/api/securite/diagnostic", json={"machine_id": "gpu-2", "verifications": ["ports"]})).json()
    assert n1["runs_on"] is None and n2["runs_on"] == "a"

    assert (
        await c.post("/api/securite/diagnostic", json={"machine_id": "x", "verifications": ["ports"]})
    ).status_code == 404
    for mauvais in ([], ["rm -rf"]):
        r = await c.post("/api/securite/diagnostic", json={"machine_id": "poste", "verifications": mauvais})
        assert r.status_code == 422


def test_agent_et_skills_dans_la_selection(tmp_path: Path) -> None:
    store = Store(tmp_path / "db.sqlite")
    semer_selection(store)
    agent = store.get_catalogue("agents", securite.AGENT)
    assert agent is not None and agent.source == "claude-remote" and agent.version and agent.description
    for nom in securite.SKILLS:
        e = store.get_catalogue("skills", nom)
        assert e is not None and e.version and e.description
