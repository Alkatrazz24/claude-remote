import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { api, terminalUrl } from "../api";
import { claudeState, type EtatClaude } from "../labels";
import type { Machine, TerminalAction } from "../types";

type Etat = { kind: "connexion" } | { kind: "ouvert" } | { kind: "ferme"; ok: boolean; text: string };

const TITRES: Record<TerminalAction, string> = {
  connexion: "Connexion de Claude Code",
  "installer-claude": "Installation de Claude Code",
};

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
  /** Lancée à la place du shell : `claude auth login`, ou l'installateur de Claude Code. */
  action?: TerminalAction;
  /** Après une action, la machine est testée de nouveau : la liste à jour remonte ici. */
  onChanged?: (machines: Machine[]) => void;
}

export function TerminalView({ machine, machineId, command, action, onChanged }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [etat, setEtat] = useState<Etat>({ kind: "connexion" });
  const [essai, setEssai] = useState(0);
  const [verdict, setVerdict] = useState<EtatClaude | null>(null);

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
    setVerdict(null);

    const ws = new WebSocket(terminalUrl(machineId, term.cols, term.rows, action));
    const send = (msg: object) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));
    ws.onopen = () => {
      setEtat({ kind: "ouvert" });
      term.focus();
      if (command) send({ type: "input", data: command });
    };
    ws.onmessage = (e) => term.write(typeof e.data === "string" ? e.data : "");
    ws.onclose = (e) => {
      setEtat({ kind: "ferme", ...closeMessage(e.code, e.reason) });
      if (!action) return;
      // L'action finie (ou interrompue), on regarde où en est Claude Code sur la machine.
      setVerdict({ ok: true, text: "Vérification de Claude Code…" });
      api
        .testMachine(machineId)
        .then(async (r) => {
          setVerdict(claudeState(r));
          onChanged?.(await api.machines());
        })
        .catch((err: Error) => setVerdict({ ok: false, text: err.message }));
    };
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
    // onChanged change à chaque rendu du parent : il ne doit pas rouvrir le terminal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [machineId, command, action, essai]);

  const name = machine?.name ?? machineId;
  return (
    <>
      <div className="head">
        <div>
          <h1>
            {action ? TITRES[action] : "Terminal de secours"} · {name}
          </h1>
          {action ? (
            <p>
              {machine?.role === "contact" ? "Sur cette machine, pour le compte qui fait tourner claude-remote." : `Sur ${machine?.ssh_target ?? name}, avec la clé de l'app.`}{" "}
              Les identifiants restent sur la machine : l'app ne les lit ni ne les garde.
            </p>
          ) : (
            <p>
              Un shell sur <span className="mono">{machine?.ssh_target ?? name}</span>, avec la clé de l'app
              {machine?.parent_id ? `, en passant par ${machine.parent_id}` : ""}. Le garde-fou de Claude ne s'applique pas ici.
            </p>
          )}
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
            Installation de claude-remote sur la machine. Quand elle est finie, « Tester » puis « Se connecter » sur l'écran Machines.
          </p>
        )}
        {action === "connexion" && (
          <p className="note">
            Ouvre le lien affiché, connecte-toi avec ton abonnement Claude, puis colle ici le code donné si on te le demande
            (clic droit ou Ctrl+Maj+V). Si la commande n'est pas reconnue (Claude Code trop ancien), ouvre le{" "}
            {machine?.role === "contact" ? "terminal de la machine" : <a href={`#/terminal/${machineId}`}>terminal de secours</a>} et lance{" "}
            <span className="mono">claude</span> puis <span className="mono">/login</span>.
          </p>
        )}
        {action === "installer-claude" && (
          <p className="note">Installateur officiel de Claude Code, pour ce compte. Ensuite : « Se connecter ».</p>
        )}
        <p className={etat.kind === "ferme" && !etat.ok ? "mnote err" : "mnote"} role="status">
          {etat.kind === "connexion" ? "Connexion…" : etat.kind === "ouvert" ? (action ? "En cours…" : "Connecté.") : etat.text}
        </p>
        {verdict && (
          <p className={verdict.ok ? "mnote ok" : "mnote err"} role="status" aria-label="État de Claude Code">
            {verdict.text}
            {verdict.aConnecter && action === "installer-claude" && (
              <>
                {" "}
                <a href={`#/terminal/${machineId}/connexion`}>Se connecter</a>
              </>
            )}
          </p>
        )}
        <div className="term" ref={box} />
      </div>
    </>
  );
}
