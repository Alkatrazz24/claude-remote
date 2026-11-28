import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "../api";
import { session } from "../fixtures";
import { Nettoyer, SupprimerSession, descendantes } from "./SupprimerSession";

afterEach(() => vi.restoreAllMocks());

const p = session({ id: "p", title: "Principale" });
const f = session({ id: "f", parent_id: "p", kind: "fork" });
const g = session({ id: "g", parent_id: "f", kind: "sub" });

test("trouve toutes les sessions qui partent d'une session", () => {
  expect(descendantes("p", [p, f, g]).map((s) => s.id)).toEqual(["f", "g"]);
});

test("demande confirmation, annonce les sessions emportées, puis supprime", async () => {
  const del = vi.spyOn(api, "deleteSession").mockResolvedValue({ supprimees: ["p", "f", "g"] });
  const onDeleted = vi.fn();
  render(<SupprimerSession s={p} sessions={[p, f, g]} onDeleted={onDeleted} />);
  await userEvent.click(screen.getByRole("button", { name: "Supprimer" }));
  expect(screen.getByText(/et 2 sessions qui en partent/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Oui, supprimer" }));
  expect(del).toHaveBeenCalledWith("p");
  expect(onDeleted).toHaveBeenCalledWith(["p", "f", "g"]);
});

test("refuse pendant un tour en cours dans la descendance", () => {
  render(<SupprimerSession s={p} sessions={[p, f, { ...g, status: "running" }]} onDeleted={vi.fn()} />);
  expect(screen.getByRole("button", { name: "Supprimer" })).toBeDisabled();
});

test("nettoie plusieurs sessions sans redemander celles déjà parties avec leur parente", async () => {
  const del = vi.spyOn(api, "deleteSession").mockResolvedValue({ supprimees: ["p", "f", "g"] });
  const onDeleted = vi.fn();
  render(<Nettoyer sessions={[p, f, g]} onDeleted={onDeleted} />);
  await userEvent.click(screen.getByText("Nettoyer les sessions"));
  await userEvent.click(screen.getByLabelText(/Principale/));
  await userEvent.click(screen.getByLabelText(/^g/));
  await userEvent.click(screen.getByRole("button", { name: "Supprimer la sélection (2)" }));
  expect(del).toHaveBeenCalledTimes(1);
  expect(onDeleted).toHaveBeenCalledWith(["p", "f", "g"]);
});
