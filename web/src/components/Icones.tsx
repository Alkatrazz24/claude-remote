/** Icônes de la barre latérale, reprises de la maquette (traits, 24 × 24). */
const TRACES = {
  environnement: <path d="M3 12h4l3-8 4 16 3-8h4" />,
  topologie: (
    <>
      <circle cx="12" cy="5" r="2.5" />
      <circle cx="5" cy="19" r="2.5" />
      <circle cx="19" cy="19" r="2.5" />
      <path d="M12 7.5v4M12 11.5 5 16.5M12 11.5l7 5" />
    </>
  ),
  sessions: <path d="M4 5h16v11H9l-5 4z" />,
  nouvelle: <path d="M12 5v14M5 12h14" />,
  terminal: <path d="m5 8 4 4-4 4M12 16h7" />,
  ensemble: (
    <>
      <rect x="3" y="4" width="18" height="7" rx="2" />
      <rect x="3" y="13" width="18" height="7" rx="2" />
      <path d="M7 7.5h.01M7 16.5h.01" />
    </>
  ),
  catalogue: (
    <>
      <rect x="4" y="4" width="7" height="7" rx="1.5" />
      <rect x="13" y="4" width="7" height="7" rx="1.5" />
      <rect x="4" y="13" width="7" height="7" rx="1.5" />
      <path d="M16.5 13v7M13 16.5h7" />
    </>
  ),
  design: (
    <>
      <circle cx="8" cy="8" r="4" />
      <rect x="13" y="13" width="7" height="7" rx="1.5" />
      <path d="M14 4h6v6" />
    </>
  ),
  lune: <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />,
  soleil: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  ecran: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </>
  ),
};

export type Icone = keyof typeof TRACES;

export function Ic({ n }: { n: Icone }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {TRACES[n]}
    </svg>
  );
}
