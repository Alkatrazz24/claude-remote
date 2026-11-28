import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../api";
import type { Catalogue, Machine } from "../types";
import { CatalogueView, items, lignes } from "./CatalogueView";

const poste: Machine = { id: "poste", name: "poste", role: "contact", ssh_target: null, claude_code_version: "2.1.400" };
const s01: Machine = { id: "s01", name: "s01", role: "relay", kind: "serveur", ssh_target: "root@10.0.0.1", claude_code_version: "2.1.400" };
const gpu: Machine = { id: "gpu-1", name: "gpu-1", role: "relay", kind: "noeud", parent_id: "s01", ssh_target: "root@10.0.0.61", claude_code_version: null };
const machines = [poste, s01, gpu];

const cat: Catalogue = {
  elements: [{ genre: "skills", nom: "systemd", description: "Relancer des services", version: "1.4.0", source: "projet", contenu: "---\n---", maj: null }],
  plugins: [{ id: "playwright@officiel", nom: "playwright", description: "Navigateur", marche: "officiel", version: "0.4.2" }],
  erreur_plugins: null,
};

afterEach(() => vi.restoreAllMocks());

test("le catalogue réunit skills, agents et plugins", () => {
  expect(items(cat).map((i) => `${i.genre}/${i.nom}@${i.source}`)).toEqual(["skills/systemd@projet", "plugins/playwright@officiel@officiel"]);
});

test("installer une skill sur tout un cluster, dans un dossier de projet", async () => {
  vi.spyOn(api, "catalogue").mockResolvedValue(cat);
  const installer = vi.spyOn(api, "installer").mockResolvedValue([
    { machine_id: "s01", ok: true, erreur: null },
    { machine_id: "gpu-1", ok: false, erreur: "clé de l'app refusée" },
  ]);
  render(<CatalogueView machines={machines} tab="banque" onCreated={vi.fn()} />);
  const carte = await screen.findByRole("article", { name: "skill systemd" });
  expect(within(carte).getByText("v1.4.0")).toBeInTheDocument();
  await userEvent.click(within(carte).getByRole("button", { name: "Installer…" }));
  const form = screen.getByRole("form", { name: "Installer systemd" });
  await userEvent.click(within(form).getByLabelText("Tout Cluster s01"));
  await userEvent.type(within(form).getByLabelText("Dossier"), "/srv/projet");
  await userEvent.click(within(form).getByRole("button", { name: "Installer sur 2 machines" }));
  expect(installer).toHaveBeenCalledWith("skills", "systemd", ["s01", "gpu-1"], "/srv/projet");
  const res = await screen.findByRole("list", { name: "Résultat de l'installation" });
  expect(res).toHaveTextContent("s01 : installé");
  expect(res).toHaveTextContent("gpu-1 : clé de l'app refusée");
});

test("où c'est installé : par cluster, avec la version en retard sur le catalogue", async () => {
  vi.spyOn(api, "catalogue").mockResolvedValue(cat);
  vi.spyOn(api, "inventaire").mockImplementation((id) =>
    id === "gpu-1"
      ? Promise.reject(new Error("pas de réponse"))
      : Promise.resolve({ skills: [{ nom: "systemd", version: id === "s01" ? "1.3.0" : "1.4.0", dossier: "~" }], agents: [], plugins: [], erreur_plugins: null }),
  );
  render(<CatalogueView machines={machines} tab="installe" onCreated={vi.fn()} />);
  expect(await screen.findByText("gpu-1 : pas de réponse")).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "→ 1.4.0" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /systemd/ }));
  expect(screen.getAllByText("~/.claude", { selector: "span" })).toHaveLength(2); // poste et s01
});

test("lignes : une ligne par élément, avec chaque machine et son dossier", () => {
  const l = lignes({
    s01: { ok: true, inv: { skills: [{ nom: "a", version: "1", dossier: "~" }, { nom: "a", version: "1", dossier: "/p" }], agents: [], plugins: [{ id: "x@m", version: "2", scope: "user", actif: true }], erreur_plugins: null } },
    gpu: { ok: false, erreur: "x" },
  });
  expect(l.map((x) => `${x.genre}/${x.nom}`)).toEqual(["plugins/x@m", "skills/a"]);
  expect(l[1]?.sur.s01).toHaveLength(2);
});
