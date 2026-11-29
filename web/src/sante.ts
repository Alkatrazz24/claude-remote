import type { Alerte, Approval, EntreeJournal, EtatMachine } from "./types";

/** Santé d'une machine, pour sa pastille : la pire alerte active, sinon ok, ou inconnue si jamais relevée. */
export type Sante = "crit" | "warn" | "ok" | "inconnu";

export function sante(machineId: string, etats: Record<string, EtatMachine>, alertes: Alerte[]): Sante {
  const actives = alertes.filter((a) => a.machine_id === machineId && !a.sourdine_jusqu_a);
  if (actives.some((a) => a.gravite === "crit")) return "crit";
  if (actives.some((a) => a.gravite === "warn")) return "warn";
  return etats[machineId] ? "ok" : "inconnu";
}

/** La pire santé d'un ensemble (un serveur et ses nœuds). */
export function pire(liste: Sante[]): Sante {
  for (const s of ["crit", "warn", "ok"] as const) if (liste.includes(s)) return s;
  return "inconnu";
}

export const COULEUR_SANTE: Record<Sante, string> = {
  crit: "var(--crit)",
  warn: "var(--warn)",
  ok: "var(--ok)",
  inconnu: "var(--idle)",
};

/** Ce qui demande la personne maintenant : alertes actives, demandes d'accord, actions en échec récentes. */
export type ATraiter =
  | { genre: "alerte"; alerte: Alerte }
  | { genre: "accord"; approval: Approval }
  | { genre: "echec"; entree: EntreeJournal };

export function aTraiter(alertes: Alerte[], accords: Approval[], journal: EntreeJournal[], maintenant = Date.now()): ATraiter[] {
  const jour = 24 * 3600 * 1000;
  return [
    ...alertes.filter((a) => !a.sourdine_jusqu_a && a.gravite === "crit").map((alerte) => ({ genre: "alerte" as const, alerte })),
    ...accords.map((approval) => ({ genre: "accord" as const, approval })),
    ...journal
      .filter((e) => e.statut === "erreur" && maintenant - Date.parse(e.ts) < jour)
      .map((entree) => ({ genre: "echec" as const, entree })),
    ...alertes.filter((a) => !a.sourdine_jusqu_a && a.gravite !== "crit").map((alerte) => ({ genre: "alerte" as const, alerte })),
  ];
}

export function octets(n: number): string {
  const u = ["o", "Ko", "Mo", "Go", "To", "Po"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`;
}

export function duree(secondes: number): string {
  const j = Math.floor(secondes / 86400);
  const h = Math.floor((secondes % 86400) / 3600);
  const m = Math.floor((secondes % 3600) / 60);
  if (j) return `${j} j ${h} h`;
  if (h) return `${h} h ${m} min`;
  return `${m} min`;
}

/** « il y a 3 min », à partir d'une date ISO. */
export function ilYa(iso: string | null | undefined, maintenant = Date.now()): string {
  if (!iso) return "jamais";
  const s = Math.max(0, Math.round((maintenant - Date.parse(iso)) / 1000));
  if (s < 60) return "à l'instant";
  return `il y a ${duree(s)}`;
}
