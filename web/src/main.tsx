import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import { initTheme } from "./components/ThemeToggle";
import { Root } from "./Root";
import "./theme/tokens.css";
import "./styles.css";
import "./theme/motion.css";
import "./theme/console.css";

initTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
