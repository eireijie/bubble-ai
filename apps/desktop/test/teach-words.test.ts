import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { keyWords as pageKeys, stepWords as pageWords, type SaidStep } from "../../web/src/taught/stepWords.ts";

const require = createRequire(import.meta.url);
const { stepWords, keyWords } = require("../src/teach-words.cjs");

const TABLE: [SaidStep, string][] = [
  [{ kind: "click", on: { app: "Safari", window: "Monthly sales", role: "button", name: "Export CSV" } }, "Click Export CSV"],
  [{ kind: "click", on: { role: "Button" } }, "Click a button"],
  [{ kind: "click", on: { role: "image" } }, "Click an image"],
  [{ kind: "click", on: { part: { x: 0.1, y: 0.2, width: 0, height: 0 } } }, "Click here"],
  [{ kind: "double_click", on: { name: "Sales 2026.numbers" } }, "Double-click Sales 2026.numbers"],
  [{ kind: "right_click" }, "Right-click here"],
  [{ kind: "drag", on: { name: "invoice.pdf" }, to: { name: "Paid" } }, "Drag invoice.pdf to Paid"],
  [{ kind: "drag" }, "Drag something"],
  [{ kind: "scroll", direction: "up" }, "Scroll up"],
  [{ kind: "scroll" }, "Scroll down"],
  [{ kind: "fill", on: { name: "Month" }, text: "December" }, "Type “December” in Month"],
  [{ kind: "fill", text: "a\n b" }, "Type “a b”"],
  [{ kind: "fill", on: { name: "Month" }, text: "" }, "Clear Month"],
  [{ kind: "fill", on: { name: "Password" }, secret: true, text: "hunter2" }, "Fill in Password, not recorded"],
  [{ kind: "key", secret: true }, "Something private, not recorded"],
  [{ kind: "key", keys: "cmd+shift+s" }, "Press ⇧⌘S"],
  [{ kind: "key", keys: "enter" }, "Press Return"],
  [{ kind: "open", text: "https://www.till.maplestreet.example/reports/" }, "Open till.maplestreet.example/reports"],
  [{ kind: "open", text: "Numbers", on: { app: "Numbers" } }, "Open Numbers"],
  [{ kind: "open", on: { app: "Numbers" } }, "Open Numbers"],
  [{ kind: "switch", on: { app: "Numbers" } }, "Go to Numbers"],
  [{ kind: "file", text: "sales.csv" }, "Use the file sales.csv"],
  [{ kind: "say", text: "Always use last month" }, "“Always use last month”"],
  [{ kind: "note", text: "Always use last month" }, "Note: Always use last month"],
  [{ kind: "click", on: { name: "x".repeat(80) } }, `Click ${"x".repeat(59)}…`],
];

describe("a step in words", () => {
  it("is the same on the Mac's bar and on the page", () => {
    for (const [step, words] of TABLE) {
      expect(stepWords(step), JSON.stringify(step)).toBe(words);
      expect(pageWords(step), JSON.stringify(step)).toBe(words);
    }
  });

  it("writes keys the way each system does", () => {
    for (const [keys, mac, other] of [["cmd+s", "⌘S", "Win+S"], ["ctrl+alt+delete", "⌃⌥⌦", "Ctrl+Alt+Delete"], ["pagedown", "Page Down", "Page Down"], ["f5", "F5", "F5"]]) {
      expect(keyWords(keys)).toBe(mac);
      expect(pageKeys(keys, true)).toBe(mac);
      expect(pageKeys(keys, false)).toBe(other);
    }
  });
});
