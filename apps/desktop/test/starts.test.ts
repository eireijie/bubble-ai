// The whole Mac app as it loads, with nothing of ours replaced: only Electron is a stand-in, and as strict as
// the real one, which refuses its screen before the app is ready. A part that uses it while it's being made
// passes its own tests with a friendlier stand-in, and then the app doesn't open at all.
import { mkdtempSync, rmSync } from "node:fs";
import Module, { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const main = fileURLToPath(new URL("../src/main.cjs", import.meta.url));
const home = mkdtempSync(path.join(os.tmpdir(), "bubble-starts-"));
afterEach(() => { vi.restoreAllMocks(); rmSync(home, { recursive: true, force: true }); });

/** Answers any use with more of itself, so only what's strict here can fail. */
function loose(): any {
  return new Proxy(function () {}, { get: (_t, key) => (key === Symbol.toPrimitive ? () => "" : key === "then" ? undefined : loose()), apply: () => loose(), construct: () => loose() });
}

/** Electron before "ready". `used`: what was asked of the parts that aren't there yet. */
function electronBeforeReady(used: string[]) {
  const notYet = (name: string) => new Proxy({}, {
    get(_t, key) {
      used.push(`${name}.${String(key)}`);
      throw new Error(`The '${name}' module can't be used before the app 'ready' event`);
    },
  });
  const app = {
    isPackaged: false, name: "Bubble AI", on: vi.fn(), once: vi.fn(), quit: vi.fn(), exit: vi.fn(), setName: vi.fn(), setPath: vi.fn(), setAsDefaultProtocolClient: vi.fn(), setAboutPanelOptions: vi.fn(), setAppUserModelId: vi.fn(),
    getPath: () => home, getAppPath: () => home, getVersion: () => "0.0.1", getAppMetrics: () => [], isReady: () => false, requestSingleInstanceLock: () => true, commandLine: loose(), dock: loose(),
    // it never comes: this is only about loading
    whenReady: () => new Promise(() => {}),
  };
  const known: Record<string, unknown> = { app, screen: notYet("screen") };
  return new Proxy(known, { get: (t, key: string) => (key in t ? t[key] : (t[key] = loose())) });
}

describe("the Mac app as it loads", () => {
  it("uses nothing Electron only has once the app is ready", () => {
    // loading moves an older version's folders over, so it must never see this computer's own
    vi.spyOn(createRequire(import.meta.url)("node:os"), "homedir").mockReturnValue(home);
    expect(createRequire(main)("node:os").homedir()).toBe(home);
    const used: string[] = [];
    const electron = electronBeforeReady(used);
    const load = (Module as any)._load;
    vi.spyOn(Module as any, "_load").mockImplementation(function (this: unknown, ...args: unknown[]) {
      return args[0] === "electron" ? electron : load.apply(this, args);
    });
    expect(() => createRequire(import.meta.url)(main)).not.toThrow();
    expect(used).toEqual([]);
  });
});
