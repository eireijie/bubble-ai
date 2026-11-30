import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { describeFlow, stepsProblem, type TeamFlow, type TeamStep } from "@bubble-ai/core";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";
import { hookText } from "../src/team-starts.ts";

let dir: string;
let hub: Hub;
let base: string;
let owner: string;
let me: string;
let ws: string;
let close: () => Promise<unknown>;
const agents: Record<string, { id: string; handle: string }> = {};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function api<T = any>(method: string, url: string, body?: unknown, token = owner, type = "application/json"): Promise<{ status: number; data: T }> {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body !== undefined ? { "content-type": type } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* plain text */
  }
  return { status: res.status, data: data as T };
}

/** Notion as the app starts see it: whatever pages the test puts here. */
let pages: unknown[] = [];
const page = (id: string, title: string, edited: string, created = "2026-01-01T00:00:00.000Z") => ({ object: "page", id, url: `https://notion.so/${id}`, created_time: created, last_edited_time: edited, last_edited_by: { id: "u1" }, properties: { Name: { type: "title", title: [{ plain_text: title }] } } });

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-team-starts-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  hub.watches.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://api.notion.com/v1/search")) {
      if ((init?.headers as Record<string, string>)?.authorization !== "Bearer ntn_good") return new Response("{}", { status: 401 });
      return Response.json({ results: pages });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  owner = (await api("POST", "/api/setup", { email: "me@example.com", name: "Alex", password: "password123", features: "everything", workspaceName: "Lab" }, "")).data.token;
  for (const h of ["scout", "quill"]) agents[h] = (await api("POST", "/api/agents", { handle: h, name: h, harness: "custom" })).data;
  me = (hub.store.db.prepare("SELECT id FROM users").get() as { id: string }).id;
  ws = hub.store.agent(agents.scout.id)!.workspaceId;
}, 90_000);

afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}, 60_000);

const work = (id: string, handle: string, extra: Partial<TeamStep> = {}): Partial<TeamStep> => ({ id, roleId: "", kind: "do", action: id, agentId: agents[handle].id, next: null, nexts: [], inputs: [], x: 0, y: 0, ...extra });
const start = (id: string, kind: "hook" | "watch", nexts: string[], extra: Partial<TeamStep> = {}): Partial<TeamStep> => ({ id, roleId: "", kind, action: "", next: nexts[0] ?? null, nexts, inputs: [], x: 0, y: 0, ...extra });
const make = async (name: string, steps: Partial<TeamStep>[]) => {
  const r = await api("POST", "/api/channels", { name, settings: { team: { nodes: [], edges: [], roles: [], steps } } });
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return r.data as { id: string; settings: { team: { steps: TeamStep[] } } };
};
const flowsOf = async (ch: { id: string }) => (await api<TeamFlow[]>("GET", `/api/channels/${ch.id}/flows`)).data;
const stepOf = (ch: { id: string }, id: string) => hub.store.channel(ch.id)!.settings.team!.steps!.find((s) => s.id === id)!;
const save = async (ch: { id: string }, steps: TeamStep[]) => {
  const team = hub.store.channel(ch.id)!.settings.team!;
  const r = await api("PATCH", `/api/channels/${ch.id}`, { settings: { team: { ...team, steps } } });
  expect(r.status, JSON.stringify(r.data)).toBe(200);
};

describe("web link starts", () => {
  it("get a secret from the hub, start the team with what's sent, and refuse wrong or blank calls", async () => {
    const ch = await make("hooked", [start("h", "hook", ["a"], { hookToken: "chosen-by-the-app-123" }), work("a", "scout", { nexts: ["b"], next: "b" }), work("b", "quill", { inputs: ["a"] })]);
    const token = stepOf(ch, "h").hookToken!;
    // the app can't pick it
    expect(token).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(token).not.toBe("chosen-by-the-app-123");
    expect(stepOf(ch, "h").scheduledBy).toBe(me);

    const starts = (await api("GET", `/api/channels/${ch.id}/starts`)).data;
    expect(starts).toMatchObject({ hooks: { h: { path: `/hook/${token}` } }, publicBase: null, canOpenDoor: true });

    // anyone with the link may call it: no sign-in
    const r = await api("POST", `/hook/${token}`, { text: "Deploy failed on main", extra: 1 }, "");
    expect(r.status).toBe(202);
    const [flow] = await flowsOf(ch);
    expect(flow).toMatchObject({ scheduleId: "h", request: "Deploy failed on main", status: "running" });
    const msg = hub.store.messages(ch.id, { limit: 10 }).find((m) => m.id === flow.threadId)!;
    expect(msg.parts).toContainEqual({ type: "status", text: "Web link" });

    // plain text works too, and any JSON comes through as it was sent
    expect((await api("POST", `/hook/${token}`, "a plain line", "", "text/plain")).status).toBe(202);
    expect((await api("POST", `/hook/${token}`, { build: 42 }, "")).status).toBe(202);
    expect((await flowsOf(ch)).map((f) => f.request)).toEqual(expect.arrayContaining(["a plain line", JSON.stringify({ build: 42 }, null, 2)]));

    expect((await api("POST", `/hook/${token}`, "", "", "text/plain")).status).toBe(400);
    expect((await api("POST", "/hook/not-a-real-secret-at-all", { text: "hi" }, "")).status).toBe(404);
  });

  it("keeps its secret on save, gives a new one when asked, and stops answering when off", async () => {
    const ch = await make("hooked-2", [start("h", "hook", ["a"]), work("a", "scout"), work("b", "quill", { inputs: ["a"] })]);
    const first = stepOf(ch, "h").hookToken!;
    await save(ch, hub.store.channel(ch.id)!.settings.team!.steps!.map((s) => (s.id === "h" ? { ...s, hookToken: "something-else-entirely" } : s)));
    expect(stepOf(ch, "h").hookToken).toBe(first);
    await save(ch, hub.store.channel(ch.id)!.settings.team!.steps!.map((s) => (s.id === "h" ? { ...s, hookToken: "" } : s)));
    const second = stepOf(ch, "h").hookToken!;
    expect(second).not.toBe(first);
    expect((await api("POST", `/hook/${first}`, { text: "old link" }, "")).status).toBe(404);
    await save(ch, hub.store.channel(ch.id)!.settings.team!.steps!.map((s) => (s.id === "h" ? { ...s, enabled: false } : s)));
    expect((await api("POST", `/hook/${second}`, { text: "off" }, "")).status).toBe(404);
  });

  it("New link swaps the secret straight away", async () => {
    const ch = await make("hooked-5", [start("h", "hook", ["a"]), work("a", "scout"), work("b", "quill", { inputs: ["a"] })]);
    const old = stepOf(ch, "h").hookToken!;
    const r = await api("POST", `/api/channels/${ch.id}/starts/h/new-link`);
    expect(r.status).toBe(200);
    expect(r.data.hookToken).not.toBe(old);
    expect(stepOf(ch, "h").hookToken).toBe(r.data.hookToken);
    expect((await api("POST", `/hook/${old}`, { text: "x" }, "")).status).toBe(404);
    expect((await api("POST", `${r.data.path}`, { text: "x" }, "")).status).toBe(202);
  });

  it("Try it starts a test run for the person", async () => {
    const ch = await make("hooked-3", [start("h", "hook", ["a"]), work("a", "scout"), work("b", "quill", { inputs: ["a"] })]);
    const r = await api("POST", `/api/channels/${ch.id}/starts/h/try`);
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ scheduleId: "h", requestedBy: me });
    expect((await api("POST", `/api/channels/${ch.id}/starts/a/try`)).status).toBe(404);
  });

  it("only runs what the link's arrows lead to", async () => {
    const ch = await make("hooked-4", [start("h", "hook", ["b"]), work("a", "scout"), work("b", "quill")]);
    await api("POST", `/hook/${stepOf(ch, "h").hookToken}`, { text: "go" }, "");
    const [flow] = await flowsOf(ch);
    expect(flow.lanes?.a?.status).toBe("skipped");
    expect(flow.lanes?.b?.status).toBe("running");
  });

  it("reads what other apps send", () => {
    expect(hookText({ message: "  hi  " })).toBe("hi");
    expect(hookText("x".repeat(9000))).toHaveLength(8000);
    expect(hookText(null)).toBe("");
    expect(hookText([1, 2])).toBe("[\n  1,\n  2\n]");
  });
});

describe("app starts", () => {
  it("watch the app with a team agent's key and start the team with the changes they wait for", async () => {
    // no key yet: the start says so
    const ch = await make("app-start", [start("w", "watch", ["a"], { watchService: "notion", watchKinds: ["created"] }), work("a", "scout"), work("b", "quill", { inputs: ["a"] })]);
    await hub.starts.sync();
    expect((await api("GET", `/api/channels/${ch.id}/starts`)).data.watches.w).toMatchObject({ error: "Connect Notion to an agent on this team first." });

    const notion = hub.connectors.create(ws, me, { kind: "mcp-stdio", name: "Notion", catalogId: "notion", command: "npx", args: [], env: { NOTION_TOKEN: "ntn_good" } });
    hub.connectors.attach(notion.id, agents.quill.id, true);
    // a refused key is tried again a little later, not every round
    await hub.starts.sync(new Date(Date.now() + 6 * 60_000));
    const watch = hub.store.db.prepare("SELECT id, user_id AS userId FROM watches WHERE json_extract(config_json, '$.teamStart') = ?").get(`${ch.id}/w`) as { id: string; userId: string };
    expect(watch.userId).toBe(me);
    expect((await api("GET", `/api/channels/${ch.id}/starts`)).data.watches.w).toMatchObject({ error: null });
    // it isn't one of the person's own watches
    expect(hub.watches.list(ws, { userId: me }).some((w) => w.id === watch.id)).toBe(false);

    // an edit doesn't start it; a new page does
    pages = [page("p1", "Old page", new Date(Date.now() + 1000).toISOString())];
    hub.store.db.prepare("UPDATE watches SET next_poll_at = ? WHERE id = ?").run(new Date(0).toISOString(), watch.id);
    await hub.watches.tick(new Date(Date.now() + 2000));
    expect(await flowsOf(ch)).toHaveLength(0);
    const at = new Date(Date.now() + 60_000).toISOString();
    pages = [page("p2", "Launch notes", at, at)];
    hub.store.db.prepare("UPDATE watches SET next_poll_at = ? WHERE id = ?").run(new Date(0).toISOString(), watch.id);
    await hub.watches.tick(new Date(Date.now() + 120_000));
    const [flow] = await flowsOf(ch);
    expect(flow).toMatchObject({ scheduleId: "w", status: "running" });
    expect(flow.request).toContain("Something changed in Notion:");
    expect(flow.request).toContain("Launch notes");

    // taken off the team: the watch goes too
    await save(ch, hub.store.channel(ch.id)!.settings.team!.steps!.filter((s) => s.id !== "w").map((s) => ({ ...s, inputs: (s.inputs ?? []).filter((i) => i !== "w") })));
    await hub.starts.sync();
    expect(hub.store.db.prepare("SELECT 1 FROM watches WHERE id = ?").get(watch.id)).toBeUndefined();
  });

  it("are checked like the other starts and described in plain words", () => {
    const steps = [start("w", "watch", ["a"], { watchService: "github", watchKinds: ["review_requested"] }), start("h", "hook", ["a"]), work("a", "scout")] as TeamStep[];
    expect(stepsProblem({ roles: [], steps })).toBeNull();
    expect(stepsProblem({ roles: [], steps: [start("w", "watch", ["a"]), work("a", "scout")] as TeamStep[] })).toBe("Pick the app that starts the team.");
    expect(stepsProblem({ roles: [], steps: [start("h", "hook", []), work("a", "scout")] as TeamStep[] })).toBe("Point the web link at the steps it starts.");
    const lines = describeFlow({ roles: [], steps }, () => "Scout").map((l) => l.text);
    expect(lines).toEqual(["App start starts step 1 when a review is asked of you in GitHub.", "Web link starts step 1 when another app sends something to its link.", "Scout works on “a”."]);
  });
});
