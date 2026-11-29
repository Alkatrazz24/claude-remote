import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../api";
import type { AgentCommun, Machine, Session } from "../types";
import { AgentsTab } from "./AgentsTab";

const poste: Machine = { id: "poste", name: "poste", role: "contact", ssh_target: null, claude_code_version: "2.1.400" };
const serveurA: Machine = { id: "serveur-a", name: "serveur-a", role: "relay", kind: "serveur", ssh_target: "root@10.0.0.1", claude_code_version: "2.1.400" };
const serveurB: Machine = { id: "serveur-b", name: "serveur-b", role: "relay", kind: "serveur", ssh_target: "root@10.1.0.1", claude_code_version: "2.1.400" };
const reseau: AgentCommun = {
  nom: "reseau",
  description: "Switches, VLAN",
  version: null,
  contenu: "---\nname: reseau\n---\nVérifier les liens.",
  variantes: [{ serveur: "serveur-a", consignes: "VLAN 10 : serveurs.", noeuds: true, maj: null }],
};

afterEach(() => vi.restoreAllMocks());

test("une variante hérite de l'agent commun et ajoute ses indications", async () => {
  vi.spyOn(api, "agents").mockResolvedValue([reseau]);
  const save = vi.spyOn(api, "saveVariante").mockResolvedValue([{ machine_id: "serveur-b", ok: true, erreur: null }]);
  const demande = vi.spyOn(api, "demandeVariante").mockResolvedValue({ id: "x" } as Session);
  const onCreated = vi.fn();
  render(<AgentsTab machines={[poste, serveurA, serveurB]} onCreated={onCreated} />);

  expect(await screen.findByText("reseau · serveur-a", { selector: ".ovb" })).toBeInTheDocument();
  // La variante de serveurA : ses indications, la partie commune repliée, et « Demander à Claude ».
  await userEvent.click(screen.getByRole("button", { name: "reseau · serveur-a" }));
  expect(screen.getByLabelText("Indications propres à serveur-a")).toHaveValue("VLAN 10 : serveurs.");
  expect(screen.getByLabelText("Aussi sur les nœuds de serveur-a")).toBeChecked();
  const ask = screen.getByRole("form", { name: "Demander à Claude de serveur-a" });
  await userEvent.type(within(ask).getByRole("textbox"), "ajoute le VLAN 30");
  await userEvent.click(within(ask).getByRole("button", { name: "Demander" }));
  expect(demande).toHaveBeenCalledWith("reseau", "serveur-a", "ajoute le VLAN 30");
  expect(onCreated).toHaveBeenCalled();

  // serveurB n'a pas de variante : on la crée.
  await userEvent.click(screen.getByRole("button", { name: "reseau · serveur-b +" }));
  expect(screen.getByText("Pas encore de variante pour serveur-b")).toBeInTheDocument();
  await userEvent.type(screen.getByLabelText("Indications propres à serveur-b"), "Réseau plat.");
  await userEvent.click(screen.getByRole("button", { name: "Créer « reseau · serveur-b »" }));
  expect(save).toHaveBeenCalledWith("reseau", "serveur-b", "Réseau plat.", false);
  expect(await screen.findByText("serveur-b : à jour")).toBeInTheDocument();
});

test("sans agent commun, renvoie vers le catalogue", async () => {
  vi.spyOn(api, "agents").mockResolvedValue([]);
  render(<AgentsTab machines={[poste]} onCreated={vi.fn()} />);
  expect(await screen.findByRole("link", { name: "catalogue" })).toHaveAttribute("href", "#/catalogue/banque");
});
