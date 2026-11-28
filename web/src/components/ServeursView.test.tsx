import { render, screen, within } from "@testing-library/react";
import type { ServeurInfo } from "../client";
import { machines } from "../fixtures";
import { ServeursView } from "./ServeursView";

const serveurs: ServeurInfo[] = [
  { id: "cluster-a", cible: "root@10.0.0.1", etat: "connecte", erreur: null, version: "0.1.0", auth: true },
  { id: "cluster-b", cible: "root@10.1.0.1", etat: "injoignable", erreur: "Permission denied (publickey).", auth: undefined },
  { id: "cluster-c", cible: "http://10.2.0.1:8790", etat: "connecte", erreur: null, auth: true },
];

function json(data: unknown): Response {
  return new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("claude-remote-token:cluster-a", "mdp-a");
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url === "/client/serveurs") return Promise.resolve(json(serveurs));
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (url.startsWith("/s/cluster-a/") && auth !== "Bearer mdp-a") return Promise.resolve(new Response("", { status: 401 }));
      if (url.endsWith("/api/machines")) return Promise.resolve(json(machines));
      if (url.endsWith("/api/sessions")) return Promise.resolve(json([{ status: "running" }, { status: "done" }]));
      return Promise.resolve(new Response("", { status: 404 }));
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

test("chaque serveur montre son état, ses machines et un lien pour l'ouvrir", async () => {
  render(<ServeursView initial={serveurs} every={60_000} />);
  const items = within(screen.getByRole("list", { name: "Serveurs" })).getAllByRole("listitem");
  expect(items).toHaveLength(3);

  const [a, b, c] = items as [HTMLElement, HTMLElement, HTMLElement];
  expect(within(a).getByText("connecté")).toBeInTheDocument();
  expect(await within(a).findByText(/2 machines \(main, worker-1\) · 2 sessions, 1 active/)).toBeInTheDocument();
  expect(within(a).getByRole("link", { name: "Ouvrir cluster-a" })).toHaveAttribute("href", "/s/cluster-a/");

  expect(within(b).getByText("injoignable")).toBeInTheDocument();
  expect(within(b).getByText("Permission denied (publickey).")).toBeInTheDocument();

  // Sans mot de passe retenu, on invite à ouvrir le serveur une fois.
  expect(within(c).getByText(/Ouvre-le une fois avec son mot de passe/)).toBeInTheDocument();
});
