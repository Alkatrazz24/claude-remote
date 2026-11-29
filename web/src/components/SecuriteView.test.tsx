import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "../api";
import { machines, session } from "../fixtures";
import type { Securite } from "../types";
import { ToastProvider } from "./bits";
import { SecuriteView } from "./SecuriteView";

const offre: Securite = {
  verifications: [
    { id: "secrets", titre: "Fuites et secrets exposés", detail: "fichiers .env…" },
    { id: "cles-ssh", titre: "Clés SSH", detail: "types faibles…" },
  ],
  agent: "securite",
  skills: ["cles-ssh"],
};

afterEach(() => vi.restoreAllMocks());

test("lance le diagnostic du poste avec les vérifications cochées, et liste les précédents", async () => {
  vi.spyOn(api, "securite").mockResolvedValue(offre);
  vi.spyOn(api, "inventaire").mockResolvedValue({ skills: [], agents: [{ nom: "securite", version: "1.0.0", dossier: "~" }], plugins: [], erreur_plugins: null });
  const s = session({ id: "d1", title: "Diagnostic sécurité · main" });
  const diag = vi.spyOn(api, "diagnostic").mockResolvedValue(s);
  const onCreated = vi.fn();
  render(
    <ToastProvider>
      <SecuriteView machines={machines} sessions={[s, session({ id: "x" })]} tab="diagnostic" onCreated={onCreated} />
    </ToastProvider>,
  );

  expect(await screen.findByLabelText(/Fuites et secrets exposés/)).toBeChecked();
  expect(screen.getByRole("combobox", { name: "Machine à diagnostiquer" })).toHaveValue("main"); // le poste d'abord
  expect(screen.getByText(/la machine la plus exposée/)).toBeInTheDocument();
  expect(await screen.findByText("absent")).toBeInTheDocument(); // la skill manque, l'agent est là
  expect(screen.getByRole("button", { name: "Installer sur main" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "main" })).toHaveAttribute("href", "#/session/d1");

  await userEvent.click(screen.getByLabelText(/Clés SSH/));
  await userEvent.type(screen.getByLabelText("Précisions pour Claude"), "surtout ~/projets");
  await userEvent.click(screen.getByRole("button", { name: "Lancer le diagnostic" }));
  expect(diag).toHaveBeenCalledWith("main", ["secrets"], "surtout ~/projets");
  expect(onCreated).toHaveBeenCalledWith(s);
});

test("l'onglet Clés SSH montre les clés", async () => {
  vi.spyOn(api, "cles").mockResolvedValue({ app: { publique: "ssh-ed25519 AAAA app", empreinte: "SHA256:app" }, banque: [] });
  render(
    <ToastProvider>
      <SecuriteView machines={machines} sessions={[]} tab="cles" onCreated={vi.fn()} />
    </ToastProvider>,
  );
  expect(await screen.findByText("SHA256:app")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Clés SSH" })).toHaveAttribute("aria-current", "page");
});
