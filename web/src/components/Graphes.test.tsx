import { render, screen } from "@testing-library/react";
import type { Mesure } from "../types";
import { debits, Historique } from "./Graphes";

const m = (min: number, rx: number, cpu = 10): Mesure => ({
  ts: new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString(),
  cpu,
  ram: 40,
  disque: 60,
  rx_octets: rx,
  tx_octets: 0,
});

test("débit réseau : octets par seconde entre deux relevés, 0 quand le compteur repart de zéro", () => {
  expect(debits([m(0, 0), m(1, 6000), m(2, 100)], "rx_octets")).toEqual([0, 100, 0]);
});

test("historique : une carte par mesure, la dernière valeur dans le titre", () => {
  render(<Historique mesures={[m(0, 0, 10), m(1, 6000, 42)]} />);
  expect(screen.getByRole("img", { name: "CPU : CPU 42 %" })).toBeInTheDocument();
  expect(screen.getByRole("img", { name: /^Réseau : Reçu 100 o\/s/ })).toBeInTheDocument();
  expect(screen.getAllByRole("img")).toHaveLength(4);
});
