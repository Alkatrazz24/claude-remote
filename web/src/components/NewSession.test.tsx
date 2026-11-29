import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../api";
import { machines, session } from "../fixtures";
import { NewSession, kindChoices, openPrincipal } from "./NewSession";

afterEach(() => vi.restoreAllMocks());

test("sans principale : on propose de la créer, sous-session et fork sont indisponibles", () => {
  const c = kindChoices(undefined);
  expect(c.filter((x) => !x.disabled).map((x) => x.kind)).toEqual(["principal", "independent"]);
});

test("avec principale : sous-session, fork et indépendante ; pas de fork avant son premier tour", () => {
  const p = session({ id: "p", kind: "principal" });
  expect(kindChoices(p).filter((x) => !x.disabled).map((x) => x.kind)).toEqual(["sub", "fork", "independent"]);
  const fresh = session({ id: "p", kind: "principal", sdk_session_id: null, status: "running" });
  expect(kindChoices(fresh).find((x) => x.kind === "fork")!.disabled).toMatch(/premier tour/);
});

test("une principale terminée n'est plus « ouverte »", () => {
  expect(openPrincipal([session({ id: "p", kind: "principal", status: "done" })])).toBeUndefined();
  expect(openPrincipal([session({ id: "p", kind: "principal", status: "paused" })])?.id).toBe("p");
});

test("démarrer une sous-session sur worker-1 envoie la bonne demande", async () => {
  const user = userEvent.setup();
  const created = session({ id: "new", kind: "sub", parent_id: "p", machine_id: "worker-1" });
  const create = vi.spyOn(api, "create").mockResolvedValue(created);
  const onCreated = vi.fn();
  render(
    <NewSession machines={machines} sessions={[session({ id: "p", kind: "principal" })]} onCreated={onCreated} reducedMotion />,
  );
  await user.click(screen.getByRole("button", { name: /worker-1/ }));
  await user.clear(screen.getByLabelText("Dossier de travail"));
  await user.type(screen.getByLabelText("Dossier de travail"), "/opt/app");
  await user.selectOptions(screen.getByLabelText("Modèle"), "Sonnet 5.5");
  await user.selectOptions(screen.getByLabelText("Effort"), "élevé");
  await user.type(screen.getByLabelText("Consignes"), "Réponds en français.");
  await user.type(screen.getByLabelText("Premier message"), "Prépare l'application");
  await user.click(screen.getByRole("button", { name: "Démarrer la session" }));
  expect(await screen.findByRole("list", { name: "Démarrage" })).toBeInTheDocument();
  await vi.waitFor(() => expect(onCreated).toHaveBeenCalledWith(created));
  expect(create).toHaveBeenCalledWith({
    kind: "sub",
    machine_id: "worker-1",
    prompt: "Prépare l'application",
    parent_id: "p",
    cwd: "/opt/app",
    permission_mode: "default",
    reglages: { model: "claude-sonnet-5-5", effort: "high", consignes: "Réponds en français.", atelier: true },
  });
});

test("sans session principale, un bouton la met en place d'un coup", async () => {
  const p = session({ id: "p", kind: "principal" });
  const principal = vi.spyOn(api, "principal").mockResolvedValue(p);
  const onCreated = vi.fn();
  render(<NewSession machines={machines} sessions={[]} onCreated={onCreated} reducedMotion />);
  await userEvent.click(screen.getByRole("button", { name: "Mettre en place la session principale" }));
  expect(principal).toHaveBeenCalledWith({ reglages: { model: null, effort: null, consignes: null, atelier: true } });
  expect(onCreated).toHaveBeenCalledWith(p);
});

test("un fork reste sur la machine de la principale", async () => {
  const user = userEvent.setup();
  const create = vi.spyOn(api, "create").mockResolvedValue(session({ id: "f" }));
  render(
    <NewSession
      machines={machines}
      sessions={[session({ id: "p", kind: "principal", machine_id: "worker-1", cwd: "/opt" })]}
      onCreated={() => {}}
      reducedMotion
    />,
  );
  await user.click(screen.getByRole("button", { name: /Fork de la principale/ }));
  expect(screen.getByRole("button", { name: /main/ })).toBeDisabled();
  await user.type(screen.getByLabelText("Premier message"), "autre piste");
  await user.click(screen.getByRole("button", { name: "Démarrer la session" }));
  await vi.waitFor(() => expect(create).toHaveBeenCalled());
  expect(create.mock.calls[0]![0]).toMatchObject({ kind: "fork", machine_id: "worker-1", parent_id: "p" });
});

test("sans premier message, on le demande au lieu d'appeler le serveur", async () => {
  const user = userEvent.setup();
  const create = vi.spyOn(api, "create");
  render(<NewSession machines={machines} sessions={[]} onCreated={() => {}} reducedMotion />);
  await user.click(screen.getByRole("button", { name: "Démarrer la session" }));
  expect(screen.getByRole("alert")).toHaveTextContent("premier message");
  expect(create).not.toHaveBeenCalled();
});

test("une erreur du serveur s'affiche et rend le bouton", async () => {
  const user = userEvent.setup();
  vi.spyOn(api, "create").mockRejectedValue(new Error("une session principale est déjà ouverte"));
  render(<NewSession machines={machines} sessions={[]} onCreated={() => {}} reducedMotion />);
  await user.type(screen.getByLabelText("Premier message"), "x");
  await user.click(screen.getByRole("button", { name: "Démarrer la session" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("déjà ouverte");
  expect(screen.getByRole("button", { name: "Démarrer la session" })).toBeInTheDocument();
});

test("un nœud se mène depuis son serveur, sauf si on choisit le nœud lui-même", async () => {
  const user = userEvent.setup();
  const serveur = { ...machines[1]!, id: "cluster-a", name: "cluster-a", kind: "serveur" as const };
  const noeud = { ...machines[1]!, id: "gpu-1", name: "gpu-1", kind: "noeud" as const, parent_id: "cluster-a" };
  const create = vi.spyOn(api, "create").mockResolvedValue(session({ id: "n", machine_id: "gpu-1" }));
  render(<NewSession machines={[machines[0]!, serveur, noeud]} sessions={[]} onCreated={vi.fn()} reducedMotion />);
  await user.click(screen.getByRole("button", { name: /gpu-1/ }));
  expect(screen.getByRole("radio", { name: /Sur cluster-a, qui agit sur gpu-1 par SSH/ })).toBeChecked();
  await user.type(screen.getByLabelText("Premier message"), "Vérifie le GPU");
  await user.click(screen.getByRole("button", { name: "Démarrer la session" }));
  expect(await screen.findByText("Connexion à cluster-a, qui mènera gpu-1 par SSH")).toBeInTheDocument();
  await vi.waitFor(() => expect(create).toHaveBeenCalled());
  expect(create.mock.calls[0]![0]).not.toHaveProperty("on_node");
});

test("sur le nœud lui-même, la demande le précise", async () => {
  const user = userEvent.setup();
  const serveur = { ...machines[1]!, id: "cluster-a", name: "cluster-a", kind: "serveur" as const };
  const noeud = { ...machines[1]!, id: "gpu-1", name: "gpu-1", kind: "noeud" as const, parent_id: "cluster-a" };
  const create = vi.spyOn(api, "create").mockResolvedValue(session({ id: "n", machine_id: "gpu-1" }));
  render(<NewSession machines={[machines[0]!, serveur, noeud]} sessions={[]} onCreated={vi.fn()} reducedMotion />);
  await user.click(screen.getByRole("button", { name: /gpu-1/ }));
  await user.click(screen.getByRole("radio", { name: /Sur gpu-1 lui-même/ }));
  await user.type(screen.getByLabelText("Premier message"), "Sur place");
  await user.click(screen.getByRole("button", { name: "Démarrer la session" }));
  await vi.waitFor(() => expect(create).toHaveBeenCalled());
  expect(create.mock.calls[0]![0]).toMatchObject({ machine_id: "gpu-1", on_node: true });
});
