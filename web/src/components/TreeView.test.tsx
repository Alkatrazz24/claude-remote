import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { machines, session } from "../fixtures";
import { ToastProvider } from "./bits";
import { TreeView } from "./TreeView";

test("l'arbre dessine une ligne par session, les forks en pointillés", async () => {
  const sessions = [
    session({ id: "p", title: "Principale", kind: "principal", status: "running" }),
    session({ id: "f", title: "Essai", kind: "fork", parent_id: "p", created_at: "2026-11-27T10:05:00+00:00" }),
  ];
  const { container } = render(
    <ToastProvider>
      <TreeView sessions={sessions} machines={machines} onCreated={() => {}} reducedMotion />
    </ToastProvider>,
  );
  const lanes = container.querySelectorAll("path.lane");
  expect(lanes).toHaveLength(2);
  expect(container.querySelector('path[data-kind="fork"]')).toHaveAttribute("stroke-dasharray", "5 4");
  expect(container.querySelector('path[data-kind="principal"]')).not.toHaveAttribute("stroke-dasharray");
  // Cliquer sur une ligne montre son détail.
  await userEvent.click(screen.getByRole("button", { name: /Essai/ }));
  expect(screen.getByText(/Copie de l'historique de « Principale »/)).toBeInTheDocument();
});

test("sans session, l'arbre invite à en démarrer une", () => {
  render(<TreeView sessions={[]} machines={machines} onCreated={() => {}} reducedMotion />);
  expect(screen.getByRole("link", { name: /Démarre la première/ })).toHaveAttribute("href", "#/nouvelle");
});
