import { basePath } from "./api";

describe("basePath", () => {
  it("parle à la racine quand le serveur sert l'interface", () => {
    expect(basePath("/")).toBe("");
    expect(basePath("/index.html")).toBe("");
  });

  it("parle au serveur choisi derrière le mode client", () => {
    expect(basePath("/s/a/")).toBe("/s/a");
    expect(basePath("/s/cluster-b")).toBe("/s/cluster-b");
    expect(basePath("/s/S01/")).toBe("");
  });
});
