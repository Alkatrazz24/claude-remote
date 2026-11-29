import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ev, session } from "../fixtures";
import { Thread, describeInput, toItems } from "./Thread";

test("un appel d'outil et son résultat sont réunis", () => {
  const items = toItems([
    ev(1, "user_message", { text: "état ?" }),
    ev(2, "tool", { id: "t1", name: "Read", input: { file_path: "/etc/hosts" } }),
    ev(3, "tool_result", { tool_use_id: "t1", output: "127.0.0.1 localhost", is_error: false }),
    ev(4, "assistant_message", { text: "Fini." }),
  ]);
  expect(items.map((i) => i.kind)).toEqual(["user", "tool", "assistant"]);
  expect(items[1]).toMatchObject({ name: "Read", input: "/etc/hosts", output: "127.0.0.1 localhost" });
});

test("un refus de claude-remote se fusionne avec l'appel, dans les deux ordres", () => {
  const reason = "Bash refusé : lecture seule";
  const before = toItems([
    ev(1, "tool", { name: "Bash", input: { command: "ls" }, denied: true, reason }),
    ev(2, "tool", { id: "t1", name: "Bash", input: { command: "ls" } }),
    ev(3, "tool_result", { tool_use_id: "t1", output: "hook error", is_error: true }),
  ]);
  const after = toItems([
    ev(1, "tool", { id: "t1", name: "Bash", input: { command: "ls" } }),
    ev(2, "tool", { name: "Bash", input: { command: "ls" }, denied: true, reason }),
  ]);
  for (const items of [before, after]) {
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "tool", name: "Bash", input: "ls", denied: reason });
  }
});

test("le résumé d'entrée privilégie la commande ou le fichier", () => {
  expect(describeInput({ command: "ls -la" })).toBe("ls -la");
  expect(describeInput({ pattern: "*.py", path: "/src" })).toBe("/src");
  expect(describeInput({ todos: [] })).toBe('{"todos":[]}');
  expect(describeInput({})).toBe("");
});

test("le fil affiche messages, refus, erreur et l'indicateur de travail", () => {
  render(
    <Thread
      machineName="main"
      color="red"
      running
      events={[
        ev(1, "user_message", { text: "Bonjour" }),
        ev(2, "tool", { name: "Write", input: { file_path: "/root/x" }, denied: true, reason: "écriture refusée" }),
        ev(3, "error", { message: "Claude Code a échoué : plus de quota" }),
      ]}
    />,
  );
  expect(screen.getByText("Bonjour")).toBeInTheDocument();
  expect(screen.getByText(/Refusé par claude-remote : écriture refusée/)).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("plus de quota");
  expect(screen.getByText(/Claude travaille sur main/)).toBeInTheDocument();
});

test("une proposition de sous-session devient une carte, puis la décision s'y ajoute", () => {
  const request = ev(2, "launch_request", { approval_id: 7, title: "Pilotes", machine_id: "worker-1", cwd: "/opt", prompt: "Installe" });
  const pending = toItems([request]);
  expect(pending[0]).toMatchObject({ kind: "launch", approvalId: 7, machine: "worker-1" });
  expect(pending[0]).not.toHaveProperty("decision");
  const decided = toItems([request, ev(3, "launch_decision", { approval_id: 7, decision: "approved", session_id: "sub1" })]);
  expect(decided).toHaveLength(1);
  expect(decided[0]).toMatchObject({ decision: "approved", sessionId: "sub1" });
});

test("les messages remis par claude-remote ne s'affichent pas comme les tiens", () => {
  const items = toItems([
    ev(1, "user_message", { text: "Consigne de l'orchestrateur (session « P ») :\nfais x", kind: "brief", from_session: "p" }),
    ev(2, "user_message", { text: "Résultat de la sous-session « S » (main) :\nfini", kind: "result", from_session: "s" }),
    ev(3, "result", { summary: "fini" }),
    ev(4, "tool", { id: "t", name: "mcp__claude-remote__return_result", input: { summary: "fini" } }),
  ]);
  expect(items.map((i) => i.kind)).toEqual(["notice", "notice", "returned", "tool"]);
  render(<Thread events={[ev(4, "tool", { id: "t", name: "mcp__claude-remote__return_result", input: { summary: "fini" } })]} machineName="main" color="red" running={false} />);
  expect(screen.getByText("Renvoyer le résultat · fini")).toBeInTheDocument();
});

test("Lancer et Refuser transmettent la décision, puis la carte montre la sous-session", async () => {
  const onDecide = vi.fn().mockResolvedValue(undefined);
  const request = ev(1, "launch_request", { approval_id: 3, title: "Pilotes", machine_id: "worker-1", cwd: "/opt", prompt: "Installe" });
  const { rerender } = render(<Thread events={[request]} machineName="main" color="red" running={false} onDecide={onDecide} />);
  await userEvent.click(screen.getByRole("button", { name: "Lancer" }));
  expect(onDecide).toHaveBeenCalledWith(3, "approved", undefined);
  rerender(
    <Thread
      events={[request, ev(2, "launch_decision", { approval_id: 3, decision: "approved", session_id: "sub" })]}
      sessions={[session({ id: "sub", title: "Pilotes GPU" })]}
      machineName="main"
      color="red"
      running={false}
      onDecide={onDecide}
    />,
  );
  expect(screen.queryByRole("button", { name: "Lancer" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Pilotes GPU/ })).toHaveAttribute("href", "#/session/sub");
});

test("une demande d'accord d'outil : Autoriser envoie la réponse, puis la carte se referme", async () => {
  const onDecide = vi.fn().mockResolvedValue(undefined);
  const request = ev(1, "permission_request", {
    approval_id: 9,
    tool: "Bash",
    input: { command: "dnf install -y htop" },
    reason: "installation ou mise à jour de paquets",
  });
  const { rerender } = render(<Thread events={[request]} machineName="main" color="red" running={false} onDecide={onDecide} />);
  const card = screen.getByRole("group", { name: "Demande d'accord : installation ou mise à jour de paquets" });
  expect(card).toHaveTextContent("dnf install -y htop");
  await userEvent.click(screen.getByRole("button", { name: "Autoriser" }));
  expect(onDecide).toHaveBeenCalledWith(9, "approved", undefined);
  expect(screen.getByRole("button", { name: "Refuser" })).toBeDisabled();

  rerender(
    <Thread
      events={[request, ev(2, "permission_decision", { approval_id: 9, decision: "denied" })]}
      machineName="main"
      color="red"
      running={false}
      onDecide={onDecide}
    />,
  );
  expect(screen.queryByRole("button", { name: "Autoriser" })).not.toBeInTheDocument();
  expect(screen.getByText(/Refusé par toi/)).toBeInTheDocument();
});

test("une demande que plus rien n'attend se referme et le dit", () => {
  const request = ev(1, "permission_request", { approval_id: 4, tool: "Write", input: { file_path: "/root/a" }, reason: "écriture" });
  render(
    <Thread
      events={[request, ev(2, "permission_decision", { approval_id: 4, decision: "denied", expired: true })]}
      machineName="main"
      color="red"
      running={false}
      onDecide={vi.fn()}
    />,
  );
  expect(screen.queryByRole("button", { name: "Autoriser" })).not.toBeInTheDocument();
  expect(screen.getByText(/N'attend plus : le tour de Claude s'est arrêté/)).toBeInTheDocument();
});

test("une erreur de réponse s'affiche et rend les boutons", async () => {
  const onDecide = vi.fn().mockRejectedValue(new Error("cette demande n'attend plus"));
  const request = ev(1, "permission_request", { approval_id: 2, tool: "Write", input: { file_path: "/root/a" }, reason: "écriture" });
  render(<Thread events={[request]} machineName="main" color="red" running={false} onDecide={onDecide} />);
  await userEvent.click(screen.getByRole("button", { name: "Refuser" }));
  expect(await screen.findByText("cette demande n'attend plus")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Autoriser" })).toBeEnabled();
});

test("la carte de lancement montre le modèle choisi par Claude, qu'on peut changer avant de lancer", async () => {
  const onDecide = vi.fn().mockResolvedValue(undefined);
  const request = ev(1, "launch_request", {
    approval_id: 4,
    title: "RAID",
    machine_id: "worker-1",
    cwd: "~",
    prompt: "Lis /proc/mdstat",
    model: "claude-haiku-5-5",
    effort: "low",
  });
  const { rerender } = render(<Thread events={[request]} machineName="main" color="red" running={false} onDecide={onDecide} />);
  expect(screen.getByLabelText("Modèle")).toHaveValue("claude-haiku-5-5");
  expect(screen.getByText("choisi par Claude pour cette tâche")).toBeInTheDocument();
  await userEvent.selectOptions(screen.getByLabelText("Modèle"), "Sonnet 5.5");
  await userEvent.click(screen.getByRole("button", { name: "Lancer" }));
  expect(onDecide).toHaveBeenCalledWith(4, "approved", { model: "claude-sonnet-5-5", effort: "low" });
  rerender(
    <Thread
      events={[request, ev(2, "launch_decision", { approval_id: 4, decision: "approved", session_id: "sub" })]}
      machineName="main"
      color="red"
      running={false}
    />,
  );
  expect(screen.getByText("Haiku 5.5 · effort faible")).toBeInTheDocument(); // sans la session sous la main : la proposition
});
