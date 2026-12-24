import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Bubble Beta's server and device on a computer that also has the released Bubble (packages/core/src/channel.ts). */
describe("a beta beside the released Bubble", () => {
  let home = "";
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("BUBBLE_CHANNEL", "beta");
    home = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-beta-"));
    vi.stubEnv("BUBBLE_NODE_DIR", path.join(home, ".bubble-beta"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("never moves the released one's folders or services, even ones from before the renames", async () => {
    fs.mkdirSync(path.join(home, ".wisp"));
    fs.writeFileSync(path.join(home, ".wisp/node.json"), "{}");
    const { migrateHomes } = await import("../src/migrate-home.ts");
    const { migrateServices } = await import("../src/migrate-services.ts");
    expect(migrateHomes({ home })).toEqual({ moved: false, dir: path.join(home, ".bubble-beta") });
    expect(migrateServices({ home, run: () => { throw new Error("asked about services"); } })).toEqual([]);
    expect(fs.readdirSync(home)).toEqual([".wisp"]);
    expect(fs.lstatSync(path.join(home, ".wisp")).isSymbolicLink()).toBe(false);
  });

  it("names its agents' computers apart, and only ever looks for its own", async () => {
    const { existingComputer } = await import("../src/computers/docker.ts");
    const asked: string[] = [];
    const run = async (_bin: string, args: string[]) => (asked.push(args.join(" ")), { code: 1, stdout: Buffer.from(""), stderr: Buffer.from("") });
    const c = await existingComputer({ bin: "docker" } as never, "cmp_1", run as never);
    expect(c.name).toBe("bubblebeta-cmp_1");
    expect(c.volume).toBe("bubblebeta-cmp_1-home");
    expect(asked.join("\n")).not.toContain("wisp-cmp_1");
  });

  it("shares itself through Tailscale on ports of its own", async () => {
    const { Reach, readStatus, CONNECTOR_PORT, PRIVATE_PORT } = await import("../../hub/src/reach.ts");
    expect([PRIVATE_PORT, CONNECTOR_PORT]).toEqual([8444, 10000]);
    const self = { BackendState: "Running", Self: { DNSName: "mac.tail.ts.net.", TailscaleIPs: ["100.1.1.1"] } };
    const released = { Web: { "mac.tail.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4747" } } } } };
    expect(readStatus(self, released, 4757).serving).toBe(false);
    let serve: object = released;
    const ran: string[] = [];
    const run = async (_bin: string, args: string[]) => {
      const line = args.join(" ");
      if (line === "status --json") return { code: 0, stdout: JSON.stringify(self), stderr: "" };
      if (line === "serve status --json") return { code: 0, stdout: JSON.stringify(serve), stderr: "" };
      ran.push(line);
      if (line.startsWith("serve --bg")) serve = { Web: { ...released.Web, "mac.tail.ts.net:8444": { Handlers: { "/": { Proxy: "http://127.0.0.1:4757" } } } } };
      if (line === "serve --https=8444 off") serve = released;
      return { code: 0, stdout: "", stderr: "" };
    };
    const reach = new Reach(4757, run, () => true);
    expect((await reach.act("serve")).serving).toBe(true);
    expect(await reach.publicUrl()).toBe("https://mac.tail.ts.net:8444");
    expect((await reach.act("funnel")).error).toMatch(/can't be opened to everyone/);
    await reach.act("unserve");
    // nothing it ran names the released one's two ports
    expect(ran).toContain("serve --bg --yes --https=8444 http://127.0.0.1:4757");
    expect(ran.filter((l) => /=(443|8443)\b/.test(l))).toEqual([]);
  });
});
