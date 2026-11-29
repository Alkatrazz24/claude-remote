import { ACTIVE, type Machine, type Session } from "./types";

/** Sessions dans l'ordre de l'arbre (parcours en profondeur), avec leur profondeur. */
export function treeOrder(sessions: Session[]): { session: Session; depth: number }[] {
  const byParent = new Map<string | null, Session[]>();
  const ids = new Set(sessions.map((s) => s.id));
  for (const s of [...sessions].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    const key = s.parent_id && ids.has(s.parent_id) ? s.parent_id : null;
    byParent.set(key, [...(byParent.get(key) ?? []), s]);
  }
  const out: { session: Session; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const s of byParent.get(parent) ?? []) {
      out.push({ session: s, depth });
      walk(s.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export interface Lane {
  session: Session;
  row: number;
  depth: number;
  parentRow: number | null;
  x0: number; // début : création de la session (branche sur la ligne du parent)
  x1: number; // fin : dernière activité, ou « maintenant » si elle est encore ouverte
  dashed: boolean; // fork : historique copié
  live: boolean; // encore ouverte : la ligne va jusqu'à « maintenant »
}

export interface TreeLayout {
  lanes: Lane[];
  ticks: { x: number; label: string; now?: boolean }[];
  width: number;
  height: number;
}

export const X0 = 24;
export const ROW = 56;
const BRANCH = 32; // longueur horizontale de la courbe qui part du parent

/**
 * Place chaque session sur sa ligne. L'axe horizontal suit l'ordre des moments (création,
 * dernière activité) plutôt que l'heure exacte : deux minutes calmes ne prennent pas plus
 * de place que deux secondes, et l'arbre reste lisible.
 */
export function layoutTree(sessions: Session[], label: (iso: string) => string = (s) => s): TreeLayout {
  const order = treeOrder(sessions);
  const moments = [...new Set(sessions.flatMap((s) => [s.created_at, s.updated_at ?? s.created_at]))].sort();
  const nowIndex = moments.length; // une colonne de plus pour « maintenant »
  const dx = Math.max(34, Math.min(62, 640 / Math.max(nowIndex, 1)));
  const x = (i: number) => X0 + i * dx;
  const at = (iso: string) => x(moments.indexOf(iso));
  const rowOf = new Map(order.map((o, i) => [o.session.id, i]));

  const lanes: Lane[] = order.map(({ session: s, depth }, row) => {
    const live = ACTIVE.has(s.status);
    const parentRow = s.parent_id != null ? (rowOf.get(s.parent_id) ?? null) : null;
    const x0 = at(s.created_at);
    const end = live ? x(nowIndex) : at(s.updated_at ?? s.created_at);
    const x1 = Math.max(end, x0 + (parentRow != null ? BRANCH : 12));
    return { session: s, row, depth, parentRow, x0, x1, dashed: s.kind === "fork", live };
  });

  const ticks: TreeLayout["ticks"] = [];
  let last = "";
  moments.forEach((m, i) => {
    const l = label(m);
    if (l && l !== last) ticks.push({ x: x(i), label: l });
    last = l;
  });
  ticks.push({ x: x(nowIndex), label: "maintenant", now: true });

  const width = Math.max(x(nowIndex), ...lanes.map((l) => l.x1)) + 30;
  return { lanes, ticks, width, height: lanes.length * ROW };
}

export const rowY = (row: number) => ROW / 2 + row * ROW;

/** Chemin SVG d'une ligne : droite pour une racine, courbe depuis le parent sinon. */
export function lanePath(l: Lane): string {
  const y = rowY(l.row);
  if (l.parentRow == null) return `M${l.x0} ${y} L${l.x1} ${y}`;
  const py = rowY(l.parentRow);
  return `M${l.x0} ${py} C${l.x0 + 26} ${py} ${l.x0 + 6} ${y} ${l.x0 + BRANCH} ${y} L${l.x1} ${y}`;
}

/** L'environnement d'une session : celui de la machine visée, ou à défaut de la machine où tourne Claude ;
 * null hors de tout environnement (le nœud de contact, un relais sans serveur). */
export function envDeSession(s: Session, machines: Machine[]): string | null {
  for (const id of [s.machine_id, s.runs_on]) {
    const m = id ? machines.find((x) => x.id === id) : undefined;
    if (m?.kind === "serveur") return m.id;
    if (m?.kind === "noeud" && m.parent_id) return m.parent_id;
  }
  return null;
}
