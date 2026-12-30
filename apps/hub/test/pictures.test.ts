import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NO_PICTURE, type HarnessAdapter, type RunInput } from "@bubble-ai/adapters";
import { CANT_SEE_PICTURES, pickLines, type Agent, type Message, type MessagePart, type ScreenPick } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { NodeDaemon } from "../../node/src/daemon.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";
import { runImages, seesPictures } from "../src/pictures.ts";
import { openDb } from "../src/db.ts";
import { agentMayCopy } from "../src/file-access.ts";
import { SCREEN_KEPT, handedOn, mayReceiveScreen, screenFileKept, screenKept, screensIn, serverPlace, showsScreenOf, type AtRun } from "../src/screen-content.ts";
import { STARTED_FRESH } from "../src/screen-sessions.ts";
import { makeRoomFor } from "./room.ts";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 30_000 });

let dir: string, url: string, me: string, nodeId: string, chat: string;
let hub: Hub, owner: WispClient, scout: Agent, daemon: NodeDaemon;
let close: () => Promise<unknown>;
let calls: RunInput[] = [];
let refuse = "";
let onRun = () => {};

const fake: HarnessAdapter = {
  id: "codex",
  label: "Codex",
  binary: "codex",
  systemPrompt: true,
  catalog: async () => ({ harness: "codex", version: "1", models: [{ id: "sees", label: "Sees", images: true }, { id: "blind", label: "Blind", images: false }, { id: "unsaid", label: "Unsaid" }], efforts: [], defaultModel: "sees" }),
  async run(input, onEvent) {
    calls.push(input);
    onRun();
    onEvent({ type: "session", id: `s${calls.length}` });
    if (refuse && input.images?.length) {
      onEvent({ type: "error", message: refuse });
      throw new Error(refuse);
    }
    return { finalText: `answer ${calls.length}`, sessionId: `s${calls.length}` };
  },
};

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const upload = async (name: string, mime = "image/png") => (await owner.uploadFile(name, PNG, mime, chat)).id;
const pick = (n: number, more: Partial<ScreenPick> = {}): ScreenPick => ({ id: `p${n}`, n, name: `Thing ${n}`, kind: "element", on: { kind: "mine" }, rect: { x: 0, y: 0, width: 1, height: 1 }, part: { x: 0, y: 0, width: 1, height: 1 }, sure: 1, at: new Date().toISOString(), ...more });
const until = async <T>(fn: () => T | undefined | false, ms = 15_000): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) {
    const v = fn();
    if (v) return v;
  }
  throw new Error(`timed out; the chat says: ${JSON.stringify(hub.store.messages(chat, { limit: 3 }).map((m) => m.body || m.parts))}`);
};
const lastRun = () => hub.store.db.prepare("SELECT id, status, error FROM runs WHERE agent_id = ? AND kind IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1").get(scout.id) as { id: string; status: string; error: string | null } | undefined;
/** Say something with these parts, and wait for the run it set off to end. */
async function say(body: string, parts: MessagePart[]) {
  const before = lastRun()?.id;
  const m = hub.postMessage({ channelId: chat, author: { kind: "user", id: me }, body, parts, typed: true });
  const run = await until(() => {
    const r = lastRun();
    return r && r.id !== before && !["queued", "running"].includes(r.status) ? r : undefined;
  });
  return { m, run };
}
const file = (fileId: string, name = "receipt.png"): MessagePart => ({ type: "file", fileId, name });

beforeAll(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bubble-pictures-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  hub.fetchImpl = (async () => new Response("not found", { status: 404 })) as typeof fetch;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  close = () => built.app.close();
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  const setup = await (await fetch(`${url}/api/setup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Alex", password: "password123", workspaceName: "Lab" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  me = (hub.store.db.prepare("SELECT id FROM users").get() as { id: string }).id;
  const made = await owner.request("POST", "/api/nodes", { name: "box" });
  nodeId = made.node.id;
  daemon = new NodeDaemon({ hub: url, token: made.token, name: "box", dir: path.join(dir, "node"), harnessHome: path.join(dir, "home"), noPrepare: true }, () => {}, { codex: fake });
  daemon.start();
  await until(() => hub.store.nodeCatalog(nodeId).length === 1);
  const a = await owner.request("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "codex", model: "sees", nodeId, computerId: null, settings: { headless: true }, greet: "later" });
  scout = hub.store.agent(a.id)!;
  chat = hub.store.dmChannel(scout.workspaceId, me, scout.id).id;
  // more messages a minute than anyone types
  await owner.request("PUT", "/api/settings/agents", { maxRunsPerMinute: 200 });
});

afterAll(async () => {
  await daemon?.stop(1000);
  await close();
  await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

beforeEach(async () => {
  calls = [];
  refuse = "";
  hub.store.updateAgent(scout.id, { model: "sees" });
  await owner.request("PUT", "/api/me/screen-content", { value: "any" });
});

describe("which pictures a turn shows", () => {
  const files: Record<string, { id: string; workspaceId: string; mime: string; size: number }> = {};
  for (const id of ["a", "b", "c", "d", "e", "around"]) files[id] = { id, workspaceId: "w", mime: "image/png", size: 10 };
  files.pdf = { id: "pdf", workspaceId: "w", mime: "application/pdf", size: 10 };
  files.big = { id: "big", workspaceId: "w", mime: "image/png", size: 99_000_000 };
  files.theirs = { id: "theirs", workspaceId: "other", mime: "image/png", size: 10 };
  const store = { file: (id: string) => files[id] as any };
  const chosen = (trigger: MessagePart[], folded: MessagePart[][] = []) => runImages(store, "w", { parts: trigger }, folded.map((parts) => ({ parts }))).map((i) => i.fileId);
  const screen = (...picks: ScreenPick[]): MessagePart => ({ type: "screen", picks });

  it("what was pointed at comes before what was attached, four at most", () => {
    expect(chosen([file("a"), file("b"), file("c"), file("d"), file("e"), screen(pick(1, { fileId: "d" }), pick(2, { fileId: "c" }))])).toEqual(["d", "c", "a", "b"]);
  });

  it("what's around a pick goes only when it's the only one, and never passes for an attachment", () => {
    expect(chosen([file("a"), file("around"), screen(pick(1, { fileId: "a", aroundFileId: "around" }))])).toEqual(["a", "around"]);
    expect(chosen([file("a"), file("b"), file("around"), screen(pick(1, { fileId: "a", aroundFileId: "around" }), pick(2, { fileId: "b" }))])).toEqual(["a", "b"]);
  });

  it("messages folded into it count, the newest first, after its own", () => {
    expect(chosen([file("a")], [[file("b")], [file("c"), screen(pick(1, { fileId: "e" }))]])).toEqual(["e", "a", "c", "b"]);
  });

  it("only pictures of this workspace, of a size worth fetching", () => {
    expect(chosen([file("pdf"), file("big"), file("theirs"), file("missing"), file("a"), file("a")])).toEqual(["a"]);
  });

  it("says what was pointed at by its number", () => {
    expect(runImages(store, "w", { parts: [screen(pick(3, { fileId: "a", name: "Refresh data" }))] })[0]).toEqual({ fileId: "a", name: "[3] Refresh data", mime: "image/png", size: 10 });
  });
});

describe("from a message to the harness", () => {
  it("the bytes arrive with the message, and the prompt still names the file for a harness that can't show it", async () => {
    const id = await upload("receipt.png");
    const { run } = await say("What does it say?", [file(id)]);
    expect(run.status).toBe("done");
    expect(calls).toHaveLength(1);
    expect(calls[0].images).toEqual([{ fileId: id, name: "receipt.png", mime: "image/png", data: PNG.toString("base64") }]);
    expect(calls[0].prompt).toContain(`file id ${id}`);
    await say("Thanks", []);
    expect(calls[1].images).toBeUndefined();
  });

  it("a model known not to see pictures isn't sent any, and is told so", async () => {
    hub.store.updateAgent(scout.id, { model: "blind" });
    await say("What does it say?", [file(await upload("receipt.png"))]);
    expect(calls[0].images).toBeUndefined();
    expect(calls[0].prompt).toContain(CANT_SEE_PICTURES);
  });

  it("asks only the lists that say, and takes nobody's word for an address of the person's own", async () => {
    const on = (provider: "openrouter" | "custom", secret: object) => hub.models.create({ workspaceId: scout.workspaceId, userId: me, provider, kind: "key", label: provider, secret });
    const router = on("openrouter", { key: "sk-or-fake" });
    const own = on("custom", { baseUrl: "http://127.0.0.1:1/v1", model: "blind" });
    const asked: string[] = [];
    const before = hub.fetchImpl;
    hub.fetchImpl = (async (u: string) => {
      asked.push(String(u));
      return Response.json({ data: [{ id: "x/text", architecture: { input_modalities: ["text"] } }, { id: "x/eyes", architecture: { input_modalities: ["text", "image"] } }, { id: "x/old" }] });
    }) as unknown as typeof fetch;
    try {
      expect(await Promise.all(["x/text", "x/eyes", "x/old", "x/unlisted"].map((m) => seesPictures(hub, scout, router, m)))).toEqual([false, true, true, true]);
      expect(await seesPictures(hub, { ...scout, harness: "opencode" }, router, "openrouter/x/text")).toBe(false);
      asked.length = 0;
      expect(await seesPictures(hub, scout, own, "blind")).toBe(true);
      expect([await seesPictures(hub, scout, null, "blind"), await seesPictures(hub, scout, null, null)]).toEqual([false, true]);
      expect(asked).toEqual([]);
    } finally {
      hub.fetchImpl = before;
    }
  });

  it("a refused picture never loses the message: asked again without it, said in the status, and not tried on that model again", async () => {
    hub.store.updateAgent(scout.id, { model: "unsaid" });
    refuse = "400: this model does not support image input";
    const told: string[] = [];
    const watch = vi.spyOn(hub, "broadcast").mockImplementation((_ws, e: any) => void (e.type === "run_event" && told.push(`${e.event.type}: ${e.event.text ?? e.event.message ?? ""}`)));
    const { run } = await say("What does it say?", [file(await upload("receipt.png"))]);
    watch.mockRestore();
    expect(run).toMatchObject({ status: "done", error: null });
    expect(calls.map((c) => [c.images?.length ?? 0, c.sessionId, c.prompt.includes(CANT_SEE_PICTURES)])).toEqual([[1, expect.anything(), false], [0, null, true]]);
    expect(told).toContain(`status: ${NO_PICTURE}`);
    expect(told.filter((t) => t.startsWith("error"))).toEqual([]);
    await say("And this one?", [file(await upload("other.png"))]);
    expect(calls).toHaveLength(3);
    expect(calls[2]).toMatchObject({ prompt: expect.stringContaining(CANT_SEE_PICTURES) });
    expect(calls[2].images).toBeUndefined();
  });

  it("any other failure is a failure, with the picture or not", async () => {
    refuse = "quota exceeded";
    const { run } = await say("What does it say?", [file(await upload("receipt.png"))]);
    expect(run.status).toBe("failed");
    expect(calls.every((c) => c.images?.length === 1)).toBe(true);
  });
});

describe("who may be sent what's on a person's screen", () => {
  const connect = (baseUrl: string, model = "llava") => hub.models.create({ workspaceId: scout.workspaceId, userId: me, provider: "custom", kind: "key", label: "Mine", secret: { baseUrl, model } });
  const agentOn = (connectionId: string | null, more: Partial<Agent> = {}): Agent => ({ ...hub.store.agent(scout.id)!, model: null, ...more, settings: { ...hub.store.agent(scout.id)!.settings, connectionId } });
  const set = (value: string) => owner.request("PUT", "/api/me/screen-content", { value });
  const forChat = async () => {
    const id = await upload("screen.png");
    return { id, parts: [file(id), { type: "screen", picks: [pick(1, { fileId: id })] }] as MessagePart[] };
  };

  it("is each person's own choice: anyone, until they say otherwise", async () => {
    expect(await owner.request("GET", "/api/me/screen-content")).toMatchObject({ value: "any", local: [] });
    expect((await set("local-only")).value).toBe("local-only");
    expect((await owner.request("GET", "/api/me")).prefs.screenContent).toBe("local-only");
    // changing something else leaves it alone, and it can't be changed by the way
    await owner.request("PUT", "/api/me/prefs", { clock: "24h", screenContent: "any" });
    expect((await owner.request("GET", "/api/me/screen-content")).value).toBe("local-only");
    await expect(set("sometimes")).rejects.toThrow();
    const { token } = await owner.request("POST", `/api/agents/${scout.id}/token`, {});
    await expect(new WispClient({ url, token }).request("PUT", "/api/me/screen-content", { value: "any" })).rejects.toThrow();
  });

  it("says whether the computer that keeps what they send is theirs, and that it doesn't know when it can't", async () => {
    expect(["mine", "unknown"]).toContain((await owner.request("GET", "/api/me/screen-content")).server);
    expect(serverPlace(hub, me, "darwin", false)).toBe("mine");
    expect(serverPlace(hub, me, "win32", false)).toBe("mine");
    expect(serverPlace(hub, me, "linux", false)).toBe("unknown");
    expect(serverPlace(hub, me, "linux", true)).toBe("elsewhere");
    // someone else here: it's its owner's computer, not theirs
    expect(serverPlace(hub, "a-member", "darwin", false)).toBe("elsewhere");
    // two owners: whoever's device it is
    const { id: other } = hub.store.createUser("sam@example.com", "Sam", "x");
    hub.store.addMember(scout.workspaceId, other, "owner");
    expect([serverPlace(hub, me, "darwin", false), serverPlace(hub, other, "darwin", false)]).toEqual(["unknown", "unknown"]);
    hub.store.setNodeKind(nodeId, "server");
    expect([serverPlace(hub, me, "darwin", false), serverPlace(hub, other, "darwin", false)]).toEqual(["mine", "elsewhere"]);
  });

  /** Is `a` certainly on a computer of theirs? */
  const local = (a: Agent, user = me, at: AtRun = {}) => mayReceiveScreen(hub, user, a, at).local;

  it("a model counts as on their computer only when that's certain", () => {
    for (const u of ["http://127.0.0.1:11434/v1", "http://localhost:1234/v1", "http://192.168.1.20:8000/v1", "http://studio.local:11434/v1"]) expect([u, local(agentOn(connect(u)))]).toEqual([u, true]);
    for (const u of ["https://api.deepseek.com/v1", "http://8.8.8.8/v1", "https://localhost.example.com/v1"]) expect([u, local(agentOn(connect(u)))]).toEqual([u, false]);
    const mine = connect("http://127.0.0.1:11434/v1");
    // its app's own sign-in, a model company's, one that can't use the connection, someone else's computer, none
    expect(local(agentOn(null))).toBe(false);
    expect(local(agentOn(hub.models.create({ workspaceId: scout.workspaceId, userId: me, provider: "openai", kind: "key", label: "Key", secret: { key: "sk-fake" } })))).toBe(false);
    expect(local(agentOn(mine, { harness: "claude-code" }))).toBe(false);
    expect(local(agentOn(mine), "someone-else")).toBe(false);
    expect(local(agentOn(mine, { nodeId: null }))).toBe(false);
  });

  it("it's the model the next request really asks for: its own, the agent's, the connection's or the app's usual one", () => {
    const mine = connect("http://127.0.0.1:11434/v1");
    const cloudy = connect("http://127.0.0.1:11434/v1", "glm-5:cloud");
    expect(local(agentOn(mine, { model: "gpt-oss:120b-cloud" }))).toBe(false);
    expect(local(agentOn(cloudy))).toBe(false);
    // the connection's own model doesn't count once the agent has one, nor the agent's once the request has
    expect(local(agentOn(cloudy, { model: "llava" }))).toBe(true);
    expect(local(agentOn(mine), me, { model: "glm-5:cloud" })).toBe(false);
    expect(local(agentOn(mine, { model: "glm-5:cloud" }), me, { model: "llava" })).toBe(true);
    expect(local(agentOn(mine), me, { model: null })).toBe(false); // picked later, so not certain
    // the app's usual model may be taken instead of the connection's, when the address offers it
    const catalog = hub.store.nodeCatalog(nodeId);
    hub.store.setNodeCatalog(nodeId, catalog.map((h) => ({ ...h, defaultModel: "gpt-oss:20b-cloud" })));
    expect(local(agentOn(mine))).toBe(false);
    expect(local(agentOn(mine, { model: "llava" }))).toBe(true);
    hub.store.setNodeCatalog(nodeId, catalog);
    // an app that names providers goes to another one for a model of theirs
    for (const [model, is] of [["opencode/big", false], ["custom/llava", true], [null, true]] as const) expect([model, local(agentOn(mine, { harness: "opencode", model }))]).toEqual([model, is]);
  });

  it("a request that's going is judged by what it was started on, not by what the agent was set to since", async () => {
    await set("local-only");
    const cloud = hub.store.agent(scout.id)!;
    hub.startedOn.set("run_local", { nodeId, harness: "codex", address: "http://127.0.0.1:11434/v1", models: ["llava"] });
    hub.startedOn.set("run_cloud", { nodeId, harness: "codex", address: null, models: ["sees"] });
    const now = agentOn(connect("http://127.0.0.1:11434/v1"));
    expect(["run_local", "run_cloud", "run_nobody_knows"].map((runId) => mayReceiveScreen(hub, me, now, { runId }).ok)).toEqual([true, false, false]);
    expect(mayReceiveScreen(hub, me, cloud, { runId: "run_local" }).ok).toBe(true);
    hub.startedOn.clear();
    // a real one is written down while it runs, and forgotten after
    let during: unknown;
    onRun = () => (during = [...hub.startedOn.values()]);
    await say("Hello", []);
    onRun = () => {};
    expect(during).toEqual([{ nodeId, harness: "codex", address: null, models: ["sees"] }]);
    await until(() => hub.startedOn.size === 0);
  });

  it("is asked at every step, so it takes no time and waits for nothing", async () => {
    await set("local-only");
    const a = agentOn(connect("http://127.0.0.1:11434/v1"));
    const verdict = mayReceiveScreen(hub, me, a, { channelId: chat });
    expect(verdict).toEqual({ ok: true, local: true }); // an answer, not a promise
    const at = performance.now();
    for (let i = 0; i < 500; i++) mayReceiveScreen(hub, me, a, { channelId: chat });
    expect((performance.now() - at) / 500).toBeLessThan(5);
  });

  it("goes by the device the chat runs on, when it was moved", async () => {
    await set("local-only");
    const a = agentOn(connect("http://127.0.0.1:11434/v1"));
    const theirs = hub.store.createNode(scout.workspaceId, "Sam's Mac", "someone-else").id;
    hub.store.db.prepare("INSERT INTO chat_placements (agent_id, channel_id, node_id, stamp, handoff, handoff_pending, moved_from, created_at) VALUES (?, ?, ?, 'x', '', 0, '', '')").run(scout.id, chat, theirs);
    try {
      expect(mayReceiveScreen(hub, me, a, { channelId: chat }).ok).toBe(false);
      expect(mayReceiveScreen(hub, me, a).ok).toBe(true);
    } finally {
      hub.store.db.prepare("DELETE FROM chat_placements").run();
      hub.store.deleteNode(theirs);
    }
  });

  it("local only: a no that says why and what to do instead; preferring it: a yes that says it leaves", async () => {
    expect(mayReceiveScreen(hub, me, agentOn(null))).toEqual({ ok: true, local: false });
    await set("local-only");
    expect(mayReceiveScreen(hub, me, agentOn(null))).toEqual({ ok: false, local: false, why: "You keep what's on your screen on your own computers, and Scout's model isn't on one of them. Give Scout a model that runs on your computer, or change Screen content in Settings." });
    expect(mayReceiveScreen(hub, me, agentOn(connect("http://127.0.0.1:11434/v1")))).toEqual({ ok: true, local: true });
    const made = await owner.request("POST", "/api/agents", { handle: "luna", name: "Luna", harness: "codex", model: "llava", nodeId, computerId: null, settings: { headless: true }, greet: "later" });
    hub.store.updateAgent(made.id, { settings: { ...hub.store.agent(made.id)!.settings, connectionId: connect("http://127.0.0.1:11434/v1") } });
    expect(mayReceiveScreen(hub, me, agentOn(null))).toMatchObject({ ok: false, why: expect.stringContaining("Ask Luna instead, or"), instead: { id: made.id, name: "Luna" } });
    expect((await set("prefer-local")).local).toEqual([made.id]);
    expect(mayReceiveScreen(hub, me, agentOn(null))).toEqual({ ok: true, local: false, why: "Scout's model isn't on your computer, so what you show it leaves your computers. Luna's is.", instead: { id: made.id, name: "Luna" } });
  });

  it("stays theirs in a message an agent carries it along in, however often, and once their own is gone", async () => {
    await set("local-only");
    const cloud = agentOn(null), home = agentOn(connect("http://127.0.0.1:11434/v1"));
    const { id, parts } = await forChat();
    const post = (author: Message["author"], what: MessagePart[]) => hub.postMessage({ channelId: chat, author, body: "Compare these", parts: what, route: false });
    const theirs = post({ kind: "user", id: me }, parts);
    const carried = post({ kind: "agent", id: scout.id }, handedOn(theirs));
    const again = post({ kind: "agent", id: scout.id }, handedOn(hub.store.message(carried.id)!));
    for (const m of [theirs, carried, again].map((x) => hub.store.message(x.id)!)) {
      expect(showsScreenOf(m)).toBe(me);
      expect(screenKept(hub, m, cloud)).toMatchObject({ body: `Compare these\n${SCREEN_KEPT}`, parts: [] });
      expect(screenKept(hub, m, home, { channelId: chat }).parts).toEqual(m.parts);
      expect([screensIn(hub, [m], home, { channelId: chat }), screensIn(hub, [m], cloud, { channelId: chat })]).toEqual([[me], []]);
      // the last check before a request is sent hears whose it is, and so does the app's own session
      expect((await hub.buildRunParts(scout.id, chat, null, m.id)).screenOf).toEqual([me]);
    }
    // the picture is still known as their screen when only the agent's message has it
    const picture = hub.store.file(id)!;
    expect(screenFileKept(hub, picture, cloud)).toMatch(/keep on their own computers/);
    hub.removeMessage(theirs);
    expect(hub.store.file(id)).toBeDefined();
    expect(screenFileKept(hub, picture, cloud)).toMatch(/keep on their own computers/);
    // what isn't their screen says nothing of the kind
    expect(handedOn({ author: { kind: "user", id: me }, parts: [file(id), { type: "screen", picks: [pick(1, { on: { kind: "computer", computerId: "c1" } })] }] })[1]).not.toHaveProperty("screenOf");
  });

  it("a message that shows their screen never reaches a cloud model, words or pictures, even if it got as far as a run", async () => {
    await set("local-only");
    const { parts } = await forChat();
    const { run } = await say("What's this?", parts);
    expect(run).toMatchObject({ status: "failed", error: expect.stringContaining("You keep what's on your screen on your own computers") });
    expect(calls).toHaveLength(0);
    // a picture they attached themselves isn't their screen, nor is an agent's computer
    expect((await say("And this?", [file(await upload("cat.png"))])).run.status).toBe("done");
    const theirs = await upload("vm.png");
    expect((await say("And this?", [{ type: "screen", picks: [pick(1, { fileId: theirs, on: { kind: "computer", computerId: "c1" } })] }])).run.status).toBe("done");
    await set("prefer-local");
    expect((await say("What's this?", (await forChat()).parts)).run.status).toBe("done");
    expect(calls.at(-1)!.images).toHaveLength(1);
  });

  it("nor can its picture be opened later, by an agent that finds its name", async () => {
    const shown = await forChat();
    const plain = await upload("cat.png");
    await say("What's this?", [...shown.parts, file(plain, "cat.png")]);
    const { token } = await owner.request("POST", `/api/agents/${scout.id}/token`, {});
    const agent = new WispClient({ url, token });
    expect((await agent.downloadFile(shown.id)).data.length).toBe(PNG.length);
    const listed = async (who: WispClient, q = "") => (await who.request<{ id: string }[]>("GET", `/api/files${q}`)).map((f) => f.id);
    for (const q of ["", `?channel=${chat}`]) expect(await listed(agent, q)).toEqual(expect.arrayContaining([shown.id, plain]));
    await set("local-only");
    await expect(agent.downloadFile(shown.id)).rejects.toThrow("Alex's screen, which they keep on their own computers");
    // nor listed, since its name says what was pointed at; nor copied into Files to be opened from there
    for (const q of ["", `?channel=${chat}`]) {
      expect(await listed(agent, q)).not.toContain(shown.id);
      expect(await listed(agent, q)).toContain(plain);
      expect(await listed(owner, q)).toContain(shown.id);
    }
    await expect(agent.request("POST", "/api/drive/import", { fileId: shown.id, path: "me/shown.png" })).rejects.toThrow("There's no file with that id");
    expect(agentMayCopy(hub, scout, hub.store.file(shown.id)!)).toBe(false);
    expect(agentMayCopy(hub, scout, hub.store.file(plain)!)).toBe(true);
    expect((await agent.downloadFile(plain)).data.length).toBe(PNG.length);
    // its person still can
    expect((await owner.downloadFile(shown.id)).data.length).toBe(PNG.length);
  });

  it("someone who's removed from the workspace doesn't open their screen to every model by leaving", async () => {
    const added = await owner.request("POST", "/api/members", { email: "gone@example.com", name: "Gone", password: "password123", role: "member" });
    const login = await (await fetch(`${url}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "gone@example.com", password: "password123" }) })).json();
    const gone = added.id ?? hub.store.members(scout.workspaceId).find((m) => m.name === "Gone")!.id;
    await new WispClient({ url, token: login.token }).request("PUT", "/api/me/screen-content", { value: "local-only" });
    const m = hub.postMessage({ channelId: chat, author: { kind: "user", id: gone }, body: "What's this?", parts: [{ type: "screen", picks: [pick(1, { name: "Their payslip" })] }], route: false, typed: true });
    const read = () => JSON.stringify(screenKept(hub, hub.store.message(m.id)!, hub.store.agent(scout.id)!));
    expect(read()).not.toContain("Their payslip");
    await owner.request("DELETE", `/api/members/${gone}`);
    expect(hub.store.user(gone)).toBeUndefined();
    expect(read()).toContain(SCREEN_KEPT);
    expect(read()).not.toContain("Their payslip");
  });

  /** Scout on a model of their own, or back on the cloud one. */
  const put = (connectionId: string | null) => hub.store.updateAgent(scout.id, { model: connectionId ? null : "sees", settings: { ...hub.store.agent(scout.id)!.settings, connectionId } });

  describe("the session an app keeps", () => {
    let mine: string;
    let told: string[];
    beforeEach(async () => {
      hub.postMessage({ channelId: chat, author: { kind: "user", id: me }, body: "/new", typed: true });
      mine = connect("http://127.0.0.1:11434/v1");
      await set("local-only");
      told = [];
      const status = hub.runStatus.bind(hub);
      vi.spyOn(hub, "runStatus").mockImplementation((id, text) => (told.push(text), status(id, text)));
    });
    afterEach(() => {
      vi.restoreAllMocks();
      put(null);
    });
    /** Say it and give what the app was started with. */
    const ask = async (body: string, parts: MessagePart[] = []) => {
      const { run } = await say(body, parts);
      expect(run).toMatchObject({ status: "done", error: null });
      return calls.at(-1)!;
    };

    it("that saw their screen isn't carried on by a model elsewhere: a new one starts, says so, and is told only what it may read", async () => {
      put(mine);
      const { id, parts } = await forChat();
      expect(await ask("What's this?", parts)).toMatchObject({ images: [{ fileId: id }], model: "llava" });
      const kept = (await ask("And its colour?")).sessionId;
      expect(kept).toMatch(/^s\d+$/);
      expect(told).toEqual([]);

      put(null);
      const cloud = await ask("Now write to Sam");
      expect(cloud.sessionId).toBeNull();
      expect(told).toEqual([STARTED_FRESH]);
      const all = `${cloud.system}\n${cloud.prompt}`;
      expect(all).toContain("What's this?");
      expect(all).toContain(SCREEN_KEPT);
      expect(all).not.toContain(id);
      expect(cloud.images).toBeUndefined();
      // and that one goes on from there, also back on their computer
      const next = (await ask("Thanks")).sessionId;
      expect(next).toMatch(/^s\d+$/);
      expect(next).not.toBe(kept);
      put(mine);
      expect((await ask("What was it?")).sessionId).toMatch(/^s\d+$/);
      expect(told).toEqual([STARTED_FRESH]);
    });

    it("that saw their screen on one device isn't picked up again after a turn on another", async () => {
      const m = hub.postMessage({ channelId: chat, author: { kind: "user", id: me }, body: "A thread", route: false });
      const reply = { agentId: scout.id, channelId: chat, threadId: m.id };
      const other = hub.store.createNode(scout.workspaceId, "Another Mac", me).id;
      const local = { nodeId, harness: "codex", address: "http://127.0.0.1:11434/v1", models: ["llava"] };
      const cloud = { nodeId, harness: "codex", address: null, models: ["sees"] };
      const next = (on: typeof cloud | typeof local, shown: string[] = []) => hub.screenSessions.next(reply, hub.store.agent(scout.id)!, on, undefined, shown);
      const saw = next(local, [me]);
      expect(saw.fresh).toBe(false);
      // a reply on the other device: a session of its own there, so nothing to say
      const away = next({ ...cloud, nodeId: other });
      expect(away.fresh).toBe(false);
      // back on the first, now on a cloud model: never the session that saw the screen
      const back = next(cloud);
      expect(back.fresh).toBe(true);
      expect(back.conversation).toBeTruthy();
      expect(back.conversation).not.toBe(saw.conversation);
      // and it goes on in that one, also after another turn away
      next({ ...cloud, nodeId: other });
      expect(next(cloud)).toEqual({ conversation: back.conversation, fresh: false });
      // what it reads back while it works counts for the session it's in, not for the one elsewhere
      next(local);
      hub.screenSessions.saw({ ...reply, kind: null }, me);
      expect(next({ ...cloud, nodeId: other }).fresh).toBe(false);
      expect(next(cloud).fresh).toBe(true);
      hub.store.deleteNode(other);
    });

    it("is still known after an update from when each chat had only one note", async () => {
      const file = path.join(dir, "old-notes.db");
      const old = openDb(file);
      old.exec("DROP TABLE screen_sessions; CREATE TABLE screen_sessions (agent_id TEXT NOT NULL, channel_id TEXT NOT NULL, thread_id TEXT NOT NULL DEFAULT '', base TEXT NOT NULL, stamp TEXT NOT NULL DEFAULT '', seen_json TEXT NOT NULL DEFAULT '[]', PRIMARY KEY (agent_id, channel_id, thread_id))");
      old.pragma("foreign_keys = OFF");
      old.prepare("INSERT INTO workspaces (id, name, created_at) VALUES ('w', 'W', '')").run();
      old.prepare("INSERT INTO agents (id, workspace_id, handle, name, harness, created_at) VALUES ('a', 'w', 'a', 'A', 'codex', '')").run();
      old.prepare("INSERT INTO channels (id, workspace_id, name, kind, created_at) VALUES ('c', 'w', 'c', 'dm', '')").run();
      old.prepare("INSERT INTO screen_sessions VALUES ('a', 'c', '', 'mac codex ', 's1', '[\"u\"]')").run();
      old.close();
      for (let i = 0; i < 2; i++) {
        const now = openDb(file);
        expect(now.prepare("SELECT base, stamp, seen_json FROM screen_sessions").all()).toEqual([{ base: "mac codex ", stamp: "s1", seen_json: '["u"]' }]);
        now.close();
      }
    });

    it("that never saw one is left alone, whatever the model", async () => {
      put(mine);
      await ask("Hello");
      await ask("A picture of mine", [file(await upload("cat.png"), "cat.png")]);
      put(null);
      expect((await ask("And now?")).sessionId).toMatch(/^s\d+$/);
      expect(told).toEqual([]);
    });

    it("isn't touched for someone who lets any agent see, until they change their mind", async () => {
      await set("any");
      await ask("What's this?", (await forChat()).parts);
      expect((await ask("And now?")).sessionId).toMatch(/^s\d+$/);
      expect(told).toEqual([]);
      await set("local-only");
      expect((await ask("And now?")).sessionId).toBeNull();
      expect(told).toEqual([STARTED_FRESH]);
    });

    it("counts what the agent read back or opened by itself while it worked", async () => {
      // someone else in the chat was asked about it, so this agent's session has only what it looks up
      const { id, parts } = await forChat();
      const token = (await owner.request("POST", `/api/agents/${scout.id}/token`, {})).token;
      put(mine);
      const base = hub.store.db.prepare("SELECT seen_json FROM screen_sessions WHERE agent_id = ? AND channel_id = ? ORDER BY used_at DESC LIMIT 1");
      const seen = () => JSON.parse((base.get(scout.id, chat) as { seen_json: string }).seen_json);
      await ask("Hello");
      expect(seen()).toEqual([]);
      hub.postMessage({ channelId: chat, author: { kind: "user", id: me }, body: "", parts, typed: true, route: false });
      let look: Promise<unknown> = Promise.resolve();
      onRun = () => (look = new WispClient({ url, token }).downloadFile(id).catch((e) => e));
      hub.store.db.prepare("UPDATE screen_sessions SET seen_json = '[]'").run();
      await ask("Look again");
      onRun = () => {};
      await look;
      expect(seen()).toEqual([me]);
    });
  });

  describe("two agents in one chat, one on a model of theirs and one not", () => {
    const words = "Total due 4,310";
    let room: string, luna: Agent, id: string, asked: Message, bare: Message;
    const as = async (a: Agent) => new WispClient({ url, token: (await owner.request("POST", `/api/agents/${a.id}/token`, {})).token });
    const at = { channelId: "" };
    beforeAll(async () => {
      const made = await owner.request("POST", "/api/agents", { handle: "vera", name: "Vera", harness: "codex", model: "llava", nodeId, computerId: null, settings: { headless: true }, greet: "later" });
      luna = hub.store.updateAgent(made.id, { settings: { ...hub.store.agent(made.id)!.settings, connectionId: connect("http://127.0.0.1:11434/v1") } })!;
      room = (await makeRoomFor(hub, owner, { name: "invoices", members: [{ kind: "agent", id: scout.id }, { kind: "agent", id: luna.id }] })).data.id;
      at.channelId = room;
      id = (await owner.uploadFile("pointed.png", PNG, "image/png", room)).id;
      const parts: MessagePart[] = [file(id, "pointed.png"), { type: "screen", picks: [pick(1, { fileId: id, name: "Invoice from Acme", text: words, url: "https://acme.example/inv", window: { title: "Acme billing" } }), pick(2, { name: "Its own browser", on: { kind: "computer", computerId: "c1" } })] }];
      asked = hub.postMessage({ channelId: room, author: { kind: "user", id: me }, body: "@vera is the invoice right?", parts, route: false, typed: true });
      bare = hub.postMessage({ channelId: room, author: { kind: "user", id: me }, body: "", parts: [file(id, "Invoice from Acme.png"), parts[1]], route: false, typed: true });
    });
    beforeEach(() => set("local-only").then(() => {}));
    /** Everything of the screen that mustn't be there. */
    const secrets = () => [words, "Acme", "acme.example", id, "pointed.png"];
    const reads = (m: Message, a: Agent) => screenKept(hub, m, a, at);
    const lines = (m: Message) => pickLines(m.parts.flatMap((p) => (p.type === "screen" ? p.picks : [])), "Alex");

    it("each is given the message as it may read it", () => {
      expect(reads(asked, luna)).toBe(asked);
      expect(lines(reads(asked, luna))).toContain(words);
      const kept = reads(asked, hub.store.agent(scout.id)!);
      expect(kept.body).toBe(`@vera is the invoice right?\n${SCREEN_KEPT}`);
      for (const s of secrets()) expect(`${JSON.stringify(kept)} ${lines(kept)}`).not.toContain(s);
      // what was pointed at on an agent's own computer isn't their screen
      expect(lines(kept)).toContain("Its own browser");
      expect(reads(bare, hub.store.agent(scout.id)!).body).toBe(SCREEN_KEPT);
    });

    it("in its history, in what other threads say, and in what a reply quotes", async () => {
      const reply = hub.postMessage({ channelId: room, author: { kind: "user", id: me }, body: "Is this one paid?", replyToId: bare.id, route: false, typed: true });
      const thread = hub.postMessage({ channelId: room, author: { kind: "user", id: me }, body: "Start here", route: false, typed: true });
      const inThread = hub.postMessage({ channelId: room, threadId: thread.id, author: { kind: "user", id: me }, body: "Go on", route: false, typed: true });
      const everything = async (a: Agent) => {
        const top = await hub.buildRunParts(a.id, room, null, reply.id);
        const below = await hub.buildRunParts(a.id, room, thread.id, inThread.id);
        return { text: [top.context, top.prompt, below.context, below.prompt, hub.latelyInChannel(room, thread.id, a)].join("\n"), before: top.screenBefore };
      };
      const scouts = await everything(hub.store.agent(scout.id)!);
      for (const s of secrets()) expect(scouts.text).not.toContain(s);
      expect(scouts.text).toContain(SCREEN_KEPT);
      expect(scouts.text).toContain('earlier message: "something private on their screen"');
      expect(scouts.before).toEqual([]);
      const lunas = await everything(luna);
      expect(lunas.text).toContain(id);
      expect(lunas.text).not.toContain(SCREEN_KEPT);
      expect(lunas.before).toEqual([me]);
    });

    it("in chat_read, search, pins and the list of chats", async () => {
      hub.store.pin(room, asked.id, { kind: "user", id: me });
      const all = async (a: Agent) => {
        const c = await as(a);
        const got = await Promise.all([c.request("GET", `/api/channels/${room}/messages?limit=50&latest=1`), c.request("GET", "/api/search?q=invoice"), c.request("GET", `/api/channels/${room}/pins`), c.request("GET", "/api/channels")]);
        return JSON.stringify(got);
      };
      const scouts = await all(hub.store.agent(scout.id)!);
      for (const s of secrets()) expect(scouts).not.toContain(s);
      expect(scouts).toContain("is the invoice right?");
      expect(await all(luna)).toContain(words);
      // its person sees all of it, whoever else is there
      expect(JSON.stringify(await owner.request("GET", `/api/channels/${room}/messages?limit=50`))).toContain(words);
    });

    it("its picture opens for one and not the other, and can't be copied into Files instead", async () => {
      const cloud = await as(hub.store.agent(scout.id)!);
      await expect(cloud.downloadFile(id)).rejects.toThrow("Alex's screen, which they keep on their own computers");
      await expect(cloud.request("POST", "/api/drive/import", { path: "me/x.png", fileId: id })).rejects.toThrow("no file with that id");
      expect((await (await as(luna)).downloadFile(id)).data.length).toBe(PNG.length);
    });

    it("in a check on a model picked later, and in what memory is made from", async () => {
      // the same agent whose replies may see it: its checks run on whatever small model there is
      const m = { ...asked, channelId: room };
      expect(hub.historyLine(m, luna, { model: null })).toContain(SCREEN_KEPT);
      expect(hub.historyLine(m, luna, at)).not.toContain(SCREEN_KEPT);
      hub.autoMemory.runFinished({ id: "r1", agentId: luna.id, channelId: room, threadId: null, triggerMessageId: bare.id, requestedBy: me, discussionId: null, phase: null, kind: null }, { reply: "It's right.", tools: ["task_update"], usedSkill: false });
      const pending = JSON.stringify([...(hub.autoMemory as unknown as { pending: Map<string, unknown> }).pending.values()]);
      expect(pending).toContain("Something private was left out");
      for (const s of secrets()) expect(pending).not.toContain(s);
    });

    it("anyone who lets any agent see it changes nothing", async () => {
      await set("any");
      expect(reads(asked, hub.store.agent(scout.id)!)).toBe(asked);
    });
  });
});
