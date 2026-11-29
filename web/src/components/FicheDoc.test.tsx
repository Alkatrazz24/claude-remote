import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "../api";
import { etat, gpu, serveurA } from "../supervision.fixtures";
import type { MembreEquipe } from "../types";
import { FicheDoc, sectionsSur } from "./FicheDoc";

afterEach(() => vi.restoreAllMocks());

const membre = (memoire: string, contexte = ""): MembreEquipe => ({
  serveur_id: "cluster-a",
  domaine: "stockage",
  titre: "Stockage",
  session_id: null,
  skills: [],
  contexte,
  memoire,
});

function lectures(memoireEquipe: string) {
  vi.spyOn(api, "services").mockResolvedValue({
    systemd: true,
    services: [{ nom: "ollama.service", etat: "enabled", actif: "active", detail: null, description: "", connu: "Ollama" }],
    conteneurs: [{ moteur: "podman", nom: "vllm", image: "vllm/vllm", statut: "Up" }],
    ports: [],
    en_echec: [],
  });
  vi.spyOn(api, "atelier").mockResolvedValue({ agents: [{ nom: "gpu", contenu: "" }], skills: [], documentation: "# gpu-1\nSert les modèles." });
  vi.spyOn(api, "memoire").mockResolvedValue([
    { nom: "-root/reseau.md", contenu: "VLAN 10" },
    { nom: "-root/MEMORY.md", contenu: "- [[reseau]]" },
  ]);
  vi.spyOn(api, "equipe").mockResolvedValue([membre(memoireEquipe)]);
}

test("sectionsSur garde les comptes rendus qui nomment la machine", () => {
  const m = "## 28/11 · Disques\ngpu-1 : /data plein\n\n## 29/11 · RAID\nRien sur les nœuds";
  expect(sectionsSur(m, "GPU-1")).toEqual(["## 28/11 · Disques\ngpu-1 : /data plein"]);
});

test("un nœud : présentation sans métriques, sa doc, la mémoire Claude Code et ce que l'équipe en dit", async () => {
  lectures("## 28/11 · Disques\ngpu-1 : /data plein\n\n## 29/11 · RAID\nrien");
  const e = etat("gpu-1", 87);
  render(<FicheDoc machine={gpu} machines={[serveurA, gpu]} etats={{ "gpu-1": e }} onCreated={vi.fn()} />);
  expect(await screen.findByText("Ollama")).toBeVisible();
  expect(screen.getByText("vllm")).toBeVisible();
  expect(screen.getByText(/8 cœurs/)).toBeVisible();
  expect(screen.queryByText(/87 %/)).toBeNull(); // pas de métrique
  expect(await screen.findByText(/Sert les modèles/)).toBeInTheDocument();
  expect(screen.getByText(/agents : gpu/)).toBeVisible();
  const fichiers = (await screen.findAllByText(/^-root\//)).map((x) => x.textContent);
  expect(fichiers).toEqual(["-root/MEMORY.md", "-root/reseau.md"]); // l'index d'abord
  expect(await screen.findByText("Claude Stockage")).toBeVisible();
  expect(screen.getByText(/\/data plein/)).toBeInTheDocument();
  expect(screen.queryByText(/RAID/)).toBeNull();
});

test("Faire rédiger par Claude ouvre une session qui écrit le CLAUDE.md de la machine", async () => {
  lectures("");
  const s = { id: "x" } as never;
  const ask = vi.spyOn(api, "askAtelier").mockResolvedValue(s);
  const onCreated = vi.fn();
  render(<FicheDoc machine={gpu} machines={[serveurA, gpu]} etats={{}} onCreated={onCreated} />);
  expect(screen.getByText("pas encore relevée")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "✳ Faire rédiger par Claude" }));
  await vi.waitFor(() => expect(onCreated).toHaveBeenCalledWith(s));
  expect(ask).toHaveBeenCalledWith("gpu-1", "documentation", null, expect.stringContaining("présentation de cette machine (gpu-1)"));
});

test("lecture SSH impossible : c'est dit, le reste s'affiche", async () => {
  lectures("");
  vi.spyOn(api, "memoire").mockRejectedValue(new Error("clé refusée"));
  render(<FicheDoc machine={serveurA} machines={[serveurA, gpu]} etats={{}} onCreated={vi.fn()} />);
  expect(await screen.findByText("Lecture impossible : clé refusée")).toBeVisible();
  expect(screen.getByRole("img", { name: "Graphe du cluster cluster-a" })).toBeVisible();
  expect(await screen.findByText("Aucune session dédiée close pour l'instant.")).toBeVisible();
});
