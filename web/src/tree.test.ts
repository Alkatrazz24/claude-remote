import { session } from "./fixtures";
import { envDeSession, lanePath, layoutTree, treeOrder } from "./tree";
import type { Machine } from "./types";

const t = (m: number) => `2026-11-27T10:${String(m).padStart(2, "0")}:00+00:00`;

const tree = [
  session({ id: "p", kind: "principal", created_at: t(0), updated_at: t(9), status: "running" }),
  session({ id: "raid", kind: "sub", parent_id: "p", created_at: t(2), updated_at: t(5), status: "done" }),
  session({ id: "vk", kind: "fork", parent_id: "gpu", created_at: t(6), updated_at: t(7), machine_id: "worker-1" }),
  session({ id: "gpu", kind: "sub", parent_id: "p", created_at: t(3), updated_at: t(8), machine_id: "worker-1" }),
  session({ id: "solo", created_at: t(4), updated_at: t(4), status: "done" }),
];

test("l'ordre suit l'arbre, chaque enfant sous son parent", () => {
  expect(treeOrder(tree).map((o) => `${o.session.id}:${o.depth}`)).toEqual(["p:0", "raid:1", "gpu:1", "vk:2", "solo:0"]);
});

test("un parent inconnu ne fait pas disparaître la session", () => {
  const orphan = session({ id: "o", kind: "fork", parent_id: "effacée" });
  expect(treeOrder([orphan]).map((o) => o.session.id)).toEqual(["o"]);
});

test("les lignes partent du parent et finissent à la dernière activité", () => {
  const { lanes, ticks } = layoutTree(tree);
  const byId = Object.fromEntries(lanes.map((l) => [l.session.id, l]));
  expect(byId.raid!.parentRow).toBe(byId.p!.row);
  expect(byId.vk!.parentRow).toBe(byId.gpu!.row);
  expect(byId.vk!.dashed).toBe(true);
  expect(byId.raid!.dashed).toBe(false);
  // Ouverte → jusqu'à « maintenant » ; terminée → s'arrête à sa dernière activité.
  const now = ticks.at(-1)!;
  expect(now.now).toBe(true);
  expect(byId.p!.x1).toBe(now.x);
  expect(byId.raid!.x1).toBeLessThan(now.x);
  // Les enfants commencent après leur parent.
  expect(byId.raid!.x0).toBeGreaterThan(byId.p!.x0);
  expect(byId.vk!.x0).toBeGreaterThan(byId.gpu!.x0);
});

test("le chemin d'une sous-session part de la ligne du parent", () => {
  const { lanes } = layoutTree(tree);
  const raid = lanes.find((l) => l.session.id === "raid")!;
  expect(lanePath(raid)).toMatch(/^M\d+(\.\d+)? 28 C/); // y du parent (ligne 0) = 28
  const root = lanes.find((l) => l.session.id === "p")!;
  expect(lanePath(root)).toMatch(/^M[\d.]+ 28 L[\d.]+ 28$/);
});

test("les étiquettes d'heure ne se répètent pas", () => {
  const { ticks } = layoutTree(tree, () => "10:00");
  expect(ticks.map((x) => x.label)).toEqual(["10:00", "maintenant"]);
});

test("un arbre vide ne casse rien", () => {
  const l = layoutTree([]);
  expect(l.lanes).toEqual([]);
  expect(l.height).toBe(0);
});

test("une session appartient à l'environnement de sa machine, ou de celle où tourne Claude", () => {
  const ms = [
    { id: "poste", name: "poste", role: "contact" },
    { id: "a", name: "a", role: "relay", kind: "serveur" },
    { id: "n", name: "n", role: "relay", kind: "noeud", parent_id: "a" },
  ] as Machine[];
  expect(envDeSession(session({ id: "1", machine_id: "n" }), ms)).toBe("a");
  expect(envDeSession(session({ id: "2", machine_id: "a" }), ms)).toBe("a");
  expect(envDeSession(session({ id: "3", machine_id: "poste" }), ms)).toBeNull();
  expect(envDeSession(session({ id: "4", machine_id: "effacée", runs_on: "a" }), ms)).toBe("a");
});
