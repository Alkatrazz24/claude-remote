import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../api";
import { ev, session } from "../fixtures";
import type { MembreEquipe } from "../types";
import { ToastProvider } from "./bits";
import { Cloturer, EquipeClaude, RemarquesReview, remarques } from "./Equipe";

afterEach(() => vi.restoreAllMocks());

const membre = (domaine: MembreEquipe["domaine"], session_id: string | null = null): MembreEquipe => ({
  serveur_id: "cluster-a", domaine, titre: domaine === "reseau" ? "Réseau" : domaine, session_id, skills: ["dns"], contexte: "", memoire: "",
});

test("les remarques d'une review se lisent ligne par ligne", () => {
  const texte = "Ce que ça fait : x.\n- [important] le RAID md1 n'est pas lu\n- [détail] double lecture\nautre ligne";
  expect(remarques([ev(1, "assistant_message", { text: texte })])).toEqual([
    { gravite: "important", texte: "le RAID md1 n'est pas lu" },
    { gravite: "détail", texte: "double lecture" },
  ]);
  expect(remarques([ev(1, "assistant_message", { text: "Rien à redire" })])).toEqual([]);
});

test("Corriger envoie la remarque à la session relue, Ignorer la range", async () => {
  const envoi = vi.spyOn(api, "send").mockResolvedValue(session({ id: "p" }));
  const texte = "- [important] A\n- [détail] B";
  render(
    <ToastProvider>
      <RemarquesReview s={session({ id: "r", title: "Review ponytail · RAID" })} events={[ev(1, "assistant_message", { text: texte })]} relue={session({ id: "p" })} />
    </ToastProvider>,
  );
  await userEvent.click(screen.getAllByRole("button", { name: "Corriger" })[0]!);
  expect(envoi.mock.calls[0]![0]).toBe("p");
  expect(envoi.mock.calls[0]![1]).toContain("A");
  await userEvent.click(screen.getByRole("button", { name: "Ignorer" }));
  expect(screen.getByText("corrigée")).toBeInTheDocument();
  expect(screen.getByText("ignorée")).toBeInTheDocument();
});

test("clore : compte rendu, sous-sessions rattachées, mémoire d'un Claude dédié", async () => {
  const clore = vi.spyOn(api, "clore").mockResolvedValue(session({ id: "s", status: "done" }));
  const fermer = vi.fn();
  const s = session({ id: "s", title: "RAID" });
  render(
    <ToastProvider>
      <Cloturer s={s} sessions={[s, session({ id: "e", parent_id: "s", status: "waiting_input" })]} onClose={fermer} />
    </ToastProvider>,
  );
  await userEvent.type(screen.getByLabelText(/Compte rendu/), "RAID sain");
  await userEvent.click(screen.getByLabelText(/Les rattacher/));
  await userEvent.selectOptions(screen.getByLabelText(/Garder le compte rendu/), "stockage");
  await userEvent.click(screen.getByRole("button", { name: "Clore" }));
  expect(clore).toHaveBeenCalledWith("s", { compte_rendu: "RAID sain", enfants: "rattacher", memoire: "stockage" });
  expect(fermer).toHaveBeenCalled();
});

test("équipe : une session ouverte se reprend, une au repos s'ouvre", async () => {
  const ouvrir = vi.spyOn(api, "ouvrirMembre").mockResolvedValue(session({ id: "n" }));
  const onCreated = vi.fn();
  render(
    <ToastProvider>
      <EquipeClaude
        serveurId="cluster-a"
        membres={[membre("reseau", "x"), membre("stockage")]}
        sessions={[session({ id: "x", status: "waiting_input" })]}
        onCreated={onCreated}
        onChanged={() => {}}
      />
    </ToastProvider>,
  );
  expect(screen.getByRole("button", { name: "Reprendre" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Ouvrir" }));
  expect(ouvrir).toHaveBeenCalledWith("cluster-a", "stockage");
  expect(onCreated).toHaveBeenCalled();
});
