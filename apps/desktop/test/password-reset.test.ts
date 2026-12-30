import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { localReset } from "../../hub/src/password-reset-local.ts";
import { RESET_FILE, proven, question, reset } from "../src/password-reset.cjs";

let home: string;
const folder = (name: string, server = true) => {
  const d = path.join(home, name);
  fs.mkdirSync(d);
  if (server) fs.writeFileSync(path.join(d, "wisp.db"), "");
  return d;
};
/** The server that keeps its data in `dir`: it takes a code only from there. */
const serverOf = (dir: string) => (async (_url: URL, init: { body: string }) => ({ ok: localReset(dir, JSON.parse(init.body).code) })) as unknown as typeof fetch;
beforeEach(() => void (home = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-reset-"))));
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe("Forgot password on the server's own computer", () => {
  it("leaves a code the running server takes, and nothing in another one's folder", async () => {
    const [empty, other, own] = [folder("empty", false), folder("other"), folder("own")];
    const got = (await reset({ dirs: [empty, other, own, own], prove: async () => true, server: "http://localhost:4747", fetchImpl: serverOf(own) })) as { code: string };
    expect(localReset(own, got.code)).toBe(true);
    expect([empty, other].map((d) => fs.existsSync(path.join(d, RESET_FILE)))).toEqual([false, false]);
    expect(fs.readFileSync(path.join(own, RESET_FILE), "utf8")).not.toContain(got.code);
    if (process.platform !== "win32") expect(fs.statSync(path.join(own, RESET_FILE)).mode & 0o777).toBe(0o600);
  });

  it("writes nothing on a no, and doesn't ask where the server isn't", async () => {
    const own = folder("own");
    expect(await reset({ dirs: [own], prove: async () => false, server: "http://localhost:4747", fetchImpl: serverOf(own) })).toEqual({ declined: true });
    expect(fs.readdirSync(own)).toEqual(["wisp.db"]);
    let asked = false;
    expect(await reset({ dirs: [folder("empty", false)], prove: async () => (asked = true), server: "http://localhost:4747" })).toBeNull();
    expect(asked).toBe(false);
  });

  it("goes on to the other ways when no server here takes it", async () => {
    const own = folder("own");
    const down = (async () => Promise.reject(new Error("refused"))) as unknown as typeof fetch;
    expect(await reset({ dirs: [own], prove: async () => true, server: "http://localhost:4747", fetchImpl: down })).toBeNull();
    expect(fs.readdirSync(own)).toEqual(["wisp.db"]);
  });

  it("asks macOS for a fingerprint where there is one, and itself where there isn't", async () => {
    const mac = (can: boolean, ok = true) => ({ canPromptTouchID: () => can, promptTouchID: async () => (ok ? undefined : Promise.reject(new Error("Canceled"))) });
    const never = async () => Promise.reject(new Error("asked"));
    expect(await proven({ systemPreferences: mac(true), ask: never, platform: "darwin" })).toBe(true);
    expect(await proven({ systemPreferences: mac(true, false), ask: never, platform: "darwin" })).toBe(false);
    for (const [answer, yes] of [[0, true], [1, false], [-1, false]] as const) {
      expect(await proven({ systemPreferences: mac(false), ask: async () => answer, platform: "darwin" })).toBe(yes);
      expect(await proven({ systemPreferences: {}, ask: async () => answer, platform: "win32" })).toBe(yes);
    }
    expect(question("win32")).toMatchObject({ message: "Reset the Bubble AI password on this PC?", defaultId: 1, cancelId: 1 });
  });
});
