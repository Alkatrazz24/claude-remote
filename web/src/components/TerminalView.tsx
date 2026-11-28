import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { terminalUrl } from "../api";
import type { Machine } from "../types";

type Etat = { kind: "connexion" } | { kind: "ouvert" } | { kind: "ferme"; ok: boolean; text: string };

/** Ce qu'on dit à la personne quand le canal se ferme. */
export function closeMessage(code: number, reason: string): { ok: boolean; text: string } {
  if (code === 1000) return { ok: true, text: "Session terminée." };
  if (code === 4401) return { ok: false, text: "Mot de passe de l'interface refusé : recharge la page." };
  if (code >= 4000 && code < 5000 && reason) return { ok: false, text: reason };
  return { ok: false, text: "Connexion perdue." };
}

interface Props {
  machine: Machine | undefined;
  machineId: string;
  /** Tapée dès l'ouverture : l'installation lancée depuis l'écran Machines. */
  command?: string;
}

export function TerminalView({ machine, machineId, command }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [etat, setEtat] = useState<Etat>({ kind: "connexion" });
  const [essai, setEssai] = useState(0);

  useEffect(() => {
    if (!box.current) return;
    const css = getComputedStyle(document.body);
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: css.getPropertyValue("--f-mono") || "monospace",
      fontSize: 13,
      // sombre dans les deux thèmes, comme un terminal ; couleurs tirées de theme/tokens.css
      theme: { background: css.getPropertyValue("--term-bg").trim() || "#0f1520", foreground: css.getPropertyValue("--term-fg").trim() || "#d6e2f0" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(box.current);
    fit.fit();
    setEtat({ kind: "connexion" });

    const ws = new WebSocket(terminalUrl(machineId, term.cols, term.rows));
    const send = (msg: object) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));
    ws.onopen = () => {
      setEtat({ kind: "ouvert" });
      term.focus();
      if (command) send({ type: "input", data: command });
    };
    ws.onmessage = (e) => term.write(typeof e.data === "string" ? e.data : "");
    ws.onclose = (e) => setEtat({ kind: "ferme", ...closeMessage(e.code, e.reason) });
    const input = term.onData((data) => send({ type: "input", data }));
    const resize = term.onResize(({ cols, rows }) => send({ type: "resize", cols, rows }));
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(box.current);

    return () => {
      observer.disconnect();
      input.dispose();
      resize.dispose();
      ws.onclose = null;
      ws.close();
      term.dispose();
    };
  }, [machineId, command, essai]);

  const name = machine?.name ?? machineId;
  return (
    <>
      <div className="head">
        <div>
          <h1>Terminal de secours · {name}</h1>
          <p>
            Un shell sur <span className="mono">{machine?.ssh_target ?? name}</span>, avec la clé de l'app
            {machine?.parent_id ? `, en passant par ${machine.parent_id}` : ""}. Le garde-fou de Claude ne s'applique pas ici.
          </p>
        </div>
        <div className="acts">
          {etat.kind === "ferme" && (
            <button className="btn primary" type="button" onClick={() => setEssai((n) => n + 1)}>
              Rouvrir
            </button>
          )}
          <a className="btn" href="#/machines">
            Fermer
          </a>
        </div>
      </div>
      <div className="pad term-pad">
        {command && (
          <p className="note">
            Installation de claude-remote sur la machine. Quand elle est finie, lance <span className="mono">claude</span>{" "}
            puis <span className="mono">/login</span> ici si on te le demande, puis « Tester » sur l'écran Machines.
          </p>
        )}
        <p className={etat.kind === "ferme" && !etat.ok ? "mnote err" : "mnote"} role="status">
          {etat.kind === "connexion" ? "Connexion…" : etat.kind === "ouvert" ? "Connecté." : etat.text}
        </p>
        <div className="term" ref={box} />
      </div>
    </>
  );
}
