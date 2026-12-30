import { describe, expect, it } from "vitest";
import type { PageElement, RecordedStep, TaughtStep } from "@bubble-ai/core";
import { cleanRecording, fromRecorded } from "../src/taught-clean.ts";

/** What a recorder sends is checked again when it arrives: apps from before keep everything typed, passwords too. */
const page = "https://bank.example/login";
const el = (o: Partial<PageElement>): PageElement => ({ url: page, role: "textbox", name: "", ...o });
let at = 0;
const click = (element?: PageElement, extra: Partial<RecordedStep> = {}): RecordedStep => ({ at: (at += 1000), kind: "click", x: 640, y: 400, ...(element ? { element } : {}), ...extra });
const type = (text: string, extra: Partial<RecordedStep> = {}): RecordedStep => ({ at: (at += 1000), kind: "type", text, ...extra });
const key = (keys: string, extra: Partial<RecordedStep> = {}): RecordedStep => ({ at: (at += 1000), kind: "key", keys, ...extra });
const arrive = (steps: RecordedStep[], o: { screen?: { width: number; height: number }; redact?: (s: string) => string } = {}) => cleanRecording(fromRecorded(steps, o.screen), { redact: o.redact });
const fills = (steps: TaughtStep[]) => steps.filter((s) => s.kind === "fill");

describe("a recording from an older app", () => {
  it("becomes steps on the things they were done to", () => {
    const out = arrive([click(el({ role: "button", name: "New report", selector: "#new" }), { imageFileId: "f1" }), click(el({ name: "Month" })), type("Dec"), type("ember"), key("Enter"), { at: 9, kind: "scroll", x: 1, y: 1, direction: "down" }, { at: 10, kind: "note", text: "Then file it" }], { screen: { width: 1280, height: 800 } });
    expect(out.map((s) => s.kind)).toEqual(["click", "click", "fill", "key", "scroll", "note"]);
    expect(out[0]).toMatchObject({ on: { role: "button", name: "New report", selector: "#new", url: page, part: { x: 0.5, y: 0.5 } }, imageFileId: "f1" });
    // typed in pieces, it's one box filled in; and it's the box they had clicked
    expect(out[2]).toMatchObject({ text: "December", on: { name: "Month" } });
    expect(new Set(out.map((s) => s.id)).size).toBe(out.length);
  });

  it("puts typing and backspaces in one box together", () => {
    expect(fills(arrive([click(el({ name: "City" })), type("Lodn"), key("Backspace"), key("Backspace"), type("ndon")]))[0].text).toBe("London");
  });

  it("never keeps what was typed in a password, code or card box", () => {
    for (const box of [el({ name: "Password" }), el({ name: "Anything", selector: "#user-pwd" }), el({ name: "Whatever", secret: true }), el({ name: "Card number" })]) {
      const out = arrive([click(box), type("open sesame"), key("Enter")]);
      expect(JSON.stringify(out)).not.toContain("sesame");
      expect(fills(out)).toEqual([expect.objectContaining({ secret: true })]);
    }
  });

  it("nor the start of one typed in pieces, nor a character that came as a shortcut", () => {
    const out = arrive([click(el({ name: "Password" })), type("open"), key("ctrl+alt+@"), type("sesame"), key("Backspace"), type("e")]);
    expect(fills(out)).toHaveLength(1);
    expect(JSON.stringify(out)).not.toMatch(/open|sesam|@/);
  });

  it("nor what follows a tab out of a name box, which nobody looked at", () => {
    const out = arrive([click(el({ name: "Email" })), type("sam@example.com"), key("Tab"), type("opensesame"), key("Enter")]);
    expect(JSON.stringify(out)).not.toContain("opensesame");
    expect(fills(out).map((s) => s.text)).toEqual(["sam@example.com", undefined]);
  });

  it("nor text that looks like a password where the box is unknown, but ordinary words stay", () => {
    expect(JSON.stringify(arrive([click(), type("hunter2!")]))).not.toContain("hunter2");
    expect(fills(arrive([click(), type("quarterly report")]))[0].text).toBe("quarterly report");
    // in a box whose name is known, a code-like word is only a word
    expect(fills(arrive([click(el({ name: "Room" })), type("B12-east")]))[0].text).toBe("B12-east");
  });

  it("takes a dropped password out of everything else it reached: a box named after what's in it, a note", () => {
    const out = arrive([click(el({ name: "", selector: "#password" })), type("opensesame"), click(el({ name: "opensesame", selector: "#password" })), { at: 99, kind: "note", text: "I used opensesame here" }]);
    expect(JSON.stringify(out)).not.toContain("opensesame");
  });

  it("leaves out pictures that would show a code or card just typed, until the page changes", () => {
    const other = "https://bank.example/done";
    const out = arrive([click(el({ name: "Card number" }), { imageFileId: "before" }), type("4242 4242 4242 4242"), click(el({ name: "Name on card" }), { imageFileId: "p1" }), type("Sam Vale"), click(el({ role: "button", name: "Pay" }), { imageFileId: "p2" }), click(el({ role: "button", name: "Receipt", url: other }), { imageFileId: "after" })]);
    expect(out.flatMap((s) => s.imageFileId ?? [])).toEqual(["before", "after"]);
  });

  it("hides what the Vault knows, wherever it turns up, and says a note held something private", () => {
    const out = arrive([click(el({ name: "Notes" })), type("ask for zebra-quartz"), { at: 99, kind: "note", text: "password: letmein" }], { redact: (s) => s.replaceAll("zebra-quartz", "•••") });
    expect(fills(out)[0].text).toBe("ask for •••");
    expect(JSON.stringify(out)).not.toContain("letmein");
    expect(out.at(-1)).toMatchObject({ kind: "note", secret: true });
  });
});

describe("a recording from the Mac app", () => {
  const mine = (steps: object[]) => cleanRecording(steps.map((s, i) => ({ id: `s${i}`, at: i, ...s }) as TaughtStep), { ownPictures: true });
  it("is checked again too, but its pictures come with private boxes already blanked", () => {
    const out = mine([
      { kind: "fill", on: { name: "Passcode", role: "text field" }, text: "opensesame" },
      { kind: "click", on: { name: "Unlock", role: "button" }, imageFileId: "p1", before: "opensesame" },
      { kind: "fill", on: { name: "Search", role: "text field" }, text: "ghp_abcdefghijklmnopqrstuvwxyz12" },
      { kind: "fill", on: { name: "Subject", role: "text field" }, text: "B12-east" },
    ]);
    expect(JSON.stringify(out)).not.toMatch(/opensesame|ghp_/);
    expect(out[1].imageFileId).toBe("p1");
    expect(out[3].text).toBe("B12-east");
  });
});
