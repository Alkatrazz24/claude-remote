import { expect, test } from "vitest";
import { chemin, construire, dependants, disposer, enPanne, H, L } from "./graphe";
import { etat, gpu, serveurA } from "./supervision.fixtures";

function graphe() {
  const e1 = etat("cluster-a");
  e1.systeme!.ports = [{ adresse: "127.0.0.1:8420", processus: "claude-remote" }, { adresse: "0.0.0.0:22", processus: "sshd" }];
  e1.systeme!.logiciels = { podman: "5.2" };
  const e2 = etat("gpu-1");
  e2.systeme!.ports = [{ adresse: "0.0.0.0:11434", processus: "ollama" }, { adresse: "0.0.0.0:22", processus: null }];
  e2.systeme!.en_echec = ["ollama.service", "dcgm.service"];
  return construire([serveurA, gpu], { "cluster-a": e1, "gpu-1": e2 }, ["graphify", "dns", "graphify"]);
}

test("le graphe reprend machines, services en écoute ou en échec, logiciels et skills", () => {
  const g = graphe();
  expect(g.noeuds.map((n) => n.id)).toEqual([
    "cluster-a", "cluster-a/claude-remote", "cluster-a/sshd", "cluster-a/logiciel:podman",
    "gpu-1", "gpu-1/ollama", "gpu-1/dcgm", "skill:graphify", "skill:dns",
  ]);
  expect(g.liens).toContainEqual({ de: "gpu-1", vers: "cluster-a", type: "réseau" });
  expect(g.liens).toContainEqual({ de: "gpu-1/ollama", vers: "gpu-1", type: "tourne sur" });
  expect([...enPanne(g)]).toEqual(["gpu-1/ollama", "gpu-1/dcgm"]); // ollama écoute mais son unité est en échec
});

test("une machine injoignable est en panne", () => {
  const g = construire([serveurA, gpu], { "gpu-1": etat("gpu-1", 0, false) }, []);
  expect([...enPanne(g)]).toEqual(["gpu-1"]);
});

test("ce qui casse si un élément tombe remonte les liens, sans les skills", () => {
  const g = graphe();
  expect([...dependants(g, "gpu-1")].sort()).toEqual(["gpu-1", "gpu-1/dcgm", "gpu-1/ollama"]);
  const serveur = dependants(g, "cluster-a");
  expect(serveur.has("gpu-1/ollama")).toBe(true); // le nœud passe par le serveur
  expect(serveur.has("skill:graphify")).toBe(false);
});

test("chemin le plus court, et vide quand il n'y en a pas", () => {
  const g = graphe();
  expect([...chemin(g, "gpu-1/ollama", "cluster-a/sshd")]).toEqual(["cluster-a/sshd", "cluster-a", "gpu-1", "gpu-1/ollama"]);
  expect(chemin(g, "gpu-1", "absent").size).toBe(0);
});

test("chaque élément a une place dans le cadre", () => {
  const g = graphe();
  const pos = disposer(g);
  expect(pos.get("cluster-a")).toEqual([L / 2, H / 2]);
  for (const n of g.noeuds) {
    const [x, y] = pos.get(n.id)!;
    expect(x >= 0 && x <= L && y >= 0 && y <= H).toBe(true);
  }
});
