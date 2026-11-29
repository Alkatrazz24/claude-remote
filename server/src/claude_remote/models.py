"""Types partagés : machines, sessions, événements."""

from __future__ import annotations

from enum import StrEnum
from typing import Annotated, Any

from pydantic import BaseModel, Field


class MachineRole(StrEnum):
    CONTACT = "contact"  # nœud de contact : héberge l'app et la session principale
    RELAY = "relay"  # relais : Claude Code piloté depuis le nœud de contact par SSH


class MachineKind(StrEnum):
    """Le type d'un relais. Un serveur porte la configuration de son cluster et sert de rebond vers ses
    nœuds ; un nœud est rattaché à un serveur et se joint à travers lui."""

    SERVEUR = "serveur"
    NOEUD = "noeud"


class SessionKind(StrEnum):
    PRINCIPAL = "principal"  # l'orchestrateur, une seule active à la fois
    SUB = "sub"  # sous-session : contexte neuf, rattachée à une session parente
    FORK = "fork"  # fork : historique copié depuis la session parente
    INDEPENDENT = "independent"  # hors de l'arbre
    APP = "app"  # la session « Claude Remote » : ne s'occupe que de claude-remote lui-même, une seule ouverte


class SessionStatus(StrEnum):
    RUNNING = "running"  # Claude travaille
    WAITING_APPROVAL = "waiting_approval"  # une commande attend l'accord de l'humain
    WAITING_INPUT = "waiting_input"  # Claude a fini son tour, attend un message
    PAUSED = "paused"
    DONE = "done"
    ERROR = "error"


# Une session « vivante » occupe sa machine ; les autres sont closes ou en pause.
ACTIVE_STATUSES = frozenset({SessionStatus.RUNNING, SessionStatus.WAITING_APPROVAL, SessionStatus.WAITING_INPUT})


class EventType(StrEnum):
    USER_MESSAGE = "user_message"
    ASSISTANT_MESSAGE = "assistant_message"
    TOOL = "tool"
    TOOL_RESULT = "tool_result"
    RESULT = "result"
    STATUS = "status"
    ERROR = "error"
    LAUNCH_REQUEST = "launch_request"  # l'orchestrateur propose une sous-session, l'utilisateur décide
    LAUNCH_DECISION = "launch_decision"  # décision de l'utilisateur sur une proposition
    PERMISSION_REQUEST = "permission_request"  # un outil attend l'accord de l'utilisateur (jalon 5)
    PERMISSION_DECISION = "permission_decision"  # sa réponse : autorisé ou refusé
    CLOTURE = "cloture"  # la personne a clos la session, avec son compte rendu
    REGLAGES = "reglages"  # modèle ou effort changé en cours de session : vaut à partir du tour suivant
    CONTEXTE = "contexte"  # fin d'un tour : remplissage de la fenêtre de contexte et tokens du tour
    COMPACTION = "compaction"  # Claude Code a résumé l'historique pour libérer la fenêtre de contexte


# Une destination SSH (`utilisateur@hôte`, `hôte`, `utilisateur@hôte:port` pour un rebond) : ni espace, ni
# tiret au début, pour qu'elle ne puisse jamais passer pour une option de `ssh`.
SSH_DEST = r"^[A-Za-z0-9_.@:\[\]%+][A-Za-z0-9_.@:\[\]%+-]*$"


class Machine(BaseModel):
    id: str
    name: str
    role: MachineRole
    ssh_target: str | None = None  # ex. « root@10.0.0.2 » ; vide pour le nœud de contact
    ssh_via: str | None = None  # rebond SSH (`ssh -J`), ex. « root@10.0.0.1 », pour un nœud joint par un autre
    kind: MachineKind | None = None  # serveur ou nœud (relais) ; vide pour le nœud de contact
    parent_id: str | None = None  # le serveur d'un nœud : le nœud se joint en rebond par lui
    claude_code_version: str | None = None
    claude_connecte: bool | None = None  # Claude Code connecté sur la machine (dernier test) ; None si inconnu
    last_seen: str | None = None


MODELE = r"^[A-Za-z0-9.\-\[\]_]{1,64}$"  # ex. claude-sonnet-5-5, claude-opus-5-5[1m], ou un alias (opus)
EFFORT = r"^(low|medium|high|xhigh|max)$"


class Reglages(BaseModel):
    """Personnalisation d'une session : modèle, effort, consignes ajoutées, et chargement de l'atelier de la
    machine où tourne Claude (agents et skills de son ~/.claude, son CLAUDE.md)."""

    model: str | None = Field(default=None, pattern=MODELE)
    effort: str | None = Field(default=None, pattern=EFFORT)
    consignes: str | None = Field(default=None, max_length=10_000)
    atelier: bool = True


class Session(BaseModel):
    id: str
    title: str
    kind: SessionKind
    machine_id: str
    parent_id: str | None
    cwd: str
    permission_mode: str
    status: SessionStatus
    fork_point: int | None = None  # nombre d'événements du parent au moment du fork
    sdk_session_id: str | None = None
    # Machine où tourne Claude, si ce n'est pas la machine visée : le serveur d'un nœud, qui agit par SSH.
    runs_on: str | None = None
    reglages: Reglages = Field(default_factory=Reglages)
    tache_id: str | None = None  # la tâche d'environnement dont cette session est une exécution
    created_at: str
    updated_at: str | None = None  # dernière activité (événement ou changement d'état)


class Event(BaseModel):
    session_id: str
    seq: int
    type: EventType
    payload: dict[str, Any] = Field(default_factory=dict)
    created_at: str


class MachineCreate(BaseModel):
    id: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{0,62}$")
    name: str = Field(min_length=1, max_length=64)
    role: MachineRole = MachineRole.RELAY
    ssh_target: str | None = Field(default=None, max_length=255, pattern=SSH_DEST)
    ssh_via: str | None = Field(default=None, max_length=255, pattern=SSH_DEST)
    kind: MachineKind | None = None
    parent_id: str | None = Field(default=None, max_length=63)


class MachineCheck(BaseModel):
    """Résultat du test de connexion d'une machine."""

    ok: bool
    claude_remote: str | None = None
    claude_code: str | None = None
    # `claude auth status` : connecté ou non (None si Claude Code manque ou ne sait pas le dire), et comment
    # (« abonnement », « clé d'API »…). Rien d'autre n'en est gardé : ni adresse, ni organisation, ni jeton.
    claude_connecte: bool | None = None
    claude_methode: str | None = None
    erreur: str | None = None


class KeyInstall(BaseModel):
    """Poser la clé SSH de l'app sur une machine : le mot de passe ne sert qu'une fois et n'est jamais gardé.
    Sans mot de passe, sur un nœud : la clé est posée depuis son serveur, avec les clés du serveur."""

    password: str | None = Field(default=None, min_length=1, max_length=1024)


class Service(BaseModel):
    """Un service systemd : `etat` = enabled, disabled, static… ; `actif` = active, inactive, failed…"""

    nom: str
    etat: str | None = None
    actif: str = "inactive"
    detail: str | None = None  # running, exited, dead…
    description: str = ""
    connu: str | None = None  # nom lisible s'il fait partie des services suivis (Grafana, Prometheus…)


class Conteneur(BaseModel):
    moteur: str
    nom: str
    image: str
    statut: str


class Services(BaseModel):
    """Ce qui tourne sur une machine, lu en lecture seule par SSH."""

    systemd: bool  # False : pas de systemd (conteneur, autre init) ; `services` est alors vide
    services: list[Service]
    conteneurs: list[Conteneur]
    ports: list[str]  # adresses en écoute TCP, ex. 0.0.0.0:3000
    en_echec: list[str]  # services en échec


# Supervision : l'état d'une machine lu par SSH en lecture seule, son historique, les alertes et le journal.
class Disque(BaseModel):
    point: str  # point de montage
    type: str
    taille_ko: int
    utilise_ko: int
    pourcent: int


class Interface(BaseModel):
    nom: str
    etat: str  # up, down, unknown
    vitesse_mbs: int | None = None
    adresses: list[str] = Field(default_factory=list)
    rx_octets: int = 0
    tx_octets: int = 0


class Port(BaseModel):
    adresse: str  # ex. 0.0.0.0:22
    processus: str | None = None


class Gpu(BaseModel):
    index: int
    nom: str
    utilisation: int
    memoire_utilisee_mio: int
    memoire_totale_mio: int
    temperature: int | None = None


class MiseAJour(BaseModel):
    paquet: str
    version: str = ""
    securite: bool = False


class Systeme(BaseModel):
    """Ce qu'on sait d'une machine à un instant : système, charge, disques, réseau, logiciels."""

    machine_id: str
    lu_le: str
    os: str = ""
    noyau: str = ""
    uptime_s: int = 0
    charge: list[float] = Field(default_factory=list)  # 1, 5 et 15 min
    coeurs: int = 0
    cpu: float = 0  # % sur la dernière seconde
    memoire_totale_ko: int = 0
    memoire_dispo_ko: int = 0
    ram: float = 0  # % utilisé
    disques: list[Disque] = Field(default_factory=list)
    interfaces: list[Interface] = Field(default_factory=list)
    ports: list[Port] = Field(default_factory=list)
    gpus: list[Gpu] = Field(default_factory=list)
    mises_a_jour: list[MiseAJour] = Field(default_factory=list)
    redemarrage_requis: bool = False
    en_echec: list[str] = Field(default_factory=list)  # unités systemd en échec
    logiciels: dict[str, str] = Field(default_factory=dict)  # nom : version lue


class EtatMachine(BaseModel):
    """Dernière lecture d'une machine supervisée : son système, ou l'erreur qui l'a empêchée."""

    machine_id: str
    joignable: bool
    systeme: Systeme | None = None
    erreur: str | None = None
    injoignable_depuis: str | None = None
    lu_le: str | None = None


class Mesure(BaseModel):
    ts: str
    cpu: float
    ram: float
    disque: float  # le disque le plus plein, en %
    rx_octets: int = 0
    tx_octets: int = 0


class Alerte(BaseModel):
    id: str  # stable : machine:règle:objet, pour la mettre en sourdine
    gravite: str  # crit, warn, info
    machine_id: str
    titre: str
    detail: str = ""
    depuis: str | None = None
    sourdine_jusqu_a: str | None = None


class Sourdine(BaseModel):
    heures: int = Field(default=24, ge=1, le=24 * 30)


class EntreeJournal(BaseModel):
    """Une action lancée sur une machine, par la personne, par Claude ou par l'app."""

    id: int
    ts: str
    qui: str
    machine_id: str
    action: str
    statut: str  # en_cours, ok, erreur
    sortie: str = ""
    session_id: str | None = None
    fin: str | None = None


class ActionMiseAJour(BaseModel):
    securite_seulement: bool = False


# Équipe Claude d'un serveur : une session dédiée par domaine, avec ses skills, son contexte et sa mémoire.
DOMAINE = r"^(reseau|logiciels|monitoring|stockage|graphe)$"
SKILL = r"^[A-Za-z0-9][A-Za-z0-9:_-]{0,63}$"


class MembreEquipe(BaseModel):
    serveur_id: str
    domaine: str
    titre: str
    session_id: str | None = None  # la session dédiée ouverte (la dernière), s'il y en a une
    skills: list[str] = Field(default_factory=list)
    contexte: str = ""
    memoire: str = ""


class MembreReglages(BaseModel):
    skills: list[Annotated[str, Field(pattern=SKILL)]] | None = Field(default=None, max_length=30)
    contexte: str | None = Field(default=None, max_length=10_000)
    memoire: str | None = Field(default=None, max_length=20_000)


class MembreOuvrir(BaseModel):
    message: str | None = Field(default=None, max_length=20_000)


VERIFICATION = r"^(secrets|permissions|ports|cles-ssh|comptes|mises-a-jour|protection|claude-remote)$"


class DiagnosticSecurite(BaseModel):
    """Lancer le diagnostic de sécurité d'une machine : les vérifications choisies et une demande en plus."""

    machine_id: str
    verifications: list[Annotated[str, Field(pattern=VERIFICATION)]] = Field(min_length=1, max_length=8)
    message: str | None = Field(default=None, max_length=4000)


class VerificationSecurite(BaseModel):
    id: str
    titre: str
    detail: str


class Securite(BaseModel):
    """Ce que propose la rubrique Sécurité : les vérifications, l'agent et les skills qui les portent."""

    verifications: list[VerificationSecurite]
    agent: str
    skills: list[str]


class Cloture(BaseModel):
    """Clore une session : son compte rendu, et ce que deviennent ses sous-sessions encore ouvertes."""

    compte_rendu: str = Field(default="", max_length=20_000)
    enfants: str = Field(default="clore", pattern=r"^(clore|rattacher)$")  # rattacher : à la session parente
    memoire: str | None = Field(default=None, pattern=DOMAINE)  # ajouter le compte rendu à ce membre de l'équipe


# Atelier d'un serveur : ses agents, ses skills et sa documentation Claude Code (dans son ~/.claude).
NOM_ATELIER = r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$"


class AtelierItem(BaseModel):
    nom: str
    contenu: str


class Atelier(BaseModel):
    agents: list[AtelierItem]
    skills: list[AtelierItem]
    documentation: str


class AtelierTexte(BaseModel):
    contenu: str = Field(max_length=200_000)


class AtelierDemande(BaseModel):
    """Faire modifier un élément de l'atelier par le Claude du serveur lui-même."""

    genre: str = Field(pattern=r"^(agents|skills|documentation)$")
    nom: str | None = Field(default=None, pattern=NOM_ATELIER)
    consigne: str = Field(min_length=1, max_length=10_000)


# Catalogue « Plugins et skills » : ce qui peut s'installer sur les machines, et où c'est installé.
GENRE_CATALOGUE = r"^(skills|agents|plugins)$"
# Un plugin Claude Code : `nom` ou `nom@marché`.
PLUGIN_ID = r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}(@[A-Za-z0-9][A-Za-z0-9._-]{0,63})?$"
# Dossier d'installation : absolu, sans « .. » (vérifié aussi côté accès).
DOSSIER_INSTALLATION = r"^/[A-Za-z0-9._/-]{0,200}$"


class CatalogueElement(BaseModel):
    """Une skill ou un agent gardé dans le catalogue de l'app, prêt à installer."""

    genre: str = Field(pattern=r"^(skills|agents)$")
    nom: str = Field(pattern=NOM_ATELIER)
    description: str = ""
    version: str | None = None
    source: str = "projet"  # « projet » (écrit ici) ou la machine d'où il a été importé
    contenu: str
    maj: str | None = None


class CatalogueTexte(BaseModel):
    contenu: str = Field(min_length=1, max_length=200_000)
    source: str = Field(default="projet", max_length=64)


class PluginDispo(BaseModel):
    """Un plugin proposé par les marchés connus de Claude Code sur le nœud de contact."""

    id: str
    nom: str
    description: str = ""
    marche: str | None = None
    version: str | None = None


class Catalogue(BaseModel):
    elements: list[CatalogueElement]
    plugins: list[PluginDispo]
    erreur_plugins: str | None = None  # Claude Code absent ou marchés illisibles : le reste marche quand même


class Installe(BaseModel):
    nom: str
    version: str | None = None
    dossier: str  # « ~ » pour le ~/.claude du compte, sinon le dossier du projet


class PluginInstalle(BaseModel):
    id: str
    version: str | None = None
    scope: str | None = None
    actif: bool = True


class Inventaire(BaseModel):
    """Ce qui est installé sur une machine : skills et agents (avec leur dossier), plugins."""

    skills: list[Installe] = Field(default_factory=list)
    agents: list[Installe] = Field(default_factory=list)
    plugins: list[PluginInstalle] = Field(default_factory=list)
    erreur_plugins: str | None = None


class InstallationLot(BaseModel):
    """Installer un élément du catalogue (ou un plugin) sur plusieurs machines d'un coup."""

    genre: str = Field(pattern=GENRE_CATALOGUE)
    nom: str = Field(min_length=1, max_length=130)
    machines: list[str] = Field(min_length=1, max_length=200)
    dossier: str | None = Field(default=None, pattern=DOSSIER_INSTALLATION)


# Une clé publique OpenSSH sur une ligne : type, base64, commentaire facultatif.
CLE_PUBLIQUE = (
    r"^(ssh-(ed25519|rsa|dss)|ecdsa-sha2-nistp(256|384|521)|sk-(ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com)"
    r" [A-Za-z0-9+/]+=*( [^\r\n]{0,200})?$"
)
NOM_CLE = r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$"


class CleTexte(BaseModel):
    publique: str = Field(pattern=CLE_PUBLIQUE, max_length=4096)


class CleSsh(BaseModel):
    """Une clé publique gardée par l'app, à installer sur les machines (la sienne, celle d'un collègue…).
    Seule la partie publique est gardée : jamais de clé privée."""

    nom: str = Field(pattern=NOM_CLE)
    publique: str
    empreinte: str
    maj: str | None = None


class CleMachine(BaseModel):
    """Une ligne de ~/.ssh/authorized_keys d'une machine, reconnue si c'est la clé de l'app ou une de la banque."""

    empreinte: str
    type: str
    commentaire: str
    nom: str | None = None  # « app », le nom d'une clé de la banque, ou None si inconnue


class ClesLot(BaseModel):
    machines: list[str] = Field(min_length=1, max_length=200)


class ResultatInstallation(BaseModel):
    machine_id: str
    ok: bool
    erreur: str | None = None


class Variante(BaseModel):
    """Ce qu'un serveur ajoute à un agent commun."""

    serveur: str
    consignes: str
    noeuds: bool = False  # appliquée aussi aux nœuds du serveur
    maj: str | None = None


class AgentCommun(BaseModel):
    nom: str
    description: str = ""
    version: str | None = None
    contenu: str
    variantes: list[Variante]


class VarianteTexte(BaseModel):
    consignes: str = Field(max_length=50_000)
    noeuds: bool = False


class VarianteDemande(BaseModel):
    consigne: str = Field(min_length=1, max_length=10_000)


class PrincipalCreate(BaseModel):
    """Mettre en place la session principale d'un coup : sur le nœud de contact, avec une consigne par défaut."""

    prompt: str | None = Field(default=None, max_length=20_000)
    cwd: str | None = Field(default=None, max_length=1024)
    reglages: Reglages = Field(default_factory=Reglages)


class SessionCreate(BaseModel):
    kind: SessionKind
    machine_id: str
    prompt: str = Field(min_length=1, max_length=20_000)
    title: str | None = Field(default=None, max_length=120)
    parent_id: str | None = None
    cwd: str = Field(default="~", max_length=1024)  # « ~ » : le dossier personnel de la machine où tourne Claude
    permission_mode: str = Field(default="default", pattern=r"^(default|plan|acceptEdits)$")
    # Pour un nœud : Claude tourne par défaut sur son serveur, qui agit par SSH ; True = sur le nœud lui-même.
    on_node: bool = False
    reglages: Reglages = Field(default_factory=Reglages)


class ReglagesUpdate(BaseModel):
    """Changer le modèle ou l'effort d'une session ouverte. Un champ absent ne change pas ; `null` revient au
    réglage par défaut de Claude Code."""

    model: str | None = Field(default=None, pattern=MODELE)
    effort: str | None = Field(default=None, pattern=EFFORT)


class MessageCreate(BaseModel):
    text: str = Field(min_length=1, max_length=20_000)


class ForkCreate(BaseModel):
    prompt: str | None = Field(default=None, max_length=20_000)
    title: str | None = Field(default=None, max_length=120)


class SessionNode(Session):
    """Une session avec ses enfants, pour dessiner l'arbre."""

    children: list[SessionNode] = Field(default_factory=list)
    # Ce qui s'est passé dans la session, pour la vue d'ensemble : sous-agents lancés (Agent/Task), skills
    # utilisées, nombre d'appels d'outils et demandes d'accord en attente.
    agents: list[str] = Field(default_factory=list)
    skills: list[str] = Field(default_factory=list)
    outils: int = 0
    en_attente: int = 0
    tokens: int = 0  # consommés par cette session seule (entrée, cache, sortie), depuis le début


class ApprovalDecision(StrEnum):
    APPROVED = "approved"
    DENIED = "denied"


class Approval(BaseModel):
    """Une demande d'accord : lancer une sous-session (kind « launch ») ou utiliser un outil (kind « tool »)."""

    id: int
    session_id: str  # la session qui demande
    kind: str
    details: dict[str, Any]
    decision: ApprovalDecision | None = None
    created_session_id: str | None = None  # la sous-session lancée, si acceptée
    created_at: str
    decided_at: str | None = None


class ApprovalAnswer(BaseModel):
    decision: ApprovalDecision
    # Pour une sous-session : la personne peut changer le modèle et l'effort proposés avant de la lancer.
    reglages: ReglagesUpdate | None = None


# --- tâches d'un environnement ----------------------------------------------------------
# Trois catégories ont un comportement : « maintenant » part à la création, « repetitive » repart toute seule à
# intervalle régulier, « attente » se lance à la main. Toute autre catégorie (choisie par la personne) se lance
# à la main, comme « attente ».
MAINTENANT, REPETITIVE, ATTENTE = "maintenant", "repetitive", "attente"
CATEGORIE = r"^[\w][\w '-]{0,39}$"
INTERVALLE_MIN, INTERVALLE_MAX = 5, 7 * 24 * 60  # minutes


class Tache(BaseModel):
    """Une tâche d'un environnement : chaque exécution est une session à part, avec le modèle et l'effort choisis
    pour elle (un petit modèle suffit souvent), et ses tokens comptés."""

    id: str
    serveur_id: str  # l'environnement : le serveur et ses nœuds
    machine_id: str  # où elle s'exécute : le serveur ou l'un de ses nœuds
    titre: str
    consigne: str
    categorie: str
    intervalle_min: int | None = None  # tâche répétitive : toutes les N minutes
    actif: bool = True  # une tâche répétitive en pause ne repart plus toute seule
    model: str | None = None
    effort: str | None = None
    prochaine: str | None = None  # tâche répétitive : prochain départ prévu
    creee_le: str


class Execution(BaseModel):
    session_id: str
    status: SessionStatus
    created_at: str
    tokens: int = 0


class TacheVue(Tache):
    executions: list[Execution] = Field(default_factory=list)  # les plus récentes d'abord
    tokens: int = 0  # toutes exécutions confondues


class TacheCreate(BaseModel):
    machine_id: str
    titre: str = Field(min_length=1, max_length=120)
    consigne: str = Field(min_length=1, max_length=20_000)
    categorie: str = Field(default=ATTENTE, pattern=CATEGORIE)
    intervalle_min: int | None = Field(default=None, ge=INTERVALLE_MIN, le=INTERVALLE_MAX)
    model: str | None = Field(default=None, pattern=MODELE)
    effort: str | None = Field(default=None, pattern=EFFORT)


class TacheUpdate(BaseModel):
    """Un champ absent ne change pas."""

    titre: str | None = Field(default=None, min_length=1, max_length=120)
    consigne: str | None = Field(default=None, min_length=1, max_length=20_000)
    categorie: str | None = Field(default=None, pattern=CATEGORIE)
    intervalle_min: int | None = Field(default=None, ge=INTERVALLE_MIN, le=INTERVALLE_MAX)
    actif: bool | None = None
    model: str | None = Field(default=None, pattern=MODELE)
    effort: str | None = Field(default=None, pattern=EFFORT)
