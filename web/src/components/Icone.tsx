/* Petites icônes de la barre latérale, dessinées au trait (16 px, couleur du texte). */

const TRACES = {
  ensemble: "M2.5 2.5h4.5v4.5h-4.5zM9 2.5h4.5v4.5h-4.5zM2.5 9h4.5v4.5h-4.5zM9 9h4.5v4.5h-4.5z",
  alertes: "M4 11.5V7a4 4 0 0 1 8 0v4.5l1 1.5H3zM6.5 13.5a1.5 1.5 0 0 0 3 0",
  journal: "M3 3.5h10M3 6.5h10M3 9.5h10M3 12.5h6",
  serveur: "M2.5 3h11v4h-11zM2.5 9h11v4h-11zM5 5h.01M5 11h.01",
  session: "M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z",
  app: "M2.5 3h11v10h-11zM5 7l2 1.5L5 10M8.5 10.5H11",
  arbre: "M4.5 2.5v11M4.5 8h4a3 3 0 0 0 3-3V2.5M11.5 10.5v3",
  machines: "M2.5 3h11v7.5h-11zM6 13.5h4M8 10.5v3",
  catalogue: "M8 2l5.5 3v6L8 14l-5.5-3V5zM2.5 5L8 8l5.5-3M8 8v6",
  securite: "M8 2l5 2v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z",
  plus: "M8 3v10M3 8h10",
} as const;

export type NomIcone = keyof typeof TRACES;

export function Icone({ nom }: { nom: NomIcone }) {
  return (
    <svg className="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={TRACES[nom]} />
    </svg>
  );
}
