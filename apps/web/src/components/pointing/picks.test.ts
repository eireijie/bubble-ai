import { describe, expect, it } from "vitest";
import { ScreenPick, type PageElement } from "@bubble-ai/core";
import { makePick, pickId, tagText } from "./picks.ts";

const computer = { id: "cmp_view", name: "Scout's computer" };
const screen = { width: 1280, height: 800 };
const rect = { x: 548, y: 73, width: 100, height: 32 };
const button: PageElement = { url: "https://till.maplestreet.example/sales?token=secret#x", title: "Monthly sales", role: "button", name: "Export CSV", selector: "#x", rect, path: ["Monthly sales", "toolbar"], can: ["press"] };
const made = (over: Partial<Parameters<typeof makePick>[0]> = {}) => makePick({ id: "pick-1", n: 1, computer, screen, rect, element: button, sure: 1, at: "2026-12-24T12:00:00.000Z", ...over });

describe("a pick in an agent's computer", () => {
  it("says what the page said, where, and on the computer being viewed", () => {
    const pick = made();
    expect(ScreenPick.parse(pick)).toEqual(pick);
    expect(pick).toEqual({
      id: "pick-1",
      n: 1,
      name: "Export CSV",
      kind: "element",
      on: { kind: "computer", computerId: "cmp_view", device: "Scout's computer" },
      window: { title: "Monthly sales" },
      url: "https://till.maplestreet.example/sales",
      element: { role: "button", name: "Export CSV", path: ["Monthly sales", "toolbar"], can: ["press"] },
      readBy: "page",
      rect,
      part: { x: 548 / 1280, y: 73 / 800, width: 100 / 1280, height: 32 / 800 },
      sure: 1,
      at: "2026-12-24T12:00:00.000Z",
    });
  });

  it("names a region without making anything up, and an unnamed thing by what it is", () => {
    const region = made({ element: null, sure: 0.3 });
    expect(region).toMatchObject({ kind: "region", name: "Part of the screen", sure: 0.3 });
    for (const key of ["element", "readBy", "url", "window", "text"]) expect(region).not.toHaveProperty(key);
    expect(made({ element: { ...button, name: "" } }).name).toBe("Button");
  });

  it("never carries a password box's words", () => {
    const pick = made({ element: { ...button, role: "textbox", name: "Password", value: "hunter2", secret: true } });
    expect(JSON.stringify(pick)).not.toContain("hunter2");
    expect(pick).not.toHaveProperty("element");
  });

  it("keeps within the contract whatever a page says", () => {
    const pick = made({ element: { ...button, name: "x".repeat(900), path: Array(30).fill("p".repeat(400)), can: Array(30).fill("press"), value: "v".repeat(5000) }, rect: { x: 0, y: 0, width: 10, height: 10 } });
    expect(() => ScreenPick.parse(pick)).not.toThrow();
    expect(pick.name.length).toBeLessThanOrEqual(120);
    expect(pick.element!.path).toHaveLength(12);
  });

  it("has ids of its own, without a secure context", () => {
    const ids = new Set(Array.from({ length: 200 }, pickId));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id.length).toBeLessThanOrEqual(60);
  });
});

describe("the tag under the pointer", () => {
  it("is the kind and the name", () => {
    expect(tagText(button)).toBe("Button · Export CSV");
    expect(tagText({ ...button, role: "table", name: "Prices" })).toBe("Table · Prices");
    expect(tagText({ ...button, role: "image", name: "" })).toBe("Picture");
    expect(tagText({ ...button, role: "div", name: "Total due" })).toBe("Text · Total due");
    expect(tagText({ ...button, role: "section", name: "" })).toBe("Area");
    expect(tagText({ ...button, secret: true, name: "Password" })).toBe("Private");
    expect(tagText(null)).toBe("Area");
  });
});
