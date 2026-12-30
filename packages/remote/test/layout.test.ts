import { describe, expect, it, vi } from "vitest";
import { codeToUsage, COMBOS, MOD, parseCombo, pasteText, textToStrokes, UntypableError } from "../src/layout.ts";
import { started } from "./util.ts";

const one = (ch: string, layout: "us" | "uk") => textToStrokes(ch, layout)[0];

describe("text to keys", () => {
  it("types all of printable ASCII on both layouts, each as a different press", () => {
    const ascii = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join("");
    for (const layout of ["us", "uk"] as const) {
      const presses = textToStrokes(ascii, layout).map((s) => `${s.modifiers}:${s.usage}`);
      expect(new Set(presses).size).toBe(95);
    }
  });

  it("puts the UK symbols where a UK keyboard has them", () => {
    expect(one('"', "uk")).toEqual({ usage: 0x1f, modifiers: MOD.shift });
    expect(one('"', "us")).toEqual({ usage: 0x34, modifiers: MOD.shift });
    expect(one("@", "uk")).toEqual({ usage: 0x34, modifiers: MOD.shift });
    expect(one("@", "us")).toEqual({ usage: 0x1f, modifiers: MOD.shift });
    expect(one("#", "uk")).toEqual({ usage: 0x32, modifiers: 0 });
    expect(one("\\", "uk")).toEqual({ usage: 0x64, modifiers: 0 });
    expect(one("£", "uk")).toEqual({ usage: 0x20, modifiers: MOD.shift });
    expect(one("€", "uk")).toEqual({ usage: 0x21, modifiers: MOD.altgr });
  });

  it("makes every kind of line end one Enter", () => {
    expect(textToStrokes("\r\n\n\r\t", "us").map((s) => s.usage)).toEqual([0x28, 0x28, 0x28, 0x2b]);
  });

  it("names what it can't type and types nothing", () => {
    expect(() => textToStrokes("ok “quoted” — £ é é\u00a0\u0007🙂", "us")).toThrow(UntypableError);
    try {
      textToStrokes("a“b“ é\u00a0", "us");
    } catch (e) {
      expect((e as UntypableError).characters).toEqual(["“", "é", "\u00a0"]);
      expect((e as Error).message).toContain("Nothing was typed");
      expect((e as Error).message).toContain("U+00A0");
    }
  });
});

describe("pasting", () => {
  it("presses each key and lets go, reporting progress", async () => {
    const { box, kvm } = await started();
    const progress = vi.fn();
    expect(await pasteText(kvm, "aA!", { layout: "us", paceMs: 1, onProgress: progress })).toEqual({ typed: 3, total: 3, cancelled: false });
    expect(box.presses).toEqual([
      { modifiers: 0, usage: 4 },
      { modifiers: MOD.shift, usage: 4 },
      { modifiers: MOD.shift, usage: 0x1e },
    ]);
    expect(progress.mock.calls.at(-1)).toEqual([3, 3]);
    expect(box.anythingDown()).toBe(false);
  });

  it("stops when cancelled, with nothing held", async () => {
    const { box, kvm } = await started();
    const stop = new AbortController();
    const result = await pasteText(kvm, "hello world", { layout: "us", paceMs: 50, signal: stop.signal, onProgress: (n) => n === 2 && stop.abort() });
    expect(result).toEqual({ typed: 2, total: 11, cancelled: true });
    expect(box.presses).toHaveLength(2);
    expect(box.anythingDown()).toBe(false);
  });

  it("refuses with Caps Lock on, unless there are no letters", async () => {
    const { box, kvm } = await started();
    await expect(pasteText(kvm, "Hi", { layout: "us", capsLock: true })).rejects.toThrow(/Caps Lock/);
    expect(box.presses).toEqual([]);
    await pasteText(kvm, "42!", { layout: "us", capsLock: true, paceMs: 0 });
    expect(box.presses).toHaveLength(3);
  });
});

describe("browser keys and combos", () => {
  it("maps KeyboardEvent.code to HID usages", () => {
    const expected = { KeyA: 0x04, KeyZ: 0x1d, Digit1: 0x1e, Digit0: 0x27, Enter: 0x28, Slash: 0x38, F1: 0x3a, F12: 0x45, Delete: 0x4c, ArrowUp: 0x52, Numpad0: 0x62, IntlBackslash: 0x64, ControlLeft: 0xe0, MetaRight: 0xe7 };
    for (const [code, usage] of Object.entries(expected)) expect([code, codeToUsage(code)]).toEqual([code, usage]);
    expect(codeToUsage("Fn")).toBeNull();
    expect(codeToUsage("toString")).toBeNull();
  });

  it("parses combos", () => {
    expect(parseCombo(COMBOS.ctrlAltDel)).toEqual({ modifiers: MOD.ctrl | MOD.alt, usages: [0x4c] });
    expect(parseCombo("Win")).toEqual({ modifiers: MOD.meta, usages: [] });
    expect(parseCombo("cmd + space")).toEqual({ modifiers: MOD.meta, usages: [0x2c] });
    for (const combo of Object.values(COMBOS)) expect(() => parseCombo(combo)).not.toThrow();
    for (const bad of ["", "ctrl+", "hyper+x", "constructor", "__proto__", "ctrl+controlleft"]) expect(() => parseCombo(bad)).toThrow(/no key called/);
    expect(() => parseCombo("a+b+c+d+e+f+g")).toThrow(/6 keys/);
  });

  it("sends Ctrl+Alt+Del as one press and release", async () => {
    const { box, kvm } = await started();
    const { modifiers, usages } = parseCombo(COMBOS.ctrlAltDel);
    await kvm.tap(modifiers, usages);
    expect(box.frames).toEqual(["57 ab 00 02 08 05 00 4c 00 00 00 00 00 5d", "57 ab 00 02 08 00 00 00 00 00 00 00 00 0c"]);
  });
});
