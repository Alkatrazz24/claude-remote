import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "../api";
import { etat, gpu, serveurA } from "../supervision.fixtures";
import { GrapheTab } from "./GrapheTab";

afterEach(() => vi.restoreAllMocks());

function rendre(onCreated = vi.fn()) {
  const e2 = etat("gpu-1");
  e2.systeme!.ports = [{ adresse: "0.0.0.0:11434", processus: "ollama" }];
  e2.systeme!.en_echec = ["dcgm.service"];
  render(<GrapheTab membres={[serveurA, gpu]} etats={{ "cluster-a": etat("cluster-a"), "gpu-1": e2 }} skills={["graphify"]} onCreated={onCreated} />);
  return onCreated;
}

test("un clic montre les liens de l'élément, et ce qui casse s'il tombe", () => {
  rendre();
  fireEvent.click(screen.getByRole("button", { name: "gpu-1 (machine)" }));
  expect(screen.getByText("Élément").parentElement).toHaveTextContent("← ollama tourne sur");
  fireEvent.click(screen.getByRole("button", { name: "Ce qui en dépend" }));
  expect(screen.getByRole("status")).toHaveTextContent("Si gpu-1 tombe : 2 élément(s) touché(s)");
  fireEvent.click(screen.getByRole("button", { name: "En panne ou injoignable" }));
  expect(screen.getByRole("status")).toHaveTextContent("1 élément(s) en panne");
});

test("chemin entre deux éléments : le second clic donne l'arrivée", () => {
  rendre();
  fireEvent.click(screen.getByRole("button", { name: "ollama (service)" }));
  fireEvent.click(screen.getByRole("button", { name: "Chemin jusqu'à…" }));
  fireEvent.click(screen.getByRole("button", { name: "graphify (skill)" }));
  expect(screen.getByRole("status")).toHaveTextContent("Chemin de ollama à graphify : 3 lien(s)");
});

test("les filtres cachent un type, et Demander ouvre le Claude Graphe", async () => {
  const s = { id: "g" } as never;
  const ouvrir = vi.spyOn(api, "ouvrirMembre").mockResolvedValue(s);
  const onCreated = rendre();
  fireEvent.click(screen.getByRole("button", { name: "Skills" }));
  expect(screen.queryByRole("button", { name: "graphify (skill)" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "dcgm (service, en panne)" }));
  fireEvent.click(screen.getByRole("button", { name: "✳ Demander au Claude Graphe" }));
  await vi.waitFor(() => expect(onCreated).toHaveBeenCalledWith(s));
  expect(ouvrir).toHaveBeenCalledWith("cluster-a", "graphe", expect.stringContaining("Explique le rôle de dcgm (service sur gpu-1)"));
});
