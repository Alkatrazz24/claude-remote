"""Accès SSH : clé de l'app, pose de la clé avec le mot de passe, test de connexion, rebond par le serveur.

La pose de clé tourne contre un vrai serveur SSH (asyncssh) sur la boucle locale, qui exécute la commande
reçue dans un `sh` dont le dossier personnel est temporaire.
"""

from __future__ import annotations

import asyncio
import json
import sys
from collections.abc import AsyncIterator
from pathlib import Path

import asyncssh
import httpx
import pytest
from fond import Fond
from websockets.asyncio.client import connect as ws_connect
from websockets.exceptions import ConnectionClosed

from claude_remote.acces import (
    Acces,
    AccesError,
    ajouter_cle,
    analyser_services,
    chemin_atelier,
    cle_app,
    cle_publique,
    consigne_atelier,
    decouper,
    empreinte,
    lire_cles,
    poser_cle,
    poser_cle_par_rebond,
    rebond,
    retirer_cle,
    ssh_app,
    terminal,
    verifier,
)
from claude_remote.app import create_app
from claude_remote.manager import SessionManager
from claude_remote.models import Machine, MachineKind, MachineRole
from claude_remote.runner import FakeRunner
from claude_remote.store import Store

MOT_DE_PASSE = "bon-mot-de-passe"

# Faux `ssh` pour le test de connexion : répond comme une machine où tout est installé, sauf si la
# cible contient « refus ».
FAUX_SSH = r"""
import sys
cible = sys.argv[sys.argv.index("--") + 1]
if "refus" in cible:
    print(f"{cible}: Permission denied (publickey).", file=sys.stderr)
    sys.exit(255)
if "nu" in cible:
    print("absent"); print("absent")
elif "claude-seul" in cible:
    print("absent"); print("2.1.400 (Claude Code)")
elif "deconnecte" in cible:
    print("claude-remote 0.1.0"); print("2.1.400 (Claude Code)"); print("@@claude-auth@@"); print('{"loggedIn": false}')
else:
    print("claude-remote 0.1.0"); print("2.1.400 (Claude Code)"); print("@@claude-auth@@")
    print('{"loggedIn": true, "authMethod": "claude.ai", "email": "x@exemple.org"}')
"""


class _Serveur(asyncssh.SSHServer):
    """Accepte le mot de passe, et les clés listées dans le `authorized_keys` de la maison temporaire."""

    def __init__(self, maison: Path) -> None:
        self.maison = maison

    def begin_auth(self, username: str) -> bool:
        return True

    def password_auth_supported(self) -> bool:
        return True

    def validate_password(self, username: str, password: str) -> bool:
        return password == MOT_DE_PASSE

    def public_key_auth_supported(self) -> bool:
        return True

    def validate_public_key(self, username: str, key: asyncssh.SSHKey) -> bool:
        autorisees = self.maison / ".ssh" / "authorized_keys"
        if not autorisees.is_file():
            return False
        pub = key.export_public_key("openssh").decode().split()[1]
        return any(pub in ligne for ligne in autorisees.read_text().splitlines())


def _executer(maison: Path):  # type: ignore[no-untyped-def]
    async def processus(p: asyncssh.SSHServerProcess) -> None:  # type: ignore[type-arg]
        if p.command is None:  # un shell interactif : le terminal de secours
            cols, rows, *_ = p.get_terminal_size()
            p.stdout.write(f"bienvenue {p.get_terminal_type()} {cols}x{rows}\r\n")
            while True:
                try:
                    ligne = (await p.stdin.readline()).strip()
                except asyncssh.TerminalSizeChanged:
                    continue  # la nouvelle taille se lit avec get_terminal_size
                if ligne in ("", "exit"):
                    break
                cols, rows, *_ = p.get_terminal_size()
                p.stdout.write(f"recu {ligne} {cols}x{rows}\r\n")
            p.exit(0)
            return
        env = {"HOME": str(maison), "PATH": f"{maison}/bin:/usr/bin:/bin"}
        if p.get_terminal_type():  # une commande dans un terminal (connexion de Claude Code) : sortie au fil de l'eau
            proc = await asyncio.create_subprocess_exec(
                "sh", "-c", p.command, env=env, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE
            )
            assert proc.stdout is not None
            while ligne := await proc.stdout.readline():
                p.stdout.write(ligne.decode().replace("\n", "\r\n"))
            p.exit(await proc.wait())
            return
        entree = await p.stdin.read()
        proc = await asyncio.create_subprocess_exec(
            "sh",
            "-c",
            p.command or "",
            env=env,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        out, err = await proc.communicate(entree.encode())
        p.stdout.write(out.decode())
        p.stderr.write(err.decode())
        p.exit(proc.returncode or 0)

    return processus


@pytest.fixture
async def sshd(tmp_path: Path) -> AsyncIterator[tuple[int, Path]]:
    maison = tmp_path / "maison"
    maison.mkdir()
    cle_hote = asyncssh.generate_private_key("ssh-ed25519")
    serveur = await asyncssh.listen(
        "127.0.0.1",
        0,
        server_factory=lambda: _Serveur(maison),
        server_host_keys=[cle_hote],
        process_factory=_executer(maison),
        sftp_factory=lambda chan: asyncssh.SFTPServer(chan, chroot=str(maison).encode()),
        line_editor=False,
    )
    port = serveur.sockets[0].getsockname()[1]
    yield port, maison
    serveur.close()
    await serveur.wait_closed()


def test_cle_app(tmp_path: Path) -> None:
    cle = cle_app(tmp_path / "donnees")
    pub = cle_publique(cle)
    assert pub.startswith("ssh-ed25519 ") and pub.endswith("claude-remote")
    assert cle_app(tmp_path / "donnees") == cle and cle_publique(cle) == pub  # gardée d'un lancement à l'autre
    assert ssh_app(["ssh"], cle)[:3] == ["ssh", "-i", str(cle)]
    assert "StrictHostKeyChecking=accept-new" in ssh_app(["ssh"], cle)


def test_decouper() -> None:
    assert decouper("root@10.0.0.1") == ("root", "10.0.0.1", 22)
    assert decouper("admin@hote:2222") == ("admin", "hote", 2222)
    assert decouper("hote") == (None, "hote", 22)
    assert decouper("root@[fd00::1]:2200") == ("root", "fd00::1", 2200)


def test_rebond_par_le_serveur() -> None:
    serveur = Machine(id="s", name="s", role=MachineRole.RELAY, kind=MachineKind.SERVEUR, ssh_target="root@10.0.0.1")
    noeud = Machine(id="n", name="n", role=MachineRole.RELAY, kind=MachineKind.NOEUD, ssh_target="root@10.0.0.61")
    lookup = {"s": serveur}.get
    assert rebond(noeud.model_copy(update={"parent_id": "s"}), lookup) == "root@10.0.0.1"
    assert rebond(noeud.model_copy(update={"parent_id": "s", "ssh_via": "root@j"}), lookup) == "root@j"
    assert rebond(noeud, lookup) is None


async def test_poser_la_cle(sshd: tuple[int, Path], tmp_path: Path) -> None:
    port, maison = sshd
    cle = cle_app(tmp_path / "app")
    known = tmp_path / "known_hosts"
    m = Machine(id="s", name="s", role=MachineRole.RELAY, ssh_target=f"root@127.0.0.1:{port}")

    with pytest.raises(AccesError, match=r"127\.0\.0\.1 refuse le mot de passe"):
        await poser_cle(m, None, "mauvais", cle, known)
    assert not (maison / ".ssh" / "authorized_keys").exists()

    # Par un rebond qui n'a pas encore la clé de l'app : c'est le rebond qui est nommé, pas le mot de passe.
    with pytest.raises(AccesError, match=r"le serveur 127\.0\.0\.1 refuse la clé de l.app"):
        await poser_cle(m, f"root@127.0.0.1:{port}", MOT_DE_PASSE, cle, known)

    await poser_cle(m, None, MOT_DE_PASSE, cle, known)
    await poser_cle(m, None, MOT_DE_PASSE, cle, known)  # relancée : pas de doublon
    lignes = (maison / ".ssh" / "authorized_keys").read_text().splitlines()
    assert lignes == [cle_publique(cle)]
    assert known.read_text().startswith(f"[127.0.0.1]:{port} ssh-ed25519 ")  # clé d'hôte retenue

    # La machine présente une autre clé d'hôte que celle retenue : rien n'est envoyé.
    autre = asyncssh.generate_private_key("ssh-ed25519").export_public_key("openssh").decode()
    known.write_text(f"[127.0.0.1]:{port} {autre}")
    with pytest.raises(AccesError, match="a changé"):
        await poser_cle(m, None, MOT_DE_PASSE, cle, known)


async def test_poser_la_cle_par_le_serveur(sshd: tuple[int, Path], tmp_path: Path) -> None:
    """Sans mot de passe : le serveur joint le nœud avec ses propres clés et y ajoute la clé de l'app."""
    port, maison = sshd
    cle = cle_app(tmp_path / "app")
    known = tmp_path / "known_hosts"
    serveur = f"root@127.0.0.1:{port}"
    noeud = Machine(id="n", name="n", role=MachineRole.RELAY, ssh_target="root@10.0.0.61")

    # Le serveur n'a pas encore la clé de l'app.
    with pytest.raises(AccesError, match="refuse la clé de l'app"):
        await poser_cle_par_rebond(noeud, serveur, cle, known)
    await poser_cle(
        Machine(id="s", name="s", role=MachineRole.RELAY, ssh_target=serveur), None, MOT_DE_PASSE, cle, known
    )

    # Le `ssh` du serveur : exécute la commande dans la maison du nœud, et note sa cible.
    (maison / "bin").mkdir(exist_ok=True)
    faux = maison / "bin" / "ssh"
    faux.write_text(
        '#!/bin/sh\nfor a; do derniere="$a"; done\necho "$@" > "$HOME/appel"\n'
        'case "$*" in *10.0.0.99*) echo "Permission denied (publickey)." >&2; exit 255;; esac\n'
        'mkdir -p "$HOME/noeud" && HOME="$HOME/noeud" sh -c "$derniere"\n'
    )
    faux.chmod(0o755)
    await poser_cle_par_rebond(noeud, serveur, cle, known)
    await poser_cle_par_rebond(noeud, serveur, cle, known)  # relancée : pas de doublon
    assert (maison / "noeud" / ".ssh" / "authorized_keys").read_text().splitlines() == [cle_publique(cle)]
    assert "BatchMode=yes" in (maison / "appel").read_text() and "root@10.0.0.61" in (maison / "appel").read_text()

    # Le serveur ne joint pas le nœud avec ses clés : on demande le mot de passe.
    with pytest.raises(AccesError, match="donne le mot de passe du nœud"):
        await poser_cle_par_rebond(noeud.model_copy(update={"ssh_target": "root@10.0.0.99"}), serveur, cle, known)


async def test_cles_d_une_machine(sshd: tuple[int, Path], tmp_path: Path) -> None:
    """Lire, ajouter et retirer des clés de authorized_keys ; la clé de l'app ne se retire pas."""
    port, maison = sshd
    cle = cle_app(tmp_path / "app")
    known = tmp_path / "known_hosts"
    m = Machine(id="s", name="s", role=MachineRole.RELAY, ssh_target=f"root@127.0.0.1:{port}")
    await poser_cle(m, None, MOT_DE_PASSE, cle, known)
    autre = (
        asyncssh.generate_private_key("ssh-ed25519", comment="moi@poste").export_public_key("openssh").decode().strip()
    )

    await ajouter_cle(m, None, cle, autre, known)
    await ajouter_cle(m, None, cle, autre, known)  # relancée : pas de doublon
    assert await lire_cles(m, None, cle, known) == [cle_publique(cle), autre]
    assert empreinte(autre).startswith("SHA256:")

    # Ajoutée à la main avec des options : retirée quand même (le corps de la clé suffit).
    autorisees = maison / ".ssh" / "authorized_keys"
    autorisees.write_text(autorisees.read_text() + f'# un commentaire\nfrom="10.0.0.1" {autre}\n')
    await retirer_cle(m, None, cle, autre, known)
    assert await lire_cles(m, None, cle, known) == [cle_publique(cle)]

    with pytest.raises(AccesError, match="perdrait l'accès"):
        await retirer_cle(m, None, cle, cle_publique(cle), known)


async def test_poser_la_cle_machine_injoignable(tmp_path: Path) -> None:
    m = Machine(id="s", name="s", role=MachineRole.RELAY, ssh_target="root@127.0.0.1:1")
    with pytest.raises(AccesError, match=r"connexion impossible|pas de réponse"):
        await poser_cle(m, None, MOT_DE_PASSE, cle_app(tmp_path), tmp_path / "kh", secondes=5)


async def test_tester(tmp_path: Path) -> None:
    faux = tmp_path / "faux_ssh.py"
    faux.write_text(FAUX_SSH)
    ssh = [sys.executable, str(faux)]
    m = Machine(id="s", name="s", role=MachineRole.RELAY, ssh_target="root@serveur-a")
    r = await verifier(ssh, m, None)
    assert r.ok and r.claude_remote == "claude-remote 0.1.0" and r.claude_code == "2.1.400 (Claude Code)"
    assert r.claude_connecte is True and r.claude_methode == "abonnement"
    r = await verifier(ssh, m.model_copy(update={"ssh_target": "root@deconnecte"}), None)
    assert r.ok and r.claude_connecte is False
    r = await verifier(ssh, m.model_copy(update={"ssh_target": "root@nu"}), None)
    assert r.ok and r.claude_remote is None and r.claude_code is None
    r = await verifier(ssh, m.model_copy(update={"ssh_target": "refus@x"}), None)
    assert not r.ok and "Permission denied" in (r.erreur or "")
    r = await verifier(["/nulle/part/ssh"], m, None)
    assert not r.ok and "impossible de lancer" in (r.erreur or "")


@pytest.fixture
async def api(tmp_path: Path) -> AsyncIterator[tuple[httpx.AsyncClient, Store]]:
    faux = tmp_path / "faux_ssh.py"
    faux.write_text(FAUX_SSH)
    store = Store()
    store.add_machine(Machine(id="poste", name="poste", role=MachineRole.CONTACT))
    acces = Acces(ssh=[sys.executable, str(faux)], cle=cle_app(tmp_path), known_hosts=tmp_path / "kh")
    app = create_app(SessionManager(store, lambda _m: FakeRunner()), acces=acces)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        yield c, store


async def test_api_serveurs_et_noeuds(api: tuple[httpx.AsyncClient, Store]) -> None:
    c, store = api
    serveur = {"id": "serveur-a", "name": "serveur-a", "kind": "serveur", "ssh_target": "root@10.0.0.1"}
    assert (await c.post("/api/machines", json=serveur)).status_code == 201
    noeud = {"id": "gpu-1", "name": "gpu-1", "kind": "noeud", "ssh_target": "root@10.0.0.61", "parent_id": "serveur-a"}
    r = await c.post("/api/machines", json=noeud)
    assert r.status_code == 201 and r.json()["parent_id"] == "serveur-a"

    for mauvais in (
        {**noeud, "id": "n2", "parent_id": "gpu-1"},  # un nœud n'est pas un serveur
        {**noeud, "id": "n3", "parent_id": None},  # un nœud a toujours un serveur
        {**serveur, "id": "serveur-b", "parent_id": "serveur-a"},  # un serveur ne se rattache à rien
        {**serveur, "id": "serveur-c", "ssh_target": None},  # sans cible SSH
        {**serveur, "id": "serveur-d", "ssh_target": "-oProxyCommand=x"},  # se ferait passer pour une option de ssh
    ):
        assert (await c.post("/api/machines", json=mauvais)).status_code == 422, mauvais

    r = await c.post("/api/machines/gpu-1/test")
    assert r.json()["ok"] and r.json()["claude_code"] == "2.1.400 (Claude Code)"
    m = store.get_machine("gpu-1")
    assert m is not None and m.claude_code_version == "2.1.400 (Claude Code)" and m.last_seen
    assert m.claude_connecte is True
    assert "exemple.org" not in r.text  # de `claude auth status`, l'adresse ne sort pas

    # Claude Code déjà là, mais pas claude-remote : la machine n'est pas prête, le bouton Installer reste.
    # (Et un nom d'hôte avec un tiret, comme noeud-a1, est accepté.)
    seul = {**serveur, "id": "serveur-b", "name": "serveur-b", "ssh_target": "root@claude-seul"}
    r = await c.post("/api/machines", json=seul)
    assert r.status_code == 201, r.text
    r = await c.post("/api/machines/serveur-b/test")
    assert r.json()["ok"] and r.json()["claude_code"] == "2.1.400 (Claude Code)" and r.json()["claude_remote"] is None
    m = store.get_machine("serveur-b")
    assert m is not None and m.claude_code_version is None and m.last_seen
    assert (await c.delete("/api/machines/serveur-b")).status_code == 204

    assert (await c.delete("/api/machines/serveur-a")).status_code == 409  # gpu-1 y est rattaché
    assert (await c.delete("/api/machines/poste")).status_code == 409
    assert (await c.delete("/api/machines/gpu-1")).status_code == 204
    assert (await c.delete("/api/machines/serveur-a")).status_code == 204
    assert (await c.delete("/api/machines/serveur-a")).status_code == 404
    assert (await c.post("/api/machines/poste/cle", json={"password": "x"})).status_code == 409
    assert (await c.get("/api/cle")).json()["publique"].startswith("ssh-ed25519 ")


async def test_api_cle_machine_injoignable(api: tuple[httpx.AsyncClient, Store]) -> None:
    c, _ = api
    await c.post(
        "/api/machines",
        json={"id": "serveur-a", "name": "serveur-a", "kind": "serveur", "ssh_target": "root@127.0.0.1:1"},
    )
    r = await c.post("/api/machines/serveur-a/cle", json={"password": "x"})
    assert r.status_code == 502 and "connexion impossible" in r.json()["detail"]
    # Sans mot de passe, il faut un serveur par où passer.
    assert (await c.post("/api/machines/serveur-a/cle", json={})).status_code == 422
    noeud = {"id": "n1", "name": "n1", "kind": "noeud", "ssh_target": "root@10.0.0.61", "parent_id": "serveur-a"}
    await c.post("/api/machines", json=noeud)
    r = await c.post("/api/machines/n1/cle", json={})
    assert r.status_code == 502 and "connexion impossible" in r.json()["detail"]  # le serveur, injoignable ici


async def _lire_jusqu_a(ws, attendu: str) -> str:  # type: ignore[no-untyped-def]
    vu = ""
    while attendu not in vu:
        vu += await asyncio.wait_for(ws.recv(), 5)
    return vu


async def test_terminal(sshd: tuple[int, Path], tmp_path: Path) -> None:
    port, _ = sshd
    cle, known = cle_app(tmp_path / "app"), tmp_path / "known_hosts"
    m = Machine(id="s", name="s", role=MachineRole.RELAY, ssh_target=f"root@127.0.0.1:{port}")

    with pytest.raises(AccesError, match="pose d'abord la clé"):
        async with terminal(m, None, cle, known):
            pass

    await poser_cle(m, None, MOT_DE_PASSE, cle, known)
    async with terminal(m, None, cle, known, (100, 30)) as proc:
        assert "bienvenue xterm-256color 100x30" in await proc.stdout.readline()
        proc.change_terminal_size(120, 40)
        proc.stdin.write("ls\n")
        assert "recu ls 120x40" in await proc.stdout.readline()


async def test_terminal_par_le_navigateur(sshd: tuple[int, Path], tmp_path: Path) -> None:
    port, maison = sshd
    cle, known = cle_app(tmp_path / "app"), tmp_path / "known_hosts"
    store = Store()
    store.add_machine(Machine(id="poste", name="poste", role=MachineRole.CONTACT))
    serveur_a = Machine(id="serveur-a", name="serveur-a", role=MachineRole.RELAY, ssh_target=f"root@127.0.0.1:{port}")
    store.add_machine(serveur_a)
    await poser_cle(serveur_a, None, MOT_DE_PASSE, cle, known)
    acces = Acces(ssh=["ssh"], cle=cle, known_hosts=known)
    fond = Fond(create_app(SessionManager(store, lambda _m: FakeRunner()), token="secret", acces=acces))
    base = fond.url.replace("http", "ws") + "/ws/terminal"
    try:
        async with ws_connect(f"{base}/serveur-a?t=secret&cols=90&rows=20") as ws:
            assert "90x20" in await _lire_jusqu_a(ws, "bienvenue")
            await ws.send(json.dumps({"type": "resize", "cols": 132, "rows": 43}))
            await ws.send(json.dumps({"type": "input", "data": "uptime\n"}))
            assert "recu uptime 132x43" in await _lire_jusqu_a(ws, "132x43")
            await ws.send(json.dumps({"type": "input", "data": "exit\n"}))
            with pytest.raises(ConnectionClosed):
                while True:
                    await asyncio.wait_for(ws.recv(), 5)
        assert ws.close_code == 1000

        # Se connecter à Claude Code : `claude auth login` dans le terminal, et le canal dit s'il a abouti.
        (maison / "bin").mkdir()
        faux = maison / "bin" / "claude"
        faux.write_text(
            '#!/bin/sh\necho "auth $1 $2 : ouvre https://exemple.org"\n[ -e "$HOME/refus" ] && exit 3\nexit 0\n'
        )
        faux.chmod(0o755)
        async with ws_connect(f"{base}/serveur-a?t=secret&action=connexion") as ws:
            assert "auth auth login : ouvre" in await _lire_jusqu_a(ws, "ouvre")
            with pytest.raises(ConnectionClosed):
                while True:
                    await asyncio.wait_for(ws.recv(), 5)
        assert ws.close_code == 1000
        (maison / "refus").touch()
        async with ws_connect(f"{base}/serveur-a?t=secret&action=connexion") as ws:
            with pytest.raises(ConnectionClosed):
                while True:
                    await asyncio.wait_for(ws.recv(), 5)
        assert ws.close_code == 4500 and "code 3" in (ws.close_reason or "")

        for chemin, code in (("serveur-a?t=faux", 4401), ("zz?t=secret", 4404), ("poste?t=secret", 4409)):
            async with ws_connect(f"{base}/{chemin}") as ws:
                with pytest.raises(ConnectionClosed):
                    await asyncio.wait_for(ws.recv(), 5)
            assert ws.close_code == code, chemin
    finally:
        fond.stop()


def test_commande_installation() -> None:
    from claude_remote.acces import commande_installation

    c = commande_installation()
    assert c.endswith("| $s bash -s -- --relais") and 's="sudo -n"' in c
    assert commande_installation(dossier="/srv/claude remote".replace(" ", "-")).endswith(
        "--relais --dossier /srv/claude-remote"
    )
    assert commande_installation(conteneur=True, dossier="/srv/x").endswith("--relais --conteneur")
    for mauvais in ("relatif", "/a/../etc", "/a;rm -rf /", "/a b", "/$(id)"):
        with pytest.raises(AccesError, match="dossier"):
            commande_installation(dossier=mauvais)


async def test_installation_par_le_navigateur(
    sshd: tuple[int, Path], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import claude_remote.app as app_module

    port, maison = sshd
    cle, known = cle_app(tmp_path / "app"), tmp_path / "known_hosts"
    store = Store()
    store.add_machine(Machine(id="poste", name="poste", role=MachineRole.CONTACT))
    serveur_a = Machine(id="serveur-a", name="serveur-a", role=MachineRole.RELAY, ssh_target=f"root@127.0.0.1:{port}")
    store.add_machine(serveur_a)
    await poser_cle(serveur_a, None, MOT_DE_PASSE, cle, known)
    vues: list[tuple[bool, str | None]] = []

    def fausse(conteneur: bool = False, dossier: str | None = None) -> str:
        vues.append((conteneur, dossier))
        if dossier == "/lent":
            return "sleep 5"
        return 'echo installation dans $HOME; echo erreur >&2; test -z "$ECHEC"' if dossier != "/echec" else "exit 3"

    monkeypatch.setattr(app_module, "commande_installation", fausse)
    acces = Acces(ssh=["ssh"], cle=cle, known_hosts=known)
    fond = Fond(create_app(SessionManager(store, lambda _m: FakeRunner()), acces=acces))
    base = fond.url.replace("http", "ws") + "/ws/installer"
    try:
        async with ws_connect(f"{base}/serveur-a?dossier=/srv/cr") as ws:
            vu = await _lire_jusqu_a(ws, "erreur")
            with pytest.raises(ConnectionClosed):
                while True:
                    await asyncio.wait_for(ws.recv(), 5)
        assert f"installation dans {maison}" in vu and ws.close_code == 1000
        async with ws_connect(f"{base}/serveur-a?dossier=/echec") as ws:
            with pytest.raises(ConnectionClosed):
                while True:
                    await asyncio.wait_for(ws.recv(), 5)
        assert ws.close_code == 4500 and ws.close_reason == "l'installation a échoué (code 3)"
        # Une installation bloquée est arrêtée au bout du délai, et dite en échec.
        monkeypatch.setattr(app_module, "DUREE_INSTALLATION", 0.5)
        async with ws_connect(f"{base}/serveur-a?dossier=/lent") as ws:
            with pytest.raises(ConnectionClosed):
                while True:
                    await asyncio.wait_for(ws.recv(), 5)
        assert ws.close_code == 4500 and "trop longue" in (ws.close_reason or "")
        assert vues == [(False, "/srv/cr"), (False, "/echec"), (False, "/lent")]
        async with ws_connect(f"{base}/poste") as ws:
            with pytest.raises(ConnectionClosed):
                await asyncio.wait_for(ws.recv(), 5)
        assert ws.close_code == 4409
    finally:
        fond.stop()


async def test_atelier_par_sftp(sshd: tuple[int, Path], tmp_path: Path) -> None:
    """Agents, skills et documentation d'un serveur : lus, écrits et retirés par l'API, via SFTP ; les
    identifiants Claude, à côté, ne sont jamais lus."""
    port, maison = sshd
    cle = cle_app(tmp_path / "app")
    (maison / ".ssh").mkdir()
    (maison / ".ssh" / "authorized_keys").write_text(cle_publique(cle) + "\n")
    (maison / ".claude" / "agents").mkdir(parents=True)
    (maison / ".claude" / "agents" / "reseau.md").write_text("---\nname: reseau\n---\nLe réseau.\n")
    (maison / ".claude" / "agents" / "notes.txt").write_text("pas un agent")
    (maison / ".claude" / ".credentials.json").write_text('{"secret": "x"}')
    store = Store()
    store.add_machine(Machine(id="poste", name="poste", role=MachineRole.CONTACT))
    store.add_machine(
        Machine(id="serveur-a", name="serveur-a", role=MachineRole.RELAY, ssh_target=f"root@127.0.0.1:{port}")
    )
    acces = Acces(ssh=["ssh"], cle=cle, known_hosts=tmp_path / "kh")
    app = create_app(SessionManager(store, lambda _m: FakeRunner()), acces=acces)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        r = await c.get("/api/machines/serveur-a/atelier")
        assert r.status_code == 200, r.text
        assert r.json() == {
            "agents": [{"nom": "reseau", "contenu": "---\nname: reseau\n---\nLe réseau.\n"}],
            "skills": [],
            "documentation": "",
        }
        assert "secret" not in r.text

        assert (
            await c.put("/api/machines/serveur-a/atelier/agents/stockage", json={"contenu": "Stockage"})
        ).status_code == 204
        r = await c.put(
            "/api/machines/serveur-a/atelier/skills/sauvegarde", json={"contenu": "---\nname: sauvegarde\n---\n"}
        )
        assert r.status_code == 204
        r = await c.put("/api/machines/serveur-a/atelier/documentation", json={"contenu": "# serveur-a\n"})
        assert r.status_code == 204
        assert (maison / ".claude" / "agents" / "stockage.md").read_text() == "Stockage"
        assert (maison / ".claude" / "skills" / "sauvegarde" / "SKILL.md").is_file()
        assert (maison / ".claude" / "CLAUDE.md").read_text() == "# serveur-a\n"
        a = (await c.get("/api/machines/serveur-a/atelier")).json()
        assert [x["nom"] for x in a["agents"]] == ["reseau", "stockage"]
        assert [x["nom"] for x in a["skills"]] == ["sauvegarde"]

        (maison / ".claude" / "skills" / "sauvegarde" / "script.sh").write_text("echo")
        assert (await c.delete("/api/machines/serveur-a/atelier/skills/sauvegarde")).status_code == 204
        assert not (maison / ".claude" / "skills" / "sauvegarde").exists()
        assert (await c.delete("/api/machines/serveur-a/atelier/agents/stockage")).status_code == 204
        assert (await c.delete("/api/machines/serveur-a/atelier/agents/stockage")).status_code == 502  # déjà parti

        # Noms qui sortiraient du dossier, genre inconnu, nœud de contact : refusés.
        assert (await c.put("/api/machines/serveur-a/atelier/agents/a.b", json={"contenu": "x"})).status_code == 422
        assert (await c.put("/api/machines/serveur-a/atelier/agents/.cache", json={"contenu": "x"})).status_code == 422
        assert (await c.put("/api/machines/serveur-a/atelier/plugins/x", json={"contenu": "x"})).status_code == 422
        assert (await c.get("/api/machines/poste/atelier")).status_code == 409

        # Faire modifier l'agent par le Claude du serveur : session sur serveur-a, dans son dossier personnel.
        r = await c.post(
            "/api/machines/serveur-a/atelier/demande",
            json={"genre": "agents", "nom": "reseau", "consigne": "Ajoute les VLAN du cluster."},
        )
        assert r.status_code == 201, r.text
        s = r.json()
        assert s["machine_id"] == "serveur-a" and s["kind"] == "independent" and s["title"] == "Atelier : reseau"
        assert s["cwd"] == "/"  # la racine du chroot du faux serveur
        assert (
            await c.post("/api/machines/serveur-a/atelier/demande", json={"genre": "agents", "consigne": "x"})
        ).status_code == 422


def test_consigne_atelier() -> None:
    texte = consigne_atelier("agents", "stockage", "Ajoute le pool ZFS.", "/home/moi")
    assert "`/home/moi/.claude/agents/stockage.md`" in texte and texte.endswith("Demande : Ajoute le pool ZFS.")
    assert "/home/moi/.claude/CLAUDE.md" in consigne_atelier("documentation", None, "x", "/home/moi/")
    with pytest.raises(AccesError):
        chemin_atelier("agents", "../x")


UNITES = """\
  chronyd.service            loaded    active   running NTP client/server
● grafana-server.service     loaded    failed   failed  Grafana instance
  prometheus.service         loaded    active   running Prometheus
  ghost.service              not-found inactive dead    ghost.service
  getty@tty1.service         loaded    active   running Getty on tty1
"""
FICHIERS = """\
chronyd.service          enabled  enabled
grafana-server.service   enabled  enabled
prometheus.service       enabled  enabled
node_exporter.service    disabled enabled
getty@.service           enabled  enabled
dbus.service             static   -
"""
CONTENEURS = "podman\tloki\tdocker.io/grafana/loki:3\tUp 2 hours\n"
PORTS = "LISTEN 0 4096 0.0.0.0:3000 0.0.0.0:*\nLISTEN 0 4096 [::]:9090 [::]:*\n"


def test_analyser_services() -> None:
    sortie = f"@@systemd\noui\n@@unites\n{UNITES}@@fichiers\n{FICHIERS}@@conteneurs\n{CONTENEURS}@@ports\n{PORTS}"
    r = analyser_services(sortie)
    assert r.systemd
    noms = [x.nom for x in r.services]
    # Les services suivis d'abord ; une unité introuvable ou un modèle (@.service) n'y sont pas.
    assert noms[:4] == ["chronyd", "grafana-server", "node_exporter", "prometheus"]
    assert "ghost" not in noms and "getty@tty1" in noms and "dbus" not in noms
    g = next(x for x in r.services if x.nom == "grafana-server")
    assert (g.connu, g.actif, g.etat, g.description) == ("Grafana", "failed", "enabled", "Grafana instance")
    ne = next(x for x in r.services if x.nom == "node_exporter")
    assert (ne.actif, ne.etat, ne.connu) == ("inactive", "disabled", "Node exporter")  # installé, arrêté
    assert r.en_echec == ["grafana-server"]
    assert [(c.moteur, c.nom, c.statut) for c in r.conteneurs] == [("podman", "loki", "Up 2 hours")]
    assert r.ports == ["0.0.0.0:3000", "[::]:9090"]
    assert not analyser_services("@@systemd\n@@unites\n").systemd


async def test_services_par_ssh(sshd: tuple[int, Path], tmp_path: Path) -> None:
    port, maison = sshd
    cle = cle_app(tmp_path / "app")
    (maison / ".ssh").mkdir()
    (maison / ".ssh" / "authorized_keys").write_text(cle_publique(cle) + "\n")
    (maison / "bin").mkdir()
    faux = maison / "bin" / "systemctl"
    faux.write_text(
        '#!/bin/sh\ncase "$1" in\n'
        f"list-units) cat <<'X'\n{UNITES}X\n;;\nlist-unit-files) cat <<'X'\n{FICHIERS}X\n;;\nesac\n"
    )
    faux.chmod(0o755)
    store = Store()
    store.add_machine(Machine(id="poste", name="poste", role=MachineRole.CONTACT))
    store.add_machine(
        Machine(id="serveur-a", name="serveur-a", role=MachineRole.RELAY, ssh_target=f"root@127.0.0.1:{port}")
    )
    app = create_app(
        SessionManager(store, lambda _m: FakeRunner()), acces=Acces(ssh=["ssh"], cle=cle, known_hosts=tmp_path / "kh")
    )
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        r = await c.get("/api/machines/serveur-a/services")
        assert r.status_code == 200, r.text
        j = r.json()
        assert j["systemd"] and j["en_echec"] == ["grafana-server"]
        assert any(x["nom"] == "prometheus" and x["actif"] == "active" for x in j["services"])
        assert (await c.get("/api/machines/poste/services")).status_code == 409
        store.add_machine(
            Machine(id="serveur-b", name="serveur-b", role=MachineRole.RELAY, ssh_target="root@127.0.0.1:1")
        )
        assert (await c.get("/api/machines/serveur-b/services")).status_code == 502


async def test_api_cles(api: tuple[httpx.AsyncClient, Store]) -> None:
    c, _ = api
    autre = (
        asyncssh.generate_private_key("ssh-ed25519", comment="moi@poste").export_public_key("openssh").decode().strip()
    )
    r = await c.get("/api/cles")
    assert r.json()["app"]["publique"].startswith("ssh-ed25519 ") and r.json()["app"]["empreinte"].startswith("SHA256:")
    assert r.json()["banque"] == []

    r = await c.put("/api/cles/mon-poste", json={"publique": autre})
    assert r.status_code == 200 and r.json()["empreinte"] == empreinte(autre)
    assert [k["nom"] for k in (await c.get("/api/cles")).json()["banque"]] == ["mon-poste"]
    assert (await c.put("/api/cles/app", json={"publique": autre})).status_code == 422  # nom réservé
    assert (await c.put("/api/cles/x", json={"publique": "pas une clé"})).status_code == 422
    assert (await c.put("/api/cles/x", json={"publique": "-----BEGIN OPENSSH PRIVATE KEY-----"})).status_code == 422
    assert (await c.put("/api/cles/..", json={"publique": autre})).status_code in (404, 422)

    # Le poste (nœud de contact) : pas par ici. Une machine injoignable : le résultat le dit, sans tout arrêter.
    assert (await c.get("/api/machines/poste/cles")).status_code == 409
    await c.post(
        "/api/machines",
        json={"id": "serveur-a", "name": "serveur-a", "kind": "serveur", "ssh_target": "root@127.0.0.1:1"},
    )
    r = await c.post("/api/cles/mon-poste/installer", json={"machines": ["serveur-a", "poste", "inconnue"]})
    res = {x["machine_id"]: x for x in r.json()}
    assert not res["serveur-a"]["ok"] and "connexion impossible" in res["serveur-a"]["erreur"]
    assert not res["poste"]["ok"] and not res["inconnue"]["ok"]
    assert (await c.post("/api/cles/absente/installer", json={"machines": ["serveur-a"]})).status_code == 404

    assert (await c.delete("/api/cles/mon-poste")).status_code == 204
    assert (await c.delete("/api/cles/mon-poste")).status_code == 404


async def test_memoire_par_sftp(sshd: tuple[int, Path], tmp_path: Path) -> None:
    """La mémoire de Claude Code sur la machine : seulement `projects/*/memory/*.md`, en lecture."""
    port, maison = sshd
    cle = cle_app(tmp_path / "app")
    (maison / ".ssh").mkdir()
    (maison / ".ssh" / "authorized_keys").write_text(cle_publique(cle) + "\n")
    memoire = maison / ".claude" / "projects" / "-root-infra" / "memory"
    memoire.mkdir(parents=True)
    (memoire / "MEMORY.md").write_text("- [[reseau]] : VLAN du cluster\n")
    (memoire / "reseau.md").write_text("VLAN 10 : stockage\n")
    (memoire / "notes.txt").write_text("pas de la mémoire")
    (memoire / "lien.md").symlink_to(maison / ".claude" / ".credentials.json")
    (maison / ".claude" / "projects" / "-root-infra" / "session.jsonl").write_text("{}")
    (maison / ".claude" / ".credentials.json").write_text('{"secret": "x"}')
    store = Store()
    store.add_machine(Machine(id="poste", name="poste", role=MachineRole.CONTACT))
    store.add_machine(
        Machine(id="serveur-a", name="serveur-a", role=MachineRole.RELAY, ssh_target=f"root@127.0.0.1:{port}")
    )
    acces = Acces(ssh=["ssh"], cle=cle, known_hosts=tmp_path / "kh")
    app = create_app(SessionManager(store, lambda _m: FakeRunner()), acces=acces)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        r = await c.get("/api/machines/serveur-a/memoire")
        assert r.status_code == 200, r.text
        assert r.json() == [
            {"nom": "-root-infra/MEMORY.md", "contenu": "- [[reseau]] : VLAN du cluster\n"},
            {"nom": "-root-infra/reseau.md", "contenu": "VLAN 10 : stockage\n"},
        ]
        assert "secret" not in r.text
        assert (await c.get("/api/machines/poste/memoire")).status_code == 409
