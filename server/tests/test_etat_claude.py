"""État de Claude Code sur une machine (installé, connecté) et actions lancées en local pour l'interface."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest

from claude_remote import etat_claude
from claude_remote.etat_claude import (
    MARQUE,
    AccesLocalError,
    Action,
    analyser,
    commande_locale,
    commande_ssh,
    etat_local,
    lancer_local,
    lire_connexion,
    methode,
)

CONNECTE = '{\n  "loggedIn": true,\n  "authMethod": "claude.ai",\n  "email": "x@exemple.org",\n  "orgId": "o"\n}'
DECONNECTE = '{\n  "loggedIn": false\n}'


def test_lire_connexion() -> None:
    assert lire_connexion(CONNECTE) == (True, "abonnement")
    assert lire_connexion(DECONNECTE) == (False, None)
    assert lire_connexion('{"loggedIn": true, "authMethod": "api_key"}') == (True, "clé d'API")
    assert lire_connexion("error: unknown command 'auth'") == (None, None)  # Claude Code trop ancien
    assert lire_connexion("") == (None, None)


def test_methode_ne_garde_que_du_texte_sur() -> None:
    assert methode("console") == "clé d'API"
    assert methode("oauth_token") == "abonnement"
    autre = methode("<b>étrange</b>\n" * 10)
    assert len(autre) <= 40 and "<" not in autre and "\n" not in autre


def test_analyser() -> None:
    r = analyser(f"claude-remote 0.1.0\n2.1.400 (Claude Code)\n{MARQUE}\n{CONNECTE}\n")
    assert r.ok and r.claude_remote == "claude-remote 0.1.0" and r.claude_code == "2.1.400 (Claude Code)"
    assert r.claude_connecte is True and r.claude_methode == "abonnement"
    assert "exemple.org" not in r.model_dump_json()  # l'adresse n'est jamais gardée
    r = analyser(f"absent\n2.1.400 (Claude Code)\n{MARQUE}\n{DECONNECTE}")
    assert r.claude_remote is None and r.claude_connecte is False
    r = analyser(f"absent\nabsent\n{MARQUE}\n")
    assert r.claude_code is None and r.claude_connecte is None
    r = analyser("claude-remote 0.1.0\n2.1.400 (Claude Code)\n")  # sans la marque : ancienne réponse
    assert r.claude_code == "2.1.400 (Claude Code)" and r.claude_connecte is None


def test_commandes() -> None:
    assert commande_ssh(Action.CONNEXION).endswith('exec "$c" auth login')
    assert "install.sh" in commande_ssh(Action.INSTALLER_CLAUDE)


def _faux_claude(tmp_path: Path, connecte: bool) -> str:
    """Un `claude` qui répond à --version, auth status et auth login."""
    f = tmp_path / "faux_claude.py"
    f.write_text(
        "import sys\n"
        "a = sys.argv[1:]\n"
        "if a == ['--version']: print('2.1.400 (Claude Code)')\n"
        "elif a == ['auth', 'status']:\n"
        f'    print(\'{{"loggedIn": {str(connecte).lower()}, "authMethod": "claude.ai"}}\')\n'
        "elif a == ['auth', 'login']:\n"
        "    print('Ouvre https://exemple.org/connexion', flush=True)\n"
        "    code = input('Colle le code : ')\n"
        "    print('connecté' if code == 'bon' else 'refusé'); sys.exit(0 if code == 'bon' else 1)\n"
    )
    if sys.platform == "win32":
        pytest.skip("faux claude en script Python : POSIX seulement")
    exe = tmp_path / "claude"
    exe.write_text(f'#!/bin/sh\nexec {sys.executable} {f} "$@"\n')
    exe.chmod(0o755)
    return str(exe)


async def test_etat_local(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(etat_claude, "claude_local", lambda: None)
    r = await etat_local("claude-remote 9")
    assert r.ok and r.claude_remote == "claude-remote 9" and r.claude_code is None and r.claude_connecte is None
    with pytest.raises(AccesLocalError, match="pas installé"):
        commande_locale(Action.CONNEXION)

    exe = _faux_claude(tmp_path, connecte=False)
    monkeypatch.setattr(etat_claude, "claude_local", lambda: exe)
    r = await etat_local("claude-remote 9")
    assert r.claude_code == "2.1.400 (Claude Code)" and r.claude_connecte is False


@pytest.mark.skipif(sys.platform == "win32", reason="pty : Linux et macOS")
async def test_connexion_locale_dans_un_terminal(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    exe = _faux_claude(tmp_path, connecte=False)
    monkeypatch.setattr(etat_claude, "claude_local", lambda: exe)
    async with lancer_local(commande_locale(Action.CONNEXION), (100, 30)) as canal:
        vu = ""
        while "Colle le code" not in vu:
            vu += await asyncio.wait_for(canal.lire(), 5)
        assert "https://exemple.org/connexion" in vu
        canal.ecrire("bon\r")  # Entrée, telle que xterm l'envoie
        while "connecté" not in vu:
            vu += await asyncio.wait_for(canal.lire(), 5)
        assert await asyncio.wait_for(canal.attendre(), 5) == 0


@pytest.mark.skipif(sys.platform == "win32", reason="pty : Linux et macOS")
async def test_noeud_de_contact_par_l_api(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Sur le nœud de contact : l'état se lit en local, et « Se connecter » lance `claude auth login` ici,
    jamais un shell libre."""
    import json

    import httpx
    from fond import Fond
    from websockets.asyncio.client import connect as ws_connect
    from websockets.exceptions import ConnectionClosed

    from claude_remote.app import create_app
    from claude_remote.manager import SessionManager
    from claude_remote.models import Machine, MachineRole
    from claude_remote.runner import FakeRunner
    from claude_remote.store import Store

    exe = _faux_claude(tmp_path, connecte=True)
    monkeypatch.setattr(etat_claude, "claude_local", lambda: exe)
    store = Store()
    store.add_machine(Machine(id="poste", name="poste", role=MachineRole.CONTACT))
    app = create_app(SessionManager(store, lambda _m: FakeRunner()), token="secret")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        r = await c.post("/api/machines/poste/test", headers={"Authorization": "Bearer secret"})
        assert r.status_code == 200 and r.json()["claude_connecte"] is True, r.text
    m = store.get_machine("poste")
    assert m is not None and m.claude_connecte is True and m.claude_code_version == "2.1.400 (Claude Code)"

    fond = Fond(app)
    base = fond.url.replace("http", "ws") + "/ws/terminal/poste?t=secret"
    try:
        async with ws_connect(f"{base}&action=connexion") as ws:
            vu = ""
            while "Colle le code" not in vu:
                vu += await asyncio.wait_for(ws.recv(), 5)
            await ws.send(json.dumps({"type": "input", "data": "bon\r"}))
            with pytest.raises(ConnectionClosed):
                while True:
                    await asyncio.wait_for(ws.recv(), 5)
        assert ws.close_code == 1000
        async with ws_connect(base) as ws:  # un shell libre sur le nœud de contact : non
            with pytest.raises(ConnectionClosed):
                await asyncio.wait_for(ws.recv(), 5)
        assert ws.close_code == 4409
    finally:
        fond.stop()


def test_etat_sur_une_machine_vierge(tmp_path: Path) -> None:
    """Ni claude-remote ni Claude Code : le script répond quand même (code 0), et la machine est joignable."""
    import subprocess

    from claude_remote.etat_claude import ETAT, analyser

    r = subprocess.run(
        ["sh", "-c", ETAT], env={"HOME": str(tmp_path), "PATH": "/usr/bin:/bin"}, capture_output=True, text=True
    )
    assert r.returncode == 0
    etat = analyser(r.stdout)
    assert etat.ok and etat.claude_remote is None and etat.claude_code is None
