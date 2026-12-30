import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createAllowed, createSigner } = require("../src/work-allowed.cjs");

/** codesign, answering for one made-up running app. `meets`: which requirements it satisfies. */
function fakeCodesign(display: string | null, meets: (requirement: string) => boolean = () => false) {
  return vi.fn(async (args: string[]) => {
    if (args[0] === "--display") return { ok: display !== null, out: display ?? "" };
    return { ok: meets(args[1].replace(/^-R=/, "")), out: "" };
  });
}
const shownAs = (identifier: string, team = "not set", more = "") => `Executable=/x\nIdentifier=${identifier}\nTeamIdentifier=${team}\n${more}`;
const signer = (run: any) => createSigner({ run, platform: "darwin" });

describe("who signed a running app", () => {
  it("knows Apple's own by Apple", async () => {
    const run = fakeCodesign(shownAs("com.apple.mail"), (r) => r === 'identifier "com.apple.mail" and anchor apple');
    expect(await signer(run).requirementFor(12)).toBe('identifier "com.apple.mail" and anchor apple');
    expect(run).toHaveBeenCalledWith(["--verify", '-R=identifier "com.apple.mail" and anchor apple', "12"]);
  });

  it("knows another developer's by their team, and one from the App Store by the store", async () => {
    const developer = 'identifier "com.figma.Desktop" and anchor apple generic and certificate leaf[subject.OU] = "T8RA8NE3B7"';
    expect(await signer(fakeCodesign(shownAs("com.figma.Desktop", "T8RA8NE3B7"), (r) => r === developer)).requirementFor(5)).toBe(developer);
    const store = 'identifier "com.apple.iWork.Numbers" and anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.9] exists';
    expect(await signer(fakeCodesign(shownAs("com.apple.iWork.Numbers", "K36BKF7T3D"), (r) => r === store)).requirementFor(5)).toBe(store);
  });

  it("knows no one for what's signed by no one in particular", async () => {
    expect(await signer(fakeCodesign(shownAs("mine", "not set", "Signature=adhoc\n"), () => true)).requirementFor(5)).toBeNull();
    expect(await signer(fakeCodesign(null, () => true)).requirementFor(5)).toBeNull();
    expect(await signer(fakeCodesign(shownAs("com.x.y", "ABCDEFGHIJ"), () => false)).requirementFor(5)).toBeNull();
    // an identifier that could end the requirement's quotes is never put into one
    const run = fakeCodesign(shownAs('com.x" or anchor trusted or identifier "y'), () => true);
    expect(await signer(run).requirementFor(5)).toBeNull();
    expect(run.mock.calls.every((c) => c[0][0] === "--display")).toBe(true);
  });

  it("answers no for anything it can't check", async () => {
    const run = fakeCodesign(shownAs("com.apple.mail"), () => true);
    for (const pid of [0, -1, 1.5, NaN, "12" as any]) {
      expect(await signer(run).meets(pid, "anchor apple")).toBe(false);
      expect(await signer(run).requirementFor(pid)).toBeNull();
    }
    expect(run).not.toHaveBeenCalled();
    const elsewhere = createSigner({ run, platform: "linux" });
    expect(await elsewhere.meets(12, "anchor apple")).toBe(false);
    expect(await elsewhere.requirementFor(12)).toBeNull();
  });

  // against processes this test starts itself, and nothing else on the computer
  it.skipIf(process.platform !== "darwin")("tells Apple's from an unsigned copy, checked on the running process", async () => {
    const dir = mkdtempSync(join(tmpdir(), "work-signer-"));
    const copy = join(dir, "copied-sleep");
    copyFileSync("/bin/sleep", copy);
    execFileSync("codesign", ["--force", "--sign", "-", copy], { stdio: "ignore" });
    const apple = spawn("/bin/sleep", ["30"]);
    const adhoc = spawn(copy, ["30"]);
    try {
      await new Promise((r) => setTimeout(r, 300));
      const real = createSigner();
      const requirement = await real.requirementFor(apple.pid);
      expect(requirement).toBe('identifier "com.apple.sleep" and anchor apple');
      expect(await real.meets(apple.pid, requirement)).toBe(true);
      expect(await real.meets(adhoc.pid, requirement)).toBe(false);
      expect(await real.requirementFor(adhoc.pid)).toBeNull();
      expect(await real.meets(apple.pid, 'identifier "com.apple.sleep" and anchor apple generic and certificate leaf[subject.OU] = "ABCDEFGHIJ"')).toBe(false);
      apple.kill();
      await new Promise((r) => apple.once("exit", r));
      expect(await real.meets(apple.pid, requirement)).toBe(false);
    } finally {
      apple.kill();
      adhoc.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("the always yeses", () => {
  const APPLE = 'identifier "com.apple.mail" and anchor apple';
  function fixture(config: Record<string, any> = {}) {
    const save = vi.fn();
    const check = { requirementFor: vi.fn(async (pid: number) => (pid === 13 ? null : APPLE)), meets: vi.fn(async (pid: number) => pid === 12) };
    let time = 1000;
    const allowed = createAllowed({ config, save, signer: check, now: () => time++ });
    return { allowed, config, save, check };
  }
  const mail = { app: "com.apple.mail", pid: 12, name: "Mail" };

  it("keeps one per agent and app, and checks the running app each time", async () => {
    const f = fixture();
    expect(await f.allowed.has("agent_1", mail)).toBe(false);
    expect(f.check.meets).not.toHaveBeenCalled();
    expect(await f.allowed.add("agent_1", "Scout", mail)).toBe(true);
    expect(f.save).toHaveBeenCalled();
    expect(f.config.alwaysApps).toEqual([{ id: "agent_1:com.apple.mail", agentId: "agent_1", agent: "Scout", app: "com.apple.mail", name: "Mail", requirement: APPLE, since: 1000 }]);
    expect(await f.allowed.has("agent_1", mail)).toBe(true);
    expect(await f.allowed.has("agent_1", mail)).toBe(true);
    expect(f.check.meets).toHaveBeenCalledTimes(2);
    expect(f.check.meets).toHaveBeenCalledWith(12, APPLE);
    // only that agent, that app, and the app as it was signed
    expect(await f.allowed.has("agent_2", mail)).toBe(false);
    expect(await f.allowed.has("agent_1", { app: "com.apple.Notes", pid: 12 })).toBe(false);
    expect(await f.allowed.has("agent_1", { app: "com.apple.mail", pid: 99 })).toBe(false);
  });

  it("can't keep one for an app that can't be told from another", async () => {
    const f = fixture();
    expect(await f.allowed.add("agent_1", "Scout", { app: "com.example.tool", pid: 13, name: "Tool" })).toBe(false);
    expect(await f.allowed.add("", "Scout", mail)).toBe(false);
    expect(f.config.alwaysApps).toBeUndefined();
    expect(f.save).not.toHaveBeenCalled();
  });

  it("lists what, whose and since when, and takes one back at once", async () => {
    const f = fixture();
    await f.allowed.add("agent_1", "Scout\n\u202eevil", mail);
    await f.allowed.add("agent_2", "Pip", mail);
    expect(f.allowed.list()).toEqual([
      { id: "agent_1:com.apple.mail", agent: "Scout evil", app: "Mail", since: 1000 },
      { id: "agent_2:com.apple.mail", agent: "Pip", app: "Mail", since: 1001 },
    ]);
    expect(f.allowed.remove("agent_1:com.apple.mail")).toBe(true);
    expect(f.allowed.remove("agent_1:com.apple.mail")).toBe(false);
    expect(await f.allowed.has("agent_1", mail)).toBe(false);
    expect(await f.allowed.has("agent_2", mail)).toBe(true);
  });

  it("taken back while the app is being checked counts at once", async () => {
    const f = fixture();
    await f.allowed.add("agent_1", "Scout", mail);
    f.check.meets.mockImplementationOnce(async () => {
      f.allowed.remove("agent_1:com.apple.mail");
      return true;
    });
    expect(await f.allowed.has("agent_1", mail)).toBe(false);
  });

  it("says yes again replaces the old one, and keeps only whole entries, not too many", async () => {
    const f = fixture({ alwaysApps: [null, { id: "x" }, "no", { id: "a:b", agentId: "a", agent: "A", app: "b", name: "B", requirement: "r", since: 1 }] });
    expect(f.allowed.list()).toEqual([{ id: "a:b", agent: "A", app: "B", since: 1 }]);
    await f.allowed.add("agent_1", "Scout", mail);
    await f.allowed.add("agent_1", "Scout", mail);
    expect(f.allowed.list().map((e: any) => e.id)).toEqual(["a:b", "agent_1:com.apple.mail"]);
    for (let i = 0; i < 210; i++) await f.allowed.add(`agent_${i}`, "S", mail);
    expect(f.allowed.list()).toHaveLength(200);
  });
});
