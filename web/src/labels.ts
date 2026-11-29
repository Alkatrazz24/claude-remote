import type { Machine, MachineCheck, PermissionMode, SessionKind, SessionStatus } from "./types";

export const KIND: Record<SessionKind, string> = {
  principal: "session principale",
  sub: "sous-session",
  fork: "fork",
  independent: "session indépendante",
  app: "session Claude Remote",
};

export const KIND_SHORT: Record<SessionKind, string> = { principal: "", sub: "sous", fork: "fork", independent: "indép.", app: "app" };

export const STATUS: Record<SessionStatus, { label: string; cls: string }> = {
  running: { label: "en cours", cls: "s-run" },
  waiting_approval: { label: "attend ton accord", cls: "s-wait" },
  waiting_input: { label: "attend ton message", cls: "s-idle" },
  paused: { label: "en pause", cls: "s-pause" },
  done: { label: "terminée", cls: "s-done" },
  error: { label: "en erreur", cls: "s-err" },
};

export const MODE: Record<PermissionMode, string> = {
  default: "Demander avant d'agir",
  plan: "Planifier seulement",
  acceptEdits: "Accepter les modifications dans le dossier de travail",
};

export const ROLE: Record<Machine["role"], string> = {
  contact: "nœud de contact",
  relay: "relais",
};

/** Le type affiché d'une machine : nœud de contact, serveur ou nœud. */
export function machineType(m: Machine): string {
  if (m.role === "contact") return "nœud de contact";
  if (m.kind === "serveur") return "serveur";
  if (m.kind === "noeud") return "nœud";
  return "relais";
}

// Une couleur stable par machine : le nœud de contact en premier, puis les relais dans l'ordre.
const PALETTE = ["var(--m1)", "var(--m2)", "var(--m3)", "var(--m4)"];
export function machineColor(machines: Machine[], id: string): string {
  const i = machines.findIndex((m) => m.id === id);
  return i < 0 ? "var(--idle)" : PALETTE[i % PALETTE.length]!;
}

export function hhmm(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}

/** Installe claude-remote (et Claude Code) sur la machine, en mode relais, sur l'hôte ou dans l'image :
 * root ou sudo. Se termine par Entrée, pour partir dès qu'elle est tapée dans le terminal. */
export function installCommand(conteneur = false): string {
  return (
    's=; [ "$(id -u)" = 0 ] || s=sudo; ' +
    "curl -fsSL https://raw.githubusercontent.com/Alkatrazz24/claude-remote/main/scripts/installer.sh" +
    ` | $s bash -s -- --relais${conteneur ? " --conteneur" : ""}\r`
  );
}

export interface EtatClaude {
  ok: boolean;
  text: string;
  /** Installé mais pas connecté (ou connecté avec une clé d'API) : proposer « Se connecter ». */
  aConnecter?: boolean;
}

/** L'état de Claude Code en une phrase, après un test de la machine. */
export function claudeState(r: MachineCheck): EtatClaude {
  if (!r.ok) return { ok: false, text: r.erreur ?? "machine injoignable" };
  if (!r.claude_code) return { ok: false, text: "Claude Code n'est pas installé sur cette machine." };
  if (r.claude_connecte === true && r.claude_methode === "clé d'API")
    return { ok: false, aConnecter: true, text: `Claude Code ${r.claude_code} est connecté avec une clé d'API : claude-remote demande ton abonnement.` };
  if (r.claude_connecte === true)
    return { ok: true, text: `Claude Code ${r.claude_code} est connecté${r.claude_methode ? ` (${r.claude_methode})` : ""}.` };
  if (r.claude_connecte === false) return { ok: false, aConnecter: true, text: `Claude Code ${r.claude_code} est installé mais pas connecté.` };
  return { ok: true, aConnecter: true, text: `Claude Code ${r.claude_code} est installé ; sa connexion n'a pas pu être vérifiée (version trop ancienne ?).` };
}

/** Les modèles proposés dans les sessions (ids actuels de Claude Code) ; « par défaut » : celui de Claude Code. */
export const MODELES: { id: string; nom: string; aide: string }[] = [
  { id: "claude-opus-5-5", nom: "Opus 5.5", aide: "le plus capable, pour le travail difficile" },
  { id: "claude-sonnet-5-5", nom: "Sonnet 5.5", aide: "rapide et solide, pour le quotidien" },
  { id: "claude-haiku-5-5", nom: "Haiku 5.5", aide: "le plus rapide et le plus léger" },
  { id: "claude-fable-5-2", nom: "Fable 5.2", aide: "la famille Fable" },
];

/** Nom lisible d'un modèle ; un id inconnu (alias, ancien modèle, variante [1m]) reste tel quel. */
export function nomModele(id: string | null | undefined): string {
  if (!id) return "par défaut";
  const base = id.replace(/\[1m\]$/, "");
  const m = MODELES.find((x) => x.id === base || base.startsWith(`${x.id}-`));
  return m ? `${m.nom}${base !== id ? " (1M)" : ""}` : id;
}

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export const EFFORTS: Record<Effort, string> = {
  low: "faible",
  medium: "moyen",
  high: "élevé",
  xhigh: "très élevé",
  max: "maximal",
};
