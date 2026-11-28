"""Mode client : `claude-remote client`, lancé sur le poste de la personne.

Un client regroupe plusieurs serveurs (nœuds de contact), chacun dans son propre cluster et sur son
propre réseau. Pour chaque serveur, il ouvre lui-même un tunnel SSH vers l'API du serveur (qui n'écoute
que sur sa boucle locale), ou parle directement à une adresse `http://…` (réseau privé, Tailscale).
Il sert ensuite l'interface en local et fait suivre chaque appel vers le bon serveur :

- `/s/<serveur>/api/…` et `/s/<serveur>/ws[/…]` : l'API et le flux en direct de ce serveur ;
- `/` : l'écran « Serveurs » de l'interface ;
- `/s/<serveur>/` : l'interface, qui parle alors à ce serveur ;
- `/client/serveurs` : la liste des serveurs et leur état.

Le client ne garde rien : chaque serveur garde sa base, son garde-fou et ses demandes d'accord. Les mots
de passe des serveurs restent dans le navigateur et passent tels quels dans les appels.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import re
import shlex
import socket
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.requests import Request
from fastapi.responses import FileResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from websockets.asyncio.client import connect as ws_connect
from websockets.exceptions import ConnectionClosed, InvalidStatus

from . import __version__

ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
# En-têtes du navigateur transmis au serveur, et ceux de la réponse renvoyés au navigateur.
REQUEST_HEADERS = ("authorization", "content-type", "accept")
RESPONSE_HEADERS = ("content-type", "cache-control")


class Etat(StrEnum):
    CONNEXION = "connexion"  # tunnel en cours d'ouverture
    CONNECTE = "connecte"
    INJOIGNABLE = "injoignable"


@dataclass
class Serveur:
    """Un serveur (nœud de contact) vu du client. `cible` : `utilisateur@hôte` (tunnel SSH, avec les
    clés et le `~/.ssh/config` du poste) ou `http://hôte:port` (accès direct)."""

    id: str
    cible: str
    port_distant: int = 8790
    etat: Etat = Etat.CONNEXION
    erreur: str | None = None
    url: str | None = None  # adresse locale de l'API une fois le tunnel ouvert
    _tache: asyncio.Task[None] | None = field(default=None, repr=False)

    @property
    def direct(self) -> bool:
        return self.cible.startswith(("http://", "https://"))


def parse_serveur(spec: str, port_distant: int = 8790) -> Serveur:
    """`id=cible`, ex. `cluster-a=root@10.0.0.1`, `cluster-b=admin@cluster-b.example` ou `cluster-c=http://10.1.0.5:8790`."""
    sid, _, cible = spec.partition("=")
    sid, cible = sid.strip(), cible.strip()
    if not ID_RE.match(sid):
        raise ValueError(f"nom de serveur invalide {sid!r} : minuscules, chiffres et tirets")
    if not cible or any(c.isspace() for c in cible) or cible.startswith("-"):
        raise ValueError(f"cible invalide pour {sid} : attendu utilisateur@hôte ou http://hôte:port")
    s = Serveur(id=sid, cible=cible.rstrip("/"), port_distant=port_distant)
    if s.direct:
        s.url = s.cible
    return s


def port_libre() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port: int = sock.getsockname()[1]
        return port


def commande_ssh(texte: str, windows: bool = os.name == "nt") -> list[str]:
    """`--ssh "ssh -i ~/.ssh/cle"` découpé en arguments. Sous Windows, les `\\` des chemins restent tels
    quels (`C:\\Users\\…`) et seuls les guillemets autour d'un mot sont retirés."""
    if not windows:
        return shlex.split(texte)
    return [m.strip('"') for m in shlex.split(texte, posix=False)]


def commande_tunnel(ssh: list[str], s: Serveur, port_local: int) -> list[str]:
    """La commande `ssh` qui relie 127.0.0.1:<port_local> du poste à l'API du serveur. `--` empêche une
    cible de passer pour une option."""
    return [
        *ssh,
        "-N",
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "ExitOnForwardFailure=yes",
        "-o",
        "ServerAliveInterval=15",
        "-o",
        "ServerAliveCountMax=3",
        "-L",
        f"127.0.0.1:{port_local}:127.0.0.1:{s.port_distant}",
        "--",
        s.cible,
    ]


class Client:
    """Tient la liste des serveurs, leurs tunnels et un client HTTP partagé."""

    def __init__(self, serveurs: list[Serveur], ssh: list[str] | None = None) -> None:
        ids = [s.id for s in serveurs]
        if len(set(ids)) != len(ids):
            raise ValueError("deux serveurs portent le même nom")
        self.serveurs = {s.id: s for s in serveurs}
        self.ssh = ssh or ["ssh"]
        self.http = httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=5.0))
        self.attente_max = 60.0  # délai maximal entre deux tentatives de tunnel

    def demarrer(self) -> None:
        for s in self.serveurs.values():
            if not s.direct and s._tache is None:
                s._tache = asyncio.create_task(self._tunnel(s))

    async def arreter(self) -> None:
        for s in self.serveurs.values():
            if s._tache is not None:
                s._tache.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await s._tache
                s._tache = None
        await self.http.aclose()

    async def _tunnel(self, s: Serveur) -> None:
        """Ouvre le tunnel, le surveille et le rouvre s'il tombe (attente croissante entre les essais)."""
        attente = 1.0
        while True:
            port = port_libre()
            s.etat, s.url = Etat.CONNEXION, None
            try:
                proc = await asyncio.create_subprocess_exec(
                    *commande_tunnel(self.ssh, s, port),
                    stdin=asyncio.subprocess.DEVNULL,
                    stdout=asyncio.subprocess.DEVNULL,
                    stderr=asyncio.subprocess.PIPE,
                )
            except OSError as exc:  # pas de ssh sur le poste : on le dit, et on réessaie plus tard
                s.etat, s.erreur = Etat.INJOIGNABLE, f"impossible de lancer {self.ssh[0]} : {exc.strerror or exc}"
                await asyncio.sleep(attente)
                attente = min(attente * 2, self.attente_max)
                continue
            try:
                url = f"http://127.0.0.1:{port}"
                if await self._attendre(proc, url):
                    s.etat, s.url, s.erreur = Etat.CONNECTE, url, None
                    attente = 1.0
                await proc.wait()
                stderr = await proc.stderr.read() if proc.stderr else b""
                lignes = [ligne for ligne in stderr.decode(errors="replace").splitlines() if ligne.strip()]
                s.erreur = lignes[-1] if lignes else f"le tunnel s'est fermé (code {proc.returncode})"
            finally:
                if proc.returncode is None:
                    proc.terminate()
                    with contextlib.suppress(ProcessLookupError):
                        await proc.wait()
            s.etat, s.url = Etat.INJOIGNABLE, None
            await asyncio.sleep(attente)
            attente = min(attente * 2, self.attente_max)

    async def _attendre(self, proc: asyncio.subprocess.Process, url: str, secondes: float = 20) -> bool:
        """Le tunnel est prêt quand l'API répond à travers lui."""
        for _ in range(int(secondes * 5)):
            if proc.returncode is not None:
                return False
            with contextlib.suppress(httpx.HTTPError):
                if (await self.http.get(f"{url}/api/health", timeout=2)).status_code == 200:
                    return True
            await asyncio.sleep(0.2)
        return False

    def get(self, sid: str) -> Serveur:
        s = self.serveurs.get(sid)
        if s is None:
            raise HTTPException(404, f"serveur inconnu : {sid}")
        return s

    def url(self, sid: str) -> str:
        s = self.get(sid)
        if s.url is None:
            raise HTTPException(502, f"serveur {sid} injoignable" + (f" : {s.erreur}" if s.erreur else ""))
        return s.url

    async def decrire(self, s: Serveur) -> dict[str, Any]:
        """État d'un serveur, vérifié en direct par son `/api/health` (rien de secret n'en sort)."""
        info: dict[str, Any] = {"id": s.id, "cible": s.cible, "etat": s.etat.value, "erreur": s.erreur}
        if s.url is None:
            return info
        try:
            r = await self.http.get(f"{s.url}/api/health", timeout=3)
            r.raise_for_status()
            health = r.json()
            info.update(etat=Etat.CONNECTE.value, erreur=None, version=health.get("version"), auth=health.get("auth"))
        except (httpx.HTTPError, ValueError) as exc:
            info.update(etat=Etat.INJOIGNABLE.value, erreur=str(exc) or type(exc).__name__)
        return info


def create_client_app(client: Client, web_dir: str | Path | None = None) -> FastAPI:
    @contextlib.asynccontextmanager
    async def cycle(_: FastAPI) -> AsyncIterator[None]:
        client.demarrer()
        yield
        await client.arreter()

    app = FastAPI(title="claude-remote (client)", version=__version__, lifespan=cycle)

    @app.get("/client/serveurs")
    async def serveurs() -> list[dict[str, Any]]:
        return list(await asyncio.gather(*(client.decrire(s) for s in client.serveurs.values())))

    @app.api_route("/s/{sid}/api/{chemin:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
    async def relayer(sid: str, chemin: str, request: Request) -> Response:
        base = client.url(sid)
        headers = {k: v for k, v in request.headers.items() if k.lower() in REQUEST_HEADERS}
        try:
            r = await client.http.request(
                request.method,
                f"{base}/api/{chemin}",
                params=list(request.query_params.multi_items()),
                headers=headers,
                content=await request.body(),
            )
        except httpx.HTTPError as exc:
            raise HTTPException(502, f"serveur {sid} injoignable : {exc or type(exc).__name__}") from exc
        out = {k: v for k, v in r.headers.items() if k.lower() in RESPONSE_HEADERS}
        return Response(content=r.content, status_code=r.status_code, headers=out)

    @app.websocket("/s/{sid}/ws")
    @app.websocket("/s/{sid}/ws/{chemin:path}")
    async def direct(ws: WebSocket, sid: str, chemin: str = "") -> None:
        s = client.serveurs.get(sid)
        if s is None or s.url is None:
            await ws.close(code=1013)  # réessayer plus tard : l'interface se reconnecte seule
            return
        cible = re.sub(r"^http", "ws", s.url) + "/ws" + (f"/{chemin}" if chemin else "")
        if ws.url.query:
            cible += f"?{ws.url.query}"
        try:
            amont = await ws_connect(cible, open_timeout=5)
        except InvalidStatus as exc:
            if exc.response.status_code in (401, 403):
                # Le serveur refuse le mot de passe avant d'ouvrir le canal : on le dit à l'interface par
                # le code 4401, qu'elle comprend, pour qu'elle redemande le mot de passe.
                await ws.accept()
                await ws.close(code=4401)
            else:
                await ws.close(code=1013)
            return
        except (OSError, TimeoutError):
            await ws.close(code=1013)
            return
        await ws.accept()
        async with amont:

            async def descendre() -> None:  # serveur → navigateur
                async for msg in amont:
                    await ws.send_text(msg if isinstance(msg, str) else msg.decode())

            async def monter() -> None:  # navigateur → serveur
                while True:
                    await amont.send(await ws.receive_text())

            taches = [asyncio.create_task(descendre()), asyncio.create_task(monter())]
            done, pending = await asyncio.wait(taches, return_when=asyncio.FIRST_COMPLETED)
            for t in pending:
                t.cancel()
            for t in done:
                with contextlib.suppress(ConnectionClosed, WebSocketDisconnect, RuntimeError):
                    t.result()
            # Une fin normale et les codes 4xxx (refus du mot de passe, erreur du terminal…) remontent tels
            # quels, avec leur motif ; le reste devient « réessayer plus tard ».
            ferme = amont.close_code or 0
            code, motif = (ferme, amont.close_reason or "") if ferme == 1000 or 4000 <= ferme < 5000 else (1013, "")
        with contextlib.suppress(RuntimeError):
            await ws.close(code=code, reason=motif)

    web = Path(web_dir) if web_dir is not None else None
    if web is not None and (web / "index.html").is_file():

        @app.get("/s/{sid}/{fichier:path}", include_in_schema=False)
        async def interface(sid: str, fichier: str) -> Response:
            client.get(sid)
            chemin = (web / fichier).resolve()
            if fichier and chemin.is_file() and chemin.is_relative_to(web.resolve()):
                return FileResponse(chemin)
            return FileResponse(web / "index.html")

        @app.get("/s/{sid}", include_in_schema=False)
        async def interface_racine(sid: str) -> Response:
            client.get(sid)
            return RedirectResponse(f"/s/{sid}/")

        # À la racine, l'interface montre l'écran « Serveurs ». Monté en dernier : les routes ci-dessus
        # gardent la priorité.
        app.mount("/", StaticFiles(directory=web, html=True), name="web")
    return app
