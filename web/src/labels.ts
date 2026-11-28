import type { Machine, PermissionMode, SessionKind, SessionStatus } from "./types";

export const KIND: Record<SessionKind, string> = {
  principal: "session principale",
  sub: "sous-session",
  fork: "fork",
  independent: "session indépendante",
};

export const KIND_SHORT: Record<SessionKind, string> = { principal: "", sub: "sous", fork: "fork", independent: "indép." };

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
