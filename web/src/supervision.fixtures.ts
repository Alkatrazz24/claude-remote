import type { Alerte, EntreeJournal, EtatMachine, Machine } from "./types";

export const serveurA: Machine = { id: "cluster-a", name: "cluster-a", role: "relay", kind: "serveur", ssh_target: "root@10.0.0.1", claude_code_version: null };
export const gpu: Machine = { id: "gpu-1", name: "gpu-1", role: "relay", kind: "noeud", parent_id: "cluster-a", ssh_target: "root@10.0.0.61", claude_code_version: null };
export const poste: Machine = { id: "poste", name: "poste", role: "contact", ssh_target: null, claude_code_version: null };

export function etat(id: string, cpu = 20, joignable = true): EtatMachine {
  return {
    machine_id: id,
    joignable,
    erreur: joignable ? null : "délai dépassé",
    injoignable_depuis: null,
    lu_le: new Date().toISOString(),
    systeme: {
      machine_id: id, lu_le: new Date().toISOString(), os: "Debian GNU/Linux 12", noyau: "6.1.0", uptime_s: 90000,
      charge: [0.5, 0.4, 0.3], coeurs: 8, cpu, memoire_totale_ko: 1000, memoire_dispo_ko: 500, ram: 50,
      disques: [{ point: "/", type: "ext4", taille_ko: 100, utilise_ko: 91, pourcent: 91 }], interfaces: [], ports: [],
      gpus: [], mises_a_jour: [], redemarrage_requis: false, en_echec: [], logiciels: {},
    },
  };
}

export function alerte(id: string, machine_id: string, gravite: Alerte["gravite"] = "warn", sourdine: string | null = null): Alerte {
  return { id, machine_id, gravite, titre: `alerte ${id}`, detail: "", depuis: null, sourdine_jusqu_a: sourdine };
}

export function entree(id: number, statut: EntreeJournal["statut"] = "ok", ts = new Date().toISOString()): EntreeJournal {
  return { id, ts, qui: "admin", machine_id: "gpu-1", action: `action ${id}`, statut, sortie: "sortie", session_id: null, fin: null };
}
