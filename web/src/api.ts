import type {
  Alerte,
  Approval,
  Atelier,
  Domaine,
  EntreeJournal,
  MembreEquipe,
  EtatMachine,
  Mesure,
  AtelierGenre,
  AtelierItem,
  AgentCommun,
  Catalogue,
  CatalogueElement,
  GenreCatalogue,
  Inventaire,
  Machine,
  ResultatInstallation,
  Cles,
  CleSsh,
  CleMachine,
  Variante,
  TerminalAction,
  MachineCheck,
  MachineCreate,
  Reglages,
  Services,
  Securite,
  Session,
  SessionCreate,
  SessionEvent,
  SessionNode,
  Tache,
  TacheCreate,
  TacheVue,
} from "./types";

/** Préfixe des appels. Servie par le mode client (`/s/<serveur>/`), l'interface parle à ce serveur-là ;
 * servie par le serveur lui-même, elle parle à la racine. */
export function basePath(pathname: string = location.pathname): string {
  const m = /^\/s\/([a-z0-9][a-z0-9-]*)(\/|$)/.exec(pathname);
  return m ? `/s/${m[1]}` : "";
}

export const BASE = basePath();

/** Clé du mot de passe d'un serveur. Derrière le mode client, tous les serveurs partagent la même origine :
 * chacun a donc la sienne. */
export function tokenKey(serveur?: string): string {
  return serveur ? `claude-remote-token:${serveur}` : "claude-remote-token";
}

const TOKEN_KEY = tokenKey(BASE ? BASE.slice(3) : undefined);

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* stockage indisponible : il faudra retaper le mot de passe */
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) {
    let detail = r.statusText;
    try {
      const j = (await r.json()) as { detail?: unknown };
      if (typeof j.detail === "string") detail = j.detail;
      else if (Array.isArray(j.detail)) detail = "demande invalide";
    } catch {
      /* corps vide */
    }
    throw new ApiError(r.status, detail);
  }
  if (r.status === 204) return undefined as T;
  return (await r.json()) as T;
}

export const api = {
  health: () => call<{ status: string; version: string; auth: boolean }>("GET", "/api/health"),
  machines: () => call<Machine[]>("GET", "/api/machines"),
  addMachine: (data: MachineCreate) => call<Machine>("POST", "/api/machines", data),
  deleteMachine: (id: string) => call<void>("DELETE", `/api/machines/${id}`),
  testMachine: (id: string) => call<MachineCheck>("POST", `/api/machines/${id}/test`),
  // Clé publique SSH de l'app, à poser soi-même sur une machine.
  cle: () => call<{ publique: string }>("GET", "/api/cle"),
  /** Sans mot de passe (nœud) : la clé est posée depuis son serveur, avec les clés du serveur. */
  installKey: (id: string, password?: string) => call<void>("POST", `/api/machines/${id}/cle`, password ? { password } : {}),
  // Clés SSH : celle de l'app, la banque de clés publiques, et ce qu'il y a sur chaque machine.
  cles: () => call<Cles>("GET", "/api/cles"),
  saveCle: (nom: string, publique: string) => call<CleSsh>("PUT", `/api/cles/${encodeURIComponent(nom)}`, { publique }),
  deleteCle: (nom: string) => call<void>("DELETE", `/api/cles/${encodeURIComponent(nom)}`),
  clesMachine: (id: string) => call<CleMachine[]>("GET", `/api/machines/${id}/cles`),
  installerCle: (nom: string, machines: string[]) =>
    call<ResultatInstallation[]>("POST", `/api/cles/${encodeURIComponent(nom)}/installer`, { machines }),
  retirerCle: (nom: string, machines: string[]) =>
    call<ResultatInstallation[]>("POST", `/api/cles/${encodeURIComponent(nom)}/retirer`, { machines }),
  sessions: () => call<Session[]>("GET", "/api/sessions"),
  events: (id: string, after = 0) => call<SessionEvent[]>("GET", `/api/sessions/${id}/events?after=${after}`),
  create: (data: SessionCreate) => call<Session>("POST", "/api/sessions", data),
  tree: () => call<SessionNode[]>("GET", "/api/sessions/tree"),
  deleteSession: (id: string) => call<{ supprimees: string[] }>("DELETE", `/api/sessions/${id}`),
  // Session principale sur le nœud de contact, mise en place d'un coup (ou celle déjà ouverte).
  principal: (data: { prompt?: string; cwd?: string; reglages?: Partial<Reglages> } = {}) =>
    call<Session>("POST", "/api/principal", data),
  // Session « Claude Remote » : ne gère que l'app, dans son dépôt (ou celle déjà ouverte).
  app: () => call<Session>("POST", "/api/app"),
  /** Modèle ou effort, à tout moment : vaut à partir du message suivant ; null revient au défaut. */
  regler: (id: string, data: Partial<Pick<Reglages, "model" | "effort">>) =>
    call<Session>("PATCH", `/api/sessions/${id}/reglages`, data),
  send: (id: string, text: string) => call<Session>("POST", `/api/sessions/${id}/messages`, { text }),
  approvals: (pending = false) => call<Approval[]>("GET", `/api/approvals${pending ? "?pending=true" : ""}`),
  /** `reglages` : pour une sous-session, le modèle ou l'effort changés sur la carte avant de la lancer. */
  decide: (id: number, decision: "approved" | "denied", reglages?: Partial<Pick<Reglages, "model" | "effort">>) =>
    call<Approval>("POST", `/api/approvals/${id}`, reglages ? { decision, reglages } : { decision }),
  // Services systemd, conteneurs et ports en écoute d'une machine (lecture seule, par SSH).
  services: (id: string) => call<Services>("GET", `/api/machines/${id}/services`),
  // Agents, skills et documentation Claude Code d'un serveur ou d'un nœud (dans son ~/.claude, par SFTP).
  atelier: (id: string) => call<Atelier>("GET", `/api/machines/${id}/atelier`),
  // La mémoire que Claude Code a écrite sur la machine (~/.claude/projects/*/memory/*.md), en lecture seule.
  memoire: (id: string) => call<AtelierItem[]>("GET", `/api/machines/${id}/memoire`),
  saveAtelier: (id: string, genre: AtelierGenre, nom: string, contenu: string) =>
    call<void>("PUT", `/api/machines/${id}/atelier/${genre}/${encodeURIComponent(nom)}`, { contenu }),
  deleteAtelier: (id: string, genre: AtelierGenre, nom: string) =>
    call<void>("DELETE", `/api/machines/${id}/atelier/${genre}/${encodeURIComponent(nom)}`),
  saveDocumentation: (id: string, contenu: string) =>
    call<void>("PUT", `/api/machines/${id}/atelier/documentation`, { contenu }),
  askAtelier: (id: string, genre: AtelierGenre | "documentation", nom: string | null, consigne: string) =>
    call<Session>("POST", `/api/machines/${id}/atelier/demande`, { genre, nom, consigne }),
  // Catalogue « Plugins et skills » : la banque de l'app, ce qui est installé où, l'installation en lot.
  catalogue: () => call<Catalogue>("GET", "/api/catalogue"),
  saveCatalogue: (genre: "skills" | "agents", nom: string, contenu: string) =>
    call<CatalogueElement>("PUT", `/api/catalogue/${genre}/${encodeURIComponent(nom)}`, { contenu }),
  deleteCatalogue: (genre: "skills" | "agents", nom: string) =>
    call<void>("DELETE", `/api/catalogue/${genre}/${encodeURIComponent(nom)}`),
  importCatalogue: (genre: "skills" | "agents", nom: string, machineId: string) =>
    call<CatalogueElement>("POST", `/api/catalogue/${genre}/${encodeURIComponent(nom)}/importer/${machineId}`),
  // Agents communs et leurs variantes par serveur (posées sur le serveur, et ses nœuds si demandé).
  agents: () => call<AgentCommun[]>("GET", "/api/agents"),
  saveVariante: (nom: string, serveur: string, consignes: string, noeuds: boolean) =>
    call<ResultatInstallation[]>("PUT", `/api/agents/${encodeURIComponent(nom)}/variantes/${serveur}`, { consignes, noeuds }),
  deleteVariante: (nom: string, serveur: string) =>
    call<ResultatInstallation[]>("DELETE", `/api/agents/${encodeURIComponent(nom)}/variantes/${serveur}`),
  appliquerAgent: (nom: string) => call<ResultatInstallation[]>("POST", `/api/agents/${encodeURIComponent(nom)}/appliquer`),
  relireVariante: (nom: string, serveur: string) =>
    call<Variante>("POST", `/api/agents/${encodeURIComponent(nom)}/variantes/${serveur}/relire`),
  demandeVariante: (nom: string, serveur: string, consigne: string) =>
    call<Session>("POST", `/api/agents/${encodeURIComponent(nom)}/variantes/${serveur}/demande`, { consigne }),
  inventaire: (id: string) => call<Inventaire>("GET", `/api/machines/${id}/inventaire`),
  installer: (genre: GenreCatalogue, nom: string, machines: string[], dossier: string | null) =>
    call<ResultatInstallation[]>("POST", "/api/catalogue/installer", { genre, nom, machines, dossier }),
  // Supervision : état relevé des machines, historique, alertes, actions suivies dans le journal.
  etats: () => call<EtatMachine[]>("GET", "/api/etats"),
  systeme: (id: string) => call<EtatMachine>("GET", `/api/machines/${id}/systeme`),
  mesures: (id: string, periode: "1h" | "24h" | "7j") => call<Mesure[]>("GET", `/api/machines/${id}/mesures?periode=${periode}`),
  alertes: () => call<Alerte[]>("GET", "/api/alertes"),
  sourdine: (id: string, heures: number) =>
    call<void>("POST", `/api/alertes/${encodeURIComponent(id)}/sourdine`, { heures }),
  leverSourdine: (id: string) => call<void>("DELETE", `/api/alertes/${encodeURIComponent(id)}/sourdine`),
  journal: (machine?: string) => call<EntreeJournal[]>("GET", `/api/journal${machine ? `?machine=${machine}` : ""}`),
  journaux: (id: string, unite?: string, lignes = 200) =>
    call<{ sortie: string }>(
      "GET",
      `/api/machines/${id}/journaux?lignes=${lignes}${unite ? `&unite=${encodeURIComponent(unite)}` : ""}`,
    ),
  service: (id: string, nom: string, action: "restart" | "start" | "stop") =>
    call<EntreeJournal>("POST", `/api/machines/${id}/services/${encodeURIComponent(nom)}/${action}`),
  conteneur: (id: string, nom: string, action: "restart" | "start" | "stop") =>
    call<EntreeJournal>("POST", `/api/machines/${id}/conteneurs/${encodeURIComponent(nom)}/${action}`),
  redemarrer: (id: string, heure?: string) =>
    call<EntreeJournal>("POST", `/api/machines/${id}/redemarrer${heure ? `?heure=${heure}` : ""}`),
  misesAJour: (id: string, securiteSeulement: boolean) =>
    call<EntreeJournal>("POST", `/api/machines/${id}/mises-a-jour`, { securite_seulement: securiteSeulement }),
  // Équipe Claude : sessions dédiées par domaine ; clôture et review ponytail d'une session.
  taches: (serveur: string) => call<TacheVue[]>("GET", `/api/env/${serveur}/taches`),
  creerTache: (serveur: string, data: TacheCreate) => call<Tache>("POST", `/api/env/${serveur}/taches`, data),
  modifierTache: (id: string, data: Partial<Omit<Tache, "id" | "serveur_id" | "machine_id" | "prochaine" | "creee_le">>) =>
    call<Tache>("PATCH", `/api/taches/${id}`, data),
  supprimerTache: (id: string) => call<void>("DELETE", `/api/taches/${id}`),
  lancerTache: (id: string) => call<Session>("POST", `/api/taches/${id}/lancer`),
  equipe: () => call<MembreEquipe[]>("GET", "/api/equipe"),
  saveMembre: (serveur: string, domaine: Domaine, data: Partial<Pick<MembreEquipe, "skills" | "contexte" | "memoire">>) =>
    call<MembreEquipe>("PUT", `/api/equipe/${serveur}/${domaine}`, data),
  ouvrirMembre: (serveur: string, domaine: Domaine, message?: string) =>
    call<Session>("POST", `/api/equipe/${serveur}/${domaine}/ouvrir`, message ? { message } : {}),
  clore: (id: string, data: { compte_rendu: string; enfants: "clore" | "rattacher"; memoire?: Domaine | null }) =>
    call<Session>("POST", `/api/sessions/${id}/clore`, data),
  review: (id: string) => call<Session>("POST", `/api/sessions/${id}/review`),
  // Sécurité : diagnostic d'une machine par Claude, en lecture seule (toute modification demande l'accord).
  securite: () => call<Securite>("GET", "/api/securite"),
  diagnostic: (machineId: string, verifications: string[], message?: string) =>
    call<Session>("POST", "/api/securite/diagnostic", { machine_id: machineId, verifications, ...(message ? { message } : {}) }),
  fork: (id: string, prompt?: string) => call<Session>("POST", `/api/sessions/${id}/fork`, prompt ? { prompt } : {}),
};

export function wsUrl(): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const token = getToken();
  return `${proto}//${location.host}${BASE}/ws${token ? `?t=${encodeURIComponent(token)}` : ""}`;
}

/** Canal du terminal de secours d'une machine, à la taille donnée (colonnes × lignes) ; avec `action`, la
 * connexion de Claude Code ou son installation à la place du shell (possible aussi sur le nœud de contact). */
export function terminalUrl(machineId: string, cols: number, rows: number, action?: TerminalAction): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const q = new URLSearchParams({ cols: String(cols), rows: String(rows) });
  if (action) q.set("action", action);
  const token = getToken();
  if (token) q.set("t", token);
  return `${proto}//${location.host}${BASE}/ws/terminal/${encodeURIComponent(machineId)}?${q}`;
}

/** Canal de l'installation de claude-remote sur une machine, sans interaction (sortie en direct). */
export function installerUrl(machineId: string, conteneur: boolean, dossier: string): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const q = new URLSearchParams();
  if (conteneur) q.set("conteneur", "true");
  else if (dossier) q.set("dossier", dossier);
  const token = getToken();
  if (token) q.set("t", token);
  return `${proto}//${location.host}${BASE}/ws/installer/${encodeURIComponent(machineId)}?${q}`;
}
