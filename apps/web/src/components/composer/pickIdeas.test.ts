import { describe, expect, it } from "vitest";
import type { ScreenPick } from "@bubble-ai/core";
import { pickIdeas } from "./pickIdeas.ts";

const pick = (over: Partial<ScreenPick> = {}): ScreenPick => ({ id: "p", n: 1, name: "Thing", kind: "element", on: { kind: "mine" }, rect: { x: 0, y: 0, width: 1, height: 1 }, part: { x: 0, y: 0, width: 1, height: 1 }, sure: 1, at: "now", ...over });
const element = (role: string, name = "", value?: string) => ({ role, name, value, path: [], can: [] });

describe("suggestions", () => {
  it("asks about an error first, and how to fix it", () => {
    expect(pickIdeas([pick({ element: element("alert"), text: "Something happened" })])).toEqual(["Explain this error", "How do I fix this?"]);
    expect(pickIdeas([pick({ element: element("text", ""), text: "Error: could not open the file" })])).toEqual(["Explain this error", "How do I fix this?"]);
  });

  it("doesn't call a button or a message about an error an error", () => {
    expect(pickIdeas([pick({ element: element("button", "Report an error") })])).toEqual(["What does this do?"]);
    expect(pickIdeas([pick({ app: { name: "Mail" }, text: "I couldn't make it on Tuesday" })])).toEqual(["Write a reply"]);
  });

  it("compares two or more, and sums up tables among them", () => {
    const table = pick({ element: element("table") });
    expect(pickIdeas([pick(), pick({ id: "q" })])).toEqual(["Compare these"]);
    expect(pickIdeas([table, { ...table, id: "q" }])).toEqual(["Compare these", "Summarize these"]);
  });

  it("sums up a table, many numbers or a long text", () => {
    expect(pickIdeas([pick({ element: element("table", "Prices") })])).toEqual(["Summarize this"]);
    expect(pickIdeas([pick({ text: "38.50 27.00 24.75 21.40 74.00 41.25" })])).toEqual(["Summarize this"]);
    expect(pickIdeas([pick({ text: "A long note. ".repeat(30) })])).toEqual(["Summarize this"]);
  });

  it("writes a reply to a text box or a message", () => {
    expect(pickIdeas([pick({ element: element("text field", "Message") })])).toEqual(["Write a reply"]);
    expect(pickIdeas([pick({ app: { name: "Slack" }, text: "Are we on for Friday?" })])).toEqual(["Write a reply"]);
    expect(pickIdeas([pick({ url: "https://mail.google.com/mail/u/0", text: "Hello" })])).toEqual(["Write a reply"]);
  });

  it("asks what a button, switch or setting does", () => {
    for (const role of ["button", "switch", "checkbox", "menu item", "slider", "Pop up button"]) expect(pickIdeas([pick({ element: element(role, "Export CSV") })])).toEqual(["What does this do?"]);
  });

  it("knows a web page's names for things, from an agent's computer", () => {
    for (const role of ["menuitemcheckbox", "listbox", "spinbutton", "option"]) expect(pickIdeas([pick({ on: { kind: "computer", computerId: "c" }, element: element(role, "Size") })])).toEqual(["What does this do?"]);
    expect(pickIdeas([pick({ element: element("canvas") })])).toEqual(["Describe this"]);
    expect(pickIdeas([pick({ element: element("searchbox", "Search") })])).toEqual(["What is this?"]);
  });

  it("describes a picture, or a part of the screen with no words", () => {
    expect(pickIdeas([pick({ element: element("image") })])).toEqual(["Describe this"]);
    expect(pickIdeas([pick({ kind: "region" })])).toEqual(["Describe this"]);
  });

  it("sums up a page", () => {
    expect(pickIdeas([pick({ kind: "window", url: "https://example.com/menu" })])).toEqual(["Summarize this page"]);
    expect(pickIdeas([pick({ text: "https://example.com/menu" })])).toEqual(["Summarize this page"]);
  });

  it("explains code, else asks what it is", () => {
    expect(pickIdeas([pick({ app: { name: "Terminal" }, text: "git log --oneline --graph --all --decorate" })])).toEqual(["Explain this"]);
    expect(pickIdeas([pick({ element: element("heading", "Menu") })])).toEqual(["What is this?"]);
  });

  it("never more than three, never two that mean the same", () => {
    const busy = pick({ element: element("table"), text: "Error 500: failed to load 1 2 3 4 5 6 7" });
    const ideas = pickIdeas([busy, { ...busy, id: "q", app: { name: "Mail" } }, pick({ id: "r", element: element("button", "Save") })]);
    expect(ideas).toEqual(["Explain this error", "How do I fix this?", "Compare these"]);
    expect(pickIdeas([pick({ element: element("button"), kind: "region" })])).toHaveLength(1);
    expect(pickIdeas([])).toEqual([]);
  });
});
