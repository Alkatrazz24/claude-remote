import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../api";
import type { Machine } from "../types";
import { MachinesView, aConnecter, aInstallerClaude, clusterGroups, machineOrder } from "./MachinesView";

const poste: Machine = { id: "poste", name: "poste", role: "contact", ssh_target: null, claude_code_version: "2.1.400" };
const serveurA: Machine = { id: "serveur-a", name: "serveur-a", role: "relay", kind: "serveur", ssh_target: "root@10.0.0.1", claude_code_version: null };
const gpu: Machine = {
  id: "gpu-1",
  name: "gpu-1",
  role: "relay",
  kind: "noeud",
  parent_id: "serveur-a",
  ssh_target: "root@10.0.0.61",
  claude_code_version: null,
};
const serveurB: Machine = { id: "serveur-b", name: "serveur-b", role: "relay", kind: "serveur", ssh_target: "root@10.1.0.1", claude_code_version: null };

afterEach(() => vi.restoreAllMocks());

test("le nœud de contact d'abord, puis chaque serveur suivi de ses nœuds", () => {
  const order = machineOrder([serveurB, gpu, serveurA, poste]).map(({ machine, depth }) => `${machine.id}:${depth}`);
  expect(order).toEqual(["poste:0", "serveur-b:0", "serveur-a:0", "gpu-1:1"]);
});

test("ajouter un nœud en étapes : la machine, la clé, la vérification", async () => {
  const onChanged = vi.fn();
  const add = vi.spyOn(api, "addMachine").mockResolvedValue(gpu);
  vi.spyOn(api, "machines").mockResolvedValue([poste, serveurA, gpu]);
  vi.spyOn(api, "cle").mockResolvedValue({ publique: "ssh-ed25519 AAAA claude-remote" });
  const key = vi.spyOn(api, "installKey").mockResolvedValue(undefined);
  const test = vi.spyOn(api, "testMachine").mockResolvedValue({
    ok: true,
    claude_remote: "claude-remote 0.1.0",
    claude_code: "2.1.400",
    claude_connecte: false,
    erreur: null,
  });
  render(<MachinesView machines={[poste, serveurA]} sessions={[]} onChanged={onChanged} />);

  await userEvent.click(screen.getByRole("button", { name: "Ajouter une machine" }));
  const etape1 = screen.getByRole("form", { name: "La machine" });
  await userEvent.click(within(etape1).getByLabelText("Nœud"));
  await userEvent.type(within(etape1).getByLabelText("Nom"), "gpu-1");
  await userEvent.type(within(etape1).getByLabelText("Accès SSH"), "root@10.0.0.61");
  await userEvent.click(within(etape1).getByRole("button", { name: "Continuer" }));
  expect(await screen.findByText("Choisis le serveur de ce nœud.")).toBeInTheDocument();
  await userEvent.selectOptions(within(etape1).getByRole("combobox", { name: "Serveur" }), "serveur-a");
  await userEvent.click(within(etape1).getByRole("button", { name: "Continuer" }));
  expect(add).toHaveBeenCalledWith({ id: "gpu-1", name: "gpu-1", kind: "noeud", ssh_target: "root@10.0.0.61", parent_id: "serveur-a" });
  expect(onChanged).toHaveBeenCalledWith([poste, serveurA, gpu]);

  // Étape 2 : la clé de l'app à copier, ou un mot de passe à usage unique.
  const etape2 = await screen.findByRole("form", { name: "La clé SSH" });
  expect(await within(etape2).findByText("ssh-ed25519 AAAA claude-remote")).toBeInTheDocument();
  await userEvent.type(within(etape2).getByLabelText("Mot de passe SSH (facultatif)"), "secret");
  await userEvent.click(within(etape2).getByRole("button", { name: "Poser la clé et vérifier" }));
  expect(key).toHaveBeenCalledWith("gpu-1", "secret");
  expect(test).toHaveBeenCalledWith("gpu-1");

  // Étape 3 : chaque point vérifié ; Claude Code est là mais pas connecté.
  const points = await screen.findByRole("list", { name: "Vérification" });
  expect(points).toHaveTextContent("claude-remote 0.1.0");
  expect(points).toHaveTextContent("installé mais pas connecté");
  expect(screen.getByRole("link", { name: "Se connecter à Claude Code" })).toHaveAttribute("href", "#/terminal/gpu-1/connexion");
});

test("sur la ligne d'une machine : poser la clé, terminal, installer", async () => {
  const onChanged = vi.fn();
  vi.spyOn(api, "machines").mockResolvedValue([poste, serveurA, gpu]);
  const key = vi.spyOn(api, "installKey").mockResolvedValue(undefined);
  vi.spyOn(api, "testMachine").mockResolvedValue({ ok: true, claude_remote: "claude-remote 0.1.0", claude_code: "2.1.400", erreur: null });
  render(<MachinesView machines={[poste, serveurA, gpu]} sessions={[]} onChanged={onChanged} />);
  expect(screen.getByText("via serveur-a")).toBeInTheDocument();
  await userEvent.click(screen.getAllByRole("button", { name: "Poser la clé" })[1] as HTMLElement);
  await userEvent.type(screen.getByLabelText(/Mot de passe SSH de/), "secret");
  const keyForm = screen.getByLabelText(/Mot de passe SSH de/).closest("form") as HTMLFormElement;
  await userEvent.click(within(keyForm).getByRole("button", { name: "Poser la clé" }));
  expect(key).toHaveBeenCalledWith("gpu-1", "secret");
  expect(await screen.findByText(/clé posée · joignable · claude-remote 0.1.0 · Claude Code 2.1.400/)).toBeInTheDocument();

  // Un nœud qui refuse les mots de passe : la clé passe par son serveur.
  await userEvent.click(screen.getAllByRole("button", { name: "Poser la clé" })[1] as HTMLElement);
  await userEvent.click(screen.getByRole("button", { name: "Sans mot de passe, par serveur-a" }));
  expect(key).toHaveBeenLastCalledWith("gpu-1", undefined);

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
  const g = clusterGroups([serveurB, gpu, seul, serveurA, poste]);
  expect(g.map((x) => [x.titre, x.machines.map((m) => m.machine.id)])).toEqual([
    ["Ton poste", ["poste"]],
    ["Cluster serveur-b", ["serveur-b"]],
    ["Cluster serveur-a", ["serveur-a", "gpu-1"]],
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
  vi.spyOn(api, "machines").mockResolvedValue([poste, serveurA, gpu]);
  vi.spyOn(api, "testMachine").mockResolvedValue({ ok: true, claude_remote: "claude-remote 0.1.0", claude_code: "2.1.400", erreur: null });
  render(<MachinesView machines={[poste, serveurA, gpu, serveurB]} sessions={[]} onChanged={vi.fn()} />);

  await user.click(screen.getByRole("checkbox", { name: "Tout sélectionner dans Cluster serveur-a" }));
  expect(screen.getByRole("checkbox", { name: "Sélectionner gpu-1" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Sélectionner serveur-b" })).not.toBeChecked();
  const bulk = screen.getByRole("form", { name: "Installation groupée" });
  const dir = within(bulk).getByLabelText("Répertoire");
  await user.clear(dir);
  await user.type(dir, "/srv/claude-remote");
  await user.click(within(bulk).getByRole("button", { name: "Installer sur 2" }));

  expect(FauxWS.tous.map((w) => new URL(w.url).pathname)).toEqual(["/ws/installer/serveur-a", "/ws/installer/gpu-1"]);
  expect(new URL(FauxWS.tous[0]!.url).searchParams.get("dossier")).toBe("/srv/claude-remote");
  act(() => FauxWS.tous[0]!.onmessage!({ data: "== Prérequis\n" }));
  expect(screen.getByLabelText("Installation sur serveur-a")).toHaveTextContent("== Prérequis");
  act(() => FauxWS.tous[0]!.onclose!({ code: 1000, reason: "installé" }));
  act(() => FauxWS.tous[1]!.onclose!({ code: 4500, reason: "l'installation a échoué (code 1)" }));
  expect(await screen.findByText(/installé · joignable/)).toBeInTheDocument();
  expect(screen.getByText("l'installation a échoué (code 1)")).toBeInTheDocument();
  vi.unstubAllGlobals();
});

test("Claude Code : installé, connecté ou non, et les boutons pour l'installer ou s'y connecter", async () => {
  const connecte: Machine = { ...serveurA, claude_code_version: "2.1.400", claude_connecte: true };
  const perdu: Machine = { ...gpu, claude_code_version: "2.1.400", claude_connecte: false };
  render(<MachinesView machines={[{ ...poste, claude_code_version: null }, connecte, perdu]} sessions={[]} onChanged={vi.fn()} />);
  expect(screen.getByLabelText("Claude Code connecté")).toBeInTheDocument();
  expect(screen.getByLabelText("Claude Code pas connecté")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Connecter Claude Code sur gpu-1" })).toHaveAttribute("href", "#/terminal/gpu-1/connexion");
  expect(screen.queryByRole("link", { name: "Connecter Claude Code sur serveur-a" })).toBeNull();

  // Le poste : le test, en local, dit que Claude Code manque → on propose de l'installer d'ici.
  vi.spyOn(api, "machines").mockResolvedValue([]);
  vi.spyOn(api, "testMachine").mockResolvedValue({ ok: true, claude_remote: "claude-remote 0.1.0", claude_code: null, erreur: null });
  await userEvent.click(screen.getByRole("button", { name: "Tester poste" }));
  expect(await screen.findByRole("link", { name: "Installer Claude Code sur poste" })).toHaveAttribute("href", "#/terminal/poste/installer-claude");
  expect(screen.getByText(/Claude Code n'est pas installé/)).toBeInTheDocument();
});

test("une connexion par clé d'API est signalée : claude-remote demande l'abonnement", () => {
  const r = { ok: true, claude_remote: "x", claude_code: "2.1.400", claude_connecte: true, claude_methode: "clé d'API", erreur: null };
  expect(aConnecter(serveurA, r)).toBe(true);
  expect(aConnecter(serveurA, { ...r, claude_methode: "abonnement" })).toBe(false);
  expect(aInstallerClaude(serveurA, { ...r, claude_code: null, claude_remote: null })).toBe(false); // « Installer » d'abord
  expect(aInstallerClaude(serveurA, { ...r, claude_code: null })).toBe(true);
});
