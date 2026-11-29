import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../api";
import { session } from "../fixtures";
import { alerte, entree, etat, gpu, poste, serveurA } from "../supervision.fixtures";
import { ToastProvider } from "./bits";
import { choixPalette, filtrer, miettes, Palette, Taches } from "./Console";
import { Ensemble } from "./Ensemble";

afterEach(() => {
  vi.restoreAllMocks();
  location.hash = "";
});

test("le fil d'Ariane suit l'écran", () => {
  const s = session({ id: "x", title: "Vérifier le RAID", machine_id: "cluster-a" });
  expect(miettes("env/cluster-a/services", [serveurA], []).map((m) => m.label)).toEqual(["Vue d'ensemble", "cluster-a", "Services"]);
  expect(miettes("session/x", [serveurA], [s]).map((m) => m.label)).toEqual(["Vue d'ensemble", "cluster-a", "Vérifier le RAID"]);
  expect(miettes("ensemble", [], [])).toEqual([{ label: "Vue d'ensemble" }]);
});

test("la recherche trouve sans accents ni casse, mot par mot", () => {
  const choix = choixPalette([serveurA, gpu, poste], [session({ id: "x", title: "Réparer nginx" })]);
  expect(filtrer(choix, "reparer").map((c) => c.href)).toEqual(["#/session/x"]);
  expect(filtrer(choix, "terminal gpu").map((c) => c.href)).toEqual(["#/terminal/gpu-1"]);
  expect(filtrer(choix, "poste")).toEqual([]); // le poste n'a pas de terminal SSH
});

test("Ctrl K : flèches et Entrée ouvrent le choix", async () => {
  const fermer = vi.fn();
  render(<Palette machines={[serveurA]} sessions={[]} onClose={fermer} />);
  await userEvent.type(screen.getByLabelText("Rechercher"), "cluster");
  await userEvent.keyboard("{ArrowDown}{ArrowUp}{Enter}");
  expect(location.hash).toBe("#/env/cluster-a");
  expect(fermer).toHaveBeenCalled();
});

test("les tâches : compteurs, puis la sortie d'une action au clic", async () => {
  render(<Taches journal={[entree(2, "en_cours"), entree(1, "erreur")]} machines={[gpu]} />);
  expect(screen.getByText("1 en cours")).toBeInTheDocument();
  expect(screen.getByText("1 en échec")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /Actions/ }));
  await userEvent.click(screen.getByText("action 1"));
  expect(screen.getByText("sortie")).toBeInTheDocument();
});

test("vue d'ensemble : machines du cluster, alerte à traiter, Demander à Claude ouvre une session", async () => {
  const cree = vi.spyOn(api, "create").mockResolvedValue(session({ id: "n" }));
  const onCreated = vi.fn();
  render(
    <ToastProvider>
      <Ensemble
        machines={[poste, serveurA, gpu]}
        sessions={[]}
        etats={{ "cluster-a": etat("cluster-a", 12), "gpu-1": etat("gpu-1", 80, false) }}
        alertes={[alerte("gpu-1:injoignable", "gpu-1", "crit")]}
        journal={[]}
        accords={[]}
        onCreated={onCreated}
        onAlertes={() => {}}
        onValider={() => {}}
      />
    </ToastProvider>,
  );
  expect(screen.getByText("1/2")).toBeInTheDocument(); // le poste n'est pas compté
  expect(screen.getByText("· injoignable")).toBeInTheDocument();
  expect(screen.getByTitle("CPU 12 % (dernière heure)")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Demander à Claude" }));
  expect(cree.mock.calls[0]![0]).toMatchObject({ kind: "independent", machine_id: "gpu-1", title: "alerte gpu-1:injoignable" });
  expect(onCreated).toHaveBeenCalled();
});

test("à traiter : le même problème sur deux nœuds tient en une ligne, Claude part du serveur", async () => {
  const cree = vi.spyOn(api, "create").mockResolvedValue(session({ id: "n" }));
  const gpu2 = { ...gpu, id: "gpu-2", name: "gpu-2" };
  const sec = (m: string) => ({ ...alerte(`${m}:securite`, m), titre: `1 mise(s) à jour de sécurité sur ${m}`, detail: "openssl" });
  render(
    <ToastProvider>
      <Ensemble
        machines={[serveurA, gpu, gpu2]}
        sessions={[]}
        etats={{}}
        alertes={[sec("gpu-1"), sec("gpu-2")]}
        journal={[]}
        accords={[]}
        onCreated={() => {}}
        onAlertes={() => {}}
        onValider={() => {}}
      />
    </ToastProvider>,
  );
  expect(screen.getAllByText("Mises à jour de sécurité")).toHaveLength(1);
  await userEvent.click(screen.getByRole("button", { name: "Demander à Claude" }));
  expect(cree.mock.calls.at(-1)![0]).toMatchObject({ machine_id: "cluster-a", title: "Mises à jour de sécurité (2 machines)" });
});
