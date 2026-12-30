import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { HOST_CONTROL_REMOVED, type ComputerSpec } from "@bubble-ai/core";
import { ComputerHost } from "../../node/src/computers/index.ts";
import { NodeDaemon } from "../../node/src/daemon.ts";
import { buildHub } from "../src/app.ts";

let built: Awaited<ReturnType<typeof buildHub>>, dir: string, token: string, nodeId: string, computerId: string;
const api = async (method: string, url: string, payload?: unknown, auth = token) => {
  const r = await built.app.inject({ method: method as any, url, payload: payload as any, headers: auth ? { authorization: `Bearer ${auth}` } : {} });
  return { status: r.statusCode, data: r.body ? JSON.parse(r.body) : null };
};
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-no-host-control-"));
  built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  token = (await api("POST", "/api/setup", { email: "qa@example.test", name: "QA", password: "password123", features: "everything" }, "")).data.token;
  const node = (await api("POST", "/api/nodes", { name: "Legacy device" })).data.node;
  nodeId = node.id;
  // Existing database records and old nodes must not regain control after an upgrade.
  computerId = built.hub.store.createComputer({ workspaceId: node.workspaceId, nodeId, name: "Legacy own screen", kind: "device", config: { vncPort: 5900 } }).id;
});
afterAll(async () => { await built.app.close(); await fs.rm(dir, { recursive: true, force: true }); });

describe("personal control is not a core capability", () => {
  it("rejects enrollment as a screen, including when the optional external-link feature is on", async () => {
    expect((await api("POST", "/api/computers", { kind: "device", nodeId })).status).toBe(410);
    expect((await api("PATCH", `/api/nodes/${nodeId}`, { role: "screen" })).status).toBe(410);
  });
  it("never tells pages and phones that a computer's own screen can be used, whatever a computer from before says", async () => {
    // an iPhone from before 0.1.24 offers it for a new agent on ok, and says to turn it on there on off
    for (const screen of [{ ok: true, detail: "" }, { ok: true, detail: "", code: "pin" as const, remote: true }, { ok: false, off: true, detail: "Off" }]) {
      built.hub.store.setNodeCapabilities(nodeId, { platform: "darwin", arch: "arm64", files: true, screen, vm: { ok: true, detail: "Docker" } });
      const seen = (await api("GET", "/api/nodes")).data.find((n: { id: string }) => n.id === nodeId).capabilities;
      expect(seen).toEqual({ platform: "darwin", arch: "arm64", files: true, vm: { ok: true, detail: "Docker" }, screen: { ok: false, detail: expect.stringContaining("own screen stays private"), ...("code" in screen ? { code: "pin" } : {}) } });
      // what the server itself goes by is what the computer said
      expect(built.hub.store.nodeCapabilities(nodeId)!.screen).toEqual(screen);
    }
  });
  it("denies every legacy owner screen/input/shell entry before dispatch", async () => {
    const dispatch = vi.spyOn(built.hub, "sendToNode");
    for (const [method, tail, body] of [
      ["GET", "screen", undefined], ["POST", "control", { take: true }], ["POST", "view", {}], ["POST", "terminal", {}],
      ...["screenshot", "type", "key", "run", "clipboard_get", "start", "signin"].map(action => ["POST", "act", { action: { action, ...(action === "type" ? { text: "x" } : action === "key" ? { keys: "Enter" } : action === "run" ? { command: "echo no" } : action === "signin" ? { harness: "codex" } : {}) } }]),
    ] as [string, string, unknown][]) {
      const r = await api(method, `/api/computers/${computerId}/${tail}`, body);
      expect(r, `${method} ${tail} ${JSON.stringify(body)}`).toMatchObject({ status: 410, data: { error: HOST_CONTROL_REMOVED } });
    }
    expect((await api("POST", "/api/agents/legacy/keyboard", { taskId: "fake" })).status).toBe(410);
    expect((await api("POST", "/api/agents/legacy/keyboard", { taskId: "fake" }, "")).status).toBe(401);
    expect(dispatch).not.toHaveBeenCalled(); dispatch.mockRestore();
  });
  it("refuses cached frames and legacy tickets too", async () => {
    const c = built.hub.store.computer(computerId)!;
    (built.hub.computers as any).frames.set(c.id, { image: "old-private-frame", at: Date.now() });
    await expect(built.hub.computers.latest(c)).rejects.toThrow(HOST_CONTROL_REMOVED);
    (built.hub.computers as any).tickets.set("legacy", { computerId, userId: built.hub.computers.ownerOf(c), expires: Date.now() + 60000, kind: "frames" });
    expect(built.hub.computers.redeem("legacy", computerId)).toBeNull();
    expect((await api("GET", "/api/terminals")).data).toEqual([]);
    expect((await api("GET", `/api/computers/${computerId}/screen`, undefined, "")).status).toBe(401);
  });
  it("refuses an older or malicious hub at the node even with every legacy switch enabled", async () => {
    const host = new ComputerHost({ dir: path.join(dir, "node") });
    const act = vi.spyOn(host, "act"), watch = vi.spyOn(host, "watch"), tunnel = vi.spyOn(host, "tunnel");
    const daemon = new NodeDaemon({ hub: "http://127.0.0.1:1", token: "synthetic", name: "QA", dir: path.join(dir, "node"), harnessHome: path.join(dir, "home"), shareScreen: true, allowFullAccess: true, remoteDesktop: { platform: "linux", port: 5900, password: "synthetic" } as any }, () => {}, {}, host);
    const send = vi.spyOn(daemon as any, "send").mockImplementation(() => {});
    const c = built.hub.computers.spec(built.hub.store.computer(computerId)!);
    for (const action of ["screenshot", "type", "run", "clipboard_get", "status"])
      await (daemon as any).onMessage({ type: "computer", requestId: action, computer: c, action: { action } });
    await (daemon as any).onMessage({ type: "screen_watch", computer: c, on: true });
    await (daemon as any).onMessage({ type: "tunnel_open", tunnelId: "fake", computer: c });
    await (daemon as any).onMessage({ type: "term_open", termId: "fake", computer: c, session: "main" });
    await (daemon as any).onMessage({ type: "term_open", termId: "spoofed-vm", computer: { ...c, kind: "vm" }, session: "main", takeover: { agentId: "fake", channelId: "fake", threadId: null } });
    await (daemon as any).onMessage({ type: "screen_unlock", requestId: "unlock", code: "1234", purpose: "fake", until: new Date().toISOString() });
    expect(act).not.toHaveBeenCalled(); expect(watch).not.toHaveBeenCalled(); expect(tunnel).not.toHaveBeenCalled();
    expect(send.mock.calls).toContainEqual([{ type: "term_closed", termId: "fake", error: HOST_CONTROL_REMOVED, exited: undefined }]);
    expect(send.mock.calls).toContainEqual([{ type: "tunnel_closed", tunnelId: "fake", error: HOST_CONTROL_REMOVED }]);
    expect(send.mock.calls).toContainEqual([{ type: "term_closed", termId: "spoofed-vm", error: HOST_CONTROL_REMOVED, exited: undefined }]);
    expect((daemon as any).local.shareScreen).toBe(false);
    await daemon.stop(0);
  });
  it("has no host-control driver even for direct internal callers", async () => {
    const host = new ComputerHost({ dir });
    const c = built.hub.computers.spec(built.hub.store.computer(computerId)!) as ComputerSpec;
    const d = await host.driver(c);
    expect(d.vnc).toBeUndefined(); expect(d.clipboard).toBeUndefined(); expect(d.run).toBeUndefined();
    await expect(d.screenshot()).rejects.toThrow(HOST_CONTROL_REMOVED);
    await expect(host.act(c, { action: "run", command: "echo no" })).rejects.toThrow(HOST_CONTROL_REMOVED);
    await expect(host.tunnel(c, () => {}, () => {})).rejects.toThrow(HOST_CONTROL_REMOVED);
  });
});
