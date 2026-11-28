from __future__ import annotations

from collections.abc import AsyncIterator

import httpx
import pytest

from claude_remote.app import create_app
from claude_remote.manager import SessionManager
from claude_remote.models import Machine, MachineRole
from claude_remote.runner import FakeRunner
from claude_remote.store import Store


@pytest.fixture
def store() -> Store:
    s = Store()
    s.add_machine(Machine(id="main", name="main", role=MachineRole.CONTACT))
    s.add_machine(Machine(id="worker-1", name="worker-1", role=MachineRole.RELAY, ssh_target="root@10.0.0.2"))
    return s


@pytest.fixture
def runner() -> FakeRunner:
    return FakeRunner()


@pytest.fixture
def manager(store: Store, runner: FakeRunner) -> SessionManager:
    return SessionManager(store, lambda _m: runner)


@pytest.fixture
async def client(manager: SessionManager) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(manager)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        yield c
