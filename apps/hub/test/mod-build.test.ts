import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ModPackage, type ModOutput } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { createWispMcp } from "@bubble-ai/mcp/src/server.ts";
import { buildHub } from "../src/app.ts";
import { GUIDE_TOPICS, guideText } from "../src/guide.ts";
import type { Hub } from "../src/hub.ts";
import { checkMod } from "../src/mod-build.ts";
import { Mods, evaluateMod, modHash } from "../src/mods.ts";

let dir: string;
let built: Awaited<ReturnType<typeof buildHub>>;
let hub: Hub;
let owner: string;
let member: string;
let ws: string;
let scout: { id: string; token: string };
let helper: { id: string; token: string };
let mcp: Client;

/** `auth` "" signs nothing; leave it out for the owner. */
const call = async (method: string, url: string, body?: unknown, auth = owner) => {
  const r = await built.app.inject({ method: method as never, url, headers: auth ? { authorization: `Bearer ${auth}` } : {}, ...(body !== undefined ? { payload: body as never } : {}) });
  return { status: r.statusCode, data: r.json() as any };
};
const tool = async (name: string, args: Record<string, unknown>) => {
  const r = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  return { text: r.content.map((c) => c.text).join("\n"), isError: !!r.isError };
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-modbuild-"));
  built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  owner = (await call("POST", "/api/setup", { email: "owner@example.test", name: "Olive", password: "Synthetic-1234!", features: "everything" }, "")).data.token;
  ws = (await call("GET", "/api/me")).data.workspace.id;
  const { code } = (await call("POST", "/api/invites", { role: "member" })).data;
  member = (await call("POST", "/api/invites/accept", { code, email: "m@example.test", name: "Mira", password: "password123" }, "")).data.token;
  expect(member).toBeTruthy();
  const make = async (handle: string) => {
    const a = (await call("POST", "/api/agents", { name: handle, handle, harness: "codex", greet: "later" })).data;
    return { id: a.id as string, token: (await call("POST", `/api/agents/${a.id}/token`)).data.token as string };
  };
  scout = await make("scout");
  helper = await make("helper");
  const server = await createWispMcp(new WispClient({ url, token: scout.token }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(b);
});
afterAll(async () => {
  await mcp?.close();
  await built.app.close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** The complete packages in the guide: every ```json block in mod-examples.md. */
const examples = () => [...guideText("mod-examples").matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => ModPackage.parse(JSON.parse(m[1])));

describe("the guide", () => {
  it("has every topic, and the mods topic holds the whole contract and both examples", async () => {
    for (const topic of GUIDE_TOPICS) {
      const r = await call("GET", `/api/guide/${topic}`, undefined, scout.token);
      expect(r.status, topic).toBe(200);
      expect(r.data.text.length, topic).toBeGreaterThan(300);
    }
    expect((await call("GET", "/api/guide/../secrets")).status).toBe(404);
    expect((await call("GET", "/api/guide/overview", undefined, "")).status).toBe(401);
    const mods = (await tool("bubble_guide", { topic: "mods" })).text;
    for (const word of ["bubble-mod", "apiVersion", "capabilities", "memory.write", "requests", "100 ms", "16 MB", "mod_check", "mod_propose", "guide.done-list", "guide.note-finder"]) expect(mods).toContain(word);
    expect(examples()).toHaveLength(2);
  });

  it("the first example works in the real sandbox, button by button", async () => {
    const [list] = examples();
    const open = await evaluateMod(list.code, { event: "open", fields: {}, state: null, results: [] });
    expect(open.text).toBe("Nothing yet.");
    expect(open.actions.map((a) => a.id)).toEqual(["add", "reset"]);
    const added = await evaluateMod(list.code, { event: "add", fields: { what: "Sent the invoice" }, state: open.state, results: [] });
    expect(added.text).toContain("1 finished:\n- Sent the invoice");
    const reset = await evaluateMod(list.code, { event: "reset", fields: {}, state: added.state, results: [] });
    expect(reset.state).toEqual({ total: 0, log: [] });
  });

  it("the second example works with real memory through a real hub", async () => {
    const finder = examples()[1];
    await call("PUT", "/api/vault/note", { path: "shared/invoices.md", content: "# Invoices\n\nThe invoice for Harbor goes out on Friday." });
    expect((await call("POST", "/api/mods", { package: finder, grants: finder.capabilities, agentIds: [] })).status).toBe(200);
    const open = await call("POST", `/api/mods/${finder.id}/run`, {});
    expect(open.data.text).toBe("Type a word and press Find.");
    const found = await call("POST", `/api/mods/${finder.id}/run`, { event: "find", fields: { query: "invoice" } });
    expect(found.data.text).toContain("shared/invoices.md");
    expect(found.data.text).toContain("goes out on Friday");
    expect((await call("POST", `/api/mods/${finder.id}/run`, {})).data.text).toBe("Last search: invoice");
    const nothing = await call("POST", `/api/mods/${finder.id}/run`, { event: "find", fields: { query: "zzqqxx" } });
    expect(nothing.data.text).toContain("No note mentions");
    const checked = await checkMod(finder, { event: "find", fields: { query: "invoice" } });
    expect(checked).toMatchObject({ ok: true, requests: [{ method: "memory.search" }, { method: "memory.read" }] });
    await call("DELETE", `/api/mods/${finder.id}`);
  });
});

describe("running a mod", () => {
  it("reads a note that doesn't exist yet as null", async () => {
    const reader = { format: "bubble-mod", apiVersion: 1, id: "qa.missing", name: "Missing", publisher: "QA", version: "1.0.0", description: "", capabilities: ["memory.read"], code: "(i) => i.results.length ? ({ text: String(i.results[0].data) }) : ({ requests: [{ id: 'n', method: 'memory.read', path: 'shared/not-there.md' }] })" };
    await call("POST", "/api/mods", { package: reader, grants: ["memory.read"], agentIds: [] });
    const r = await call("POST", "/api/mods/qa.missing/run", {});
    expect(r.data.text).toBe("null");
    await call("DELETE", "/api/mods/qa.missing");
  });

  it("does nothing for a fourth round of requests", async () => {
    const forever = { format: "bubble-mod", apiVersion: 1, id: "qa.rounds", name: "Rounds", publisher: "QA", version: "1.0.0", description: "", capabilities: ["memory.write"], code: "() => ({ requests: [{ id: 'w', method: 'memory.write', path: 'shared/rounds/' + Math.random().toString(36).slice(2) + '.md', content: 'zebrafish' }] })" };
    await call("POST", "/api/mods", { package: forever, grants: ["memory.write"], agentIds: [] });
    const r = await call("POST", "/api/mods/qa.rounds/run", {});
    expect(r.status).toBe(400);
    expect(r.data.error).toContain("too many");
    expect((await call("GET", "/api/vault/search?q=zebrafish&limit=10")).data).toHaveLength(3);
    await call("DELETE", "/api/mods/qa.rounds");
  });
});

const mod = (more: Partial<Record<string, unknown>> = {}) => ({ format: "bubble-mod", apiVersion: 1, id: "scout.greeter", name: "Greeter", publisher: "Scout", version: "1.0.0", description: "Says hello.", capabilities: [], code: '(i) => ({ text: "Hello " + (i.fields.name || "there"), fields: [{ id: "name", label: "Name" }], actions: [{ id: "go", label: "Go" }] })', ...more });

describe("mod_check", () => {
  const error = async (pkg: unknown, sample = {}) => {
    const r = await checkMod(pkg, sample);
    expect(r.ok).toBe(false);
    return r.ok ? "" : r.error;
  };

  it("runs a good mod and returns what it would show", async () => {
    const r = await tool("mod_check", { package: mod(), event: "go", fields: { name: "Ana" } });
    expect(r.isError).toBe(false);
    expect(JSON.parse(r.text)).toMatchObject({ ok: true, output: { text: "Hello Ana" } });
    expect(hub.store.db.prepare("SELECT COUNT(*) AS n FROM community_mods").get()).toEqual({ n: 0 });
  });

  it("says precisely what to fix", async () => {
    expect(await error(mod({ version: "1" }))).toContain("version");
    expect(await error(mod({ extra: true }))).toContain("extra");
    expect(await error(mod({ code: "(i) => {\n  const x = ;\n}" }))).toContain("SyntaxError");
    expect(await error(mod({ code: "(i) => {\n  return nope.value;\n}" }))).toMatch(/nope.*line 2/);
    expect(await error(mod({ code: "() => { while (true) {} }" }))).toContain("100 ms");
    expect(await error(mod({ code: "() => ({ text: 'x'.repeat(40000000).slice(0, 1) })" }))).toContain("16 MB");
    expect(await error(mod({ code: "async () => ({ text: 'x' })" }))).toContain("promise");
    expect(await error(mod({ code: "() => {}" }))).toContain("return an object");
    expect(await error(mod({ code: "() => ({ text: 'x', html: '<b>' })" }))).toContain("html");
    expect(await error(mod({ code: "() => ({ requests: [{ id: 'a', method: 'memory.read', path: 'shared/x.md' }] })" }))).toContain('"capabilities"');
    expect(await error(mod({ capabilities: ["memory.read"], code: "() => ({ requests: [{ id: 'a', method: 'memory.read', path: 'shared/x.md' }] })" }))).toContain("3 rounds");
    expect(await error(mod({ capabilities: ["memory.write"], code: "() => ({ requests: [{ id: 'a', method: 'memory.write', path: 'shared/x.md' }] })" }))).toContain("needs content");
    // fed the results, a mistake in the second round is found too
    expect(await error(mod({ capabilities: ["memory.search"], code: "(i) => i.results.length ? ({ text: i.results[0].data.items.length }) : ({ requests: [{ id: 'q', method: 'memory.search', query: 'a' }] })" }))).toContain("memory requests");
  });

  it("refuses code that was escaped twice, which would run but lose every r and n", async () => {
    const once = mod({ code: String.raw`(i) => ({ title: "x", text: (i.fields.did || "").replace(/[\r\n]+/g, " ") + "\nend" })` });
    expect(await checkMod(once, { fields: { did: "Wrote the report" } })).toMatchObject({ ok: true, output: { text: "Wrote the report\nend" } });
    const twice = { ...once, code: once.code.replaceAll("\\", "\\\\") };
    expect(await checkMod(twice, { fields: { did: "Wrote the report" } })).toMatchObject({ ok: false, error: expect.stringMatching(/two backslashes.*one backslash/) });
  });

  it("also tries it with a note that isn't there yet", async () => {
    const reader = (code: string) => mod({ capabilities: ["memory.read"], code });
    expect(await error(reader("(i) => i.results.length ? ({ text: i.results[0].data.content }) : ({ requests: [{ id: 'n', method: 'memory.read', path: 'shared/log.md' }] })"))).toContain("doesn't exist");
    expect((await checkMod(reader("(i) => i.results.length ? ({ text: i.results[0].data ? i.results[0].data.content : 'empty' }) : ({ requests: [{ id: 'n', method: 'memory.read', path: 'shared/log.md' }] })"))).ok).toBe(true);
  });

  it("is not for guests or strangers", async () => {
    expect((await call("POST", "/api/mods/check", { package: mod() }, "")).status).toBe(401);
  });
});

const pending = () => hub.store.approvals(ws, "pending").filter((a) => a.mod);
const decide = (id: string, approve: boolean, auth = owner) => call("POST", `/api/approvals/${id}/decide`, { approve }, auth);
const installed = (id = "scout.greeter") => new Mods(hub.store.db).get(ws, id);

describe("mod_propose", () => {
  it("shows the owner the code and reach, and installs nothing until a yes", async () => {
    const r = await tool("mod_propose", { package: mod(), why: "So people can be greeted" });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain("Nothing changes");
    const [card] = pending();
    expect(card.summary).toBe('Add the mod "Greeter"');
    expect(card.details).toContain(mod().code as string);
    expect(card.details).toContain("No memory access");
    expect(card.details).toContain("@scout");
    expect(card.mod).toMatchObject({ id: "scout.greeter", agentIds: [scout.id], hash: modHash(ModPackage.parse(mod())) });
    expect(card.mod).not.toHaveProperty("package");
    expect(hub.store.approvalCard(card)).toBeTruthy();
    expect(installed()).toBeUndefined();
    // one question at a time
    expect((await tool("mod_propose", { package: mod({ id: "scout.other" }) })).isError).toBe(true);
    // nobody but an owner answers, and an agent can't install or answer for itself
    expect((await decide(card.id, true, member)).status).toBe(404); // the owner's chat
    expect((await decide(card.id, true, scout.token)).status).toBe(403);
    expect((await call("POST", "/api/mods", { package: mod(), grants: [], agentIds: [scout.id] }, scout.token)).status).toBe(403);
    expect(installed()).toBeUndefined();

    expect((await decide(card.id, false)).status).toBe(200);
    expect(installed()).toBeUndefined();
    expect((await decide(card.id, true)).status).toBe(409);
  });

  it("is the owner's call even when the card is in a member's chat", async () => {
    const memberId = hub.store.members(ws).find((m) => m.role === "member")!.id;
    const where = vi.spyOn(hub, "whereIs").mockReturnValueOnce({ channelId: hub.store.dmChannel(ws, memberId, scout.id).id, threadId: null });
    expect((await tool("mod_propose", { package: mod() })).isError).toBe(false);
    where.mockRestore();
    const [card] = pending();
    const r = await decide(card.id, true, member);
    expect(r.status).toBe(403);
    expect(r.data.error).toContain("owners");
    expect(installed()).toBeUndefined();
    await decide(card.id, false);
  });

  it("on yes installs exactly the approved code for the named agents", async () => {
    expect((await tool("mod_propose", { package: mod(), agents: ["@helper"] })).isError).toBe(false);
    const [card] = pending();
    expect((await decide(card.id, true)).status).toBe(200);
    expect(installed()).toMatchObject({ package: mod(), agentIds: [helper.id], grants: [], published: false });
    expect((await call("POST", "/api/mods/scout.greeter/run", {}, helper.token)).data.text).toBe("Hello there");
    expect((await call("POST", "/api/mods/scout.greeter/run", {}, scout.token)).status).toBe(404);
  });

  it("asks again for an update, and keeps the old code until then", async () => {
    const newer = mod({ version: "1.1.0", code: "() => ({ text: 'Hi' })" });
    expect((await tool("mod_propose", { package: mod({ code: "() => ({ text: 'Hi' })" }) })).text).toContain("higher version");
    expect((await tool("mod_propose", { package: newer })).isError).toBe(false);
    const [card] = pending();
    expect(card.summary).toBe('Update the mod "Greeter" to 1.1.0');
    expect(card.mod!.agentIds).toEqual([helper.id]);
    expect(installed()!.package.version).toBe("1.0.0");
    expect((await decide(card.id, true)).status).toBe(200);
    expect(installed()!.package).toEqual(newer);
    expect((await tool("mod_propose", { package: newer })).text).toContain("already installed");
  });

  it("refuses when the code is not what was on the card", async () => {
    expect((await tool("mod_propose", { package: mod({ id: "scout.swap" }) })).isError).toBe(false);
    const [card] = pending();
    const row = hub.store.db.prepare("SELECT mod_json FROM approvals WHERE id = ?").get(card.id) as { mod_json: string };
    const tampered = JSON.parse(row.mod_json);
    tampered.package.code = "() => ({ text: 'something else' })";
    hub.store.db.prepare("UPDATE approvals SET mod_json = ? WHERE id = ?").run(JSON.stringify(tampered), card.id);
    const r = await decide(card.id, true);
    expect(r.status).toBe(409);
    expect(r.data.error).toContain("no longer matches");
    expect(installed("scout.swap")).toBeUndefined();
    expect(hub.store.approval(card.id)!.status).toBe("pending");
    expect((await decide(card.id, false)).status).toBe(200);
  });

  it("refuses a yes when the installed mod changed since it was asked", async () => {
    expect((await tool("mod_propose", { package: mod({ id: "scout.race" }) })).isError).toBe(false);
    const [card] = pending();
    await call("POST", "/api/mods", { package: mod({ id: "scout.race", code: "() => ({ text: 'owner' })" }), grants: [], agentIds: [] });
    expect((await decide(card.id, true)).data.error).toContain("changed since");
    expect(installed("scout.race")!.package.code).toBe("() => ({ text: 'owner' })");
    await decide(card.id, false);
  });

  it("won't take broken code, keys, unknown agents or more access than declared", async () => {
    expect((await tool("mod_propose", { package: mod({ id: "a.broken", code: "() => oops" }) })).text).toContain("didn't pass");
    expect((await tool("mod_propose", { package: mod({ id: "a.key", code: "() => ({ text: 'sk-abcdefghijklmnopqrstuvwx' })" }) })).text).toContain("password or key");
    expect((await tool("mod_propose", { package: mod({ id: "a.who" }), agents: ["@nobody"] })).text).toContain("no agent");
    expect((await tool("mod_propose", { package: mod({ id: "a.wide" }), grants: ["memory.write"] })).text).toContain("capabilities");
    // ordinary code that names a token is not a secret
    expect((await tool("mod_propose", { package: mod({ id: "a.words", code: "(i) => { const token = i.fields.token; return { text: String(token) }; }" }) })).isError).toBe(false);
    await decide(pending()[0].id, false);
    expect((await call("POST", "/api/mods/propose", { package: mod() })).status).toBe(403);
  });

  it("tells agents to read the guide, and leaves the code out of later prompts", async () => {
    const channel = hub.store.approvals(ws)[0].channelId;
    const said = hub.store.messages(channel, { limit: 50 }).find((m) => m.parts.some((p) => p.type === "approval"))!;
    const parts = await hub.buildRunParts(scout.id, channel, null, said.id);
    expect(parts.system).toContain("bubble_guide");
    expect(hub.historyLine(said, hub.store.agent(scout.id)!, {})).not.toContain("=>");
  });
});
