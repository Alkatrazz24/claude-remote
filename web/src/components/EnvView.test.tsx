import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api, ApiError } from "../api";
import { ToastProvider } from "./bits";
import type { Machine, Services } from "../types";
import { EnvView } from "./EnvView";

const s01: Machine = { id: "s01", name: "s01", role: "relay", kind: "serveur", ssh_target: "root@10.0.0.1", claude_code_version: null };
const gpu: Machine = { id: "gpu-1", name: "gpu-1", role: "relay", kind: "noeud", parent_id: "s01", ssh_target: "root@10.0.0.61", claude_code_version: null };
const autre: Machine = { id: "s02", name: "s02", role: "relay", kind: "serveur", ssh_target: "root@10.1.0.1", claude_code_version: null };

const svc = (en_echec: string[], actif = "active"): Services => ({
  systemd: true,
  services: [{ nom: "grafana-server", etat: "enabled", actif, detail: "running", description: "Grafana", connu: "Grafana" }],
  conteneurs: [],
  ports: ["0.0.0.0:3000"],
  en_echec,
});

afterEach(() => vi.restoreAllMocks());

test("vérifications : échecs et machines injoignables, puis où tourne chaque service suivi", async () => {
  const lire = vi.spyOn(api, "services").mockImplementation(async (id) => {
    if (id === "gpu-1") throw new ApiError(502, "connexion refusée");
    return svc(["grafana-server"], "failed");
  });
  render(<EnvView serveur={s01} machines={[s01, gpu, autre]} sessions={[]} tab="services" onCreated={() => {}} />);
  expect(await screen.findByText(/injoignable : connexion refusée/)).toBeInTheDocument();
  expect(await screen.findByText(/grafana-server en échec/)).toBeInTheDocument();
  expect(screen.getByText("s01 · failed")).toBeInTheDocument();
  // seul le serveur et son nœud sont lus, pas l'autre cluster
  expect(lire.mock.calls.map((c) => c[0]).sort()).toEqual(["gpu-1", "s01"]);
});

test("tout est OK quand aucune machine n'a de service en échec", async () => {
  vi.spyOn(api, "services").mockResolvedValue(svc([]));
  render(<EnvView serveur={s01} machines={[s01, gpu]} sessions={[]} tab="services" onCreated={() => {}} />);
  expect(await screen.findByText("Tout est OK sur 2 machine(s).")).toBeInTheDocument();
});

test("atelier : modifier un agent l'enregistre sur la machine choisie", async () => {
  vi.spyOn(api, "atelier").mockResolvedValue({ agents: [{ nom: "stockage", contenu: "v1" }], skills: [], documentation: "" });
  const save = vi.spyOn(api, "saveAtelier").mockResolvedValue(undefined);
  render(
    <ToastProvider>
      <EnvView serveur={s01} machines={[s01, gpu]} sessions={[]} tab="atelier" onCreated={() => {}} />
    </ToastProvider>,
  );
  await userEvent.click(await screen.findByText("stockage"));
  const zone = screen.getByLabelText("Contenu de stockage");
  await userEvent.clear(zone);
  await userEvent.type(zone, "v2");
  await userEvent.click(screen.getAllByRole("button", { name: "Enregistrer" })[0]!);
  expect(save).toHaveBeenCalledWith("s01", "agents", "stockage", "v2");
});

test("atelier : demander à Claude ouvre la session renvoyée", async () => {
  vi.spyOn(api, "atelier").mockResolvedValue({ agents: [], skills: [], documentation: "" });
  const session = { id: "x1" } as never;
  const ask = vi.spyOn(api, "askAtelier").mockResolvedValue(session);
  const onCreated = vi.fn();
  render(<EnvView serveur={s01} machines={[s01]} sessions={[]} tab="atelier" onCreated={onCreated} />);
  await userEvent.type(await screen.findByLabelText("Nom"), "stockage");
  await userEvent.type(screen.getByLabelText("Consigne pour Claude"), "ajoute la carte des disques");
  await userEvent.click(screen.getByRole("button", { name: "Demander à Claude" }));
  expect(ask).toHaveBeenCalledWith("s01", "agents", "stockage", "ajoute la carte des disques");
  expect(onCreated).toHaveBeenCalledWith(session);
});
