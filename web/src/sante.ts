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

/** Le genre d'une alerte, sans la machine : « securite », « redemarrage », « echec:nginx », « disque:/data »… */
export function genreAlerte(a: Alerte): string {
  const i = a.id.indexOf(":");
  return i < 0 ? a.id : a.id.slice(i + 1);
}

/** Regroupe le même problème vu sur plusieurs machines (openssl à mettre à jour partout : une seule ligne). */
export function grouper(alertes: Alerte[]): Alerte[][] {
  const groupes = new Map<string, Alerte[]>();
  for (const a of alertes) {
    const cle = `${genreAlerte(a)}|${a.gravite}|${a.detail}`;
    groupes.set(cle, [...(groupes.get(cle) ?? []), a]);
  }
  return [...groupes.values()];
}

/** Titre d'un groupe : celui de l'alerte si elle est seule, sinon le problème sans le nom de la machine. */
export function titreGroupe(groupe: Alerte[]): string {
  const [a] = groupe;
  if (!a) return "";
  if (groupe.length === 1) return a.titre;
  const [genre = "", objet = ""] = genreAlerte(a).split(/:(.*)/);
  const titres: Record<string, string> = {
    securite: "Mises à jour de sécurité",
    redemarrage: "Redémarrage requis",
    injoignable: "Machines injoignables",
    echec: `${objet} en échec`,
    disque: `Disque ${objet} presque plein`,
  };
  return titres[genre] ?? a.titre;
}

/** Ce qui demande la personne maintenant : alertes actives (groupées), demandes d'accord, actions en échec récentes. */
export type ATraiter =
  | { genre: "alerte"; alertes: Alerte[] }
  | { genre: "accord"; approval: Approval }
  | { genre: "echec"; entree: EntreeJournal };

export function aTraiter(alertes: Alerte[], accords: Approval[], journal: EntreeJournal[], maintenant = Date.now()): ATraiter[] {
  const jour = 24 * 3600 * 1000;
  const actives = alertes.filter((a) => !a.sourdine_jusqu_a);
  const groupes = (crit: boolean) =>
    grouper(actives.filter((a) => (a.gravite === "crit") === crit)).map((g) => ({ genre: "alerte" as const, alertes: g }));
  return [
    ...groupes(true),
    ...accords.map((approval) => ({ genre: "accord" as const, approval })),
    ...journal
      .filter((e) => e.statut === "erreur" && maintenant - Date.parse(e.ts) < jour)
      .map((entree) => ({ genre: "echec" as const, entree })),
    ...groupes(false),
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
