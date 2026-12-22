import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { buildHub } from "../src/app.ts";
import { saysStop } from "../src/voice-stop.ts";

describe("what counts as stop", () => {
  it("a stop on its own, or with what to do instead after it", () => {
    for (const t of ["stop", "Stop.", "STOP!!", "Actually stop. Just tell me Harbour's best month.", "stop, only do Harbour", "ok stop", "wait, stop please", "Never mind", "nevermind, use the old one", "cancel that", "Forget it.", "hold on - wrong file", "@scout stop", "no no stop it. do this instead", "Stop please", "Stop that right there", "hang on, stop\nuse the other file"]) expect(saysStop(t), t).toBe(true);
  });
  it("not a sentence that only starts with the word", () => {
    for (const t of ["Stop sending me the weekly digest", "Stop by the shop tomorrow at 9", "Cancel my order with Hollis Mill", "cancel the 3pm meeting", "Hold on to the receipts for me", "Don't stop", "When does the bus stop?", "Forget it's Monday, plan for Tuesday", "Never mind the gap", "Enough flour for 40 loaves?", "stopwatch app", ""]) expect(saysStop(t), t).toBe(false);
  });
});

describe("writing stop while an agent works", () => {
  let dir: string, base: string, token: string, agentId: string, dm: string, close: () => Promise<void>, ws: WebSocket;
  const sent: any[] = [];
  const api = async (method: string, url: string, body?: unknown, auth = token) => (await fetch(base + url, { method, headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${auth}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })).json() as any;
  const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 30)); expect(f()).toBe(true); };
  const say = (body: string, extra: object = {}) => api("POST", `/api/channels/${dm}/messages`, { body, ...extra });
  const of = (type: string) => sent.filter((m) => m.type === type);

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-typed-stop-"));
    const { app } = await buildHub({ dataDir: dir, setupCode: false });
    await app.listen({ port: 0, host: "127.0.0.1" });
    close = () => app.close();
    base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    token = (await api("POST", "/api/setup", { email: "me@example.com", name: "Alex", password: "password123", workspaceName: "Test" }, "")).token;
    const device = await api("POST", "/api/nodes", { name: "box" });
    agentId = (await api("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "codex", nodeId: device.node.id, greet: "later" })).id;
    dm = (await api("POST", `/api/dm/${agentId}`, {})).id;
    ws = new WebSocket(base.replace("http", "ws") + "/ws/node", { headers: { authorization: `Bearer ${device.token}` } });
    await new Promise<void>((resolve, reject) => { ws.on("message", (raw) => { const m = JSON.parse(raw.toString()); sent.push(m); if (m.type === "welcome") resolve(); }); ws.on("error", reject); });
    ws.send(JSON.stringify({ type: "hello", nodeName: "box", agents: [agentId], version: "test" }));
  });
  afterAll(async () => { ws.close(); await close(); await fs.rm(dir, { recursive: true, force: true }); });

  it("ends the work at once, and the next request says what was stopped", async () => {
    await say("Write me a long report about every shop");
    await until(() => of("run").length === 1);
    await say("Actually stop. Just Harbour's best month.");
    await until(() => of("cancel").length === 1 && of("run").length === 2);
    expect(of("cancel")[0].runId).toBe(of("run")[0].run.runId);
    const next = of("run")[1].run;
    expect(`${next.system ?? ""}${next.context ?? ""}${next.prompt}`).toMatch(/They told you to stop, so your work on "Write me a long report about every shop" was stopped/);
    ws.send(JSON.stringify({ type: "run_done", runId: next.runId, finalText: "July." }));
  });

  it("anything else waits its turn, as before", async () => {
    const before = of("run").length, cancels = of("cancel").length;
    await say("Now the long report again");
    await until(() => of("run").length === before + 1);
    await say("Stop sending me the weekly digest");
    await new Promise((r) => setTimeout(r, 300));
    expect(of("cancel")).toHaveLength(cancels);
    expect(of("run")).toHaveLength(before + 1);
  });
});
