import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

/**
 * An agent that couldn't answer because its app was signed out picks the message up by itself once
 * someone signs it in. A fake device stands in for the computer, so each event comes when the test says.
 */

let dir: string, url: string, hub: Hub, owner: string, ws: string, ownerId: string, nodeId: string;
let close: () => Promise<void>;
let socket: WebSocket;
const got: any[] = [];
/** what the device says about a sign-in under way */
let login = { status: "running", account: "default" };

const until = async <T,>(fn: () => T | undefined | null | false, ms = 5000): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 15))) {
    const v = fn();
    if (v) return v;
  }
  throw new Error("timed out");
};
const pause = () => new Promise((r) => setTimeout(r, 150));
const send = (msg: unknown) => socket.send(JSON.stringify(msg));
const json = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(url + p, { method, headers: { authorization: `Bearer ${owner}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: (await res.json().catch(() => null)) as any };
};
const runsOf = (words: string) => got.filter((m) => m.type === "run" && m.run.prompt.includes(words)).map((m) => m.run);
const catalog = (signedIn: boolean, agentAccounts: Record<string, string> = {}) =>
  send({ type: "catalog", catalog: [{ harness: "claude-code", version: null, models: [], efforts: [], accounts: { default: signedIn, work: true }, agentAccounts }] });
const signIn = async (account = "default") => {
  login = { status: "done", account };
  return json("POST", `/api/nodes/${nodeId}/harness-accounts/claude-code`, { op: "login_status", loginId: "l1" });
};

const SIGNED_OUT = "Failed to authenticate: OAuth session expired and could not be refreshed";
let n = 0;
/** An agent that was asked something and couldn't answer: its app says so as if it were its reply. */
async function stuck(words: string, o: { error?: string; steps?: unknown[] } = {}) {
  const a = (await json("POST", "/api/agents", { handle: `c${++n}`, name: `C${n}`, harness: "claude-code", nodeId })).data as { id: string };
  const dm = hub.store.dmChannel(ws, ownerId, a.id).id;
  await json("POST", `/api/channels/${dm}/messages`, { body: words });
  const run = await until(() => runsOf(words)[0]);
  for (const event of o.steps ?? [{ type: "text", text: "Failed to authenticate" }]) send({ type: "run_event", runId: run.runId, event });
  send({ type: "run_failed", runId: run.runId, error: o.error ?? SIGNED_OUT });
  await until(() => hub.store.run(run.runId)?.status === "failed");
  return { agentId: a.id, dm, runId: run.runId as string };
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-signed-in-again-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  owner = "";
  const setup = (await json("POST", "/api/setup", { email: "me@example.com", name: "Me", password: "password123", features: "everything" })).data;
  owner = setup.token;
  ws = setup.workspace.id;
  ownerId = (await json("GET", "/api/me")).data.user.id;
  await json("PUT", "/api/agent-policy", { maxRunsPerMinute: 1000 });
  const made = (await json("POST", "/api/nodes", { name: "box" })).data;
  nodeId = made.node.id;
  socket = new WebSocket(url.replace("http", "ws") + "/ws/node", { headers: { authorization: `Bearer ${made.token}` } });
  await new Promise<void>((resolve, reject) => {
    socket.on("error", reject);
    socket.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      got.push(msg);
      if (msg.type === "welcome") resolve();
      if (msg.type === "harness_account") send({ type: "result", requestId: msg.requestId, ok: true, result: { id: "l1", harness: "claude-code", output: "", ...login } });
    });
  });
  send({ type: "hello", nodeName: "box", agents: [] });
  await until(() => hub.isNodeOnline(nodeId));
  catalog(true);
});
afterAll(async () => {
  socket.close();
  await close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("after signing in", () => {
  it("answers the message it couldn't, though the computer thought it was signed in all along", async () => {
    const { dm, runId } = await stuck("find me some podcasts");
    expect((await signIn()).data).toMatchObject({ status: "done" });
    const again = await until(() => runsOf("find me some podcasts")[1]);
    expect(again.runId).not.toBe(runId);
    // asking about the finished sign-in again (another window) starts nothing twice
    await signIn();
    await pause();
    expect(runsOf("find me some podcasts")).toHaveLength(2);
    send({ type: "run_done", runId: again.runId, finalText: "Here are five." });
    await until(() => hub.store.run(again.runId)?.status === "done");
    const chat = hub.store.messages(dm, { limit: 20 });
    expect(chat.filter((m) => m.author.kind === "user")).toHaveLength(1);
    expect(chat.some((m) => m.body === "Here are five.")).toBe(true);
    await until(() => !hub.store.messages(dm, { limit: 20 }).some((m) => m.parts.some((p) => p.type === "run_failed")));
  });

  it("does the same when only the computer says it's signed in now, but just once", async () => {
    catalog(false);
    await until(() => hub.store.nodeCatalog(nodeId)[0]?.accounts?.default === false);
    await stuck("what's on today");
    catalog(true);
    const again = await until(() => runsOf("what's on today")[1]);
    // the sign-in didn't really work: it fails again, and the computer changing its mind doesn't keep it going round
    send({ type: "run_failed", runId: again.runId, error: SIGNED_OUT });
    await until(() => hub.store.run(again.runId)?.status === "failed");
    catalog(false);
    catalog(true);
    await pause();
    expect(runsOf("what's on today")).toHaveLength(2);
    // a person signing in properly is worth another go
    await signIn();
    await until(() => runsOf("what's on today")[2]);
  });

  it("leaves what it may already have half done to the person", async () => {
    const { runId } = await stuck("email the invoice", { steps: [{ type: "tool_call", id: "t1", name: "Bash", input: { command: "send" } }] });
    await until(() => hub.sessions.didSomething(runId));
    await signIn();
    await pause();
    expect(runsOf("email the invoice")).toHaveLength(1);
    expect((await json("POST", `/api/runs/${runId}/retry`)).status).toBe(200);
    await until(() => runsOf("email the invoice")[1]);
  });

  it("only takes up what failed for that, lately, and is still the last thing in the chat", async () => {
    await stuck("other trouble", { error: "The model is overloaded" });
    const old = await stuck("from this morning");
    hub.store.db.prepare("UPDATE runs SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 2 * 3_600_000).toISOString(), old.runId);
    const moved = await stuck("never mind that one");
    await json("POST", `/api/channels/${moved.dm}/messages`, { body: "the newer question" });
    const newer = await until(() => runsOf("the newer question")[0]);
    send({ type: "run_done", runId: newer.runId, finalText: "ok" });
    await until(() => hub.store.run(newer.runId)?.status === "done");
    await signIn();
    await pause();
    expect(runsOf("other trouble")).toHaveLength(1);
    expect(runsOf("from this morning")).toHaveLength(1);
    expect(got.filter((m) => m.type === "run" && m.run.agentId === moved.agentId)).toHaveLength(2);
  });

  it("is only about the account that was signed in", async () => {
    const { agentId } = await stuck("on the work account");
    catalog(true, { [agentId]: "work" });
    await until(() => hub.store.nodeCatalog(nodeId)[0]?.agentAccounts?.[agentId] === "work");
    await signIn("default");
    await pause();
    expect(runsOf("on the work account")).toHaveLength(1);
    await signIn("work");
    await until(() => runsOf("on the work account")[1]);
  });
});
