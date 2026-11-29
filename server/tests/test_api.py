"""L'API HTTP, de bout en bout avec le faux Claude."""

from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from claude_remote.app import create_app
from claude_remote.manager import SessionManager


async def test_health(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/health")
    assert r.status_code == 200 and r.json()["status"] == "ok"


async def test_machines(client: httpx.AsyncClient) -> None:
    assert [m["id"] for m in (await client.get("/api/machines")).json()] == ["main", "worker-1"]
    r = await client.post("/api/machines", json={"id": "gpu-02", "name": "gpu-02", "ssh_target": "root@10.0.0.2"})
    assert r.status_code == 201 and r.json()["role"] == "relay"
    assert (await client.post("/api/machines", json={"id": "gpu-02", "name": "x"})).status_code == 409
    assert (await client.post("/api/machines", json={"id": "Pas Bon!", "name": "x"})).status_code == 422
    r = await client.post(
        "/api/machines",
        json={"id": "gpu-3", "name": "gpu-3", "ssh_target": "root@10.0.0.61", "ssh_via": "root@10.0.0.1"},
    )
    assert r.status_code == 201 and r.json()["ssh_via"] == "root@10.0.0.1"
    for bad in ({"ssh_target": "-oProxyCommand=x"}, {"ssh_target": "root@x", "ssh_via": "-J x"}):
        assert (await client.post("/api/machines", json={"id": "gpu-4", "name": "x", **bad})).status_code == 422


async def test_session_flow(client: httpx.AsyncClient, manager: SessionManager) -> None:
    r = await client.post("/api/sessions", json={"kind": "principal", "machine_id": "main", "prompt": "Bonjour"})
    assert r.status_code == 201
    sid = r.json()["id"]
    await manager.drain()

    events = (await client.get(f"/api/sessions/{sid}/events")).json()
    assert [e["payload"]["text"] for e in events] == ["Bonjour", "Reçu : Bonjour"]
    assert (await client.get(f"/api/sessions/{sid}/events", params={"after": 1})).json()[0]["seq"] == 2

    r = await client.post(f"/api/sessions/{sid}/messages", json={"text": "Encore"})
    assert r.status_code == 202
    await manager.drain()

    r = await client.post(f"/api/sessions/{sid}/fork", json={"prompt": "Autre piste"})
    assert r.status_code == 201
    fork_id = r.json()["id"]
    await manager.drain()

    tree = (await client.get("/api/sessions/tree")).json()
    assert tree[0]["id"] == sid and tree[0]["children"][0]["id"] == fork_id
    assert tree[0]["children"][0]["fork_point"] == 4

    r = await client.delete(f"/api/sessions/{sid}")
    assert r.status_code == 200 and sorted(r.json()["supprimees"]) == sorted([sid, fork_id])
    assert (await client.get("/api/sessions")).json() == []


async def test_errors_are_readable(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/sessions/inconnue")
    assert r.status_code == 404 and "inconnue" in r.json()["detail"]
    r = await client.post("/api/sessions", json={"kind": "sub", "machine_id": "main", "prompt": "x"})
    assert r.status_code == 400 and "parente" in r.json()["detail"]
    r = await client.post(
        "/api/sessions",
        json={"kind": "principal", "machine_id": "main", "prompt": "x", "permission_mode": "bypassPermissions"},
    )
    assert r.status_code == 422  # contourner les autorisations n'est jamais proposé


async def test_token_required_when_set(manager: SessionManager) -> None:
    app = create_app(manager, token="s3cret")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        assert (await c.get("/api/health")).status_code == 200
        assert (await c.get("/api/machines")).status_code == 401
        assert (await c.get("/api/machines", headers={"Authorization": "Bearer faux"})).status_code == 401
        assert (await c.get("/api/machines", headers={"Authorization": "Bearer s3cret"})).status_code == 200


def test_websocket_streams_live_updates(manager: SessionManager) -> None:
    app = create_app(manager, token="s3cret")
    with TestClient(app) as c:
        with pytest.raises(WebSocketDisconnect) as refused, c.websocket_connect("/ws?t=faux"):
            pass
        assert refused.value.code == 4401
        with c.websocket_connect("/ws?t=s3cret") as ws:
            r = c.post(
                "/api/sessions",
                json={"kind": "independent", "machine_id": "worker-1", "prompt": "Salut"},
                headers={"Authorization": "Bearer s3cret"},
            )
            assert r.status_code == 201
            got = [ws.receive_json() for _ in range(5)]
    kinds = [(m["type"], m.get("session", {}).get("status") or m["event"]["type"]) for m in got]
    assert kinds == [
        ("session", "waiting_input"),
        ("event", "user_message"),
        ("session", "running"),
        ("event", "assistant_message"),
        ("session", "waiting_input"),
    ]


async def test_health_says_if_password_needed(manager: SessionManager) -> None:
    for token, expected in ((None, False), ("secret", True)):
        app = create_app(manager, token=token)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
            assert (await c.get("/api/health")).json()["auth"] is expected


async def test_serves_built_interface(manager: SessionManager, tmp_path: Path) -> None:
    (tmp_path / "index.html").write_text("<!doctype html><title>claude-remote</title>")
    app = create_app(manager, web_dir=tmp_path)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        assert "claude-remote" in (await c.get("/")).text
        assert (await c.get("/api/health")).json()["status"] == "ok"  # l'API garde la priorité


async def test_mise_en_place_de_la_session_principale(client: httpx.AsyncClient, manager: SessionManager) -> None:
    r = await client.post("/api/principal", json={"reglages": {"model": "opus", "effort": "max"}})
    assert r.status_code == 201, r.text
    s = r.json()
    assert s["kind"] == "principal" and s["machine_id"] == "main" and s["reglages"]["effort"] == "max"
    await manager.drain()
    r = await client.post("/api/principal", json={})
    assert r.status_code == 200 and r.json()["id"] == s["id"]  # déjà ouverte : on la retrouve
    assert (await client.post("/api/principal", json={"reglages": {"effort": "turbo"}})).status_code == 422
    arbre = (await client.get("/api/sessions/tree")).json()
    assert arbre[0]["agents"] == [] and arbre[0]["outils"] == 0 and "en_attente" in arbre[0]


async def test_changer_le_modele_d_une_session(client: httpx.AsyncClient, manager: SessionManager) -> None:
    r = await client.post("/api/sessions", json={"kind": "independent", "machine_id": "main", "prompt": "x"})
    sid = r.json()["id"]
    r = await client.patch(f"/api/sessions/{sid}/reglages", json={"model": "claude-fable-5-2", "effort": "max"})
    assert r.status_code == 200, r.text
    assert r.json()["reglages"]["model"] == "claude-fable-5-2" and r.json()["reglages"]["effort"] == "max"
    assert (await client.patch(f"/api/sessions/{sid}/reglages", json={"effort": "turbo"})).status_code == 422
    assert (await client.patch(f"/api/sessions/{sid}/reglages", json={"model": "-rf /"})).status_code == 422
    assert (await client.patch("/api/sessions/inconnue/reglages", json={})).status_code == 404
    await manager.drain()
    events = (await client.get(f"/api/sessions/{sid}/events")).json()
    changes = [e["payload"] for e in events if e["type"] == "reglages"]
    assert changes == [{"model": "claude-fable-5-2", "effort": "max"}]
