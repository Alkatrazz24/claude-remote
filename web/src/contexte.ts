// Contexte d'une session, relu dans ses événements : remplissage de la fenêtre après chaque tour (comme
// `/context` dans Claude Code), tokens consommés depuis le début, et moments où l'historique a été compacté.
import type { SessionEvent } from "./types";

export interface EtatContexte {
  modele: string | null; // le modèle qui a réellement servi le dernier tour
  occupe: number; // tokens dans la fenêtre après le dernier tour
  fenetre: number; // taille de la fenêtre (0 si inconnue)
}

export interface Compaction {
  seq: number;
  quand: string;
  declencheur: string; // « auto » ou « manual »
  avant: number; // tokens dans la fenêtre juste avant
}

export interface ResumeContexte {
  dernier: EtatContexte | null;
  tours: number;
  entree: number;
  sortie: number;
  cacheLu: number;
  cacheCree: number;
  coutUsd: number | null; // équivalent au prix de l'API, informatif : l'abonnement ne facture pas au token
  compactions: Compaction[];
}

const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

export function resumeContexte(events: SessionEvent[] | undefined): ResumeContexte {
  const r: ResumeContexte = { dernier: null, tours: 0, entree: 0, sortie: 0, cacheLu: 0, cacheCree: 0, coutUsd: null, compactions: [] };
  for (const e of events ?? []) {
    const p = e.payload;
    if (e.type === "contexte") {
      r.tours += 1;
      r.entree += n(p.entree);
      r.sortie += n(p.sortie);
      r.cacheLu += n(p.cache_lu);
      r.cacheCree += n(p.cache_cree);
      if (typeof p.cout_usd === "number") r.coutUsd = (r.coutUsd ?? 0) + p.cout_usd;
      r.dernier = { modele: typeof p.modele === "string" ? p.modele : null, occupe: n(p.occupe), fenetre: n(p.fenetre) };
    } else if (e.type === "compaction") {
      r.compactions.push({ seq: e.seq, quand: e.created_at, declencheur: String(p.declencheur ?? "auto"), avant: n(p.avant) });
      // Juste après une compaction, on ne sait pas encore ce qui reste : le tour suivant le dira.
      if (r.dernier) r.dernier = { ...r.dernier, occupe: 0 };
    }
  }
  return r;
}

/** Part de la fenêtre occupée, de 0 à 100 (null si la taille de la fenêtre est inconnue). */
export function pourcent(d: EtatContexte | null): number | null {
  if (!d || !d.fenetre) return null;
  return Math.min(100, Math.round((d.occupe / d.fenetre) * 100));
}

/** 950 → « 950 », 41 212 → « 41,2 k », 1 000 000 → « 1 M ». */
export function tokens(v: number): string {
  const f = (x: number) => x.toLocaleString("fr-FR", { maximumFractionDigits: 1 });
  if (v >= 1_000_000) return `${f(v / 1_000_000)} M`;
  if (v >= 1_000) return `${f(v / 1_000)} k`;
  return String(v);
}
