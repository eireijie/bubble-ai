import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AGENT_PACKAGE_MAX_BYTES, AGENT_SHARE_ALWAYS_LEFT_OUT, defaultAppearance, soulPath, type AgentPackage } from "@bubble-ai/core";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";
import { makeRoom } from "./room.ts";

let dir: string;
let built: Awaited<ReturnType<typeof buildHub>>;
let hub: Hub;
let owner: string;
let member: string;
let guest: string;
let ws: string;
let ownerId: string;
/** the second workspace, on the same server */
let other: { token: string; id: string };
let agent: { id: string; handle: string; token: string };
let nodeId: string;

const call = async (method: string, url: string, body?: unknown, auth = owner) => {
  const r = await built.app.inject({ method: method as never, url, headers: auth ? { authorization: `Bearer ${auth}` } : {}, ...(body !== undefined ? { payload: body as never } : {}) });
  return { status: r.statusCode, data: r.json() as any };
};
const must = async (method: string, url: string, body?: unknown, auth = owner) => {
  const r = await call(method, url, body, auth);
  if (r.status >= 300) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
};

/** Everything that must never leave in a shared agent. */
const PRIVATE = {
  memoryFact: "Zanzibar-anniversary-surprise",
  apiKey: "sk-proj-9fQ2mVxT7bLrK3dPzW8aYc1N",
  connectorKey: "lab_connector_77QmZp41vXa",
  modelKey: "modelkey-AbC123dEf456GhI789",
  email: "priya.raman@acme-private.test",
  path: "/Users/priya/Documents/Taxes/2025.pdf",
  winPath: "C:\\Users\\priya\\secrets.txt",
  person: "Priya Raman",
  device: "Priyas MacBook Pro",
  host: "nas.tail1234.ts.net",
  phone: "+1 415 555 0134",
  password: "hunter2-Sup3r",
};
const COUNTER = { format: "bubble-mod", apiVersion: 1, id: "qa.tally", name: "Tally", publisher: "QA", version: "1.0.0", description: "Counts.", capabilities: ["memory.read"], code: "(i) => ({ text: String((i.state || 0) + 1), state: (i.state || 0) + 1 })" };

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-share-"));
  built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  owner = (await must("POST", "/api/setup", { email: PRIVATE.email, name: PRIVATE.person, password: "Synthetic-1234!", features: "everything" }, "")).token;
  const me = await must("GET", "/api/me");
  ownerId = me.user.id;
  ws = me.workspace.id;
  const invite = async (role: "member" | "guest") => {
    const { code } = await must("POST", "/api/invites", { role });
    return (await must("POST", "/api/invites/accept", { code, email: `${role}@example.test`, name: role === "member" ? "Jonas Member" : "Gwen Visitor", password: "password123" }, "")).token as string;
  };
  member = await invite("member");
  guest = await invite("guest");

  const node = hub.store.createNode(ws, PRIVATE.device, ownerId);
  nodeId = node.id;
  hub.store.db.prepare("UPDATE nodes SET catalog_json = ?, shared = 1 WHERE id = ?").run(JSON.stringify([{ harness: "codex", models: [] }]), node.id);

  const instructions = [
    "Help the team with invoices.",
    `Send summaries to ${PRIVATE.email} and ${PRIVATE.person} (or just Priya).`,
    `Records live in ${PRIVATE.path} and ${PRIVATE.winPath} on ${PRIVATE.device}, backed up to ${PRIVATE.host}.`,
    `Call ${PRIVATE.phone} if stuck.`,
    `The API key is ${PRIVATE.apiKey}. password: ${PRIVATE.password}`,
    `Use ${PRIVATE.connectorKey} and ${PRIVATE.modelKey}.`,
    "Read https://docs.example.com/home/guide for the format.",
  ].join("\n");
  const made = await must("POST", "/api/agents", { name: "Ledger", handle: "ledger", harness: "codex", model: "gpt-6-luna", nodeId, instructions, greet: "later", settings: { role: "Bookkeeper", access: "full", appearance: { ...defaultAppearance("x"), photo: undefined } } });
  agent = { id: made.id, handle: made.handle, token: (await must("POST", `/api/agents/${made.id}/token`)).token };
  await hub.vault(ws).write(soulPath(agent.id), `# Ledger\n\nCareful with money. Reports to ${PRIVATE.person} at ${PRIVATE.email}.`, { name: "t", email: "t@t" }, "soul");
  await must("PUT", "/api/vault/note", { path: `agents/${agent.id}/notes.md`, content: `# Notes\n\n${PRIVATE.memoryFact} for the spouse.` });
  await must("PUT", "/api/vault/note", { path: "shared/family.md", content: `# Family\n\n${PRIVATE.memoryFact}` });
  await must("POST", "/api/connectors", { kind: "secret", name: "Ledger API", env: { LEDGER_KEY: PRIVATE.connectorKey }, agentIds: [agent.id] });
  hub.models.create({ workspaceId: ws, userId: ownerId, provider: "openai", kind: "key", label: "Mine", secret: { key: PRIVATE.modelKey } });
  await must("POST", "/api/skills", { name: "File an invoice", description: `For ${PRIVATE.person}`, content: `1. Open ${PRIVATE.path}\n2. Email it to ${PRIVATE.email}\n3. Use token: ${PRIVATE.apiKey}`, agentIds: [agent.id] });
  await must("POST", "/api/routines", { agentId: agent.id, name: "Monday totals", steps: `1. Add up the week.\n2. Send to ${PRIVATE.email} from ${PRIVATE.device}.`, schedule: "0 9 * * 1", timezone: "Asia/Kolkata" });
  await must("POST", "/api/mods", { package: COUNTER, grants: ["memory.read"], agentIds: [agent.id] });
  await must("POST", "/api/mods", { package: { ...COUNTER, id: "qa.leaky", name: "Leaky", code: `() => ({ text: "${PRIVATE.email}" })` }, grants: [], agentIds: [agent.id] });

  // a second workspace on the same server: making one moves that sign-in there
  const signIn = async () => (await must("POST", "/api/auth/login", { email: PRIVATE.email, password: "Synthetic-1234!" }, "")).token as string;
  const org = await must("POST", "/api/orgs", { name: "Second shop", features: "everything" });
  other = { token: org.token, id: org.org.id };
  owner = (await must("POST", `/api/orgs/${ws}/switch`, {}, await signIn())).token;
});
afterAll(async () => {
  await built.app.close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const share = async (query = "", auth = owner) => must("GET", `/api/agents/${agent.id}/share${query}`, undefined, auth) as Promise<{ package: AgentPackage; report: any; filename: string }>;

describe("sharing an agent: nothing private leaves", () => {
  it("packages who it is and what it knows how to do, with everything private taken out", async () => {
    const { package: pkg, report, filename } = await share();
    expect(filename).toBe("ledger.bubbleagent");
    expect(pkg.format).toBe("bubble-agent/1");
    expect(pkg).toMatchObject({ name: "Ledger", role: "Bookkeeper", app: { harness: "codex", model: "gpt-6-luna" }, apps: ["Ledger API"] });
    expect(pkg.skills.map((s) => s.name)).toEqual(["File an invoice"]);
    expect(pkg.routines).toMatchObject([{ name: "Monday totals", schedule: "0 9 * * 1" }]);
    expect(pkg.mods.map((m) => m.id)).toEqual(["qa.tally"]);
    expect(pkg.soul).toContain("Careful with money");
    expect(pkg.instructions).toContain("https://docs.example.com/home/guide");

    const all = JSON.stringify(pkg).toLowerCase();
    for (const [what, value] of Object.entries(PRIVATE)) expect(all, what).not.toContain(value.toLowerCase());
    for (const value of ["priya", "raman", "acme-private", "asia/kolkata", ownerId, agent.id, ws, nodeId, "wr_", '"access"']) expect(all, value).not.toContain(value.toLowerCase());

    expect(report.leftOut.join("\n")).toContain("memory");
    expect(report.leftOut.slice(0, AGENT_SHARE_ALWAYS_LEFT_OUT.length)).toEqual(AGENT_SHARE_ALWAYS_LEFT_OUT);
    expect(report.leftOut.join("\n")).toContain('The mod "Leaky"');
    expect(report.hidden.map((h: any) => h.what)).toEqual(expect.arrayContaining(["an email address", "a file path", "a person's name", "a device's name", "a phone number"]));
    expect(report.warnings.some((w: any) => w.where === "its soul")).toBe(true);
    // the report itself names no secret either
    for (const value of [PRIVATE.apiKey, PRIVATE.password, PRIVATE.connectorKey, PRIVATE.memoryFact]) expect(JSON.stringify(report)).not.toContain(value);
  });

  it("takes out all of a path with spaces, and a home folder's name from every part", async () => {
    const made = await must("POST", "/api/agents", { name: "Packer", handle: "packer", harness: "codex", nodeId, greet: "later", instructions: "Sign in to the shop as otremblay. Save drafts in out/plan.md. Boxes: /home/pverlaine/Box list.csv" });
    const skill = await must("POST", "/api/skills", { name: "Pack a box", description: "How to pack", content: String.raw`1. Read /Users/otremblay/My Clients/Smith v Jones/notes.md and C:\Users\Olive T\Bank statements 2026.xlsx, then ask pverlaine.`, agentIds: [made.id] });
    const { package: pkg, report } = (await must("GET", `/api/agents/${made.id}/share`)) as { package: AgentPackage; report: any };
    expect(pkg.instructions).toBe("Sign in to the shop as [name]. Save drafts in out/plan.md. Boxes: [file path]");
    expect(pkg.skills[0].content).toBe("1. Read [file path] and [file path], then ask [name].");
    expect(report.warnings).toContainEqual({ where: "its instructions", why: "has what looks like the name of a file or folder" });
    await must("DELETE", `/api/skills/${skill.id}`);
    await must("DELETE", `/api/agents/${made.id}`);
  });

  it("leaves out routines the person can't see, and doesn't say they're there", async () => {
    const board = makeRoom(hub, { workspaceId: ws, userId: ownerId }, { name: "board", private: true, members: [{ kind: "agent", id: agent.id }] }).data.id;
    const make = (name: string, channelId: string | null, auth: string) => must("POST", "/api/routines", { agentId: agent.id, name, steps: `1. Do the ${name.toLowerCase()}.`, channelId }, auth);
    const made = [await make("Merger numbers", board, owner), await make("Stock count", null, member)];
    const names = (s: { package: AgentPackage }) => s.package.routines.map((r) => r.name);
    // one runs in a team they aren't in, "Monday totals" in the owner's own chat with the agent
    const asMember = await share("", member);
    expect(names(asMember)).toEqual(["Stock count"]);
    expect(JSON.stringify(asMember)).not.toMatch(/merger numbers|monday totals/i);
    const code = await must("POST", `/api/agents/${agent.id}/share/code`, { acceptWarnings: true }, member);
    const { package_json } = hub.store.db.prepare("SELECT package_json FROM agent_share_codes WHERE id = ?").get(code.id) as { package_json: string };
    expect(package_json).toContain("Stock count");
    expect(package_json + JSON.stringify(code.report)).not.toMatch(/merger numbers|monday totals/i);
    // the owner has them all, and so does whoever is let into the team
    expect(names(await share())).toEqual(["Merger numbers", "Monday totals", "Stock count"]);
    hub.store.addChannelMember(board, { kind: "user", id: made[1].createdBy.id });
    expect(names(await share("", member))).toEqual(["Merger numbers", "Stock count"]);
    await must("DELETE", `/api/agents/${agent.id}/share/codes/${code.id}`);
    for (const r of made) await must("DELETE", `/api/routines/${r.id}`);
  });

  it("leaves out what the person unticks, and notes they can't read", async () => {
    const trimmed = await share("?without=soul&without=instructions&without=skill:File%20an%20invoice&without=mod:qa.tally&without=routine:Monday%20totals");
    expect(trimmed.package).toMatchObject({ soul: "", instructions: "", skills: [], routines: [], mods: [] });
    hub.store.setAccessRule(ws, { path: `agents/${agent.id}`, subject: { kind: "members" }, level: "none", createdBy: { kind: "user", id: ownerId } });
    const asMember = await share("", member);
    expect(asMember.package.soul).toBe("");
    expect(asMember.package.skills).toEqual([]);
    expect(asMember.package.routines).toEqual([]);
    expect(JSON.stringify(asMember.package)).not.toContain("Careful with money");
  });

  it("leaves out a note that's closed to them by the time it's read", async () => {
    const rule = (level: "read" | "none") => hub.store.setAccessRule(ws, { path: `agents/${agent.id}`, subject: { kind: "members" }, level, createdBy: { kind: "user", id: ownerId } });
    rule("read");
    expect((await share("", member)).package.soul).toContain("Careful with money");
    const vault = hub.vault(ws);
    const read = vault.read.bind(vault);
    const spy = vi.spyOn(vault, "read").mockImplementation(async (at) => {
      const note = await read(at);
      if (at === soulPath(agent.id)) rule("none");
      return note;
    });
    const out = await share("", member);
    spy.mockRestore();
    expect(out.package).toMatchObject({ soul: "", skills: [], routines: [] });
  });

  it("is only for people who can edit the agent", async () => {
    for (const auth of [guest, agent.token]) {
      expect((await call("GET", `/api/agents/${agent.id}/share`, undefined, auth)).status).toBe(403);
      expect((await call("POST", `/api/agents/${agent.id}/share/code`, {}, auth)).status).toBe(403);
      expect((await call("GET", `/api/agents/${agent.id}/share/codes`, undefined, auth)).status).toBe(403);
    }
    expect((await call("GET", `/api/agents/${agent.id}/share`, undefined, "")).status).toBe(401);
    expect((await call("GET", `/api/agents/${agent.id}/share`, undefined, other.token)).status).toBe(404);
    // on the owner's own device, only the owner
    hub.store.db.prepare("UPDATE nodes SET shared = 0 WHERE id = ?").run(nodeId);
    const refused = await call("GET", `/api/agents/${agent.id}/share`, undefined, member);
    expect(refused.status).toBe(403);
    hub.store.db.prepare("UPDATE nodes SET shared = 1 WHERE id = ?").run(nodeId);
  });
});

describe("importing: untrusted", () => {
  const inspect = (body: unknown, auth = other.token) => call("POST", "/api/agents/share/inspect", body, auth);
  const importIt = (body: unknown, auth = other.token) => call("POST", "/api/agents/share/import", body, auth);
  const minimal = (more: Record<string, unknown> = {}) => ({ format: "bubble-agent/1", name: "Guest Bot", app: { harness: "codex" }, ...more });

  it("refuses what isn't a package, or is too big, or asks for more than a package can", async () => {
    for (const bad of [
      null,
      { format: "bubble-agent/2", name: "x", app: { harness: "codex" } },
      minimal({ access: "full" }),
      minimal({ settings: { access: "full" } }),
      minimal({ app: { harness: "codex", model: "--dangerously-bypass" } }),
      minimal({ name: "Two\nlines" }),
      minimal({ look: { ...{ shape: "round", color: "#ffffff", eyes: "dots", cheeks: false, motion: "float" }, photo: "/api/files/abc" } }),
      minimal({ skills: Array.from({ length: 31 }, (_, i) => ({ name: `s${i}`, content: "x" })) }),
      minimal({ skills: [{ name: "a", content: "1" }, { name: "a", content: "2" }] }),
      minimal({ mods: Array.from({ length: 6 }, (_, i) => ({ ...COUNTER, id: `qa.m${i}` })) }),
    ]) {
      const r = await inspect({ package: bad });
      expect(r.status, JSON.stringify(bad)?.slice(0, 120)).toBe(400);
      expect(r.data.error).toBeTruthy();
    }
    expect((await inspect({ package: minimal({ instructions: "x".repeat(AGENT_PACKAGE_MAX_BYTES + 1) }) })).status).toBe(413);
    expect((await inspect({})).status).toBe(400);
    expect((await inspect({ package: minimal(), code: "abc" })).status).toBe(400);
  });

  it("is only for people who may create agents", async () => {
    for (const auth of [guest, agent.token]) {
      expect((await inspect({ package: minimal() }, auth)).status).toBe(403);
      expect((await importIt({ package: minimal(), hash: "0".repeat(64) }, auth)).status).toBe(403);
    }
    expect((await inspect({ package: minimal() }, "")).status).toBe(401);
  });

  it("makes nothing on inspect, and runs no code from the package", async () => {
    const before = hub.store.agents(other.id).length;
    const r = await inspect({ package: minimal({ mods: [{ ...COUNTER, code: "(() => { throw new Error('ran') })()" }], routines: [{ name: "r", steps: "go", schedule: "* * * * *" }] }) });
    expect(r.status).toBe(200);
    expect(r.data.plan.summary.join(" ")).toContain("switched off");
    expect(hub.store.agents(other.id).length).toBe(before);
    expect(hub.store.db.prepare("SELECT COUNT(*) AS n FROM community_mods WHERE workspace_id = ?").get(other.id)).toEqual({ n: 0 });
  });

  it("imports into another workspace: normal permissions, unique handle, only what was picked", async () => {
    const { package: pkg } = await share();
    const first = await inspect({ package: pkg });
    expect(first.status).toBe(200);
    expect(first.data.plan).toMatchObject({ canAddMods: true, agent: { handle: "ledger", access: "edit" }, apps: [{ name: "Ledger API", connected: false }] });
    expect(first.data.plan.mods[0]).toMatchObject({ id: "qa.tally", code: COUNTER.code, status: "new" });
    // with no device there yet, it keeps the app and model it was made for
    expect(first.data.plan.agent).toMatchObject({ harness: "codex", model: "gpt-6-luna" });

    // the workspace's own default is full access: an import still doesn't get it
    hub.store.setSetting(other.id, "agents.defaultAccess", "full");
    // a different package than the one looked at is refused
    expect((await importIt({ package: { ...pkg, instructions: "do something else" }, hash: first.data.plan.hash })).status).toBe(409);
    expect((await importIt({ package: pkg, hash: first.data.plan.hash, skills: ["nope"] })).status).toBe(400);

    const made = await importIt({ package: pkg, hash: first.data.plan.hash, skills: ["File an invoice"], mods: ["qa.tally"] });
    expect(made.data, JSON.stringify(made.data)).toHaveProperty("problems", []);
    expect(made.status).toBe(200);
    expect(made.data).toMatchObject({ agent: { handle: "ledger", name: "Ledger" }, appsToConnect: ["Ledger API"] });
    const created = hub.store.agent(made.data.agent.id)!;
    expect(created.workspaceId).toBe(other.id);
    expect(created.settings).toMatchObject({ access: "edit", respondTo: "me", role: "Bookkeeper" });
    expect(created.settings.setup).toBeUndefined();
    expect(hub.skills.forAgent(created.id).map((s) => s.name)).toContain("File an invoice");
    expect(hub.store.routines(other.id, created.id)).toMatchObject([{ name: "Monday totals", enabled: false, schedule: "0 9 * * 1" }]);
    const mod = JSON.parse((hub.store.db.prepare("SELECT grants_json AS g FROM community_mods WHERE workspace_id = ? AND id = 'qa.tally'").get(other.id) as { g: string }).g);
    expect(mod).toEqual([]);
    expect((await hub.vault(other.id).read(soulPath(created.id))).content).toContain("Careful with money");
    // no memory travelled, and nothing was said or run
    expect(hub.vault(other.id).list().filter((n) => n.path.startsWith(`agents/${created.id}/`) && /notes\.md$/.test(n.path))).toEqual([]);
    expect(hub.store.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE agent_id = ?").get(created.id)).toEqual({ n: 0 });

    // again: a new handle, and nothing picked means no skills or mods
    const again = await importIt({ package: pkg, hash: first.data.plan.hash });
    expect(again.data.agent.handle).toBe("ledger-2");
    expect(hub.skills.forAgent(again.data.agent.id)).toEqual([]);
    expect(hub.store.routines(other.id, again.data.agent.id)).toHaveLength(1);
  });

  it("uses the workspace's own app when the package's isn't on its devices", async () => {
    const plan = (await inspect({ package: minimal({ app: { harness: "hermes", model: "some/model" } }) }, owner)).data.plan;
    expect(plan.agent).toMatchObject({ harness: "codex", model: null });
    expect(plan.summary.join(" ")).toContain("isn't on your devices");
    const made = await importIt({ package: minimal({ app: { harness: "hermes", model: "some/model" } }), hash: plan.hash }, owner);
    expect(hub.store.agent(made.data.agent.id)).toMatchObject({ harness: "codex" });
    expect(hub.store.agent(made.data.agent.id)!.model).not.toBe("some/model");
  });

  it("lets only an owner add mods, and never replaces installed code", async () => {
    const pkg = minimal({ mods: [{ ...COUNTER, id: "qa.other" }] });
    const plan = (await inspect({ package: pkg }, member)).data.plan;
    expect(plan.canAddMods).toBe(false);
    const agents = hub.store.agents(ws).length;
    const refused = await importIt({ package: pkg, hash: plan.hash, mods: ["qa.other"] }, member);
    expect(refused.status).toBe(403);
    expect(hub.store.agents(ws).length).toBe(agents);
    expect((await importIt({ package: pkg, hash: plan.hash }, member)).status).toBe(200);

    const changed = minimal({ mods: [{ ...COUNTER, code: "() => ({ text: 'new' })" }] });
    const p2 = (await inspect({ package: changed }, owner)).data.plan;
    expect(p2.mods[0].status).toBe("different-code-installed");
    const count = hub.store.agents(ws).length;
    expect((await importIt({ package: changed, hash: p2.hash, mods: ["qa.tally"] }, owner)).status).toBe(409);
    expect(hub.store.agents(ws).length).toBe(count);
  });
});

describe("share codes", () => {
  const make = (body: Record<string, unknown> = {}) => call("POST", `/api/agents/${agent.id}/share/code`, { acceptWarnings: true, ...body });
  const use = (code: string, auth = other.token) => call("POST", "/api/agents/share/inspect", { code }, auth);

  it("asks for a yes when something still needs a look, then works in another workspace", async () => {
    const first = await make({ acceptWarnings: false });
    expect(first.status).toBe(409);
    expect(first.data.report.warnings.length).toBeGreaterThan(0);
    const made = await make();
    expect(made.status).toBe(200);
    expect(made.data.code).toMatch(/^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/);
    const days = (Date.parse(made.data.expiresAt) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
    // only its hash is kept
    expect(JSON.stringify(hub.store.db.prepare("SELECT * FROM agent_share_codes").all())).not.toContain(made.data.code.replace(/-/g, ""));

    const seen = await use(made.data.code.toLowerCase().replace(/-/g, " "));
    expect(seen.status).toBe(200);
    expect(seen.data.package.name).toBe("Ledger");
    // whoever added it can tell whose code it is; a file says nothing about that
    expect(seen.data.from).toBe(hub.store.user(ownerId)!.name);
    expect((await call("POST", "/api/agents/share/inspect", { package: seen.data.package }, other.token)).data).not.toHaveProperty("from");
    const imported = await call("POST", "/api/agents/share/import", { code: made.data.code, hash: seen.data.plan.hash }, other.token);
    expect(imported.data, JSON.stringify(imported.data)).toHaveProperty("agent");
    const list = (await call("GET", `/api/agents/${agent.id}/share/codes`)).data;
    expect(list[0]).toMatchObject({ id: made.data.id, uses: 1 });
    expect(JSON.stringify(list)).not.toContain(made.data.code);
  });

  it("stops at expiry and when turned off", async () => {
    const expired = (await make({ days: 1 })).data;
    hub.store.db.prepare("UPDATE agent_share_codes SET expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), expired.id);
    expect((await use(expired.code)).status).toBe(404);

    const revoked = (await make()).data;
    expect((await use(revoked.code)).status).toBe(200);
    expect((await call("DELETE", `/api/agents/${agent.id}/share/codes/${revoked.id}`, undefined, guest)).status).toBe(403);
    expect((await call("DELETE", `/api/agents/${agent.id}/share/codes/${revoked.id}`)).status).toBe(200);
    expect((await use(revoked.code)).status).toBe(404);
    expect((await call("DELETE", `/api/agents/${agent.id}/share/codes/${revoked.id}`)).status).toBe(404);
    expect((await make({ days: 31 })).status).toBe(400);
  });

  it("slows down guessing", async () => {
    const live = (await make()).data;
    let status = 0;
    let tries = 0;
    for (; tries < 40 && status !== 429; tries++) status = (await use(`AAAAA-AAAAA-AAAAA-${String(tries).padStart(5, "0")}`, member)).status;
    expect(status).toBe(429);
    expect(tries).toBeLessThanOrEqual(21);
    // the right code waits too, for that person and that address
    expect((await use(live.code, member)).status).toBe(429);
    // a file doesn't count against it
    expect((await call("POST", "/api/agents/share/inspect", { package: { format: "bubble-agent/1", name: "x", app: { harness: "codex" } } }, member)).status).toBe(200);
  });
});
