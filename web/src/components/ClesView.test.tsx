import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "../api";
import { machines } from "../fixtures";
import type { Cles } from "../types";
import { ClesView, joignables } from "./ClesView";

const PUB = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIK0 ali@poste";
const cles: Cles = {
  app: { publique: "ssh-ed25519 AAAAapp claude-remote", empreinte: "SHA256:app" },
  banque: [{ nom: "ali-poste", publique: PUB, empreinte: "SHA256:ali", maj: "2026-11-28T00:00:00Z" }],
};

afterEach(() => vi.restoreAllMocks());

test("ne garde que les machines jointes par SSH", () => {
  expect(joignables(machines).map((m) => m.id)).not.toContain("main");
});

test("montre la banque, les clés d'une machine, et installe une clé sur plusieurs machines", async () => {
  vi.spyOn(api, "cles").mockResolvedValue(cles);
  vi.spyOn(api, "clesMachine").mockResolvedValue([
    { empreinte: "SHA256:app", type: "ssh-ed25519", commentaire: "claude-remote", nom: "app" },
    { empreinte: "SHA256:x", type: "ssh-rsa", commentaire: "vieux", nom: null },
  ]);
  const installer = vi.spyOn(api, "installerCle").mockResolvedValue([{ machine_id: "worker-1", ok: true, erreur: null }]);
  render(<ClesView machines={machines} />);

  expect(await screen.findByText("SHA256:ali")).toBeInTheDocument();
  const table = await screen.findByRole("table", { name: "Clés autorisées" });
  expect(within(table).getByText("clé de l'app")).toBeInTheDocument();
  expect(within(table).getByText("inconnue")).toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "Installer ou retirer…" }));
  const groupe = screen.getByRole("group", { name: "Machines pour ali-poste" });
  await userEvent.click(within(groupe).getByLabelText("worker-1"));
  await userEvent.click(screen.getByRole("button", { name: "Installer sur 1 machine" }));
  expect(installer).toHaveBeenCalledWith("ali-poste", ["worker-1"]);
  expect(await screen.findByText("fait")).toBeInTheDocument();
});

test("ajoute une clé à la banque et refuse un nom invalide", async () => {
  vi.spyOn(api, "cles").mockResolvedValue({ ...cles, banque: [] });
  vi.spyOn(api, "clesMachine").mockResolvedValue([]);
  const save = vi.spyOn(api, "saveCle").mockResolvedValue(cles.banque[0]!);
  render(<ClesView machines={machines} />);
  const form = await screen.findByRole("form", { name: "Ajouter une clé" });
  await userEvent.type(within(form).getByLabelText("Nom"), "mauvais nom");
  await userEvent.type(within(form).getByLabelText(/Clé publique/), PUB);
  await userEvent.click(within(form).getByRole("button", { name: "Ajouter à la banque" }));
  expect(save).not.toHaveBeenCalled();
  expect(within(form).getByText(/Nom : lettres/)).toBeInTheDocument();

  await userEvent.clear(within(form).getByLabelText("Nom"));
  await userEvent.type(within(form).getByLabelText("Nom"), "ali-poste");
  await userEvent.click(within(form).getByRole("button", { name: "Ajouter à la banque" }));
  expect(save).toHaveBeenCalledWith("ali-poste", PUB);
});
