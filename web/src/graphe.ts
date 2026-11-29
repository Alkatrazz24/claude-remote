import type { EtatMachine, Machine } from "./types";

/* Le graphe d'un cluster, tiré du dernier relevé : machines, services en écoute ou en échec, logiciels, skills. */

export type TypeNoeud = "machine" | "service" | "logiciel" | "skill";
export type TypeLien = "réseau" | "tourne sur" | "installé sur" | "skill de";

export interface Noeud {
  id: string;
  label: string;
  type: TypeNoeud;
  machine: string; // la machine qui le porte (elle-même pour une machine)
  panne: boolean;
}

export interface Lien {
  de: string;
  vers: string;
  type: TypeLien;
}

export interface Graphe {
  noeuds: Noeud[];
  liens: Lien[];
}

/** `serveur` en premier dans `machines` ; les skills sont celles de son équipe Claude. */
export function construire(machines: Machine[], etats: Record<string, EtatMachine>, skills: string[]): Graphe {
  const noeuds = new Map<string, Noeud>();
  const liens: Lien[] = [];
  const ajouter = (n: Noeud, lien?: Omit<Lien, "de">) => {
    if (noeuds.has(n.id)) return;
    noeuds.set(n.id, n);
    if (lien) liens.push({ de: n.id, ...lien });
  };
  const [serveur] = machines;
  for (const m of machines) {
    const e = etats[m.id];
    ajouter({ id: m.id, label: m.name, type: "machine", machine: m.id, panne: e ? !e.joignable : false });
    if (serveur && m !== serveur) liens.push({ de: m.id, vers: serveur.id, type: "réseau" });
    const s = e?.systeme;
    for (const p of s?.ports ?? [])
      if (p.processus) ajouter({ id: `${m.id}/${p.processus}`, label: p.processus, type: "service", machine: m.id, panne: false }, { vers: m.id, type: "tourne sur" });
    for (const u of s?.en_echec ?? []) {
      const nom = u.replace(/\.service$/, "");
      const id = `${m.id}/${nom}`;
      const deja = noeuds.get(id);
      if (deja) deja.panne = true;
      else ajouter({ id, label: nom, type: "service", machine: m.id, panne: true }, { vers: m.id, type: "tourne sur" });
    }
    for (const nom of Object.keys(s?.logiciels ?? {}))
      ajouter({ id: `${m.id}/logiciel:${nom}`, label: nom, type: "logiciel", machine: m.id, panne: false }, { vers: m.id, type: "installé sur" });
  }
  if (serveur)
    for (const sk of new Set(skills)) ajouter({ id: `skill:${sk}`, label: sk, type: "skill", machine: serveur.id, panne: false }, { vers: serveur.id, type: "skill de" });
  return { noeuds: [...noeuds.values()], liens };
}

export function voisins(g: Graphe, id: string): Set<string> {
  const s = new Set([id]);
  for (const l of g.liens) {
    if (l.de === id) s.add(l.vers);
    if (l.vers === id) s.add(l.de);
  }
  return s;
}

/** Ce qui casse si `id` tombe : il remonte les liens (un service tourne sur sa machine, un nœud passe par le serveur). */
export function dependants(g: Graphe, id: string): Set<string> {
  const s = new Set([id]);
  for (let grandit = true; grandit; ) {
    grandit = false;
    for (const l of g.liens)
      if (l.type !== "skill de" && s.has(l.vers) && !s.has(l.de)) {
        s.add(l.de);
        grandit = true;
      }
  }
  return s;
}

/** Le plus court chemin entre deux éléments, liens pris dans les deux sens ; vide s'il n'y en a pas. */
export function chemin(g: Graphe, a: string, b: string): Set<string> {
  const adj = new Map<string, string[]>();
  const relier = (x: string, y: string) => (adj.get(x) ?? adj.set(x, []).get(x)!).push(y);
  for (const l of g.liens) {
    relier(l.de, l.vers);
    relier(l.vers, l.de);
  }
  const prec = new Map<string, string | null>([[a, null]]);
  for (const file = [a]; file.length; ) {
    const x = file.shift()!;
    if (x === b) break;
    for (const y of adj.get(x) ?? [])
      if (!prec.has(y)) {
        prec.set(y, x);
        file.push(y);
      }
  }
  const p = new Set<string>();
  for (let x: string | null | undefined = prec.has(b) ? b : undefined; x != null; x = prec.get(x)) p.add(x);
  return p;
}

export function enPanne(g: Graphe): Set<string> {
  return new Set(g.noeuds.filter((n) => n.panne).map((n) => n.id));
}

export const L = 960;
export const H = 600;

/** Le serveur au centre, ses nœuds en cercle, ce que porte chaque machine en éventail autour d'elle. */
export function disposer(g: Graphe): Map<string, [number, number]> {
  const pos = new Map<string, [number, number]>();
  const cx = L / 2;
  const cy = H / 2;
  const machines = g.noeuds.filter((n) => n.type === "machine");
  const [centre, ...anneau] = machines;
  if (centre) pos.set(centre.id, [cx, cy]);
  anneau.forEach((m, i) => {
    const a = Math.PI + (i * 2 * Math.PI) / anneau.length; // en partant de la gauche : deux nœuds de part et d'autre
    pos.set(m.id, [cx + Math.cos(a) * 300, cy + Math.sin(a) * 190]);
  });
  const parMachine = new Map<string, Noeud[]>();
  for (const n of g.noeuds) if (n.type !== "machine") parMachine.set(n.machine, [...(parMachine.get(n.machine) ?? []), n]);
  for (const [m, liste] of parMachine) {
    const [hx, hy] = pos.get(m) ?? [cx, cy];
    const auCentre = m === centre?.id;
    const base = auCentre ? -Math.PI / 2 : Math.atan2(hy - cy, hx - cx);
    const ecart = auCentre ? (2 * Math.PI) / Math.max(liste.length, 1) : Math.min(0.45, 2.4 / Math.max(liste.length, 1));
    liste.forEach((n, i) => {
      const a = base + (auCentre ? i : i - (liste.length - 1) / 2) * ecart;
      const r = auCentre ? 95 + (i % 3) * 30 : 95 + (i % 2) * 32;
      pos.set(n.id, [Math.max(40, Math.min(L - 40, hx + Math.cos(a) * r)), Math.max(20, Math.min(H - 24, hy + Math.sin(a) * r * 0.85))]);
    });
  }
  return pos;
}
