// Miroir des modèles du serveur (claude_remote/models.py).

export type MachineRole = "contact" | "relay";
export type MachineKind = "serveur" | "noeud";
export type SessionKind = "principal" | "sub" | "fork" | "independent" | "app";
export type SessionStatus = "running" | "waiting_approval" | "waiting_input" | "paused" | "done" | "error";
export type EventType =
  | "user_message"
  | "assistant_message"
  | "tool"
  | "tool_result"
  | "result"
  | "status"
  | "error"
  | "launch_request"
  | "launch_decision"
  | "permission_request"
  | "permission_decision"
  | "cloture"
  | "reglages" // modèle ou effort changé en cours de session
  | "contexte" // fin d'un tour : fenêtre de contexte et tokens
  | "compaction"; // l'historique a été résumé pour libérer la fenêtre
export type PermissionMode = "default" | "plan" | "acceptEdits";

export interface Machine {
  id: string;
  name: string;
  role: MachineRole;
  ssh_target: string | null;
  ssh_via?: string | null; // rebond SSH : le nœud est joint en passant par cette machine
  kind?: MachineKind | null; // serveur ou nœud ; vide pour le nœud de contact
  parent_id?: string | null; // le serveur d'un nœud
  claude_code_version: string | null;
  /** Claude Code connecté sur la machine au dernier test ; null ou absent si on ne sait pas. */
  claude_connecte?: boolean | null;
  last_seen?: string | null;
}

export interface MachineCreate {
  id: string;
  name: string;
  kind: MachineKind;
  ssh_target: string;
  parent_id?: string | null;
}

export interface MachineCheck {
  ok: boolean;
  claude_remote: string | null;
  claude_code: string | null;
  /** `claude auth status` : connecté ou non (null si Claude Code manque ou ne sait pas le dire). */
  claude_connecte?: boolean | null;
  /** « abonnement », « clé d'API »… */
  claude_methode?: string | null;
  erreur: string | null;
}

/** Ce que le terminal de l'interface lance à la place d'un shell. */
export type TerminalAction = "connexion" | "installer-claude";

export interface Session {
  id: string;
  title: string;
  kind: SessionKind;
  machine_id: string;
  parent_id: string | null;
  cwd: string;
  permission_mode: PermissionMode;
  status: SessionStatus;
  fork_point: number | null;
  sdk_session_id: string | null;
  /** Machine où tourne Claude quand ce n'est pas la machine visée : le serveur d'un nœud, qui agit par SSH. */
  runs_on?: string | null;
  reglages?: Reglages;
  /** La tâche d'environnement dont cette session est une exécution. */
  tache_id?: string | null;
  created_at: string;
  updated_at: string | null;
}

export interface SessionEvent {
  session_id: string;
  seq: number;
  type: EventType;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface SessionCreate {
  kind: SessionKind;
  machine_id: string;
  prompt: string;
  parent_id?: string | null;
  cwd?: string;
  permission_mode?: PermissionMode;
  title?: string;
  /** Pour un nœud : Claude sur le nœud lui-même plutôt que sur son serveur. */
  on_node?: boolean;
  reglages?: Partial<Reglages>;
}

/** Personnalisation d'une session : modèle, effort, consignes ajoutées au prompt système, et chargement de
 * l'atelier de la machine où tourne Claude (agents et skills de son ~/.claude, son CLAUDE.md). */
export interface Reglages {
  model: string | null;
  effort: "low" | "medium" | "high" | "xhigh" | "max" | null;
  consignes: string | null;
  atelier: boolean;
}

/** Une session de l'arbre (`/api/sessions/tree`), avec ce qui s'y est passé. */
export interface SessionNode extends Session {
  children: SessionNode[];
  /** Sous-agents lancés (outil Agent/Task), par leur type ; « general-purpose » sans type précisé. */
  agents: string[];
  /** Skills utilisées (outil Skill). */
  skills: string[];
  /** Nombre d'appels d'outils. */
  outils: number;
  /** Demandes d'accord en attente. */
  en_attente: number;
  /** Tokens consommés par cette session seule (entrée, cache, sortie) depuis le début. */
  tokens?: number;
}

export type LiveMessage =
  | { type: "session"; session: Session }
  | { type: "event"; event: SessionEvent }
  | { type: "sessions_deleted"; ids: string[] }
  | { type: "etat"; etat: EtatMachine }
  | { type: "journal"; entree: EntreeJournal };

// Supervision : l'état de chaque serveur et nœud, relevé par SSH en lecture seule toutes les minutes.
export interface Disque {
  point: string;
  type: string;
  taille_ko: number;
  utilise_ko: number;
  pourcent: number;
}

export interface Interface {
  nom: string;
  etat: string;
  vitesse_mbs: number | null;
  adresses: string[];
  rx_octets: number;
  tx_octets: number;
}

export interface Gpu {
  index: number;
  nom: string;
  utilisation: number;
  memoire_utilisee_mio: number;
  memoire_totale_mio: number;
  temperature: number | null;
}

export interface Systeme {
  machine_id: string;
  lu_le: string;
  os: string;
  noyau: string;
  uptime_s: number;
  charge: number[];
  coeurs: number;
  cpu: number;
  memoire_totale_ko: number;
  memoire_dispo_ko: number;
  ram: number;
  disques: Disque[];
  interfaces: Interface[];
  ports: { adresse: string; processus: string | null }[];
  gpus: Gpu[];
  mises_a_jour: { paquet: string; version: string; securite: boolean }[];
  redemarrage_requis: boolean;
  en_echec: string[];
  logiciels: Record<string, string>;
}

export interface EtatMachine {
  machine_id: string;
  joignable: boolean;
  systeme: Systeme | null;
  erreur: string | null;
  injoignable_depuis: string | null;
  lu_le: string | null;
}

export interface Mesure {
  ts: string;
  cpu: number;
  ram: number;
  disque: number;
  rx_octets: number;
  tx_octets: number;
}

export type Gravite = "crit" | "warn" | "info";

export interface Alerte {
  id: string;
  gravite: Gravite;
  machine_id: string;
  titre: string;
  detail: string;
  depuis: string | null;
  sourdine_jusqu_a: string | null;
}

export interface EntreeJournal {
  id: number;
  ts: string;
  qui: string;
  machine_id: string;
  action: string;
  statut: "en_cours" | "ok" | "erreur";
  sortie: string;
  session_id: string | null;
  fin: string | null;
}

export const ACTIVE: ReadonlySet<SessionStatus> = new Set(["running", "waiting_approval", "waiting_input"]);

export interface Approval {
  id: number;
  session_id: string;
  kind: string;
  details: Record<string, unknown>;
  decision: "approved" | "denied" | null;
  created_session_id: string | null;
  created_at: string;
  decided_at: string | null;
}

/** Atelier d'une machine : `agents` = ~/.claude/agents/<nom>.md, `skills` = ~/.claude/skills/<nom>/SKILL.md,
 * `documentation` = ~/.claude/CLAUDE.md. `contenu` est le fichier entier, frontmatter compris. */
export type AtelierGenre = "agents" | "skills";

export interface AtelierItem {
  nom: string;
  contenu: string;
}

export interface Atelier {
  agents: AtelierItem[];
  skills: AtelierItem[];
  documentation: string;
}

/** Un service systemd. `etat` : enabled, disabled, static… ; `actif` : active, inactive, failed… */
export interface Service {
  nom: string;
  etat: string | null;
  actif: string;
  detail: string | null;
  description: string;
  /** Nom lisible s'il fait partie des services suivis (Grafana, Prometheus…). */
  connu: string | null;
}

export interface Conteneur {
  moteur: string;
  nom: string;
  image: string;
  statut: string;
}

export interface Services {
  /** false : pas de systemd sur la machine ; `services` est alors vide. */
  systemd: boolean;
  services: Service[];
  conteneurs: Conteneur[];
  ports: string[];
  en_echec: string[];
}

// --- Catalogue « Plugins et skills » ---
export type GenreCatalogue = "skills" | "agents" | "plugins";

export interface CatalogueElement {
  genre: "skills" | "agents";
  nom: string;
  description: string;
  version: string | null;
  /** « projet » (écrit dans l'app) ou la machine d'où il a été importé. */
  source: string;
  contenu: string;
  maj: string | null;
}

export interface PluginDispo {
  id: string;
  nom: string;
  description: string;
  marche: string | null;
  version: string | null;
}

export interface Catalogue {
  elements: CatalogueElement[];
  plugins: PluginDispo[];
  erreur_plugins: string | null;
}

export interface Installe {
  nom: string;
  version: string | null;
  /** « ~ » : le ~/.claude du compte ; sinon le dossier du projet. */
  dossier: string;
}

export interface PluginInstalle {
  id: string;
  version: string | null;
  scope: string | null;
  actif: boolean;
}

export interface Inventaire {
  skills: Installe[];
  agents: Installe[];
  plugins: PluginInstalle[];
  erreur_plugins: string | null;
}

export interface ResultatInstallation {
  machine_id: string;
  ok: boolean;
  erreur: string | null;
}

// --- Agents communs et variantes par serveur ---
export interface Variante {
  serveur: string;
  consignes: string;
  /** Posée aussi sur les nœuds du serveur. */
  noeuds: boolean;
  maj: string | null;
}

export interface AgentCommun {
  nom: string;
  description: string;
  version: string | null;
  contenu: string;
  variantes: Variante[];
}

/** Une clé publique gardée par l'app (jamais de clé privée). */
export interface CleSsh {
  nom: string;
  publique: string;
  empreinte: string;
  maj?: string | null;
}

export interface Cles {
  app: { publique: string; empreinte: string };
  banque: CleSsh[];
}

/** Une ligne de ~/.ssh/authorized_keys d'une machine. `nom` : « app », une clé de la banque, ou null si inconnue. */
export interface CleMachine {
  empreinte: string;
  type: string;
  commentaire: string;
  nom: string | null;
}

// Équipe Claude d'un serveur : une session dédiée par domaine, avec ses skills, son contexte et sa mémoire.
export type Domaine = "reseau" | "logiciels" | "monitoring" | "stockage" | "graphe";

export interface MembreEquipe {
  serveur_id: string;
  domaine: Domaine;
  titre: string;
  session_id: string | null;
  skills: string[];
  contexte: string;
  memoire: string;
}

/** Une vérification du diagnostic de sécurité (fuites, permissions, ports, clés SSH…). */
export interface VerificationSecurite {
  id: string;
  titre: string;
  detail: string;
}

/** La rubrique Sécurité : les vérifications proposées, l'agent et les skills qui les portent. */
export interface Securite {
  verifications: VerificationSecurite[];
  agent: string;
  skills: string[];
}

/** Catégories d'une tâche qui ont un comportement ; toute autre (choisie par la personne) se lance à la main. */
export type CategorieConnue = "maintenant" | "repetitive" | "attente";

export interface Tache {
  id: string;
  serveur_id: string;
  machine_id: string;
  titre: string;
  consigne: string;
  categorie: string;
  intervalle_min: number | null;
  actif: boolean;
  model: string | null;
  effort: string | null;
  prochaine: string | null;
  creee_le: string;
}

export interface TacheVue extends Tache {
  /** Les plus récentes d'abord. */
  executions: { session_id: string; status: SessionStatus; created_at: string; tokens: number }[];
  tokens: number;
}

export type TacheCreate = Pick<Tache, "machine_id" | "titre" | "consigne" | "categorie" | "intervalle_min" | "model" | "effort">;
