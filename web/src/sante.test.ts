import { alerte, entree, etat } from "./supervision.fixtures";
import { aTraiter, duree, grouper, ilYa, octets, pire, sante, titreGroupe } from "./sante";
import type { Approval } from "./types";
import { initialState, reducer } from "./state";

test("la santé d'une machine suit sa pire alerte active, la sourdine la fait taire", () => {
  const etats = { a: etat("a"), b: etat("b") };
  const alertes = [alerte("1", "a", "warn"), alerte("2", "a", "crit"), alerte("3", "b", "crit", "2999-01-01T00:00:00Z")];
  expect(sante("a", etats, alertes)).toBe("crit");
  expect(sante("b", etats, alertes)).toBe("ok");
  expect(sante("c", etats, alertes)).toBe("inconnu");
  expect(pire(["ok", "warn", "inconnu"])).toBe("warn");
  expect(pire(["inconnu"])).toBe("inconnu");
});

test("à traiter : critique d'abord, puis accords, échecs du jour, enfin le reste", () => {
  const accord = { id: 7, session_id: "s", kind: "tool", details: {}, decision: null, created_session_id: null, created_at: "", decided_at: null } as Approval;
  const vieux = entree(2, "erreur", "2000-01-01T00:00:00Z");
  const liste = aTraiter([alerte("w", "a"), alerte("c", "a", "crit"), alerte("m", "a", "crit", "2999-01-01")], [accord], [entree(1, "erreur"), vieux, entree(3)]);
  expect(liste.map((x) => x.genre)).toEqual(["alerte", "accord", "echec", "alerte"]);
  expect(liste[0]).toMatchObject({ alertes: [{ id: "c" }] });
});

test("le même problème sur plusieurs machines tient en une ligne", () => {
  const sec = (m: string) => ({ ...alerte(`${m}:securite`, m), titre: `1 mise(s) à jour de sécurité sur ${m}`, detail: "openssl" });
  const groupes = grouper([sec("a"), sec("b"), { ...alerte("a:redemarrage", "a"), detail: "noyau" }, { ...sec("c"), detail: "curl" }]);
  expect(groupes.map((g) => g.map((a) => a.machine_id))).toEqual([["a", "b"], ["a"], ["c"]]);
  expect(titreGroupe(groupes[0] ?? [])).toBe("Mises à jour de sécurité");
  expect(titreGroupe(groupes[2] ?? [])).toBe("1 mise(s) à jour de sécurité sur c");
  expect(titreGroupe([{ ...alerte("a:echec:nginx.service", "a"), detail: "" }, { ...alerte("b:echec:nginx.service", "b"), detail: "" }])).toBe(
    "nginx.service en échec",
  );
});

test("formats", () => {
  expect(octets(512)).toBe("512 o");
  expect(octets(1536)).toBe("1.5 Ko");
  expect(duree(90061)).toBe("1 j 1 h");
  expect(duree(125)).toBe("2 min");
  expect(ilYa(null)).toBe("jamais");
  expect(ilYa(new Date(Date.now() - 5000).toISOString())).toBe("à l'instant");
});

test("les états et le journal arrivent en direct", () => {
  let s = reducer(initialState, { type: "supervision", etats: [etat("a")], journal: [entree(1, "en_cours")] });
  s = reducer(s, { type: "etat", etat: etat("a", 99) });
  expect(s.etats.a?.systeme?.cpu).toBe(99);
  s = reducer(s, { type: "journal", entree: entree(2, "en_cours") });
  s = reducer(s, { type: "journal", entree: entree(1, "ok") });
  expect(s.journal.map((e) => [e.id, e.statut])).toEqual([[2, "en_cours"], [1, "ok"]]);
  expect(reducer(s, { type: "supervision", alertes: [] }).etats.a).toBeDefined(); // rien d'autre n'est effacé
});
