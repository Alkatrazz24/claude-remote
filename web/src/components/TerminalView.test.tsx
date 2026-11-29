import { describe, expect, it } from "vitest";
import { terminalUrl } from "../api";
import { claudeState, installCommand } from "../labels";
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

  it("lance la connexion de Claude Code à la place du shell", () => {
    const url = new URL(terminalUrl("poste", 80, 24, "connexion"));
    expect(url.searchParams.get("action")).toBe("connexion");
    expect(new URL(terminalUrl("serveur-a", 80, 24)).searchParams.has("action")).toBe(false);
  });

  it("dit où en est Claude Code après l'action", () => {
    const base = { ok: true, claude_remote: "x", claude_code: "2.1.400", erreur: null };
    expect(claudeState({ ...base, claude_connecte: true, claude_methode: "abonnement" })).toEqual({
      ok: true,
      text: "Claude Code 2.1.400 est connecté (abonnement).",
    });
    expect(claudeState({ ...base, claude_connecte: false })).toMatchObject({ ok: false, aConnecter: true });
    expect(claudeState({ ...base, claude_code: null }).text).toMatch(/pas installé/);
    expect(claudeState({ ok: false, claude_remote: null, claude_code: null, erreur: "pas de réponse" }).text).toBe("pas de réponse");
  });
});
