import { useEffect, useState } from "react";
import { Ic } from "./Icones";

type Theme = "systeme" | "clair" | "sombre";
const KEY = "claude-remote.theme";
const NEXT: Record<Theme, Theme> = { systeme: "clair", clair: "sombre", sombre: "systeme" };
const LABEL: Record<Theme, string> = { systeme: "Thème : système", clair: "Thème : clair", sombre: "Thème : sombre" };

function read(): Theme {
  try {
    const v = localStorage.getItem(KEY);
    return v === "clair" || v === "sombre" ? v : "systeme";
  } catch {
    return "systeme";
  }
}

export function applyTheme(t: Theme) {
  const root = document.documentElement;
  if (t === "systeme") delete root.dataset.theme;
  else root.dataset.theme = t === "clair" ? "light" : "dark";
}

// À appeler avant le premier rendu, pour éviter un éclair du mauvais thème.
export function initTheme() {
  applyTheme(read());
}

// Bascule système → clair → sombre ; le choix reste dans ce navigateur.
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(read);
  useEffect(() => {
    applyTheme(theme);
    try {
      if (theme === "systeme") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, theme);
    } catch {
      /* stockage indisponible : le choix vaut pour cette page seulement */
    }
  }, [theme]);
  return (
    <button type="button" className="icon-btn" aria-label={LABEL[theme]} title={LABEL[theme]} onClick={() => setTheme(NEXT[theme])}>
      <Ic n={theme === "clair" ? "soleil" : theme === "sombre" ? "lune" : "ecran"} />
    </button>
  );
}
