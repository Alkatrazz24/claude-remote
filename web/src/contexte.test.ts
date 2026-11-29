import { pourcent, resumeContexte, tokens } from "./contexte";
import type { SessionEvent } from "./types";

const ev = (seq: number, type: SessionEvent["type"], payload: Record<string, unknown>): SessionEvent => ({
  session_id: "s",
  seq,
  type,
  payload,
  created_at: "2026-11-29T10:00:00Z",
});
const tour = (seq: number, occupe: number, extra: Record<string, unknown> = {}) =>
  ev(seq, "contexte", { modele: "claude-sonnet-5-5", occupe, fenetre: 200_000, entree: 10, sortie: 100, cache_lu: 1000, cache_cree: 50, ...extra });

test("additionne les tours et garde la fenêtre du dernier", () => {
  const r = resumeContexte([ev(1, "user_message", { text: "x" }), tour(2, 40_000, { cout_usd: 0.1 }), tour(3, 50_000, { cout_usd: 0.2 })]);
  expect(r.tours).toBe(2);
  expect([r.entree, r.sortie, r.cacheLu, r.cacheCree]).toEqual([20, 200, 2000, 100]);
  expect(r.coutUsd).toBeCloseTo(0.3);
  expect(r.dernier).toEqual({ modele: "claude-sonnet-5-5", occupe: 50_000, fenetre: 200_000 });
  expect(pourcent(r.dernier)).toBe(25);
});

test("relève les compactions ; la fenêtre est inconnue jusqu'au tour suivant", () => {
  const r = resumeContexte([tour(1, 180_000), ev(2, "compaction", { declencheur: "auto", avant: 180_000 })]);
  expect(r.compactions).toEqual([{ seq: 2, quand: "2026-11-29T10:00:00Z", declencheur: "auto", avant: 180_000 }]);
  expect(r.dernier?.occupe).toBe(0);
  expect(resumeContexte(undefined)).toMatchObject({ dernier: null, tours: 0, coutUsd: null });
  expect(pourcent({ modele: null, occupe: 5, fenetre: 0 })).toBeNull();
});

test("écrit les tokens lisiblement", () => {
  expect(tokens(950)).toBe("950");
  expect(tokens(41_212)).toBe("41,2 k");
  expect(tokens(1_000_000)).toBe("1 M");
});
