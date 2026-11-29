"""Supervision des machines : état lu par SSH en lecture seule, historique, alertes et journal des actions.

Une seule commande par lecture, découpée en sections `@@nom`, comme `acces.LECTURE_SERVICES`. Rien n'y modifie
la machine. Les actions (redémarrer un service, mettre à jour…) passent par `Supervision.tache`, qui les note
dans le journal avant de les lancer."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import random
import re
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import asyncssh

from .acces import AccesError, _connecter, _erreurs, rebond
from .models import (
    Alerte,
    Disque,
    EntreeJournal,
    EtatMachine,
    Gpu,
    Interface,
    Machine,
    MachineRole,
    Mesure,
    MiseAJour,
    Port,
    Systeme,
)
from .store import Store, now

log = logging.getLogger(__name__)

LECTURE_SYSTEME = """\
echo @@os; ( . /etc/os-release 2>/dev/null && echo "$PRETTY_NAME" )
echo @@noyau; uname -r
echo @@uptime; cat /proc/uptime 2>/dev/null
echo @@charge; cat /proc/loadavg 2>/dev/null
echo @@coeurs; nproc 2>/dev/null
echo @@stat1; head -1 /proc/stat 2>/dev/null; sleep 1
echo @@stat2; head -1 /proc/stat 2>/dev/null
echo @@memoire; grep -E '^(MemTotal|MemAvailable):' /proc/meminfo 2>/dev/null
echo @@disques; df -PTk -x tmpfs -x devtmpfs -x overlay -x squashfs -x efivarfs 2>/dev/null | tail -n +2
echo @@interfaces
for i in /sys/class/net/*; do
  n=${i##*/}; [ "$n" = lo ] && continue
  echo "$n $(cat $i/operstate 2>/dev/null || echo -) $(cat $i/speed 2>/dev/null || echo -) \
$(cat $i/statistics/rx_bytes 2>/dev/null || echo 0) $(cat $i/statistics/tx_bytes 2>/dev/null || echo 0)"
done
echo @@adresses; ip -o addr show 2>/dev/null | awk '{print $2, $4}'
echo @@ports; ss -Htlnp 2>/dev/null
echo @@gpu
command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi \
  --query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu \
  --format=csv,noheader,nounits 2>/dev/null
echo @@maj
if command -v apt >/dev/null 2>&1; then apt list --upgradable 2>/dev/null | tail -n +2
elif command -v dnf >/dev/null 2>&1; then
  dnf -q check-update 2>/dev/null; dnf -q updateinfo list --security 2>/dev/null | sed 's/^/SECU /'
fi
echo @@redemarrage
[ -f /var/run/reboot-required ] && echo oui
command -v needs-restarting >/dev/null 2>&1 && { needs-restarting -r >/dev/null 2>&1 || echo oui; }
echo @@echec; systemctl --failed --plain --no-legend --no-pager 2>/dev/null
echo @@logiciels
for c in claude podman docker python3 nginx psql ollama; do
  command -v $c >/dev/null 2>&1 && echo "$c $($c --version 2>&1 | head -1)"
done
ssh -V 2>&1 | sed 's/^/openssh /'
true
"""

# Logiciels : ce qu'on garde de la ligne `--version` (le premier numéro de version).
VERSION = re.compile(r"\d+(?:\.\d+)+(?:[-~+.]?[0-9A-Za-z]+)*")


def _sections(sortie: str) -> dict[str, list[str]]:
    sections: dict[str, list[str]] = {}
    courante = ""
    for ligne in sortie.splitlines():
        if ligne.startswith("@@"):
            courante = ligne[2:].strip()
            sections.setdefault(courante, [])
        elif courante and ligne.strip():
            sections[courante].append(ligne.rstrip())
    return sections


def _entier(texte: str, defaut: int = 0) -> int:
    try:
        return int(float(texte))
    except ValueError:
        return defaut


def _cpu(avant: list[str], apres: list[str]) -> float:
    """% de CPU occupé entre deux lignes `cpu` de /proc/stat."""

    def valeurs(lignes: list[str]) -> list[int]:
        return [_entier(x) for x in lignes[0].split()[1:]] if lignes else []

    a, b = valeurs(avant), valeurs(apres)
    if len(a) < 4 or len(b) < 4:
        return 0.0
    total = sum(b) - sum(a)
    repos = (b[3] + (b[4] if len(b) > 4 else 0)) - (a[3] + (a[4] if len(a) > 4 else 0))
    return round(100 * (total - repos) / total, 1) if total > 0 else 0.0


def _mises_a_jour(lignes: list[str]) -> list[MiseAJour]:
    secu = {x.split()[-1].rsplit("-", 2)[0] for x in lignes if x.startswith("SECU ")}
    maj: list[MiseAJour] = []
    for ligne in lignes:
        if ligne.startswith("SECU ") or ligne.startswith(("Last metadata", "Obsoleting")):
            continue
        champs = ligne.split()
        if "/" in champs[0]:  # apt : paquet/suite version arch [upgradable from: …]
            nom, suite = champs[0].split("/", 1)
            maj.append(
                MiseAJour(paquet=nom, version=champs[1] if len(champs) > 1 else "", securite="security" in suite)
            )
        elif len(champs) >= 3:  # dnf : paquet.arch version dépôt
            nom = champs[0].rsplit(".", 1)[0]
            maj.append(MiseAJour(paquet=nom, version=champs[1], securite=nom in secu))
    return maj


def analyser_systeme(machine_id: str, sortie: str) -> Systeme:
    """Lit la sortie de `LECTURE_SYSTEME`."""
    s = _sections(sortie)

    def un(k: str) -> str:
        return s[k][0] if s.get(k) else ""

    memoire = {
        ligne.split(":")[0]: _entier(ligne.split()[1]) for ligne in s.get("memoire", []) if len(ligne.split()) > 1
    }
    total, dispo = memoire.get("MemTotal", 0), memoire.get("MemAvailable", 0)
    disques = []
    for ligne in s.get("disques", []):
        c = ligne.split()
        if len(c) >= 7:
            disques.append(
                Disque(
                    point=c[6],
                    type=c[1],
                    taille_ko=_entier(c[2]),
                    utilise_ko=_entier(c[3]),
                    pourcent=_entier(c[5].rstrip("%")),
                )
            )
    adresses: dict[str, list[str]] = {}
    for ligne in s.get("adresses", []):
        c = ligne.split()
        if len(c) == 2 and c[0] != "lo":
            adresses.setdefault(c[0], []).append(c[1])
    interfaces = []
    for ligne in s.get("interfaces", []):
        c = ligne.split()
        if len(c) >= 5:
            v = _entier(c[2], -1)
            interfaces.append(
                Interface(
                    nom=c[0],
                    etat=c[1],
                    vitesse_mbs=v if v > 0 else None,
                    adresses=adresses.get(c[0], []),
                    rx_octets=_entier(c[3]),
                    tx_octets=_entier(c[4]),
                )
            )
    ports: dict[str, Port] = {}
    for ligne in s.get("ports", []):
        c = ligne.split()
        if len(c) >= 4:
            proc = re.search(r'users:\(\("([^"]+)"', ligne)
            ports.setdefault(c[3], Port(adresse=c[3], processus=proc.group(1) if proc else None))
    gpus = []
    for ligne in s.get("gpu", []):
        c = [x.strip() for x in ligne.split(",")]
        if len(c) >= 6:
            gpus.append(
                Gpu(
                    index=_entier(c[0]),
                    nom=c[1],
                    utilisation=_entier(c[2]),
                    memoire_utilisee_mio=_entier(c[3]),
                    memoire_totale_mio=_entier(c[4]),
                    temperature=_entier(c[5], -1) if c[5] not in ("", "[N/A]") else None,
                )
            )
    logiciels: dict[str, str] = {}
    for ligne in s.get("logiciels", []):
        nom, _, reste = ligne.partition(" ")
        version = VERSION.search(reste)
        if version:
            logiciels[nom] = version.group(0)
    echec = [c.lstrip("●* ").split()[0].removesuffix(".service") for c in s.get("echec", []) if c.lstrip("●* ")]
    return Systeme(
        machine_id=machine_id,
        lu_le=now(),
        os=un("os"),
        noyau=un("noyau"),
        uptime_s=_entier(un("uptime").split()[0]) if un("uptime") else 0,
        charge=[float(x) for x in un("charge").split()[:3]] if un("charge") else [],
        coeurs=_entier(un("coeurs")),
        cpu=_cpu(s.get("stat1", []), s.get("stat2", [])),
        memoire_totale_ko=total,
        memoire_dispo_ko=dispo,
        ram=round(100 * (total - dispo) / total, 1) if total else 0.0,
        disques=disques,
        interfaces=interfaces,
        ports=sorted(ports.values(), key=lambda p: p.adresse),
        gpus=gpus,
        mises_a_jour=_mises_a_jour(s.get("maj", [])),
        redemarrage_requis=bool(s.get("redemarrage")),
        en_echec=sorted(set(echec)),
        logiciels=logiciels,
    )


async def lancer(
    machine: Machine, via: str | None, cle: Path, script: str, known_hosts: Path | None = None, secondes: float = 30
) -> tuple[int, str]:
    """Lance un script sur la machine avec la clé de l'app ; rend son code et sa sortie (erreurs mêlées)."""
    auth = {"client_keys": [str(cle)], "password": None, "preferred_auth": ["publickey"]}
    with _erreurs("clé de l'app refusée : pose d'abord la clé sur cette machine"):
        async with asyncio.timeout(secondes), _connecter(machine, via, cle, known_hosts, **auth) as conn:
            proc = await conn.create_process(script, stderr=asyncssh.STDOUT, encoding="utf-8")
            proc.stdin.write_eof()  # rien à lire : aucune commande ne doit attendre l'entrée
            sortie = await proc.stdout.read()
            await proc.wait()
    return int(proc.exit_status or 0), str(sortie)


def executeur_ssh(store: Store, cle: Path, known_hosts: Path | None) -> Executeur:
    """Lance les scripts par SSH avec la clé de l'app, par le rebond de la machine s'il y en a un."""

    async def executer(m: Machine, script: str, secondes: float) -> tuple[int, str]:
        return await lancer(m, rebond(m, store.get_machine), cle, script, known_hosts, secondes)

    return executer


def sortie_demo(machine_id: str) -> str:
    """Une lecture plausible pour `serve --fake` et les tests : la charge varie d'une lecture à l'autre."""
    h = sum(machine_id.encode())
    occupe = random.randint(5, 70)
    gpu = f"0, NVIDIA RTX A4000, {random.randint(0, 95)}, {9000 + h % 5000}, 16376, {50 + h % 25}\n" if h % 2 else ""
    return f"""@@os
Debian GNU/Linux 12 (bookworm)
@@noyau
6.1.0-{18 + h % 4}-amd64
@@uptime
{86400 * (3 + h % 40)}.12 1000.0
@@charge
{occupe / 25:.2f} 0.80 0.65 2/300 1234
@@coeurs
{8 << h % 3}
@@stat1
cpu  1000 0 1000 10000 0 0 0 0 0 0
@@stat2
cpu  {1000 + occupe} 0 1000 {10000 + 100 - occupe} 0 0 0 0 0 0
@@memoire
MemTotal:       {32 << 20} kB
MemAvailable:   {(32 << 20) * (100 - 30 - h % 40) // 100} kB
@@disques
/dev/sda1 ext4 {500 << 20} {(500 << 20) * (40 + h % 50) // 100} 1 {40 + h % 50}% /
/dev/sdb1 xfs {2000 << 20} {(2000 << 20) * 61 // 100} 1 61% /data
@@interfaces
eth0 up 1000 {h * 10**7 + random.randint(0, 10**8)} {h * 10**6 + random.randint(0, 10**7)}
@@adresses
eth0 10.0.0.{h % 250}/24
@@ports
LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1,fd=3))
LISTEN 0 128 127.0.0.1:8420 0.0.0.0:* users:(("claude-remote",pid=2,fd=3))
@@gpu
{gpu}@@maj
openssl/stable-security 3.0.15-1~deb12u1 amd64 [upgradable from: 3.0.14-1~deb12u2]
curl/stable 7.88.1-10+deb12u8 amd64 [upgradable from: 7.88.1-10+deb12u7]
@@redemarrage
{"oui" if h % 3 == 0 else ""}
@@echec
{"backup.service loaded failed failed Sauvegarde" if h % 4 == 1 else ""}
@@logiciels
claude 2.1.3 (Claude Code)
podman podman version 5.2.{h % 4}
python3 Python 3.11.2
openssh OpenSSH_9.2p1 Debian-2+deb12u3, OpenSSL 3.0.14 4 Jun 2024
"""


def executeur_demo() -> Executeur:
    """Pour `serve --fake` : rien ne sort de la machine, les lectures sont inventées, les actions réussissent."""

    async def executer(m: Machine, script: str, secondes: float) -> tuple[int, str]:
        await asyncio.sleep(0.2)
        if script == LECTURE_SYSTEME:
            return 0, sortie_demo(m.id)
        return 0, f"(démo) {script.split(';')[0][:200]}\nfait.\n"

    return executer


# --- règles d'alerte ----------------------------------------------------------------
SEUIL_DISQUE = 85
SEUIL_DISQUE_CRIT = 95


def alertes_de(etat: EtatMachine, nom: str) -> list[Alerte]:
    """Les alertes d'une machine d'après sa dernière lecture."""
    m = etat.machine_id
    if not etat.joignable:
        return [
            Alerte(
                id=f"{m}:injoignable",
                gravite="crit",
                machine_id=m,
                titre=f"{nom} injoignable",
                detail=etat.erreur or "",
                depuis=etat.injoignable_depuis,
            )
        ]
    s = etat.systeme
    if s is None:
        return []
    out = [
        Alerte(id=f"{m}:echec:{u}", gravite="crit", machine_id=m, titre=f"{u} en échec sur {nom}", depuis=s.lu_le)
        for u in s.en_echec
    ]
    for d in s.disques:
        if d.pourcent >= SEUIL_DISQUE:
            libre = (d.taille_ko - d.utilise_ko) / 1024 / 1024
            out.append(
                Alerte(
                    id=f"{m}:disque:{d.point}",
                    gravite="crit" if d.pourcent >= SEUIL_DISQUE_CRIT else "warn",
                    machine_id=m,
                    titre=f"{d.point} à {d.pourcent} % sur {nom}",
                    detail=f"{libre:.1f} Gio libres",
                )
            )
    secu = [x.paquet for x in s.mises_a_jour if x.securite]
    if secu:
        out.append(
            Alerte(
                id=f"{m}:securite",
                gravite="warn",
                machine_id=m,
                titre=f"{len(secu)} mise(s) à jour de sécurité sur {nom}",
                detail=", ".join(secu[:6]),
            )
        )
    if s.redemarrage_requis:
        out.append(
            Alerte(
                id=f"{m}:redemarrage",
                gravite="warn",
                machine_id=m,
                titre=f"{nom} doit redémarrer",
                detail="nouveau noyau ou bibliothèques installés",
            )
        )
    return out


Executeur = Callable[[Machine, str, float], Awaitable[tuple[int, str]]]


class Supervision:
    """Lit les machines, garde leur dernier état en mémoire et leur historique dans la base, et lance les actions.

    `executer(machine, script, secondes)` lance un script sur la machine et rend (code, sortie) ; il lève
    `AccesError` si la machine est injoignable (voir `executeur_ssh`, et `executeur_demo` pour `serve --fake`)."""

    def __init__(
        self, store: Store, executer: Executeur, publier: Callable[[dict[str, Any]], None] | None = None
    ) -> None:
        self.store = store
        self.executer = executer
        self._publier = publier or (lambda _: None)
        self.etats: dict[str, EtatMachine] = {}
        self._taches: set[asyncio.Task[None]] = set()

    def supervisees(self) -> list[Machine]:
        """Les machines lues : serveurs et nœuds (le poste, nœud de contact, n'est pas lu par SSH)."""
        return [m for m in self.store.list_machines() if m.role is not MachineRole.CONTACT and m.ssh_target]

    async def lire(self, m: Machine) -> EtatMachine:
        avant = self.etats.get(m.id)
        try:
            code, sortie = await self.executer(m, LECTURE_SYSTEME, 30)
            if code != 0 and "@@os" not in sortie:
                raise AccesError(sortie.strip()[-300:] or f"code {code}")
            s = analyser_systeme(m.id, sortie)
        except (AccesError, OSError, TimeoutError) as exc:
            depuis = avant.injoignable_depuis if avant and not avant.joignable else now()
            etat = EtatMachine(
                machine_id=m.id,
                joignable=False,
                erreur=str(exc) or type(exc).__name__,
                injoignable_depuis=depuis,
                lu_le=now(),
                systeme=avant.systeme if avant else None,
            )
        else:
            etat = EtatMachine(machine_id=m.id, joignable=True, systeme=s, lu_le=s.lu_le)
            self.store.ajouter_mesure(m.id, mesure_de(s))
        self.etats[m.id] = etat
        self._publier({"type": "etat", "etat": etat.model_dump(mode="json")})
        return etat

    async def tout_lire(self, paralleles: int = 6) -> None:
        sem = asyncio.Semaphore(paralleles)

        async def une(m: Machine) -> None:
            async with sem:
                await self.lire(m)

        await asyncio.gather(*(une(m) for m in self.supervisees()))

    async def boucle(self, intervalle: float = 60) -> None:
        """Relève toutes les machines toutes les `intervalle` secondes ; nettoie l'historique de plus de 8 jours."""
        while True:
            try:
                await self.tout_lire()
                self.store.purger_mesures((datetime.now(UTC) - timedelta(days=8)).isoformat(timespec="seconds"))
            except Exception:  # une relève ratée ne doit pas arrêter les suivantes
                log.exception("relève des machines")
            await asyncio.sleep(intervalle)

    def alertes(self) -> list[Alerte]:
        noms = {m.id: m.name for m in self.store.list_machines()}
        sourdines = self.store.sourdines(now())
        out = [a for e in self.etats.values() if e.machine_id in noms for a in alertes_de(e, noms[e.machine_id])]
        for a in out:
            a.sourdine_jusqu_a = sourdines.get(a.id)
        ordre = {"crit": 0, "warn": 1, "info": 2}
        return sorted(out, key=lambda a: (a.sourdine_jusqu_a is not None, ordre.get(a.gravite, 3), a.machine_id))

    # --- actions --------------------------------------------------------------------
    def tache(
        self, m: Machine, qui: str, action: str, script: str, secondes: float = 120, session_id: str | None = None
    ) -> EntreeJournal:
        """Note l'action dans le journal, puis la lance en arrière-plan ; l'entrée passe à ok ou erreur à la fin."""
        entree = self.store.ajouter_journal(qui, m.id, action, session_id)
        self._publier({"type": "journal", "entree": entree.model_dump(mode="json")})

        async def executer() -> None:
            try:
                code, sortie = await self.executer(m, script, secondes)
                self.store.finir_journal(entree.id, "ok" if code == 0 else "erreur", sortie[-20000:])
            except (AccesError, OSError, TimeoutError) as exc:
                self.store.finir_journal(entree.id, "erreur", str(exc) or "délai dépassé")
            fini = self.store.entree_journal(entree.id)
            if fini is not None:
                self._publier({"type": "journal", "entree": fini.model_dump(mode="json")})
            with contextlib.suppress(AccesError, OSError, TimeoutError):
                await self.lire(m)  # l'état reflète tout de suite le résultat

        t = asyncio.create_task(executer())
        self._taches.add(t)
        t.add_done_callback(self._taches.discard)
        return entree


def mesure_de(s: Systeme) -> Mesure:
    return Mesure(
        ts=s.lu_le,
        cpu=s.cpu,
        ram=s.ram,
        disque=max((d.pourcent for d in s.disques), default=0),
        rx_octets=sum(i.rx_octets for i in s.interfaces),
        tx_octets=sum(i.tx_octets for i in s.interfaces),
    )


PERIODES = {"1h": timedelta(hours=1), "24h": timedelta(hours=24), "7j": timedelta(days=7)}


def reduire(mesures: list[Mesure], points: int = 120) -> list[Mesure]:
    """Garde au plus `points` mesures, en moyennant les paquets voisins (les compteurs réseau : la dernière)."""
    if len(mesures) <= points:
        return mesures
    taille = len(mesures) / points
    out = []
    for i in range(points):
        paquet = mesures[int(i * taille) : max(int((i + 1) * taille), int(i * taille) + 1)]
        n = len(paquet)
        out.append(
            Mesure(
                ts=paquet[-1].ts,
                cpu=round(sum(x.cpu for x in paquet) / n, 1),
                ram=round(sum(x.ram for x in paquet) / n, 1),
                disque=max(x.disque for x in paquet),
                rx_octets=paquet[-1].rx_octets,
                tx_octets=paquet[-1].tx_octets,
            )
        )
    return out


# --- actions permises depuis l'interface ------------------------------------------------
# Pas de tiret en tête : `podman stop --all` arrêterait tous les conteneurs. `fullmatch` : ni retour à la ligne.
NOM_UNITE = re.compile(r"[A-Za-z0-9@_][A-Za-z0-9@._:-]{0,127}")
HEURE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
ACTIONS_SERVICE = ("restart", "start", "stop")
LIBELLES = {"restart": "Redémarrer", "start": "Démarrer", "stop": "Arrêter"}


def script_service(action: str, unite: str) -> str:
    if action not in ACTIONS_SERVICE or not NOM_UNITE.fullmatch(unite):
        raise ValueError("action ou nom de service refusé")
    return f"systemctl {action} -- '{unite}' && systemctl is-active -- '{unite}'"


def script_conteneur(action: str, nom: str) -> str:
    if action not in ACTIONS_SERVICE or not NOM_UNITE.fullmatch(nom):
        raise ValueError("action ou nom de conteneur refusé")
    return f"for c in podman docker; do command -v $c >/dev/null 2>&1 && $c {action} '{nom}' && exit 0; done; exit 1"


def script_journaux(unite: str | None, lignes: int) -> str:
    if unite is not None and not NOM_UNITE.fullmatch(unite):
        raise ValueError("nom de service refusé")
    filtre = f" -u '{unite}'" if unite else ""
    return f"journalctl --no-pager -o short-iso -n {max(1, min(lignes, 2000))}{filtre} 2>&1"


def script_redemarrage(heure: str | None) -> str:
    if heure is None:
        return "systemctl reboot"
    if not HEURE.fullmatch(heure):
        raise ValueError("heure attendue au format HH:MM")
    return f"shutdown -r {heure}"


def script_mises_a_jour(securite_seulement: bool) -> str:
    apt = "DEBIAN_FRONTEND=noninteractive apt-get update -q && " + (
        "unattended-upgrade -v" if securite_seulement else "DEBIAN_FRONTEND=noninteractive apt-get -y -q upgrade"
    )
    dnf = "dnf -y -q upgrade" + (" --security" if securite_seulement else "")
    return (
        f"if command -v apt-get >/dev/null 2>&1; then {apt};"
        f" elif command -v dnf >/dev/null 2>&1; then {dnf}; else exit 2; fi"
    )
