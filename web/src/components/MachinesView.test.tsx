import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../api";
import type { Machine } from "../types";
import { MachinesView, machineOrder } from "./MachinesView";

const poste: Machine = { id: "poste", name: "poste", role: "contact", ssh_target: null, claude_code_version: "2.1.400" };
const s01: Machine = { id: "s01", name: "s01", role: "relay", kind: "serveur", ssh_target: "root@10.0.0.1", claude_code_version: null };
const gpu: Machine = {
  id: "gpu-1",
  name: "gpu-1",
  role: "relay",
  kind: "noeud",
  parent_id: "s01",
  ssh_target: "root@10.0.0.61",
  claude_code_version: null,
};
const s02: Machine = { id: "s02", name: "s02", role: "relay", kind: "serveur", ssh_target: "root@10.1.0.1", claude_code_version: null };

afterEach(() => vi.restoreAllMocks());

test("le nœud de contact d'abord, puis chaque serveur suivi de ses nœuds", () => {
  const order = machineOrder([s02, gpu, s01, poste]).map(({ machine, depth }) => `${machine.id}:${depth}`);
  expect(order).toEqual(["poste:0", "s02:0", "s01:0", "gpu-1:1"]);
});

test("ajouter un nœud rattaché à son serveur, puis poser la clé et voir le test", async () => {
  const machines = [poste, s01];
  const onChanged = vi.fn();
  const add = vi.spyOn(api, "addMachine").mockResolvedValue(gpu);
  vi.spyOn(api, "machines").mockResolvedValue([poste, s01, gpu]);
  const key = vi.spyOn(api, "installKey").mockResolvedValue(undefined);
  vi.spyOn(api, "testMachine").mockResolvedValue({
    ok: true,
    claude_remote: "claude-remote 0.1.0",
    claude_code: "2.1.400",
    erreur: null,
  });
  const { rerender } = render(<MachinesView machines={machines} sessions={[]} onChanged={onChanged} />);

  await userEvent.click(screen.getByRole("button", { name: "Ajouter une machine" }));
  const form = screen.getByRole("form", { name: "Ajouter une machine" });
  await userEvent.click(within(form).getByLabelText("Nœud"));
  await userEvent.type(within(form).getByLabelText("Nom"), "gpu-1");
  await userEvent.type(within(form).getByLabelText("Accès SSH"), "root@10.0.0.61");
  await userEvent.click(within(form).getByRole("button", { name: "Ajouter" }));
  expect(await screen.findByText("Choisis le serveur de ce nœud.")).toBeInTheDocument();
  await userEvent.selectOptions(within(form).getByRole("combobox", { name: "Serveur" }), "s01");
  await userEvent.click(within(form).getByRole("button", { name: "Ajouter" }));
  expect(add).toHaveBeenCalledWith({ id: "gpu-1", name: "gpu-1", kind: "noeud", ssh_target: "root@10.0.0.61", parent_id: "s01" });
  expect(onChanged).toHaveBeenCalledWith([poste, s01, gpu]);

  // La liste revient avec le nœud, sous son serveur ; la pose de clé s'ouvre sur lui.
  rerender(<MachinesView machines={[poste, s01, gpu]} sessions={[]} onChanged={onChanged} />);
  expect(screen.getByText("via s01")).toBeInTheDocument();
  await userEvent.type(screen.getByLabelText(/Mot de passe SSH de/), "secret");
  const keyForm = screen.getByLabelText(/Mot de passe SSH de/).closest("form") as HTMLFormElement;
  await userEvent.click(within(keyForm).getByRole("button", { name: "Poser la clé" }));
  expect(key).toHaveBeenCalledWith("gpu-1", "secret");
  expect(await screen.findByText(/clé posée · joignable · claude-remote 0.1.0 · Claude Code 2.1.400/)).toBeInTheDocument();

  // Terminal de secours : pour les machines jointes par SSH, pas pour le poste.
  expect(screen.getByRole("link", { name: "Terminal de gpu-1" })).toHaveAttribute("href", "#/terminal/gpu-1");
  expect(screen.queryByRole("link", { name: "Terminal de poste" })).toBeNull();
  // Installer : tant que Claude Code n'a pas été vu sur la machine.
  expect(screen.getByRole("link", { name: "Installer claude-remote sur gpu-1" })).toHaveAttribute("href", "#/terminal/gpu-1/installer");
  expect(screen.getByRole("link", { name: "Installer claude-remote en conteneur sur gpu-1" })).toHaveAttribute(
    "href",
    "#/terminal/gpu-1/installer-conteneur",
  );
});
