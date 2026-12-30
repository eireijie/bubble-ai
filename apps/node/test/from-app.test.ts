import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { checkDoctor, type DoctorDependencies } from "../src/doctor.ts";
import { appDevice, sayOwnCommand } from "../src/from-app.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-from-app-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

const cli = path.resolve(import.meta.dirname, "../../../bin/bubble-ai.mjs");
/** As the desktop app's command runs it, in a home of its own. */
function run(args: string[], extra: Record<string, string> = {}) {
  const mine = Object.entries(process.env).filter(([name]) => !/^(BUBBLE|WISP|WARREN)_/.test(name) && name !== "PORT");
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 30_000, env: { ...Object.fromEntries(mine), HOME: dir, USERPROFILE: dir, BUBBLE_FROM_APP: "1", BUBBLE_APP_LOGS: dir, BUBBLE_DATA_DIR: path.join(dir, ".bubble-ai/data"), ...extra } });
}

describe("the CLI beside the desktop app", () => {
  it("starts no second server or device, installs no service and tries no update", () => {
    for (const [args, says] of [
      [["hub", "start"], "Open the Bubble AI app: it runs the server itself."],
      [["node", "start", "--hub", "http://127.0.0.1:1", "--token", "t"], "turn on this computer in Settings → Devices"],
      [["service", "install", "hub"], "Nothing to install"],
      [["service", "install", "node", "--local"], "Nothing to install"],
      [["join", "http://127.0.0.1:1/join/x"], "To join another server, open the Bubble AI app"],
      [["update"], "The Bubble AI app updates itself"],
    ] as const) {
      const out = run([...args]);
      expect(out.status, args.join(" ")).toBe(1);
      expect(out.stdout).toContain(says);
      expect(out.stdout.trim().split("\n")).toHaveLength(1);
    }
    expect(run(["update", "--check"]).status).toBe(0);
    expect(fs.existsSync(path.join(dir, ".bubble-ai/node.json"))).toBe(false);
    expect(fs.existsSync(path.join(dir, ".bubble-ai/data"))).toBe(false);
  }, 120_000);

  it("still runs the node switches against the app's folder", () => {
    expect(run(["node", "full-access"]).stdout).toContain("Full access is off");
    expect(run(["node", "pause"]).status).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(dir, ".bubble-ai/node.json"), "utf8"))).toEqual({ paused: true });
    const out = run(["node", "allow", "@a"]);
    expect([out.status, out.stderr]).toEqual([1, "Turn on this computer in the Bubble AI app first (Settings → Devices).\n"]);
  }, 60_000);

  it("calls itself bubble-beta in the beta, and leaves the released app's services alone", () => {
    const beta = { BUBBLE_CHANNEL: "beta", BUBBLE_NODE_DIR: path.join(dir, ".bubble-beta"), PORT: "4757" };
    const help = run(["--help"], beta).stdout;
    expect(help).toContain("bubble-beta node files on|off");
    expect(help).toContain("The Bubble Beta app runs the server");
    expect(help).not.toMatch(/(^|[ `])bubble-ai /m);
    expect(run(["node", "files"], beta).stdout).toContain("`bubble-beta node files off`");
    expect(run(["hub", "start"], beta).stdout).toContain("Open the Bubble Beta app");
    for (const args of [["service", "status"], ["service", "uninstall", "hub"]]) expect(run(args, beta).stdout).toContain("Bubble Beta has no background services");
    expect(JSON.parse(run(["service", "status", "--json"], beta).stdout)).toEqual([{ kind: "hub", installed: false, running: false }, { kind: "node", installed: false, running: false }]);
  }, 120_000);

  it("renames the command only, never a folder or a package", () => {
    vi.stubEnv("BUBBLE_FROM_APP", "1");
    vi.stubEnv("BUBBLE_CHANNEL", "beta");
    const said: unknown[] = [];
    const out = { log: (x: unknown) => said.push(x), error: (x: unknown) => said.push(x) } as unknown as Console;
    sayOwnCommand(out);
    out.log("Run `bubble-ai doctor`, not ~/bubble-ai/data, .bubble-ai, bubble-ai-hub.mjs or @bubble-ai/core. Then bubble-ai.");
    expect(said).toEqual(["Run `bubble-beta doctor`, not ~/bubble-ai/data, .bubble-ai, bubble-ai-hub.mjs or @bubble-ai/core. Then bubble-beta."]);
  });
});

describe("doctor beside the desktop app", () => {
  const probes: Partial<DoctorDependencies> = {
    fetch: (async (url: string | URL | Request) => new Response(JSON.stringify(String(url).endsWith("/healthz") ? { ok: true } : []))) as typeof fetch,
    harnesses: () => [], engine: async () => false, away: async () => ({ on: false, found: false }),
  };
  const saved = { hub: "http://localhost:4757", token: "t", nodeId: "n1" };

  it("sees the app's own run of the device, from its log and process id", async () => {
    vi.stubEnv("BUBBLE_FROM_APP", "1");
    // Bubble Beta has no service, so none is asked about
    vi.stubEnv("BUBBLE_CHANNEL", "beta");
    const logs = fs.mkdtempSync(path.join(dir, "logs-"));
    vi.stubEnv("BUBBLE_APP_LOGS", logs);
    const connected = async () => (await checkDoctor(dir, saved, probes))[1];
    fs.writeFileSync(path.join(logs, "device.log"), "--- 2026 starting node start\n[wisp] connected to http://localhost:4757 as \"Mac\"\n" + "[wisp] a run\n".repeat(20_000));
    expect((await connected()).ok).toBe(false); // nothing is running
    fs.writeFileSync(path.join(logs, "device.pid"), String(process.pid));
    expect(appDevice()?.running).toBe(true);
    expect((await connected()).ok).toBe(true);
    fs.appendFileSync(path.join(logs, "device.log"), "--- 2027 starting node start\n");
    expect(await connected()).toMatchObject({ ok: false, fix: "Open the Bubble Beta app and turn on this computer in Settings → Devices." });
  });

  it("says to open the app, not to install a service", async () => {
    vi.stubEnv("BUBBLE_FROM_APP", "1");
    const offline = { ...probes, fetch: (async () => { throw new Error("off"); }) as typeof fetch, running: () => false, connected: () => false };
    const [running, device] = await checkDoctor(dir, {}, offline);
    expect(running.fix).toBe("Open the Bubble AI app.");
    expect(device.fix).toBe("Open the Bubble AI app and turn on this computer in Settings → Devices.");
  });
});
