import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { BETA_CHANNEL, RELEASE_CHANNEL, channel } from "@bubble-ai/core";

const require = createRequire(import.meta.url);
const { RELEASE, BETA, which, start } = require("../src/identity.cjs");
const { deviceProcesses } = require("../src/engine.cjs");
const { assetName, pickUpdate, compareVersions } = require("../src/updater.cjs");
const { createRemoval } = require("../src/removal.cjs");
const { registerProtocols } = require("../src/protocol.cjs");
const pkg = require("../package.json");
const beta = require("../electron-builder.beta.cjs");

describe("which Bubble an app is", () => {
  it("is decided by the build, and only from source by the environment", () => {
    expect(which({ pkg: {}, env: {}, fromSource: false })).toBe(RELEASE);
    expect(which({ pkg: {}, env: { BUBBLE_CHANNEL: "beta" }, fromSource: false })).toBe(RELEASE);
    expect(which({ pkg: {}, env: { BUBBLE_CHANNEL: "beta" }, fromSource: true })).toBe(BETA);
    expect(which({ pkg: beta.extraMetadata, env: {}, fromSource: false })).toBe(BETA);
    expect(pkg.bubbleChannel).toBeUndefined();
  });

  it("agrees with what the server and the device use", () => {
    for (const [app, theirs] of [[RELEASE, RELEASE_CHANNEL], [BETA, BETA_CHANNEL]] as const)
      expect({ beta: app.beta, stateDir: app.stateDir, port: app.port, command: app.command, bonjour: app.bonjour, vm: app.vm, tailscale: app.tailscale }).toEqual(theirs);
    expect(channel({ BUBBLE_CHANNEL: "beta" })).toBe(BETA_CHANNEL);
    expect(channel({})).toBe(RELEASE_CHANNEL);
  });

  it("shares nothing two copies would fight over", () => {
    for (const key of ["name", "bundleId", "stateDir", "port", "command", "bonjour", "vm", "files"]) expect(BETA[key], key).not.toEqual(RELEASE[key]);
    const ports = [RELEASE, BETA].flatMap((x) => [x.tailscale.private, x.tailscale.door]);
    expect(new Set(ports).size).toBe(4);
    // Tailscale only makes these public
    expect([443, 8443, 10000]).toContain(BETA.tailscale.door);
  });

  it("lets no agent work in either of them: what it may do is allowed there", () => {
    const never = /^let neverPrefix = \[(.*)\]$/m.exec(fs.readFileSync(path.join(__dirname, "../native/shared/offlimits.swift"), "utf8"))![1];
    for (const { bundleId } of [RELEASE, BETA]) expect(never).toContain(`"${bundleId.replace("desktop", "")}"`);
  });

  it("gives what a beta starts its own folder and port, whatever it was opened from", () => {
    const env: Record<string, string> = { PORT: "4747", BUBBLE_NODE_DIR: "/home/me/.bubble-ai", BUBBLE_DATA_DIR: "/home/me/.bubble-ai/data", WISP_DATA_DIR: "/x", BUBBLE_FROM_APP: "1", PATH: "/bin" };
    start({ pkg: { bubbleChannel: "beta" }, env, fromSource: false, home: "/home/me" });
    expect(env).toEqual({ PORT: "4757", BUBBLE_CHANNEL: "beta", BUBBLE_NODE_DIR: path.join("/home/me", ".bubble-beta"), PATH: "/bin" });
  });

  it("leaves the released app's settings as they are", () => {
    const env: Record<string, string> = { BUBBLE_NODE_DIR: "/srv/bubble", BUBBLE_CHANNEL: "beta", BUBBLE_FROM_APP: "1", BUBBLE_APP_LOGS: "/logs" };
    start({ pkg: {}, env, fromSource: false, home: "/home/me" });
    expect(env).toEqual({ BUBBLE_NODE_DIR: "/srv/bubble" });
  });
});

describe("the released build", () => {
  it("has its own name in everything the system is told, never a beta's", () => {
    expect(JSON.stringify(pkg.build)).not.toMatch(/beta/i);
    expect(pkg.build).toMatchObject({ appId: RELEASE.bundleId, productName: RELEASE.name });
    expect(pkg.build.mac.extendInfo.NSBonjourServices).toEqual([`_${RELEASE.bonjour}._tcp`]);
  });

  it("says what it controls Messages for, and nothing it no longer does", () => {
    expect(pkg.build.mac.extendInfo.NSAppleEventsUsageDescription).toBe("Bubble AI uses this to send texts you approve through Messages.");
  });

  it("brings what keeps agents to their own folder on Linux, in a beta too", () => {
    for (const { deb } of [pkg.build, beta]) expect(deb.recommends).toEqual(["libappindicator3-1", "bubblewrap", "socat"]);
  });
});

describe("a beta build", () => {
  it("installs beside Bubble AI", () => {
    const { build } = pkg;
    expect(beta.appId).toBe(BETA.bundleId);
    expect(beta.productName).toBe("Bubble Beta");
    expect(beta.appId).not.toBe(build.appId);
    expect(beta.nsis.guid).not.toBe(build.nsis.guid);
    expect(beta.protocols).toEqual([]);
    for (const part of ["mac", "win", "linux", "appImage", "deb"]) expect(beta[part].artifactName).toMatch(/^Bubble-Beta-/);
    expect(beta.mac.extendInfo.NSBonjourServices).toEqual(["_bubble-beta._tcp"]);
    expect(JSON.stringify(beta.mac.extendInfo)).not.toContain("Bubble AI");
  });

  it("doesn't take wisp:// links from Bubble AI", () => {
    const app = { setAsDefaultProtocolClient: vi.fn() };
    registerProtocols(app, { schemes: BETA.links });
    expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
    registerProtocols(app, { defaultApp: false });
    expect(app.setAsDefaultProtocolClient.mock.calls.map((c) => c[0])).toEqual(["wisp", "warren"]);
  });
});

describe("updates", () => {
  const release = (tag: string, prerelease: boolean, files: string) => ({ tag_name: tag, prerelease, assets: [{ name: `${files}-win-x64.exe`, browser_download_url: `https://x/${tag}`, size: 1 }] });
  const all = [release("desktop-v0.2.0", false, "Bubble-AI"), release("beta-v0.3.0-beta.2", true, "Bubble-Beta"), release("beta-v0.3.0-beta.10", true, "Bubble-Beta"), release("desktop-v0.4.0", true, "Bubble-AI")];
  const name = (who: typeof BETA) => assetName("win32", "x64", {}, who.files);

  it("keeps each app on its own releases", () => {
    expect(pickUpdate(all, "0.1.17", name(RELEASE), RELEASE).version).toBe("0.2.0");
    expect(pickUpdate(all, "0.3.0-beta.1", name(BETA), BETA).version).toBe("0.3.0-beta.10");
    expect(pickUpdate(all, "0.3.0-beta.10", name(BETA), BETA)).toBeNull();
    expect(pickUpdate([release("beta-v0.3.0-beta.2", true, "Bubble-AI")], "0.1.17", name(RELEASE), RELEASE)).toBeNull();
  });

  it("orders betas by number, before the version they're for", () => {
    const sorted = ["0.2.0", "0.2.0-beta.10", "0.1.9", "0.2.0-beta.9"].sort(compareVersions);
    expect(sorted).toEqual(["0.1.9", "0.2.0-beta.9", "0.2.0-beta.10", "0.2.0"]);
    expect(compareVersions("0.1.17", "0.1.17")).toBe(0);
  });
});

describe("two devices on one computer", () => {
  const home = "/Users/me";
  const cli = "/nowhere/bin/bubble-ai.mjs";
  const rows = [{ pid: 101, command: `node ${cli} node start` }, { pid: 102, command: `node ${cli} node start --dir ${home}/.bubble-beta` }];

  it("are told apart by the command line alone, all Windows shows", () => {
    expect(deviceProcesses(rows, { nodeDir: `${home}/.bubble-ai`, home })).toEqual([101]);
    expect(deviceProcesses(rows, { nodeDir: `${home}/.bubble-beta`, home })).toEqual([102]);
  });
});

describe("removing one", () => {
  /** A home with both installed, in the temp folder. */
  function both() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bubble-two-")));
    const home = path.join(root, "home");
    const appData = path.join(home, "Library/Application Support");
    const put = (file: string, text = "x") => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text));
    for (const [dir, name, id] of [[".bubble-ai", "Bubble AI", "bubbleai"], [".bubble-beta", "Bubble Beta", "bubblebeta"]]) {
      put(path.join(home, dir, "data/wisp.db"));
      put(path.join(home, dir, "node.json"), "{}");
      put(path.join(appData, name, "desktop.json"), "{}");
      put(path.join(root, "Applications", `${name}.app`, "Contents/Info.plist"), `ai.${id}.desktop`);
    }
    const ran: string[] = [];
    const run = async (bin: string, args: string[]) => {
      ran.push([bin, ...args].join(" "));
      if (bin === "docker" && args[0] === "ps") return { code: 0, stdout: "wisp-cmp_real\nbubblebeta-cmp_test\n", stderr: "" };
      if (bin === "docker" && args[0] === "images") return { code: 0, stdout: "wisp-computer:latest\n", stderr: "" };
      return { code: bin === "docker" ? 0 : 1, stdout: "", stderr: "" };
    };
    const remover = (who: typeof BETA) => createRemoval({ platform: process.platform === "win32" ? "win32" : "darwin", home, appData, root, run, who, env: {} });
    return { root, home, appData, ran, remover };
  }

  it("takes only the beta's things, and leaves the shared VM image", async () => {
    const t = both();
    const r = t.remover(BETA);
    const { items } = await r.scan({});
    expect(items.map((i: { id: string }) => i.id).sort()).toEqual(["app", "data", "state", "vms"]);
    await r.start(items.map((i: { id: string }) => i.id), "REMOVE");
    expect(fs.existsSync(path.join(t.home, ".bubble-beta"))).toBe(false);
    expect(fs.existsSync(path.join(t.home, ".bubble-ai/data/wisp.db"))).toBe(true);
    expect(t.ran.filter((c) => /docker (rm|rmi)/.test(c))).toEqual(["docker rm -f bubblebeta-cmp_test"]);
    fs.rmSync(t.root, { recursive: true, force: true });
  });

  it("takes only Bubble AI's when that's the one removed", async () => {
    const t = both();
    const r = t.remover(RELEASE);
    const { items } = await r.scan({});
    await r.start(items.map((i: { id: string }) => i.id).filter((id: string) => id !== "image"), "REMOVE");
    expect(fs.existsSync(path.join(t.home, ".bubble-ai"))).toBe(false);
    expect(fs.existsSync(path.join(t.home, ".bubble-beta/data/wisp.db"))).toBe(true);
    expect(t.ran.filter((c) => /docker (rm|rmi)/.test(c))).toEqual(["docker rm -f wisp-cmp_real"]);
    fs.rmSync(t.root, { recursive: true, force: true });
  });
});
