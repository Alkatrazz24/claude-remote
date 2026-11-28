import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../api";
import type { Machine } from "../types";
import { MachinesView, aConnecter, aInstallerClaude, clusterGroups, machineOrder } from "./MachinesView";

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

test("les machines regroupées par cluster", () => {
  const seul: Machine = { id: "vm", name: "vm", role: "relay", ssh_target: "root@vm", claude_code_version: null };
  const g = clusterGroups([s02, gpu, seul, s01, poste]);
  expect(g.map((x) => [x.titre, x.machines.map((m) => m.machine.id)])).toEqual([
    ["Ton poste", ["poste"]],
    ["Cluster s02", ["s02"]],
    ["Cluster s01", ["s01", "gpu-1"]],
    ["Hors cluster", ["vm"]],
  ]);
});

class FauxWS {
  static tous: FauxWS[] = [];
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  constructor(public url: string) {
    FauxWS.tous.push(this);
  }
  close() {}
}

test("installer tout un cluster d'un coup, dans le répertoire choisi", async () => {
  const user = userEvent.setup();
  FauxWS.tous = [];
  vi.stubGlobal("WebSocket", FauxWS);
  vi.spyOn(api, "machines").mockResolvedValue([poste, s01, gpu]);
  vi.spyOn(api, "testMachine").mockResolvedValue({ ok: true, claude_remote: "claude-remote 0.1.0", claude_code: "2.1.400", erreur: null });
  render(<MachinesView machines={[poste, s01, gpu, s02]} sessions={[]} onChanged={vi.fn()} />);

  await user.click(screen.getByRole("checkbox", { name: "Tout sélectionner dans Cluster s01" }));
  expect(screen.getByRole("checkbox", { name: "Sélectionner gpu-1" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Sélectionner s02" })).not.toBeChecked();
  const bulk = screen.getByRole("form", { name: "Installation groupée" });
  const dir = within(bulk).getByLabelText("Répertoire");
  await user.clear(dir);
  await user.type(dir, "/srv/claude-remote");
  await user.click(within(bulk).getByRole("button", { name: "Installer sur 2" }));

  expect(FauxWS.tous.map((w) => new URL(w.url).pathname)).toEqual(["/ws/installer/s01", "/ws/installer/gpu-1"]);
  expect(new URL(FauxWS.tous[0]!.url).searchParams.get("dossier")).toBe("/srv/claude-remote");
  act(() => FauxWS.tous[0]!.onmessage!({ data: "== Prérequis\n" }));
  expect(screen.getByLabelText("Installation sur s01")).toHaveTextContent("== Prérequis");
  act(() => FauxWS.tous[0]!.onclose!({ code: 1000, reason: "installé" }));
  act(() => FauxWS.tous[1]!.onclose!({ code: 4500, reason: "l'installation a échoué (code 1)" }));
  expect(await screen.findByText(/installé · joignable/)).toBeInTheDocument();
  expect(screen.getByText("l'installation a échoué (code 1)")).toBeInTheDocument();
  vi.unstubAllGlobals();
});

test("Claude Code : installé, connecté ou non, et les boutons pour l'installer ou s'y connecter", async () => {
  const connecte: Machine = { ...s01, claude_code_version: "2.1.400", claude_connecte: true };
  const perdu: Machine = { ...gpu, claude_code_version: "2.1.400", claude_connecte: false };
  render(<MachinesView machines={[{ ...poste, claude_code_version: null }, connecte, perdu]} sessions={[]} onChanged={vi.fn()} />);
  expect(screen.getByLabelText("Claude Code connecté")).toBeInTheDocument();
  expect(screen.getByLabelText("Claude Code pas connecté")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Connecter Claude Code sur gpu-1" })).toHaveAttribute("href", "#/terminal/gpu-1/connexion");
  expect(screen.queryByRole("link", { name: "Connecter Claude Code sur s01" })).toBeNull();

  // Le poste : le test, en local, dit que Claude Code manque → on propose de l'installer d'ici.
  vi.spyOn(api, "machines").mockResolvedValue([]);
  vi.spyOn(api, "testMachine").mockResolvedValue({ ok: true, claude_remote: "claude-remote 0.1.0", claude_code: null, erreur: null });
  await userEvent.click(screen.getByRole("button", { name: "Tester poste" }));
  expect(await screen.findByRole("link", { name: "Installer Claude Code sur poste" })).toHaveAttribute("href", "#/terminal/poste/installer-claude");
  expect(screen.getByText(/Claude Code n'est pas installé/)).toBeInTheDocument();
});

test("une connexion par clé d'API est signalée : claude-remote demande l'abonnement", () => {
  const r = { ok: true, claude_remote: "x", claude_code: "2.1.400", claude_connecte: true, claude_methode: "clé d'API", erreur: null };
  expect(aConnecter(s01, r)).toBe(true);
  expect(aConnecter(s01, { ...r, claude_methode: "abonnement" })).toBe(false);
  expect(aInstallerClaude(s01, { ...r, claude_code: null, claude_remote: null })).toBe(false); // « Installer » d'abord
  expect(aInstallerClaude(s01, { ...r, claude_code: null })).toBe(true);
});
