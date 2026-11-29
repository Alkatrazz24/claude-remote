"""Supervision : lecture de l'état des machines, alertes, historique, journal des actions."""

from __future__ import annotations

import asyncio
from pathlib import Path

import httpx
import pytest
from test_acces import sshd  # noqa: F401  (fixture : un vrai serveur SSH local)

from claude_remote.acces import AccesError, cle_app, cle_publique
from claude_remote.app import create_app
from claude_remote.manager import SessionManager
from claude_remote.models import EtatMachine, Machine, MachineRole, Mesure
from claude_remote.runner import FakeRunner
from claude_remote.store import Store
from claude_remote.systeme import (
    LECTURE_SYSTEME,
    Supervision,
    alertes_de,
    analyser_systeme,
    executeur_ssh,
    lancer,
    reduire,
    script_conteneur,
    script_journaux,
    script_mises_a_jour,
    script_redemarrage,
    script_service,
    sortie_demo,
)

SORTIE = """\
@@os
Debian GNU/Linux 12 (bookworm)
@@noyau
6.1.0-18-amd64
@@uptime
360000.52 700000.00
@@charge
1.50 0.80 0.65 2/300 1234
@@coeurs
16
@@stat1
cpu  1000 0 1000 10000 100 0 0 0 0 0
@@stat2
cpu  1060 0 1015 10020 105 0 0 0 0 0
@@memoire
MemTotal:       32000000 kB
MemAvailable:   8000000 kB
@@disques
/dev/sda1 ext4 100000000 91000000 9000000 91% /
/dev/sdb1 xfs 2000000000 400000000 1600000000 20% /data
@@interfaces
eth0 up 1000 5000 7000
wg0 unknown - 100 200
@@adresses
lo 127.0.0.1/8
eth0 10.0.0.5/24
eth0 fe80::1/64
@@ports
LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1,fd=3))
LISTEN 0 128 [::]:22 [::]:* users:(("sshd",pid=1,fd=4))
LISTEN 0 128 127.0.0.1:5432 0.0.0.0:*
@@gpu
0, NVIDIA RTX A4000, 42, 9000, 16376, 61
1, NVIDIA RTX A4000, 0, 1, 16376, [N/A]
@@maj
openssl/stable-security 3.0.15-1~deb12u1 amd64 [upgradable from: 3.0.14-1~deb12u2]
curl/stable 7.88.1-10+deb12u8 amd64 [upgradable from: 7.88.1-10+deb12u7]
@@redemarrage
oui
@@echec
● backup.service loaded failed failed Sauvegarde
grafana-server.service loaded failed failed Grafana
@@logiciels
claude 2.1.3 (Claude Code)
podman podman version 5.2.1
python3 Python 3.11.2
openssh OpenSSH_9.2p1 Debian-2+deb12u3, OpenSSL 3.0.14 4 Jun 2024
"""


def test_analyser_systeme() -> None:
    s = analyser_systeme("m", SORTIE)
    assert s.os.startswith("Debian") and s.noyau == "6.1.0-18-amd64" and s.uptime_s == 360000
    assert s.charge == [1.5, 0.8, 0.65] and s.coeurs == 16
    assert s.cpu == 75.0  # 100 jiffies dont 25 au repos (idle + iowait)
    assert s.ram == 75.0
    assert [(d.point, d.pourcent) for d in s.disques] == [("/", 91), ("/data", 20)]
    eth0 = s.interfaces[0]
    assert (eth0.nom, eth0.vitesse_mbs, eth0.adresses, eth0.rx_octets) == (
        "eth0",
        1000,
        ["10.0.0.5/24", "fe80::1/64"],
        5000,
    )
    assert s.interfaces[1].vitesse_mbs is None
    assert [(p.adresse, p.processus) for p in s.ports] == [
        ("0.0.0.0:22", "sshd"),
        ("127.0.0.1:5432", None),
        ("[::]:22", "sshd"),
    ]
    assert s.gpus[0].utilisation == 42 and s.gpus[0].temperature == 61 and s.gpus[1].temperature is None
    assert [(u.paquet, u.securite) for u in s.mises_a_jour] == [("openssl", True), ("curl", False)]
    assert s.redemarrage_requis and s.en_echec == ["backup", "grafana-server"]
    assert s.logiciels == {"claude": "2.1.3", "podman": "5.2.1", "python3": "3.11.2", "openssh": "9.2p1"}


def test_analyser_sortie_vide() -> None:
    s = analyser_systeme("m", "@@os\n@@echec\n")
    assert s.cpu == 0 and s.ram == 0 and s.disques == [] and not s.redemarrage_requis


def test_mises_a_jour_dnf() -> None:
    sortie = (
        "@@maj\nopenssl.x86_64 1:3.0.7-27.el9 baseos\nvim-enhanced.x86_64 2:8.2.2637-21.el9 appstream\n"
        "SECU RHSA-2024:1234 Important/Sec. openssl-1:3.0.7-27.el9.x86_64\n"
    )
    maj = analyser_systeme("m", sortie).mises_a_jour
    assert [(u.paquet, u.securite) for u in maj] == [("openssl", True), ("vim-enhanced", False)]


def test_alertes() -> None:
    etat = EtatMachine(machine_id="m", joignable=True, systeme=analyser_systeme("m", SORTIE))
    alertes = {a.id: a for a in alertes_de(etat, "gpu-1")}
    assert set(alertes) == {"m:echec:backup", "m:echec:grafana-server", "m:disque:/", "m:securite", "m:redemarrage"}
    assert alertes["m:disque:/"].gravite == "warn" and "/ à 91 %" in alertes["m:disque:/"].titre
    assert alertes["m:securite"].detail == "openssl"
    perdue = EtatMachine(machine_id="m", joignable=False, erreur="délai dépassé", injoignable_depuis="t")
    assert [(a.id, a.gravite, a.depuis) for a in alertes_de(perdue, "gpu-1")] == [("m:injoignable", "crit", "t")]


def test_reduire() -> None:
    mesures = [Mesure(ts=str(i), cpu=i % 2 * 10, ram=50, disque=i, rx_octets=i) for i in range(1000)]
    r = reduire(mesures, 100)
    assert len(r) == 100 and r[0].cpu == 5 and r[-1].ts == "999" and r[-1].disque == 999 and r[-1].rx_octets == 999
    assert reduire(mesures[:10], 100) == mesures[:10]


def test_scripts_valides() -> None:
    assert (
        script_service("restart", "nginx.service")
        == "systemctl restart -- 'nginx.service' && systemctl is-active -- 'nginx.service'"
    )
    assert "$c stop 'web'" in script_conteneur("stop", "web")
    assert script_journaux("ssh", 50).endswith("-n 50 -u 'ssh' 2>&1")
    assert "-n 2000 " in script_journaux(None, 10**6)
    assert script_redemarrage(None) == "systemctl reboot" and script_redemarrage("03:30") == "shutdown -r 03:30"
    assert "--security" in script_mises_a_jour(True) and "unattended-upgrade" in script_mises_a_jour(True)
    for mauvais in ("a;reboot", "x'y", "", "a b", "$(id)", "--all", "-a", "web\n"):
        with pytest.raises(ValueError):
            script_service("restart", mauvais)
        with pytest.raises(ValueError):
            script_conteneur("stop", mauvais)
    for refus in (lambda: script_service("mask", "nginx"), lambda: script_redemarrage("25:00")):
        with pytest.raises(ValueError):
            refus()


def _faux_executeur(sorties: dict[str, str], vus: list[str]):  # type: ignore[no-untyped-def]
    async def executer(m: Machine, script: str, secondes: float) -> tuple[int, str]:
        vus.append(script)
        if m.id not in sorties:
            raise AccesError(f"{m.name} injoignable")
        return 0, sorties[m.id] if script == LECTURE_SYSTEME else "fait\n"

    return executer


@pytest.fixture
def sup_store() -> tuple[Supervision, Store, list[str], list[dict[str, object]]]:
    store = Store()
    store.add_machine(Machine(id="poste", name="poste", role=MachineRole.CONTACT))
    store.add_machine(Machine(id="gpu-1", name="gpu-1", role=MachineRole.RELAY, ssh_target="root@10.0.0.5"))
    store.add_machine(Machine(id="gpu-2", name="gpu-2", role=MachineRole.RELAY, ssh_target="root@10.0.0.6"))
    vus: list[str] = []
    publies: list[dict[str, object]] = []
    sup = Supervision(store, _faux_executeur({"gpu-1": SORTIE}, vus), publies.append)
    return sup, store, vus, publies


async def test_supervision(sup_store: tuple[Supervision, Store, list[str], list[dict[str, object]]]) -> None:
    sup, store, _, publies = sup_store
    assert [m.id for m in sup.supervisees()] == ["gpu-1", "gpu-2"]  # le poste n'est pas lu par SSH
    await sup.tout_lire()
    assert sup.etats["gpu-1"].joignable and not sup.etats["gpu-2"].joignable
    assert "injoignable" in (sup.etats["gpu-2"].erreur or "")
    depuis = sup.etats["gpu-2"].injoignable_depuis
    await sup.tout_lire()
    assert sup.etats["gpu-2"].injoignable_depuis == depuis  # garde le début de la panne
    assert len(store.mesures("gpu-1", "")) == 2 and store.mesures("gpu-2", "") == []
    assert {p["type"] for p in publies} == {"etat"}
    ids = [a.id for a in sup.alertes()]
    assert ids[0] == "gpu-2:injoignable" or ids[0].startswith("gpu-1:echec")  # le critique d'abord
    store.mettre_sourdine("gpu-2:injoignable", "9999-01-01T00:00:00+00:00")
    assert sup.alertes()[-1].id == "gpu-2:injoignable" and sup.alertes()[-1].sourdine_jusqu_a
    store.mettre_sourdine("gpu-2:injoignable", None)
    assert sup.alertes()[-1].sourdine_jusqu_a is None


async def test_tache_journal(sup_store: tuple[Supervision, Store, list[str], list[dict[str, object]]]) -> None:
    sup, store, vus, publies = sup_store
    m1, m2 = store.get_machine("gpu-1"), store.get_machine("gpu-2")
    assert m1 and m2
    e = sup.tache(m1, "admin", "Redémarrer nginx", script_service("restart", "nginx"))
    perdue = sup.tache(m2, "admin", "Redémarrer nginx", script_service("restart", "nginx"))
    assert e.statut == "en_cours"
    await asyncio.gather(*sup._taches)
    fini = store.entree_journal(e.id)
    assert fini and fini.statut == "ok" and fini.sortie == "fait\n" and fini.fin
    assert (store.entree_journal(perdue.id) or fini).statut == "erreur"
    assert [x.id for x in store.journal()] == [perdue.id, e.id]
    assert [x.id for x in store.journal(machine_id="gpu-1")] == [e.id]
    assert LECTURE_SYSTEME in vus  # l'état est relu après l'action
    assert [p["entree"]["statut"] for p in publies if p["type"] == "journal"].count("en_cours") == 2  # type: ignore[index]


async def test_api_supervision(sup_store: tuple[Supervision, Store, list[str], list[dict[str, object]]]) -> None:
    sup, store, vus, _ = sup_store
    app = create_app(SessionManager(store, lambda _m: FakeRunner()), supervision=sup)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        r = await c.get("/api/machines/gpu-1/systeme")
        assert r.status_code == 200 and r.json()["systeme"]["cpu"] == 75.0
        assert (await c.get("/api/machines/poste/systeme")).status_code == 409
        assert (await c.get("/api/machines/inconnue/systeme")).status_code == 404
        assert [e["machine_id"] for e in (await c.get("/api/etats")).json()] == ["gpu-1"]
        assert len((await c.get("/api/machines/gpu-1/mesures?periode=24h")).json()) == 1
        assert (await c.get("/api/machines/gpu-1/mesures?periode=1an")).status_code == 422
        alertes = (await c.get("/api/alertes")).json()
        assert "gpu-1:disque:/" in [a["id"] for a in alertes]
        assert (await c.post("/api/alertes/gpu-1:disque:%2F/sourdine", json={"heures": 2})).status_code == 204
        a = next(a for a in (await c.get("/api/alertes")).json() if a["id"] == "gpu-1:disque:/")
        assert a["sourdine_jusqu_a"]
        assert (await c.delete("/api/alertes/gpu-1:disque:%2F/sourdine")).status_code == 204

        r = await c.post("/api/machines/gpu-1/services/nginx/restart")
        assert r.status_code == 202 and r.json()["action"] == "Redémarrer nginx"
        assert (await c.post("/api/machines/gpu-1/services/nginx/mask")).status_code == 422
        assert (await c.post("/api/machines/gpu-1/services/a;b/stop")).status_code == 422
        assert (await c.post("/api/machines/gpu-1/redemarrer?heure=99:00")).status_code == 422
        assert (await c.post("/api/machines/gpu-1/redemarrer?heure=03:30")).json()["action"].endswith("à 03:30")
        r = await c.post("/api/machines/gpu-1/mises-a-jour", json={"securite_seulement": True})
        assert r.json()["action"] == "Installer les mises à jour de sécurité"
        assert (await c.post("/api/machines/poste/conteneurs/web/stop")).status_code == 409
        await asyncio.gather(*sup._taches)
        journal = (await c.get("/api/journal")).json()
        assert [e["statut"] for e in journal] == ["ok", "ok", "ok"]
        assert "shutdown -r 03:30" in vus

        r = await c.get("/api/machines/gpu-1/journaux?unite=ssh&lignes=20")
        assert r.status_code == 200 and r.json()["sortie"] == "fait\n"
        assert (await c.get("/api/machines/gpu-1/journaux?unite=a%3Bb")).status_code == 422
        assert (await c.get("/api/machines/gpu-2/journaux")).status_code == 502


async def test_api_sans_acces(client: httpx.AsyncClient) -> None:
    assert (await client.get("/api/etats")).status_code == 503
    assert (await client.post("/api/machines/worker-1/services/nginx/restart")).status_code == 503


async def test_lecture_demo() -> None:
    s = analyser_systeme("gpu-1", sortie_demo("gpu-1"))
    assert s.os and s.coeurs and 0 < s.ram < 100 and s.disques and s.interfaces and s.logiciels["claude"]


async def test_lecture_par_ssh(sshd: tuple[int, Path], tmp_path: Path) -> None:  # noqa: F811
    """Le vrai script de lecture, sur un vrai serveur SSH (la machine de test) : il tourne en sh et se lit."""
    port, maison = sshd
    cle = cle_app(tmp_path / "app")
    (maison / ".ssh").mkdir()
    (maison / ".ssh" / "authorized_keys").write_text(cle_publique(cle) + "\n")
    m = Machine(id="s", name="s", role=MachineRole.RELAY, ssh_target=f"root@127.0.0.1:{port}")
    code, sortie = await lancer(m, None, cle, LECTURE_SYSTEME, tmp_path / "kh")
    assert code == 0 and "@@logiciels" in sortie
    s = analyser_systeme("s", sortie)
    assert s.noyau and s.coeurs > 0 and s.memoire_totale_ko > 0
    store = Store()
    store.add_machine(m)
    executer = executeur_ssh(store, cle, tmp_path / "kh")
    assert (await executer(m, "echo erreur >&2; exit 3", 10)) == (3, "erreur\n")  # erreurs mêlées à la sortie
