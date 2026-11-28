import { describe, expect, it } from "vitest";
import { terminalUrl } from "../api";
import { installCommand } from "../labels";
import { closeMessage } from "./TerminalView";

describe("terminal de secours", () => {
  it("dit pourquoi le canal se ferme", () => {
    expect(closeMessage(1000, "session terminée")).toEqual({ ok: true, text: "Session terminée." });
    expect(closeMessage(4502, "clé de l'app refusée : pose d'abord la clé sur cette machine").text).toMatch(/pose d'abord/);
    expect(closeMessage(4401, "").text).toMatch(/recharge/);
    expect(closeMessage(1006, "")).toEqual({ ok: false, text: "Connexion perdue." });
  });

  it("ouvre le canal de la machine, à la taille du terminal", () => {
    const url = new URL(terminalUrl("gpu-1", 100, 30));
    expect(url.pathname).toBe("/ws/terminal/gpu-1");
    expect(url.searchParams.get("cols")).toBe("100");
    expect(url.searchParams.get("rows")).toBe("30");
  });

  it("installe en mode relais, avec sudo si besoin, et valide la ligne", () => {
    expect(installCommand()).toContain("installer.sh | $s bash -s -- --relais\r");
    expect(installCommand()).toContain('[ "$(id -u)" = 0 ] || s=sudo');
    expect(installCommand(true)).toContain("--relais --conteneur\r");
  });
});
