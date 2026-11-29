"""Ferme l'interface aux autres sites ouverts dans le même navigateur.

Un navigateur laisse n'importe quelle page ouvrir un WebSocket vers `127.0.0.1`, et un nom de domaine qui
pointe soudain vers `127.0.0.1` (« DNS rebinding ») donne à cette page l'API entière. Sans mot de passe
(écoute sur la machine seule), elle aurait alors un terminal sur les machines du cluster. D'où deux règles :

- un WebSocket ouvert depuis une page n'est accepté que si cette page vient de l'interface elle-même
  (en-tête `Origin` égal à `Host`) ; un programme qui n'envoie pas d'`Origin` (le mode client) passe ;
- sans mot de passe, seules les adresses de la boucle locale sont acceptées dans `Host`.
"""

from __future__ import annotations

from urllib.parse import urlsplit

from starlette.responses import PlainTextResponse
from starlette.types import ASGIApp, Receive, Scope, Send

LOCAUX = frozenset({"127.0.0.1", "localhost", "::1"})


def refuse(genre: str, hote: str, origine: str | None, local_seulement: bool) -> bool:
    if local_seulement and urlsplit(f"//{hote}").hostname not in LOCAUX:
        return True
    return genre == "websocket" and origine is not None and urlsplit(origine).netloc != hote


def proteger(app: ASGIApp, local_seulement: bool) -> ASGIApp:
    async def gardien(scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] in ("http", "websocket"):
            entetes = {k.decode("latin-1"): v.decode("latin-1") for k, v in scope["headers"]}
            if refuse(scope["type"], entetes.get("host", ""), entetes.get("origin"), local_seulement):
                if scope["type"] == "websocket":
                    await send({"type": "websocket.close", "code": 1008})
                else:
                    await PlainTextResponse("origine refusée", status_code=403)(scope, receive, send)
                return
        await app(scope, receive, send)

    return gardien
