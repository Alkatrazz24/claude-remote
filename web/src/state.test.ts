import { ev, session } from "./fixtures";
import { hasGap, initialState, mergeEvents, reducer } from "./state";

test("les événements sont fusionnés sans doublon et dans l'ordre", () => {
  const a = [ev(1, "user_message", {}), ev(2, "assistant_message", {})];
  const merged = mergeEvents(a, [ev(3, "tool", {}), ev(2, "assistant_message", { text: "x" })]);
  expect(merged.map((e) => e.seq)).toEqual([1, 2, 3]);
  expect(merged[1]!.payload).toEqual({ text: "x" });
});

test("un trou dans les numéros est repéré", () => {
  expect(hasGap([ev(1, "user_message", {}), ev(2, "tool", {})])).toBe(false);
  expect(hasGap([ev(1, "user_message", {}), ev(3, "tool", {})])).toBe(true);
});

test("un événement d'une session jamais ouverte est ignoré (chargée plus tard)", () => {
  const s = reducer(initialState, { type: "event", event: ev(1, "user_message", {}, "x") });
  expect(s.events).toEqual({});
});

test("une session mise à jour remplace l'ancienne", () => {
  let s = reducer(initialState, { type: "loaded", machines: [], sessions: [session({ id: "a" })] });
  s = reducer(s, { type: "session", session: session({ id: "a", status: "running" }) });
  expect(s.sessions.a!.status).toBe("running");
  expect(s.ready).toBe(true);
});

test("la réponse de création ne remplace pas un état plus récent reçu en direct", () => {
  let s = reducer(initialState, { type: "loaded", machines: [], sessions: [] });
  s = reducer(s, { type: "session", session: session({ id: "a", status: "error" }) }); // par le WebSocket
  s = reducer(s, { type: "session", session: session({ id: "a", status: "running" }), ifMissing: true }); // réponse HTTP
  expect(s.sessions.a!.status).toBe("error");
  s = reducer(s, { type: "session", session: session({ id: "b", status: "running" }), ifMissing: true });
  expect(s.sessions.b!.status).toBe("running");
});

test("les propositions en attente sont suivies, même pour une session pas encore ouverte", () => {
  let s = reducer(initialState, { type: "event", event: ev(1, "launch_request", { approval_id: 4 }, "p") });
  expect(s.pending).toEqual({ 4: "p" });
  s = reducer(s, { type: "event", event: ev(2, "launch_decision", { approval_id: 4, decision: "denied" }, "p") });
  expect(s.pending).toEqual({});
});

test("les demandes d'accord d'outil sont suivies aussi", () => {
  let s = reducer(initialState, { type: "event", event: ev(1, "permission_request", { approval_id: 7 }, "x") });
  expect(s.pending).toEqual({ 7: "x" });
  s = reducer(s, { type: "event", event: ev(2, "permission_decision", { approval_id: 7, decision: "approved" }, "x") });
  expect(s.pending).toEqual({});
});
