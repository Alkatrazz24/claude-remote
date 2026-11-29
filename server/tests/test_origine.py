"""Les autres sites ouverts dans le navigateur n'atteignent ni l'API ni les WebSockets de l'interface locale."""

from __future__ import annotations

import pytest
from fastapi import FastAPI, WebSocket
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from claude_remote.origine import proteger, refuse


def test_websocket_depuis_un_autre_site_refuse() -> None:
    assert refuse("websocket", "127.0.0.1:8790", "https://site-malveillant.example", local_seulement=False)
    assert refuse("websocket", "127.0.0.1:8790", "null", local_seulement=False)
    # l'interface elle-même, le serveur de Vite en développement, et un programme sans Origin (le mode client)
    assert not refuse("websocket", "127.0.0.1:8790", "http://127.0.0.1:8790", local_seulement=True)
    assert not refuse("websocket", "localhost:5173", "http://localhost:5173", local_seulement=True)
    assert not refuse("websocket", "127.0.0.1:8790", None, local_seulement=True)


def test_sans_mot_de_passe_seule_la_boucle_locale() -> None:
    """Un nom de domaine qui pointe vers 127.0.0.1 (DNS rebinding) n'a pas l'API."""
    assert refuse("http", "piege.example:8790", None, local_seulement=True)
    for hote in ("127.0.0.1:8790", "localhost:8790", "[::1]:8790", "localhost"):
        assert not refuse("http", hote, None, local_seulement=True), hote
    # avec un mot de passe, l'interface s'ouvre aussi par le nom ou l'adresse de la machine
    assert not refuse("http", "serveur-a:8790", None, local_seulement=False)


def test_gardien_devant_l_app() -> None:
    app = FastAPI()

    @app.get("/api/x")
    async def x() -> dict[str, bool]:
        return {"ok": True}

    @app.websocket("/ws")
    async def ws(w: WebSocket) -> None:
        await w.accept()
        await w.send_text("bonjour")

    c = TestClient(proteger(app, local_seulement=True), base_url="http://127.0.0.1:8790")
    assert c.get("/api/x").status_code == 200
    assert c.get("/api/x", headers={"host": "piege.example"}).status_code == 403
    local = {"host": "127.0.0.1:8790"}  # le client de test met « testserver » dans Host d'un WebSocket
    with c.websocket_connect("/ws", headers=local | {"origin": "http://127.0.0.1:8790"}) as w:
        assert w.receive_text() == "bonjour"
    with (
        pytest.raises(WebSocketDisconnect),
        c.websocket_connect("/ws", headers=local | {"origin": "https://autre.example"}),
    ):
        pass
