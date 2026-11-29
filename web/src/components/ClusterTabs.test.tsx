import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../api";
import { entree, etat, gpu, serveurA } from "../supervision.fixtures";
import type { EtatMachine } from "../types";
import { ToastProvider } from "./bits";
import { chaleur, LogicielsTab, ReseauTab, TableauTab } from "./ClusterTabs";
import { MachineView } from "./MachineView";

afterEach(() => vi.restoreAllMocks());

function avec(e: EtatMachine, logiciels: Record<string, string>, ports: string[]): EtatMachine {
  return { ...e, systeme: { ...e.systeme!, logiciels, ports: ports.map((adresse) => ({ adresse, processus: "sshd" })) } };
}

const etats = {
  "cluster-a": avec(etat("cluster-a", 10), { claude: "2.1.3", podman: "5.2.1" }, ["0.0.0.0:22"]),
  "gpu-1": avec(etat("gpu-1", 95), { claude: "2.1.0" }, ["0.0.0.0:22", "[::]:22"]),
};

test("carte de chaleur : une ligne par machine, les cases suivent la charge", () => {
  render(<TableauTab membres={[serveurA, gpu]} etats={etats} alertes={[]} />);
  expect(screen.getByTitle("CPU : 95 %").querySelector("span")?.getAttribute("style")).toContain("var(--crit)");
  expect(screen.getAllByTitle("GPU : inconnu")).toHaveLength(2);
  expect(chaleur(50)).toContain("color-mix");
});

test("logiciels : une version différente ressort, ports regroupés", () => {
  render(<LogicielsTab membres={[serveurA, gpu]} etats={etats} alertes={[]} />);
  expect(screen.getByText("2.1.0")).toHaveStyle({ fontWeight: "600" });
  expect(screen.getByText("5.2.1")).not.toHaveStyle({ fontWeight: "600" });
  render(<ReseauTab membres={[serveurA, gpu]} etats={etats} alertes={[]} />);
  expect(screen.getByText("22 · sshd").parentElement).toHaveTextContent("cluster-a, gpu-1");
});

test("fiche machine : redémarrer demande un second clic, puis l'action part", async () => {
  vi.spyOn(api, "mesures").mockResolvedValue([]);
  const reboot = vi.spyOn(api, "redemarrer").mockResolvedValue(entree(9, "en_cours"));
  const journaux = vi.spyOn(api, "journaux").mockResolvedValue({ sortie: "nginx démarré" });
  render(
    <ToastProvider>
      <MachineView
        machine={gpu}
        machines={[serveurA, gpu]}
        sessions={[]}
        etat={etats["gpu-1"]}
        etats={etats}
        alertes={[]}
        journal={[entree(3)]}
        unite="nginx"
        onCreated={() => {}}
        onAlertes={() => {}}
      />
    </ToastProvider>,
  );
  expect(await screen.findByText("nginx démarré")).toBeInTheDocument();
  expect(journaux).toHaveBeenCalledWith("gpu-1", "nginx", 200);
  expect(screen.getByText("Pas encore assez de relevés (un par minute).")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Redémarrer maintenant" }));
  expect(reboot).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Confirmer : redémarrer maintenant" }));
  expect(reboot).toHaveBeenCalledWith("gpu-1");
  expect(within(screen.getByRole("status")).getByText(/lancé, suivi dans les actions en bas/)).toBeInTheDocument();
});
