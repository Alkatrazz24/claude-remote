import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../api";
import { session } from "../fixtures";
import type { Machine, TacheVue } from "../types";
import { ToastProvider } from "./bits";
import { TachesTab, conseil, rythme } from "./TachesTab";

afterEach(() => vi.restoreAllMocks());

const serveur = { id: "cluster-a", name: "cluster-a", role: "relay", kind: "serveur" } as Machine;
const nas = { id: "nas-1", name: "nas-1", role: "relay", kind: "noeud", parent_id: "cluster-a" } as Machine;

const tache = (over: Partial<TacheVue>): TacheVue => ({
  id: "t1",
  serveur_id: "cluster-a",
  machine_id: "nas-1",
  titre: "Surveiller le RAID",
  consigne: "cat /proc/mdstat",
  categorie: "repetitive",
  intervalle_min: 60,
  actif: true,
  model: "claude-haiku-5-5",
  effort: "low",
  prochaine: "2026-11-29T21:00:00+00:00",
  creee_le: "2026-11-29T20:00:00+00:00",
  executions: [{ session_id: "s1", status: "waiting_input", created_at: "2026-11-29T20:00:00+00:00", tokens: 4200 }],
  tokens: 4200,
  ...over,
});

const afficher = () =>
  render(
    <ToastProvider>
      <TachesTab serveur={serveur} membres={[serveur, nas]} sessions={[session({ id: "s1", tache_id: "t1" })]} />
    </ToastProvider>,
  );

test("rythme et modèle conseillé", () => {
  expect(rythme(60)).toBe("toutes les heures");
  expect(rythme(360)).toBe("toutes les 6 h");
  expect(rythme(1440)).toBe("chaque jour");
  expect(rythme(15)).toBe("toutes les 15 min");
  expect(conseil("repetitive")).toEqual({ model: "claude-haiku-5-5", effort: "low" });
});

test("les tâches se rangent par catégorie, avec leur modèle et leurs tokens", async () => {
  vi.spyOn(api, "taches").mockResolvedValue([tache({}), tache({ id: "t2", titre: "Rotation des sauvegardes", categorie: "Sauvegardes", intervalle_min: null, executions: [], tokens: 0 })]);
  afficher();
  const rep = await screen.findByRole("region", { name: "Répétitives" });
  expect(within(rep).getByText("Surveiller le RAID")).toBeInTheDocument();
  expect(within(rep).getByText("Haiku 5.5")).toBeInTheDocument();
  expect(within(rep).getByText("toutes les heures")).toBeInTheDocument();
  expect(within(rep).getByText("4,2 k / 4,2 k")).toBeInTheDocument();
  expect(within(screen.getByRole("region", { name: "Sauvegardes" })).getByText("Rotation des sauvegardes")).toBeInTheDocument();
  expect(within(screen.getByRole("region", { name: "En attente" })).getByText(/Aucune/)).toBeInTheDocument();
});

test("pause, changement de catégorie et lancement", async () => {
  vi.spyOn(api, "taches").mockResolvedValue([tache({})]);
  const modif = vi.spyOn(api, "modifierTache").mockResolvedValue(tache({}));
  const lancer = vi.spyOn(api, "lancerTache").mockResolvedValue(session({ id: "s2" }));
  afficher();
  await userEvent.click(await screen.findByRole("button", { name: "Pause" }));
  expect(modif).toHaveBeenCalledWith("t1", { actif: false });
  await userEvent.selectOptions(screen.getByLabelText("Catégorie"), "attente");
  expect(modif).toHaveBeenCalledWith("t1", { categorie: "attente" });
  await userEvent.click(screen.getByRole("button", { name: "Lancer" }));
  expect(lancer).toHaveBeenCalledWith("t1");
});

test("un exemple remplit le formulaire avec un petit modèle, sur le nœud", async () => {
  vi.spyOn(api, "taches").mockResolvedValue([]);
  const creer = vi.spyOn(api, "creerTache").mockResolvedValue(tache({}));
  afficher();
  await userEvent.click(await screen.findByRole("button", { name: "Surveiller le RAID" }));
  expect(screen.getByLabelText("Machine")).toHaveValue("nas-1");
  expect(screen.getByLabelText("Modèle et effort")).toHaveValue("claude-haiku-5-5");
  await userEvent.click(screen.getByRole("button", { name: "Créer et lancer" }));
  expect(creer.mock.calls[0]![0]).toBe("cluster-a");
  expect(creer.mock.calls[0]![1]).toMatchObject({ categorie: "repetitive", intervalle_min: 60, model: "claude-haiku-5-5", effort: "low" });
});

test("une catégorie à soi, et le modèle conseillé suit la catégorie", async () => {
  vi.spyOn(api, "taches").mockResolvedValue([]);
  const creer = vi.spyOn(api, "creerTache").mockResolvedValue(tache({}));
  afficher();
  await userEvent.click(await screen.findByRole("button", { name: "Nouvelle tâche" }));
  await userEvent.type(screen.getByLabelText("Titre"), "Rotation");
  await userEvent.type(screen.getByLabelText("Consigne pour Claude"), "logrotate -d");
  await userEvent.selectOptions(screen.getByLabelText("Catégorie"), "repetitive");
  expect(screen.getByLabelText("Modèle et effort")).toHaveValue("claude-haiku-5-5");
  await userEvent.selectOptions(screen.getByLabelText("Catégorie"), "Nouvelle catégorie…");
  await userEvent.type(screen.getByLabelText("Nom de la catégorie"), "Sauvegardes");
  await userEvent.click(screen.getByRole("button", { name: "Ajouter" }));
  expect(creer.mock.calls[0]![1]).toMatchObject({ categorie: "Sauvegardes", intervalle_min: null, model: "claude-sonnet-5-5" });
});
