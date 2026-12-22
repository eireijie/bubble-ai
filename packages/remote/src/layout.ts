/**
 * Text and browser key events as USB HID usages (usage page 0x07 of the HID Usage Tables,
 * https://usb.org/document-library/hid-usage-tables-15). A keyboard sends key positions, not letters,
 * so text comes out right only if this layout matches the one set on the other computer. "us" and
 * "uk" are the Windows/Linux layouts; a Mac set to "British" differs from "uk" and should use US.
 *
 * No Node or DOM imports.
 */
import type { KvmInput } from "./ch9329.ts";

export type Layout = "us" | "uk";
export const LAYOUTS: readonly Layout[] = ["us", "uk"];

export const MOD = { ctrl: 0x01, shift: 0x02, alt: 0x04, meta: 0x08, rctrl: 0x10, rshift: 0x20, altgr: 0x40, rmeta: 0x80 } as const;

export interface Stroke {
  modifiers: number;
  usage: number;
}

const ENTER = 0x28;
const TAB = 0x2b;
const SPACE = 0x2c;

function table(layout: Layout): Map<string, Stroke> {
  const m = new Map<string, Stroke>();
  const put = (ch: string, usage: number, modifiers = 0) => m.set(ch, { usage, modifiers });
  const pair = (usage: number, plain: string, shifted: string) => {
    put(plain, usage);
    put(shifted, usage, MOD.shift);
  };
  for (let i = 0; i < 26; i++) pair(0x04 + i, String.fromCharCode(97 + i), String.fromCharCode(65 + i));
  const shiftedDigits = layout === "us" ? "!@#$%^&*()" : '!"£$%^&*()';
  [..."1234567890"].forEach((d, i) => pair(0x1e + i, d, shiftedDigits[i]));
  put("\n", ENTER);
  put("\t", TAB);
  put(" ", SPACE);
  pair(0x2d, "-", "_");
  pair(0x2e, "=", "+");
  pair(0x2f, "[", "{");
  pair(0x30, "]", "}");
  pair(0x33, ";", ":");
  pair(0x36, ",", "<");
  pair(0x37, ".", ">");
  pair(0x38, "/", "?");
  if (layout === "us") {
    pair(0x31, "\\", "|");
    pair(0x34, "'", '"');
    pair(0x35, "`", "~");
  } else {
    pair(0x32, "#", "~");
    pair(0x34, "'", "@");
    pair(0x35, "`", "¬");
    pair(0x64, "\\", "|");
    put("€", 0x21, MOD.altgr);
  }
  return m;
}

const TABLES: Record<Layout, Map<string, Stroke>> = { us: table("us"), uk: table("uk") };

export class UntypableError extends Error {
  readonly characters: string[];
  constructor(characters: string[], layout: Layout) {
    const shown = characters.slice(0, 20).map((c) => {
      const code = `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;
      return /[\p{C}\p{Z}\p{M}]/u.test(c) ? code : `${c} (${code})`;
    });
    super(`Nothing was typed. The ${layout.toUpperCase()} layout can't type: ${shown.join(", ")}${characters.length > 20 ? ` and ${characters.length - 20} more` : ""}. Take those out and try again.`);
    this.name = "UntypableError";
    this.characters = characters;
  }
}

/** Every key press for the text, or an error naming what can't be typed. Line ends become Enter. */
export function textToStrokes(text: string, layout: Layout): Stroke[] {
  const strokes: Stroke[] = [];
  const missing = new Set<string>();
  for (const ch of text.replace(/\r\n?/g, "\n")) {
    const s = TABLES[layout].get(ch);
    if (s) strokes.push(s);
    else missing.add(ch);
  }
  if (missing.size) throw new UntypableError([...missing], layout);
  return strokes;
}

export interface PasteOptions {
  layout: Layout;
  /** Caps Lock on the other computer would swap the case of every letter, so it refuses */
  capsLock?: boolean;
  /** a pause between keys, so slow computers don't miss any */
  paceMs?: number;
  signal?: AbortSignal;
  onProgress?: (typed: number, total: number) => void;
  /** runs before each key; throwing stops the paste */
  beforeEach?: (index: number) => void | Promise<void>;
}

export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(t);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });

export async function pasteText(input: Pick<KvmInput, "tap">, text: string, opts: PasteOptions): Promise<{ typed: number; total: number; cancelled: boolean }> {
  const strokes = textToStrokes(text, opts.layout);
  if (opts.capsLock && /[a-z]/i.test(text)) throw new Error("Nothing was typed. Caps Lock is on on the other computer. Press Caps Lock, then try again.");
  let typed = 0;
  for (const [i, s] of strokes.entries()) {
    if (opts.signal?.aborted) break;
    await opts.beforeEach?.(i);
    // one tap is one atomic press and release, so cancelling never leaves a key down
    await input.tap(s.modifiers, [s.usage]);
    opts.onProgress?.(++typed, strokes.length);
    if (i + 1 < strokes.length) await sleep(opts.paceMs ?? 12, opts.signal);
  }
  return { typed, total: strokes.length, cancelled: typed < strokes.length };
}

// --- browser key events ------------------------------------------------------------------------

/** KeyboardEvent.code (https://www.w3.org/TR/uievents-code/) to HID usage. */
const CODES = new Map<string, number>();
{
  const run = (first: number, names: string[]) => names.forEach((n, i) => CODES.set(n, first + i));
  run(0x04, [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((c) => `Key${c}`));
  run(0x1e, [..."1234567890"].map((c) => `Digit${c}`));
  run(0x28, ["Enter", "Escape", "Backspace", "Tab", "Space", "Minus", "Equal", "BracketLeft", "BracketRight", "Backslash"]);
  run(0x33, ["Semicolon", "Quote", "Backquote", "Comma", "Period", "Slash", "CapsLock"]);
  run(0x3a, Array.from({ length: 12 }, (_, i) => `F${i + 1}`));
  run(0x46, ["PrintScreen", "ScrollLock", "Pause", "Insert", "Home", "PageUp", "Delete", "End", "PageDown", "ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "NumLock", "NumpadDivide", "NumpadMultiply", "NumpadSubtract", "NumpadAdd", "NumpadEnter"]);
  run(0x59, [..."1234567890"].map((c) => `Numpad${c}`));
  run(0x63, ["NumpadDecimal", "IntlBackslash", "ContextMenu"]);
  run(0x67, ["NumpadEqual"]);
  run(0x68, Array.from({ length: 12 }, (_, i) => `F${i + 13}`));
  run(0x87, ["IntlRo", "KanaMode", "IntlYen", "Convert", "NonConvert"]);
  run(0x90, ["Lang1", "Lang2"]);
  run(0xe0, ["ControlLeft", "ShiftLeft", "AltLeft", "MetaLeft", "ControlRight", "ShiftRight", "AltRight", "MetaRight"]);
}

/** The usage for a key event's `code`, or null for keys a keyboard can't send. */
export const codeToUsage = (code: string): number | null => CODES.get(code) ?? null;

// --- named combos ------------------------------------------------------------------------------

const MODIFIER_NAMES: Record<string, number> = {
  ctrl: MOD.ctrl, control: MOD.ctrl, shift: MOD.shift, alt: MOD.alt, option: MOD.alt, meta: MOD.meta, win: MOD.meta,
  cmd: MOD.meta, command: MOD.meta, super: MOD.meta, rctrl: MOD.rctrl, rshift: MOD.rshift, altgr: MOD.altgr, rmeta: MOD.rmeta,
};

const KEY_NAMES = new Map<string, number>();
{
  for (const [code, usage] of CODES) if (usage < 0xe0) KEY_NAMES.set(code.toLowerCase(), usage);
  for (const c of "abcdefghijklmnopqrstuvwxyz") KEY_NAMES.set(c, CODES.get(`Key${c.toUpperCase()}`)!);
  for (const c of "0123456789") KEY_NAMES.set(c, CODES.get(`Digit${c}`)!);
  const alias: Record<string, string> = { return: "enter", esc: "escape", del: "delete", ins: "insert", pgup: "pageup", pgdn: "pagedown", up: "arrowup", down: "arrowdown", left: "arrowleft", right: "arrowright", menu: "contextmenu" };
  for (const [a, b] of Object.entries(alias)) KEY_NAMES.set(a, KEY_NAMES.get(b)!);
}

export const COMBOS = {
  ctrlAltDel: "ctrl+alt+delete",
  taskManager: "ctrl+shift+escape",
  switchWindow: "alt+tab",
  closeWindow: "alt+f4",
  startMenu: "win",
  lockWindows: "win+l",
  spotlight: "cmd+space",
} as const;

/** "ctrl+alt+delete", "win", "f5": the modifier bits and the keys to tap together. */
export function parseCombo(combo: string): { modifiers: number; usages: number[] } {
  const parts = combo.trim().toLowerCase().split("+").map((p) => p.trim());
  let modifiers = 0;
  const usages: number[] = [];
  for (const p of parts) {
    if (Object.hasOwn(MODIFIER_NAMES, p)) modifiers |= MODIFIER_NAMES[p];
    else {
      const usage = KEY_NAMES.get(p);
      if (usage === undefined) throw new Error(`There's no key called "${p.slice(0, 30)}". Use names like ctrl, alt, shift, win, cmd, enter, tab, escape, delete, up, f5 or a letter, joined with +.`);
      usages.push(usage);
    }
  }
  if (usages.length > 6) throw new Error("That's more than 6 keys at once.");
  return { modifiers, usages };
}
