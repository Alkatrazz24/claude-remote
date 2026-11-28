import { useState } from "react";

const COULEURS = ["--bg", "--panel", "--panel-2", "--line", "--fg", "--muted", "--accent", "--accent-soft", "--ok", "--warn", "--crit", "--idle", "--srv-1", "--srv-2", "--srv-3", "--term-bg"];
const DUREES: [string, string, string][] = [
  ["Appui", "--dur-micro", "--ease-out"],
  ["Changement d'état", "--dur-state", "--ease-out"],
  ["Changement d'écran", "--dur-screen", "--ease-spring"],
  ["Progression", "--dur-long", "--ease-in-out"],
];

/** « Système de design » : les tokens de theme/tokens.css, tels que l'app les utilise. */
export function DesignView() {
  const [joue, setJoue] = useState(0);
  return (
    <>
      <div className="vhead">
        <div>
          <h1>Système de design</h1>
          <p>Couleurs, typographie et mouvement de l'app. Toute valeur passe par ces tokens (theme/tokens.css).</p>
        </div>
      </div>
      <div className="ds" key={joue}>
        <section className="card">
          <h2>Couleurs</h2>
          <div className="swatches">
            {COULEURS.map((c) => (
              <div key={c} className="sw-c" style={{ ["--v" as string]: `var(${c})` }}>
                <i />
                <span>{c}</span>
              </div>
            ))}
          </div>
        </section>
        <section className="card">
          <h2>Typographie</h2>
          <div className="typescale">
            <div>
              <code>--f-display 1,45</code>
              <h1>Environnement s01</h1>
            </div>
            <div>
              <code>--f-display 1,1</code>
              <h2>Vérifications</h2>
            </div>
            <div>
              <code>--f-body 14 px</code>
              <span>Claude demande ton accord avant d'agir.</span>
            </div>
            <div>
              <code>--f-mono</code>
              <span className="mono">ssh root@s01</span>
            </div>
          </div>
        </section>
        <section className="card">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h2>Mouvement</h2>
            <button type="button" className="btn small" onClick={() => setJoue((n) => n + 1)}>
              Rejouer
            </button>
          </div>
          <div className={`motion${joue > 0 ? " play" : ""}`}>
            {DUREES.map(([nom, d, e]) => (
              <div key={d} className="mrow">
                <span>
                  {nom}
                  <br />
                  <code>{d}</code>
                </span>
                <div className="track" style={{ ["--d" as string]: `var(${d})`, ["--e" as string]: `var(${e})` }}>
                  <i />
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}
