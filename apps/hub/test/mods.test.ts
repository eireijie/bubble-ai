import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import { evaluateMod, Mods } from "../src/mods.ts";
import { ModPackage } from "@bubble-ai/core";

let dir: string;
let built: Awaited<ReturnType<typeof buildHub>>;
let token: string;
let agent: { id: string; token: string };
let workspaceId: string;
const pkg = ModPackage.parse({ format: "bubble-mod", apiVersion: 1, id: "qa.counter", name: "Counter", publisher: "QA", version: "1.0.0", description: "Synthetic sandbox", capabilities: [], code: 'i => ({text:String((i.state||0)+1),state:(i.state||0)+1})' });
const call = async (method: string, url: string, body?: unknown, auth = token) => {
  const r = await built.app.inject({ method: method as never, url, headers: { authorization: `Bearer ${auth}` }, ...(body !== undefined ? { payload: body as never } : {}) });
  return { status: r.statusCode, data: r.json() };
};
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-mods-"));
  built = await buildHub({ dataDir: dir, setupCode: false });
  token = (await call("POST", "/api/setup", { email: "mods@example.test", name: "Mod QA", password: "Synthetic-1234!" }, "")).data.token;
  const a = (await call("POST", "/api/agents", { name: "Mod helper", handle: "mod-helper", harness: "codex", greet: "later" })).data;
  workspaceId = a.workspaceId;
  agent = { id: a.id, token: (await call("POST", `/api/agents/${a.id}/token`)).data.token };
});
afterAll(async () => { await built.app.close(); await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

describe("community sandbox", () => {
  it("has no host process, filesystem, network, browser or module globals", async () => {
    const result = await evaluateMod('() => ({text:[typeof process,typeof require,typeof fetch,typeof window,typeof document].join(",")})', {});
    expect(result.text).toBe("undefined,undefined,undefined,undefined,undefined");
    await expect(evaluateMod('() => { while(true) {} }', {})).rejects.toThrow(/limits/);
    await expect(evaluateMod('() => ({text:"x".repeat(100000)})', {})).rejects.toThrow(/large/);
    await expect(evaluateMod('() => ({text:"x", html:"<script>"})', {})).rejects.toThrow();
    await expect(evaluateMod('() => { const a=[]; while(true) a.push("x".repeat(10000)); }', {})).rejects.toThrow();
    expect((await evaluateMod('() => ({text:typeof polluted})', {})).text).toBe("undefined");
  });
  it("installs, executes, exports source-only, updates and preserves state through uninstall", async () => {
    expect((await call("POST", "/api/mods", { package: pkg, grants: [], agentIds: [] })).status).toBe(200);
    expect((await call("POST", "/api/mods/qa.counter/run", {})).data.text).toBe("1");
    expect((await call("POST", "/api/mods/qa.counter/run", {})).data.text).toBe("2");
    expect((await call("POST", "/api/mods/qa.counter/run", {}, agent.token)).status).toBe(404);
    await call("POST", "/api/mods/qa.counter/publish", {});
    const registry = (await call("GET", "/api/mods/registry")).data;
    expect(registry[0].package).toEqual(pkg);
    expect(registry[0]).not.toHaveProperty("state");
    await call("DELETE", "/api/mods/qa.counter");
    expect((await call("POST", "/api/mods/qa.counter/run", {})).status).toBe(404);
    await call("POST", "/api/mods", { package: pkg, grants: [], agentIds: [agent.id] });
    expect((await call("POST", "/api/mods/qa.counter/run", {})).data.text).toBe("3");
    expect((await call("POST", "/api/mods/qa.counter/run", {}, agent.token)).data.text).toBe("1");
    expect((await call("POST", "/api/mods", { package: { ...pkg, code: '() => ({text:"changed"})' }, grants: [], agentIds: [] })).status).toBe(400);
    expect((await call("POST", "/api/mods", { package: { ...pkg, version: "1.1.0", code: 'i => ({text:String(i.state)})' }, grants: [], agentIds: [] })).status).toBe(200);
    expect((await call("POST", "/api/mods/qa.counter/run", {})).data.text).toBe("3");
  });
  it("stays published when only its agents or permissions change, not when its code does", async () => {
    const shared = { ...pkg, id: "qa.shared" };
    const published = async () => (await call("GET", "/api/mods")).data.find((m: { package: { id: string } }) => m.package.id === "qa.shared").published;
    await call("POST", "/api/mods", { package: shared, grants: [], agentIds: [] });
    await call("POST", "/api/mods/qa.shared/publish", {});
    await call("POST", "/api/mods", { package: shared, grants: [], agentIds: [agent.id] });
    expect(await published()).toBe(true);
    await call("POST", "/api/mods", { package: { ...shared, version: "1.1.0", code: '() => ({text:"new"})' }, grants: [], agentIds: [agent.id] });
    expect(await published()).toBe(false);
    await call("DELETE", "/api/mods/qa.shared");
  });
  it("enforces capability grants, agent assignments and normal memory ACLs", async () => {
    await call("PUT", "/api/vault/note", { path: "shared/mod-fact.md", content: "# Mod fact\n\nCerulean paper boats" });
    const read = { ...pkg, id: "qa.reader", capabilities: ["memory.read"], code: 'i => i.results.length ? ({text:JSON.stringify(i.results)}) : ({requests:[{id:"note",method:"memory.read",path:"shared/mod-fact.md"}]})' };
    await call("POST", "/api/mods", { package: read, grants: [], agentIds: [agent.id] });
    expect((await call("POST", "/api/mods/qa.reader/run", {}, agent.token)).data.error).toContain("Permission required");
    await call("POST", "/api/mods", { package: read, grants: ["memory.read"], agentIds: [agent.id] });
    expect((await call("POST", "/api/mods/qa.reader/run", {}, agent.token)).data.text).toContain("Cerulean paper boats");
    built.hub.store.setAccessRule(workspaceId, { path: "shared/mod-fact.md", subject: { kind: "agent", id: agent.id }, level: "none", createdBy: { kind: "user", id: built.hub.store.members(workspaceId)[0].id } });
    expect((await call("POST", "/api/mods/qa.reader/run", {}, agent.token)).data.error).toContain("refused (403)");
    expect((await call("POST", "/api/mods", { package: pkg, grants: [], agentIds: [] }, agent.token)).status).toBe(403);
    await call("POST", "/api/mods", { package: read, grants: [], agentIds: [agent.id] });
    expect((await call("POST", "/api/mods/qa.reader/run", {}, agent.token)).data.error).toContain("Permission required");
    const storage = new Mods(built.hub.store.db);
    expect(storage.state(workspaceId, "qa.counter", `agent:${agent.id}`)).toBe(1);
  });
});


it("retains packages and per-caller state across a real hub restart", async () => {
  await built.app.close();
  built = await buildHub({ dataDir: dir, setupCode: false });
  expect((await call("POST", "/api/mods/qa.counter/run", {})).data.text).toBe("3");
  expect((await call("GET", "/api/mods/registry")).data).toEqual([]);
  expect((await call("POST", "/api/mods/qa.counter/run", {}, agent.token)).status).toBe(404);
});
