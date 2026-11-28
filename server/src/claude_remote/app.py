"""API HTTP + WebSocket de claude-remote."""

from __future__ import annotations

import asyncio
import secrets
from pathlib import Path
from typing import Annotated, Any

from fastapi import Depends, FastAPI, Header, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.requests import Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from . import __version__
from .manager import SessionError, SessionManager
from .models import (
    Approval,
    ApprovalAnswer,
    Event,
    ForkCreate,
    Machine,
    MachineCreate,
    MessageCreate,
    Session,
    SessionCreate,
    SessionNode,
)


def create_app(manager: SessionManager, token: str | None = None, web_dir: str | Path | None = None) -> FastAPI:
    """`token` : mot de passe local de l'interface. Vide = pas d'authentification
    (uniquement pour le développement ; le service installé en définit toujours un).
    `web_dir` : l'interface construite (`web/dist`), servie à la racine si elle existe."""

    app = FastAPI(title="claude-remote", version=__version__)
    store = manager.store

    def check(given: str | None) -> bool:
        return token is None or (given is not None and secrets.compare_digest(given, token))

    async def auth(authorization: Annotated[str | None, Header()] = None) -> None:
        given = authorization.removeprefix("Bearer ").strip() if authorization else None
        if not check(given):
            raise HTTPException(401, "mot de passe manquant ou incorrect")

    @app.exception_handler(SessionError)
    async def session_error(_: Request, exc: SessionError) -> JSONResponse:
        return JSONResponse({"detail": exc.message}, status_code=exc.code)

    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        # `auth` dit à l'interface s'il faut demander le mot de passe ; il ne révèle rien d'autre.
        return {"status": "ok", "version": __version__, "auth": token is not None}

    api = [Depends(auth)]

    @app.get("/api/machines", dependencies=api)
    async def list_machines() -> list[Machine]:
        return store.list_machines()

    @app.post("/api/machines", status_code=201, dependencies=api)
    async def add_machine(data: MachineCreate) -> Machine:
        if store.get_machine(data.id):
            raise HTTPException(409, f"la machine {data.id} existe déjà")
        return store.add_machine(Machine(**data.model_dump()))

    @app.get("/api/sessions", dependencies=api)
    async def list_sessions() -> list[Session]:
        return store.list_sessions()

    @app.get("/api/sessions/tree", dependencies=api)
    async def session_tree() -> list[SessionNode]:
        return manager.tree()

    @app.post("/api/sessions", status_code=201, dependencies=api)
    async def create_session(data: SessionCreate) -> Session:
        return await manager.create(data)

    @app.get("/api/sessions/{session_id}", dependencies=api)
    async def get_session(session_id: str) -> Session:
        return manager.get(session_id)

    @app.get("/api/sessions/{session_id}/events", dependencies=api)
    async def list_events(session_id: str, after: Annotated[int, Query(ge=0)] = 0) -> list[Event]:
        manager.get(session_id)
        return store.list_events(session_id, after)

    @app.post("/api/sessions/{session_id}/messages", status_code=202, dependencies=api)
    async def send_message(session_id: str, data: MessageCreate) -> Session:
        return await manager.send(session_id, data.text)

    @app.post("/api/sessions/{session_id}/fork", status_code=201, dependencies=api)
    async def fork_session(session_id: str, data: ForkCreate) -> Session:
        return await manager.fork(session_id, data)

    @app.get("/api/approvals", dependencies=api)
    async def list_approvals(pending: bool = False) -> list[Approval]:
        return store.list_approvals(pending_only=pending)

    @app.post("/api/approvals/{approval_id}", dependencies=api)
    async def answer_approval(approval_id: int, data: ApprovalAnswer) -> Approval:
        return await manager.decide(approval_id, data.decision)

    @app.websocket("/ws")
    async def live(ws: WebSocket, t: Annotated[str | None, Query()] = None) -> None:
        # Un navigateur ne peut pas poser d'en-tête sur un WebSocket : le mot de passe passe en paramètre.
        if not check(t):
            await ws.close(code=4401)
            return
        await ws.accept()
        queue = manager.bus.subscribe()
        try:
            while True:
                getter = asyncio.create_task(queue.get())
                closer = asyncio.create_task(ws.receive_text())
                done, pending = await asyncio.wait({getter, closer}, return_when=asyncio.FIRST_COMPLETED)
                for p in pending:
                    p.cancel()
                if closer in done:
                    closer.result()  # lève WebSocketDisconnect si le client est parti
                    continue
                await ws.send_json(getter.result())
        except WebSocketDisconnect:
            pass
        finally:
            manager.bus.unsubscribe(queue)

    if web_dir is not None and Path(web_dir, "index.html").is_file():
        # Monté en dernier : les routes /api et /ws gardent la priorité.
        app.mount("/", StaticFiles(directory=web_dir, html=True), name="web")
    return app
