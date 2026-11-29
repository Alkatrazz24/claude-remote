import { render, screen } from "@testing-library/react";
import { api } from "../api";
import type { Session, SessionNode } from "../types";
import { Activite, findNode } from "./Activite";

const base = { kind: "sub", machine_id: "m", parent_id: null, cwd: "/", permission_mode: "default", status: "done", fork_point: null, sdk_session_id: null, created_at: "", updated_at: null } as const;
const node = (id: string, children: SessionNode[] = [], extra: Partial<SessionNode> = {}): SessionNode => ({
  ...base,
  id,
  title: id,
  children,
  agents: [],
  skills: [],
  outils: 0,
  en_attente: 0,
  ...extra,
});

afterEach(() => vi.restoreAllMocks());

test("trouve une sous-session au fond de l'arbre", () => {
  expect(findNode([node("a", [node("b", [node("c")])])], "c")?.id).toBe("c");
  expect(findNode([node("a")], "z")).toBeUndefined();
});

test("montre les réglages et ce que la session a utilisé", async () => {
  vi.spyOn(api, "tree").mockResolvedValue([
    node("p", [node("s", [], { agents: ["stockage", "stockage", "general-purpose"], skills: ["atelier:zfs"], outils: 12, en_attente: 1 })]),
  ]);
  const s: Session = { ...base, id: "s", title: "s", reglages: { model: "opus", effort: "high", consignes: "Prudence.", atelier: false } };
  render(<Activite s={s} />);
  expect(await screen.findByText("stockage, general-purpose")).toBeInTheDocument();
  expect(screen.getByText("atelier:zfs")).toBeInTheDocument();
  expect(screen.getByText("12 appels · 1 accord en attente")).toBeInTheDocument();
  expect(screen.getByText("opus")).toBeInTheDocument(); // alias : affiché tel quel
  expect(screen.getByText("élevé")).toBeInTheDocument();
  expect(screen.getByText("non chargé")).toBeInTheDocument();
  expect(screen.getByText("Prudence.")).toBeInTheDocument();
});

test("tokens de la session et total avec ses sous-sessions", async () => {
  vi.spyOn(api, "tree").mockResolvedValue([
    node("p", [node("s", [node("f", [], { tokens: 500 })], { tokens: 2_000 }), node("t", [], { tokens: 1_000 })], { tokens: 40_000 }),
  ]);
  render(<Activite s={{ ...base, id: "p", title: "p" }} />);
  expect(await screen.findByText("40 k · 43,5 k avec 3 sous-sessions")).toBeInTheDocument();
});
