import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "../api";
import { session } from "../fixtures";
import { AppSession, ouverte } from "./AppSession";

afterEach(() => {
  vi.restoreAllMocks();
  location.hash = "";
});

test("ouvre la session Claude Remote à la demande", async () => {
  const s = session({ id: "a", kind: "app", title: "Claude Remote" });
  const app = vi.spyOn(api, "app").mockResolvedValue(s);
  const onCreated = vi.fn();
  render(<AppSession sessions={[]} onCreated={onCreated} />);
  await userEvent.click(screen.getByRole("button", { name: "Ouvrir la session Claude Remote" }));
  expect(app).toHaveBeenCalled();
  expect(onCreated).toHaveBeenCalledWith(s);
});

test("va droit à celle déjà ouverte", () => {
  const s = session({ id: "a", kind: "app" });
  expect(ouverte([session({ id: "b", kind: "app", status: "done" }), s], "app")).toBe(s);
  render(<AppSession sessions={[s]} onCreated={vi.fn()} />);
  expect(location.hash).toBe("#/session/a");
});
