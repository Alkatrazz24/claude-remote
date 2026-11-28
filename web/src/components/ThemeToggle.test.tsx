import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { ThemeToggle } from "./ThemeToggle";

afterEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe("ThemeToggle", () => {
  it("passe de système à clair, sombre, puis système", async () => {
    render(<ThemeToggle />);
    const b = screen.getByRole("button");
    expect(b).toHaveAccessibleName("Thème : système");
    expect(document.documentElement.dataset.theme).toBeUndefined();

    await userEvent.click(b);
    expect(b).toHaveAccessibleName("Thème : clair");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(localStorage.getItem("claude-remote.theme")).toBe("clair");

    await userEvent.click(b);
    expect(document.documentElement.dataset.theme).toBe("dark");

    await userEvent.click(b);
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(localStorage.getItem("claude-remote.theme")).toBeNull();
  });

  it("reprend le choix enregistré", () => {
    localStorage.setItem("claude-remote.theme", "sombre");
    render(<ThemeToggle />);
    expect(screen.getByRole("button")).toHaveAccessibleName("Thème : sombre");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });
});
