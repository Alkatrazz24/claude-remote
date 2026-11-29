"""Catalogue « Plugins et skills » : en-têtes, chemins, plugins, et installation en lot sur une machine SSH
(serveur asyncssh local, voir test_acces) et sur le nœud de contact (en local, avec un faux `claude`)."""

from __future__ import annotations

import sys
from pathlib import Path

import httpx
import pytest
from test_acces import MOT_DE_PASSE, sshd  # noqa: F401  (fixture)

from claude_remote import etat_claude
from claude_remote.acces import Acces, AccesError, cle_app, poser_cle
from claude_remote.app import create_app
from claude_remote.catalogue import chemin, commande_plugin, element, entete, lire_disponibles, lire_plugins
from claude_remote.manager import SessionManager
from claude_remote.models import Machine, MachineRole
from claude_remote.runner import FakeRunner
from claude_remote.store import Store

SKILL = "---\nname: systemd\ndescription: Relancer des services\nmetadata:\n  version: 1.4.0\n---\n\n# systemd\n"
LISTE = '[{"id": "ponytail@ponytail", "version": "5.3.3", "scope": "user", "enabled": true}]'
DISPO = (
    '{"installed": [], "available": [{"pluginId": "playwright@officiel", "name": "playwright", '
    '"description": "Navigateur", "marketplaceName": "officiel", "version": "0.4.2"}]}'
)

# Un `claude` de test : versions, liste des plugins, plugins disponibles, installation (refusée pour « refus »).
FAUX_CLAUDE = f"""#!/bin/sh
case "$*" in
  "plugin list --json --available") echo 'Avertissement : marché lent'; echo '{DISPO}' ;;
  "plugin list --json") echo '{LISTE}' ;;
  "plugin install refus"*) echo "Erreur : plugin introuvable"; exit 1 ;;
  "plugin install"*) echo "installé $3 $4 $5 dans $(pwd)" >> "$HOME/plugins.log" ;;
  *) echo "2.1.400 (Claude Code)" ;;
esac
"""


def test_entete_et_element() -> None:
    assert entete(SKILL) == {"name": "systemd", "description": "Relancer des services", "version": "1.4.0"}
    assert entete("# pas d'en-tête\nversion: 3") == {}
    e = element("skills", "systemd", SKILL, "projet")
    assert e.description == "Relancer des services" and e.version == "1.4.0"


def test_chemins_et_commandes() -> None:
    assert chemin("skills", "systemd", None) == ".claude/skills/systemd/SKILL.md"
    assert chemin("agents", "reseau", "~") == ".claude/agents/reseau.md"
    assert chemin("skills", "systemd", "/opt/projet/") == "/opt/projet/.claude/skills/systemd/SKILL.md"
    for mauvais in ("/opt/../etc", "relatif", "/a b"):
        with pytest.raises(AccesError, match="dossier invalide"):
            chemin("skills", "systemd", mauvais)
    assert commande_plugin("playwright@officiel", None).endswith('"$c" plugin install playwright@officiel')
    assert commande_plugin("p", "/srv/projet").startswith("cd /srv/projet && ")
    assert commande_plugin("p", "/srv/projet").endswith("--scope project")
    with pytest.raises(AccesError, match="plugin invalide"):
        commande_plugin("p; rm -rf /", None)


def test_lire_plugins() -> None:
    assert lire_plugins("Avertissement\n" + LISTE)[0].id == "ponytail@ponytail"
    d = lire_disponibles("bruit\n" + DISPO)
    assert d[0].id == "playwright@officiel" and d[0].marche == "officiel" and d[0].version == "0.4.2"
    with pytest.raises(ValueError):
        lire_plugins("rien")


@pytest.mark.skipif(sys.platform == "win32", reason="faux claude en sh")
async def test_installer_en_lot(
    sshd: tuple[int, Path],  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    port, maison = sshd
    (maison / "bin").mkdir()
    (maison / "bin" / "claude").write_text(FAUX_CLAUDE)
    (maison / "bin" / "claude").chmod(0o755)
    # Le nœud de contact : son ~ est un dossier temporaire, et son `claude` le même faux.
    poste = tmp_path / "poste"
    (poste / "bin").mkdir(parents=True)
    (poste / "bin" / "claude").write_text(FAUX_CLAUDE)
    (poste / "bin" / "claude").chmod(0o755)
    monkeypatch.setenv("HOME", str(poste))
    monkeypatch.setattr(etat_claude, "claude_local", lambda: str(poste / "bin" / "claude"))
    import claude_remote.catalogue as catalogue

    monkeypatch.setattr(catalogue, "claude_local", lambda: str(poste / "bin" / "claude"))

    cle, known = cle_app(tmp_path / "app"), tmp_path / "known_hosts"
    store = Store()
    store.add_machine(Machine(id="poste", name="poste", role=MachineRole.CONTACT))
    serveur_a = Machine(id="serveur-a", name="serveur-a", role=MachineRole.RELAY, ssh_target=f"root@127.0.0.1:{port}")
    store.add_machine(serveur_a)
    await poser_cle(serveur_a, None, MOT_DE_PASSE, cle, known)
    app = create_app(
        SessionManager(store, lambda _m: FakeRunner()), acces=Acces(ssh=["ssh"], cle=cle, known_hosts=known)
    )
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        r = await c.put("/api/catalogue/skills/systemd", json={"contenu": SKILL})
        assert r.status_code == 200 and r.json()["version"] == "1.4.0"
        cat = (await c.get("/api/catalogue")).json()
        assert [e["nom"] for e in cat["elements"] if e["source"] != "claude-remote"] == ["systemd"]
        assert cat["plugins"][0]["id"] == "playwright@officiel" and cat["erreur_plugins"] is None

        # La skill dans le ~/.claude de serveur-a et du poste, puis dans un dossier de projet de serveur-a.
        lot = {"genre": "skills", "nom": "systemd", "machines": ["serveur-a", "poste"]}
        r = await c.post("/api/catalogue/installer", json=lot)
        assert r.json() == [
            {"machine_id": "serveur-a", "ok": True, "erreur": None},
            {"machine_id": "poste", "ok": True, "erreur": None},
        ]
        assert (maison / ".claude/skills/systemd/SKILL.md").read_text() == SKILL
        assert (poste / ".claude/skills/systemd/SKILL.md").read_text() == SKILL
        r = await c.post("/api/catalogue/installer", json={**lot, "machines": ["serveur-a"], "dossier": "/projet"})
        assert r.json()[0]["ok"], r.text
        assert (maison / "projet/.claude/skills/systemd/SKILL.md").is_file()

        inv = (await c.get("/api/machines/serveur-a/inventaire")).json()
        assert [(s["nom"], s["version"], s["dossier"]) for s in inv["skills"]] == [
            ("systemd", "1.4.0", "~"),
            ("systemd", "1.4.0", "/projet"),
        ]
        assert inv["plugins"][0]["id"] == "ponytail@ponytail" and inv["erreur_plugins"] is None
        inv = (await c.get("/api/machines/poste/inventaire")).json()
        assert [s["dossier"] for s in inv["skills"]] == ["~"]

        # Plugins : installés par `claude plugin install`, au besoin pour un projet ; l'échec d'une machine est dit.
        r = await c.post(
            "/api/catalogue/installer",
            json={"genre": "plugins", "nom": "playwright@officiel", "machines": ["serveur-a", "poste"]},
        )
        assert all(x["ok"] for x in r.json()), r.text
        assert "installé playwright@officiel" in (maison / "plugins.log").read_text()
        assert "installé playwright@officiel" in (poste / "plugins.log").read_text()
        r = await c.post(
            "/api/catalogue/installer", json={"genre": "plugins", "nom": "refus", "machines": ["serveur-a"]}
        )
        assert r.json() == [{"machine_id": "serveur-a", "ok": False, "erreur": "Erreur : plugin introuvable"}]

        # Garde-fous : nom de plugin, dossier, élément absent du catalogue.
        assert (
            await c.post("/api/catalogue/installer", json={"genre": "plugins", "nom": "a;b", "machines": ["serveur-a"]})
        ).status_code == 422
        assert (await c.post("/api/catalogue/installer", json={**lot, "dossier": "/a/../b"})).json()[0]["ok"] is False
        assert (await c.post("/api/catalogue/installer", json={**lot, "nom": "absent"})).status_code == 404

        # Importer depuis une machine, puis retirer du catalogue.
        (maison / ".claude/agents").mkdir(parents=True)
        (maison / ".claude/agents/reseau.md").write_text("---\ndescription: Réseau\n---\nConsignes")
        r = await c.post("/api/catalogue/agents/reseau/importer/serveur-a")
        assert r.status_code == 200 and r.json()["source"] == "serveur-a" and r.json()["description"] == "Réseau"
        assert (await c.post("/api/catalogue/agents/absent/importer/serveur-a")).status_code == 404
        assert (await c.post("/api/catalogue/skills/systemd/importer/poste")).json()["source"] == "poste"
        assert (await c.delete("/api/catalogue/agents/reseau")).status_code == 204
        assert (await c.delete("/api/catalogue/agents/reseau")).status_code == 404


def test_selection_semee_une_fois(tmp_path: Path) -> None:
    from claude_remote import catalogue
    from claude_remote.catalogue import semer_selection

    store = Store(tmp_path / "db.sqlite")
    noms = semer_selection(store)
    assert {"etat-machine", "services-systemd", "reseau"} <= set(noms)
    for e in store.list_catalogue():  # chaque skill a son en-tête : nom, description, version
        assert e.source == "claude-remote" and e.description and e.version
        assert entete(e.contenu)["name"] == e.nom
    assert semer_selection(store) == []  # déjà semée

    store.delete_catalogue("skills", "reseau")  # retirée par la personne : elle ne revient pas
    store.put_catalogue(element("skills", "stockage", "---\nversion: 9.0.0\n---\n", "projet"))  # remplacée
    selection = tmp_path / "selection"
    for nom in ("reseau", "stockage", "etat-machine"):
        (selection / "skills" / nom).mkdir(parents=True)
        (selection / "skills" / nom / "SKILL.md").write_text(f"---\nname: {nom}\nversion: 2.0.0\n---\n")
    catalogue.SELECTION, avant = selection, catalogue.SELECTION
    try:
        assert semer_selection(store) == ["etat-machine"]  # seule la skill intacte est mise à jour
    finally:
        catalogue.SELECTION = avant
    assert store.get_catalogue("skills", "reseau") is None
    assert (store.get_catalogue("skills", "stockage") or element("skills", "x", "", "")).version == "9.0.0"
