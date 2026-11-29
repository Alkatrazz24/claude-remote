import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../api";
import { resumeContexte } from "../contexte";
import { session } from "../fixtures";
import type { SessionEvent } from "../types";
import { ChoixModele, DetailContexte, JaugeContexte } from "./PiloteSession";
import { toItems } from "./Thread";

afterEach(() => vi.restoreAllMocks());

const ev = (seq: number, type: SessionEvent["type"], payload: Record<string, unknown>): SessionEvent => ({
  session_id: "s",
  seq,
  type,
  payload,
  created_at: "2026-11-29T10:00:00Z",
});
const events = [
  ev(1, "contexte", { modele: "claude-opus-5-5", occupe: 170_000, fenetre: 200_000, entree: 5, sortie: 900, cache_lu: 1, cache_cree: 2 }),
];

test("changer de modèle et d'effort en pleine session, même pendant un tour", async () => {
  const user = userEvent.setup();
  const regler = vi.spyOn(api, "regler").mockResolvedValue(session({ id: "s" }));
  render(<ChoixModele s={session({ id: "s", status: "running" })} ctx={resumeContexte(events)} />);
  expect(screen.getByRole("option", { name: "Par défaut (Opus 5.5)" })).toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText("Modèle de la session"), "Haiku 5.5");
  expect(regler).toHaveBeenLastCalledWith("s", { model: "claude-haiku-5-5" });
  await user.selectOptions(screen.getByLabelText("Effort de la session"), "Effort maximal");
  expect(regler).toHaveBeenLastCalledWith("s", { effort: "max" });
});

test("une session close ne change plus ; un modèle inconnu reste affiché", () => {
  render(<ChoixModele s={session({ id: "s", status: "done", reglages: { model: "opus", effort: null, consignes: null, atelier: true } })} ctx={resumeContexte([])} />);
  expect(screen.getByLabelText("Modèle de la session")).toBeDisabled();
  expect(screen.getByLabelText("Modèle de la session")).toHaveValue("opus");
});

test("la jauge et le détail du contexte", () => {
  const ctx = resumeContexte([...events, ev(2, "compaction", { declencheur: "manual", avant: 170_000 })]);
  const { container } = render(<JaugeContexte ctx={resumeContexte(events)} />);
  expect(screen.getByText("85 %")).toBeInTheDocument();
  expect(container.querySelector(".jauge.haute")).not.toBeNull();
  render(<DetailContexte ctx={ctx} />);
  expect(screen.getByText(/demandée, 170 k/)).toBeInTheDocument();
  expect(screen.getByText("900")).toBeInTheDocument();
});

test("le fil montre les changements de modèle et les compactions", () => {
  const items = toItems([
    ev(1, "reglages", { model: "claude-sonnet-5-5", effort: "low" }),
    ev(2, "compaction", { declencheur: "auto", avant: 160_000 }),
    ev(3, "contexte", { occupe: 1 }),
  ]);
  expect(items).toEqual([
    { kind: "repere", seq: 1, text: "Modèle : Sonnet 5.5 · effort faible, à partir du prochain message" },
    { kind: "repere", seq: 2, text: "Contexte compacté automatiquement : 160 k tokens résumés" },
  ]);
});
