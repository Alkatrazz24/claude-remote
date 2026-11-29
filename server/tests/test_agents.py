"""Agents communs et variantes par serveur : composition du fichier, relecture, et parcours par l'API sur un
serveur SSH local (voir test_acces) et sur le nœud de contact."""

from __future__ import annotations

from pathlib import Path

import httpx
import pytest
from test_acces import MOT_DE_PASSE, sshd  # noqa: F401  (fixture)

from claude_remote.acces import Acces, cle_app, poser_cle
from claude_remote.agents import composer, consigne_variante, extraire
from claude_remote.app import create_app
from claude_remote.manager import SessionManager
from claude_remote.models import Machine, MachineRole
from claude_remote.runner import FakeRunner
from claude_remote.store import Store

COMMUN = (
    "---\nname: reseau\ndescription: Switches, VLAN et liens lents\n---\n\nVérifier la vitesse des liens d'abord.\n"
)


def test_composer_et_extraire() -> None:
    f = composer(COMMUN, "serveur-a", "VLAN 10 : serveurs.\n")
    assert f.startswith(COMMUN.rstrip()) and "## Indications propres à serveur-a" in f
    assert extraire(f) == "VLAN 10 : serveurs."
    assert extraire(COMMUN) is None
    # Le Claude du serveur a modifié ses indications : on les relit sans la partie commune.
    modifie = f.replace("VLAN 10 : serveurs.", "VLAN 10 : serveurs.\nVLAN 20 : stockage.")
    assert extraire(modifie) == "VLAN 10 : serveurs.\nVLAN 20 : stockage."
    assert "jamais la partie commune" in consigne_variante("reseau", "serveur-a", "/root/.claude/agents/reseau.md", "x")


async def test_variantes_par_l_api(
    sshd: tuple[int, Path],  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    port, maison = sshd
    poste = tmp_path / "poste"
    poste.mkdir()
    monkeypatch.setenv("HOME", str(poste))
    cle, known = cle_app(tmp_path / "app"), tmp_path / "known_hosts"
    store = Store()
    store.add_machine(Machine(id="poste", name="poste", role=MachineRole.CONTACT))
    serveur_a = Machine(id="serveur-a", name="serveur-a", role=MachineRole.RELAY, ssh_target=f"root@127.0.0.1:{port}")
    store.add_machine(serveur_a)
    await poser_cle(serveur_a, None, MOT_DE_PASSE, cle, known)
    app = create_app(
        SessionManager(store, lambda _m: FakeRunner()), acces=Acces(ssh=["ssh"], cle=cle, known_hosts=known)
    )
    fichier_s01 = maison / ".claude/agents/reseau.md"
    fichier_poste = poste / ".claude/agents/reseau.md"
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        assert (await c.put("/api/agents/reseau/variantes/serveur-a", json={"consignes": "x"})).status_code == 404
        await c.put("/api/catalogue/agents/reseau", json={"contenu": COMMUN})

        r = await c.put("/api/agents/reseau/variantes/serveur-a", json={"consignes": "VLAN 10 : serveurs."})
        assert r.json() == [{"machine_id": "serveur-a", "ok": True, "erreur": None}]
        assert extraire(fichier_s01.read_text()) == "VLAN 10 : serveurs."
        await c.put("/api/agents/reseau/variantes/poste", json={"consignes": "Réseau plat."})
        assert extraire(fichier_poste.read_text()) == "Réseau plat."

        agents = (await c.get("/api/agents")).json()
        assert agents[0]["nom"] == "reseau" and agents[0]["description"] == "Switches, VLAN et liens lents"
        assert [v["serveur"] for v in agents[0]["variantes"]] == ["poste", "serveur-a"]

        # L'agent commun change : « appliquer » repose chaque variante, qui en hérite.
        await c.put("/api/catalogue/agents/reseau", json={"contenu": COMMUN + "Ne jamais couper son interface.\n"})
        r = await c.post("/api/agents/reseau/appliquer")
        assert all(x["ok"] for x in r.json()) and len(r.json()) == 2
        assert "Ne jamais couper" in fichier_s01.read_text() and "VLAN 10" in fichier_s01.read_text()

        # Le Claude de serveur-a modifie ses indications (ici à la main) : on les relit.
        fichier_s01.write_text(fichier_s01.read_text().replace("VLAN 10 : serveurs.", "VLAN 10 et 20."))
        r = await c.post("/api/agents/reseau/variantes/serveur-a/relire")
        assert r.status_code == 200 and r.json()["consignes"] == "VLAN 10 et 20."

        # Demander au Claude du serveur : une session sur serveur-a, avec le chemin de l'agent.
        r = await c.post("/api/agents/reseau/variantes/serveur-a/demande", json={"consigne": "ajoute le VLAN 30"})
        assert (
            r.status_code == 201
            and r.json()["machine_id"] == "serveur-a"
            and r.json()["title"] == "Agent reseau · serveur-a"
        )

        # Retirer la variante : le serveur revient à l'agent commun.
        r = await c.delete("/api/agents/reseau/variantes/serveur-a")
        assert r.json()[0]["ok"] and extraire(fichier_s01.read_text()) is None
        assert (await c.delete("/api/agents/reseau/variantes/serveur-a")).status_code == 404
        fichier_s01.write_text(COMMUN)
        assert (await c.post("/api/agents/reseau/variantes/serveur-a/relire")).status_code == 404
