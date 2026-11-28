import { useEffect, useState } from "react";
import { App } from "./App";
import { BASE } from "./api";
import { fetchServeurs, type ServeurInfo } from "./client";
import { ServeursView } from "./components/ServeursView";

/** À la racine du mode client : l'écran « Serveurs ». Partout ailleurs : l'app d'un serveur. */
export function Root() {
  const [serveurs, setServeurs] = useState<ServeurInfo[] | null | undefined>(BASE ? null : undefined);
  useEffect(() => {
    if (!BASE) void fetchServeurs().then(setServeurs);
  }, []);
  if (serveurs === undefined) return null;
  return serveurs ? <ServeursView initial={serveurs} /> : <App />;
}
