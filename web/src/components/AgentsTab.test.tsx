import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../api";
import type { AgentCommun, Machine, Session } from "../types";
import { AgentsTab } from "./AgentsTab";

const poste: Machine = { id: "poste", name: "poste", role: "contact", ssh_target: null, claude_code_version: "2.1.400" };
const s01: Machine = { id: "s01", name: "s01", role: "relay", kind: "serveur", ssh_target: "root@10.0.0.1", claude_code_version: "2.1.400" };
const s02: Machine = { id: "s02", name: "s02", role: "relay", kind: "serveur", ssh_target: "root@10.1.0.1", claude_code_version: "2.1.400" };
const reseau: AgentCommun = {
  nom: "reseau",
  description: "Switches, VLAN",
  version: null,
  contenu: "---\nname: reseau\n---\nVérifier les liens.",
  variantes: [{ serveur: "s01", consignes: "VLAN 10 : serveurs.", noeuds: true, maj: null }],
};

afterEach(() => vi.restoreAllMocks());

test("une variante hérite de l'agent commun et ajoute ses indications", async () => {
  vi.spyOn(api, "agents").mockResolvedValue([reseau]);
  const save = vi.spyOn(api, "saveVariante").mockResolvedValue([{ machine_id: "s02", ok: true, erreur: null }]);
  const demande = vi.spyOn(api, "demandeVariante").mockResolvedValue({ id: "x" } as Session);
  const onCreated = vi.fn();
  render(<AgentsTab machines={[poste, s01, s02]} onCreated={onCreated} />);

  expect(await screen.findByText("reseau · s01", { selector: ".ovb" })).toBeInTheDocument();
  // La variante de s01 : ses indications, la partie commune repliée, et « Demander à Claude ».
  await userEvent.click(screen.getByRole("button", { name: "reseau · s01" }));
  expect(screen.getByLabelText("Indications propres à s01")).toHaveValue("VLAN 10 : serveurs.");
  expect(screen.getByLabelText("Aussi sur les nœuds de s01")).toBeChecked();
  const ask = screen.getByRole("form", { name: "Demander à Claude de s01" });
  await userEvent.type(within(ask).getByRole("textbox"), "ajoute le VLAN 30");
  await userEvent.click(within(ask).getByRole("button", { name: "Demander" }));
  expect(demande).toHaveBeenCalledWith("reseau", "s01", "ajoute le VLAN 30");
  expect(onCreated).toHaveBeenCalled();

  // s02 n'a pas de variante : on la crée.
  await userEvent.click(screen.getByRole("button", { name: "reseau · s02 +" }));
  expect(screen.getByText("Pas encore de variante pour s02")).toBeInTheDocument();
  await userEvent.type(screen.getByLabelText("Indications propres à s02"), "Réseau plat.");
  await userEvent.click(screen.getByRole("button", { name: "Créer « reseau · s02 »" }));
  expect(save).toHaveBeenCalledWith("reseau", "s02", "Réseau plat.", false);
  expect(await screen.findByText("s02 : à jour")).toBeInTheDocument();
});

test("sans agent commun, renvoie vers le catalogue", async () => {
  vi.spyOn(api, "agents").mockResolvedValue([]);
  render(<AgentsTab machines={[poste]} onCreated={vi.fn()} />);
  expect(await screen.findByRole("link", { name: "catalogue" })).toHaveAttribute("href", "#/catalogue/banque");
});
