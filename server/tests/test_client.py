"""Le mode client : plusieurs serveurs regroupés sur le poste, en direct et par tunnel SSH.

Les serveurs sont de vrais serveurs claude-remote avec le faux Claude, lancés sur la boucle locale.
Le tunnel SSH est simulé par un petit script qui fait suivre le port comme `ssh -L` le ferait.
"""

from __future__ import annotations

import asyncio
import json
import socket
import sys
import threading
import time
from collections.abc import AsyncIterator, Iterator
from pathlib import Path

import httpx
import pytest
import uvicorn
from fastapi import FastAPI
from websockets.asyncio.client import connect as ws_connect
from websockets.exceptions import ConnectionClosed

from claude_remote.app import create_app
from claude_remote.client import (
    Client,
    Etat,
    Serveur,
    commande_ssh,
    commande_tunnel,
    create_client_app,
    parse_serveur,
)
from claude_remote.manager import SessionManager
from claude_remote.models import Machine, MachineRole
from claude_remote.runner import demo_runner
from claude_remote.store import Store

# Faux `ssh` : lit `-L 127.0.0.1:<local>:127.0.0.1:<distant>`, puis relaie <local> vers <distant>.
# Une cible qui contient « refus » échoue comme une clé refusée.
FAUX_SSH = r"""
import asyncio, sys
args = sys.argv[1:]
cible = args[-1]
if "refus" in cible:
    print(f"{cible}: Permission denied (publickey).", file=sys.stderr)
    sys.exit(255)
_, local, _, distant = args[args.index("-L") + 1].split(":")

async def tuyau(r, w):
    try:
        while data := await r.read(65536):
            w.write(data)
            await w.drain()
    finally:
        w.close()

async def relier(r, w):
    r2, w2 = await asyncio.open_connection("127.0.0.1", int(distant))
    await asyncio.gather(tuyau(r, w2), tuyau(r2, w), return_exceptions=True)

async def main():
    srv = await asyncio.start_server(relier, "127.0.0.1", int(local))
    async with srv:
        await srv.serve_forever()

asyncio.run(main())
"""


def _port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port: int = s.getsockname()[1]
        return port


class Fond:
    """Un serveur uvicorn dans un fil à part, arrêté proprement à la fin du test."""

    def __init__(self, app: FastAPI) -> None:
        self.port = _port()
        self.server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=self.port, log_level="warning"))
        self.thread = threading.Thread(target=self.server.run, daemon=True)
        self.thread.start()
        for _ in range(200):
            if self.server.started:
                break
            time.sleep(0.02)
        assert self.server.started

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def stop(self) -> None:
        self.server.should_exit = True
        self.thread.join(5)


def _serveur_claude(contact: str, token: str | None = None) -> Fond:
    store = Store()
    store.add_machine(Machine(id=contact, name=contact, role=MachineRole.CONTACT))
    return Fond(create_app(SessionManager(store, lambda _m: demo_runner(delay=0)), token=token))


@pytest.fixture
def serveurs() -> Iterator[tuple[Fond, Fond]]:
    a, b = _serveur_claude("main"), _serveur_claude("autre", token="secret-de-b")
    yield a, b
    a.stop()
    b.stop()


@pytest.fixture
def web(tmp_path: Path) -> Path:
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>claude-remote</title>")
    (tmp_path / "assets" / "app.js").write_text("console.log('ok')")
    (tmp_path.parent / "secret.txt").write_text("à ne pas servir")
    return tmp_path


@pytest.fixture
async def poste(serveurs: tuple[Fond, Fond], web: Path) -> AsyncIterator[str]:
    a, b = serveurs
    client = Client(
        [parse_serveur(f"a={a.url}"), parse_serveur(f"b={b.url}"), parse_serveur(f"c=http://127.0.0.1:{_port()}")]
    )
    fond = Fond(create_client_app(client, web_dir=web))
    yield fond.url
    fond.stop()


def test_parse_serveur() -> None:
    s = parse_serveur("a=root@10.0.0.1", port_distant=9000)
    assert (s.id, s.cible, s.port_distant, s.direct, s.url) == ("a", "root@10.0.0.1", 9000, False, None)
    d = parse_serveur("b=http://10.1.0.5:8790/")
    assert d.direct and d.url == "http://10.1.0.5:8790"
    for mauvais in ("S01=root@x", "a=", "=root@x", "a=-oProxyCommand=x", "a=root@x y", "a b=root@x"):
        with pytest.raises(ValueError):
            parse_serveur(mauvais)
    with pytest.raises(ValueError, match="même nom"):
        Client([parse_serveur("a=root@a"), parse_serveur("a=root@b")])


def test_commande_ssh() -> None:
    assert commande_ssh("ssh -i ~/.ssh/cle", windows=False) == ["ssh", "-i", "~/.ssh/cle"]
    cle = r"C:\Users\moi\.ssh\id_ed25519"
    assert commande_ssh(f"ssh -i {cle}", windows=True) == ["ssh", "-i", cle]
    assert commande_ssh(r'ssh -i "C:\Mes clés\id"', windows=True) == ["ssh", "-i", r"C:\Mes clés\id"]


def test_commande_tunnel() -> None:
    cmd = commande_tunnel(["ssh", "-i", "cle"], Serveur(id="a", cible="root@10.0.0.1"), 41000)
    assert cmd[:3] == ["ssh", "-i", "cle"]
    assert cmd[-2:] == ["--", "root@10.0.0.1"]  # la cible ne peut pas passer pour une option
    assert cmd[cmd.index("-L") + 1] == "127.0.0.1:41000:127.0.0.1:8790"
    assert "BatchMode=yes" in cmd and "ExitOnForwardFailure=yes" in cmd


async def test_liste_des_serveurs(poste: str) -> None:
    async with httpx.AsyncClient(base_url=poste) as h:
        etats = {s["id"]: s for s in (await h.get("/client/serveurs")).json()}
    assert etats["a"]["etat"] == "connecte" and etats["a"]["auth"] is False
    assert etats["b"]["etat"] == "connecte" and etats["b"]["auth"] is True
    assert etats["c"]["etat"] == "injoignable" and etats["c"]["erreur"]
    assert "secret" not in json.dumps(etats)


async def test_chaque_serveur_garde_ses_sessions(poste: str) -> None:
    async with httpx.AsyncClient(base_url=poste) as h:
        r = await h.post("/s/a/api/sessions", json={"kind": "principal", "machine_id": "main", "prompt": "Bonjour"})
        assert r.status_code == 201
        sid = r.json()["id"]
        assert [m["id"] for m in (await h.get("/s/a/api/machines")).json()] == ["main"]
        for _ in range(50):
            events = (await h.get(f"/s/a/api/sessions/{sid}/events", params={"after": 0})).json()
            if len(events) >= 3:
                break
            await asyncio.sleep(0.05)
        assert events[-1]["payload"]["text"] == "Reçu : Bonjour"

        auth = {"Authorization": "Bearer secret-de-b"}
        assert (await h.get("/s/b/api/sessions")).status_code == 401  # le refus du serveur passe tel quel
        assert (await h.get("/s/b/api/sessions", headers=auth)).json() == []
        assert [m["id"] for m in (await h.get("/s/b/api/machines", headers=auth)).json()] == ["autre"]

        r = await h.get("/s/a/api/sessions/inconnue")
        assert r.status_code == 404 and "inconnue" in r.json()["detail"]
        assert (await h.get("/s/zz/api/sessions")).status_code == 404
        r = await h.get("/s/c/api/sessions")
        assert r.status_code == 502 and "c" in r.json()["detail"]


async def test_flux_en_direct(poste: str) -> None:
    ws_url = poste.replace("http", "ws")
    async with ws_connect(f"{ws_url}/s/a/ws") as ws, httpx.AsyncClient(base_url=poste) as h:
        await h.post("/s/a/api/sessions", json={"kind": "principal", "machine_id": "main", "prompt": "Salut"})
        msg = json.loads(await asyncio.wait_for(ws.recv(), 5))
        assert msg["type"] in ("session", "event")

    # Mauvais mot de passe : le code 4401 du serveur arrive au navigateur, qui redemande le mot de passe.
    async with ws_connect(f"{ws_url}/s/b/ws?t=faux") as ws:
        with pytest.raises(ConnectionClosed):
            await asyncio.wait_for(ws.recv(), 5)
    assert ws.close_code == 4401
    async with ws_connect(f"{ws_url}/s/b/ws?t=secret-de-b") as ws, httpx.AsyncClient(base_url=poste) as h:
        await h.post(
            "/s/b/api/sessions",
            json={"kind": "principal", "machine_id": "autre", "prompt": "x"},
            headers={"Authorization": "Bearer secret-de-b"},
        )
        assert json.loads(await asyncio.wait_for(ws.recv(), 5))["type"] in ("session", "event")


async def test_interface_par_serveur(poste: str) -> None:
    async with httpx.AsyncClient(base_url=poste) as h:
        assert "claude-remote" in (await h.get("/")).text  # l'écran « Serveurs »
        assert (await h.get("/assets/app.js")).text == "console.log('ok')"
        assert "claude-remote" in (await h.get("/s/b/")).text
        assert (await h.get("/s/b/assets/app.js")).text == "console.log('ok')"
        assert "claude-remote" in (await h.get("/s/b/session/abc")).text  # chemin inconnu : l'interface
        assert "ne pas servir" not in (await h.get("/s/a/..%2Fsecret.txt")).text
        assert (await h.get("/s/zz/")).status_code == 404


async def test_tunnel_ssh(serveurs: tuple[Fond, Fond], tmp_path: Path) -> None:
    a, _ = serveurs
    faux = tmp_path / "faux_ssh.py"
    faux.write_text(FAUX_SSH)
    bon = Serveur(id="a", cible="root@a", port_distant=a.port)
    refuse = Serveur(id="b", cible="refus@b")
    client = Client([bon, refuse], ssh=[sys.executable, str(faux)])
    client.demarrer()
    try:
        for _ in range(200):
            if bon.etat is Etat.CONNECTE and refuse.etat is Etat.INJOIGNABLE:
                break
            await asyncio.sleep(0.05)
        assert bon.etat is Etat.CONNECTE and bon.url is not None
        assert (await client.http.get(f"{bon.url}/api/machines")).json()[0]["id"] == "main"
        assert refuse.etat is Etat.INJOIGNABLE and "Permission denied" in (refuse.erreur or "")
        info = await client.decrire(refuse)
        assert info["etat"] == "injoignable" and "Permission denied" in info["erreur"]
    finally:
        await client.arreter()


async def test_ssh_absent() -> None:
    s = Serveur(id="a", cible="root@a")
    client = Client([s], ssh=["/chemin/qui/n-existe/pas/ssh"])
    client.demarrer()
    try:
        for _ in range(100):
            if s.etat is Etat.INJOIGNABLE:
                break
            await asyncio.sleep(0.02)
        assert s.etat is Etat.INJOIGNABLE and "impossible de lancer" in (s.erreur or "")
    finally:
        await client.arreter()
