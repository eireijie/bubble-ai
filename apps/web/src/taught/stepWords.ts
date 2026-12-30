import type { TaughtStep, TaughtTarget } from "@bubble-ai/core/src/taught.ts";

/**
 * A recorded step in plain words, short enough for one line: "Click Export CSV". The Mac app's own bar
 * says the same words (apps/desktop/src/teach-words.cjs); one table in its tests holds both to it.
 */

const KEYS: Record<string, [mac: string, other: string]> = {
  cmd: ["⌘", "Win"], ctrl: ["⌃", "Ctrl"], alt: ["⌥", "Alt"], shift: ["⇧", "Shift"], enter: ["Return", "Enter"], tab: ["Tab", "Tab"], escape: ["Esc", "Esc"], space: ["Space", "Space"], backspace: ["⌫", "Backspace"], delete: ["⌦", "Delete"],
  up: ["↑", "Up"], down: ["↓", "Down"], left: ["←", "Left"], right: ["→", "Right"], home: ["Home", "Home"], end: ["End", "End"], pageup: ["Page Up", "Page Up"], pagedown: ["Page Down", "Page Down"],
};

/** "cmd+shift+s" as its person reads it: ⇧⌘S on a Mac, Ctrl+Shift+S elsewhere. */
export function keyWords(keys: string, mac: boolean): string {
  const parts = keys.toLowerCase().split("+").filter(Boolean);
  const key = parts.pop() ?? "";
  const word = (k: string) => KEYS[k]?.[mac ? 0 : 1] ?? k.slice(0, 1).toUpperCase() + k.slice(1);
  return [...["ctrl", "alt", "shift", "cmd"].filter((m) => parts.includes(m)).map(word), key ? word(key) : "+"].join(mac ? "" : "+");
}

const cut = (s: string, max: number) => ([...s].length > max ? `${[...s].slice(0, max - 1).join("").trimEnd()}…` : s);
const line = (s: string | undefined, max: number) => cut((s ?? "").replace(/\s+/g, " ").trim(), max);
const an = (word: string) => `${/^[aeiou]/i.test(word) ? "an" : "a"} ${word}`;

/** What it was done to: its name, else what kind of thing it is. */
function thing(t: TaughtTarget | undefined): string {
  const name = line(t?.name, 60);
  if (name) return name;
  const role = line(t?.role, 40).toLowerCase();
  return role ? an(role) : "";
}

/** "till.maplestreet.example/reports", without what a page's address starts with. */
const site = (url: string) => line(url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, ""), 60);

/** What a step's words need of it. */
export type SaidStep = Pick<TaughtStep, "kind" | "on" | "to" | "text" | "secret" | "keys" | "direction">;

export function stepWords(s: SaidStep, mac = true): string {
  const on = thing(s.on);
  const text = line(s.text, 80);
  if (s.secret) return on ? `Fill in ${on}, not recorded` : "Something private, not recorded";
  switch (s.kind) {
    case "click": return on ? `Click ${on}` : "Click here";
    case "double_click": return on ? `Double-click ${on}` : "Double-click here";
    case "right_click": return on ? `Right-click ${on}` : "Right-click here";
    case "drag": {
      const to = thing(s.to);
      return `Drag ${on || "something"}${to ? ` to ${to}` : ""}`;
    }
    case "scroll": return `Scroll ${s.direction ?? "down"}`;
    case "fill": return !text ? `Clear ${on || "the box"}` : on ? `Type “${text}” in ${on}` : `Type “${text}”`;
    case "key": return `Press ${keyWords(s.keys ?? "", mac)}`;
    case "open": return `Open ${/^https?:/i.test(text) ? site(s.text ?? "") : text || on || line(s.on?.app, 60) || "it"}`;
    case "switch": return `Go to ${line(s.on?.app, 60) || on || "another app"}`;
    case "file": return `Use the file ${text || on}`.trimEnd();
    case "say": return text ? `“${text}”` : "You said something";
    case "note": return `Note: ${text}`;
  }
}

/** Where it was done, when the words don't say so yet: "Monthly sales", else the app. */
export function stepPlace(s: SaidStep): string {
  if (["open", "switch", "say", "note"].includes(s.kind)) return "";
  return line(s.on?.window, 60) || line(s.on?.app, 60);
}
