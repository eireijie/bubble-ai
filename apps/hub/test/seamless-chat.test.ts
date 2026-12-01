import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { HarnessAdapter, RunInput } from "@bubble-ai/adapters";
import type { ClientEvent } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { NodeDaemon } from "../../node/src/daemon.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

// The 2026-11-30 chat test (docs/feature-test/results/chat.md): three quick follow-ups got four
// full answers (C2), an edit never got a new one and a thread lost the chat (C3), and unread
// stayed on the other screen (C6).

let dir: string;
let close: () => Promise<void>;
let daemon: NodeDaemon;
let owner: WispClient;
let hub: Hub;
let agentId: string;
let me: string;
const calls: RunInput[] = [];
/** Held runs wait here until the test lets them finish. */
let gate: Promise<void> | null = null;
let reply: (input: RunInput) => string = () => "ok";

const fake: HarnessAdapter = {
  id: "custom",
  label: "Fake",
  binary: "true",
  async run(input, onEvent) {
    calls.push(input);
    onEvent({ type: "session", id: `sess-${calls.length}` });
    onEvent({ type: "text", text: "Writing…" });
    if (gate) await gate;
    return { finalText: reply(input), sessionId: `sess-${calls.length}` };
  },
};

const waitFor = async <T>(fn: () => Promise<T | undefined> | T | undefined, ms = 30_000): Promise<T> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out");
};
const idle = () => waitFor(() => !hub.store.db.prepare("SELECT 1 FROM runs WHERE status IN ('queued','running')").get() || undefined);
const dm = () => hub.store.dmChannel(hub.store.agent(agentId)!.workspaceId, me, agentId);
const send = (body: string, extra: Record<string, unknown> = {}) => owner.request<{ id: string; createdAt: string }>("POST", `/api/channels/${dm().id}/messages`, { body, ...extra });
const agentReplies = () => hub.store.messages(dm().id, { limit: 200 }).filter((m) => m.author.kind === "agent");

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-seamless-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  hub.push.send = async () => {};
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Alex", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  const { node, token } = await owner.request("POST", "/api/nodes", { name: "box" });
  me = (hub.store.db.prepare("SELECT id FROM users").get() as { id: string }).id;
  agentId = (await owner.request("POST", "/api/agents", { handle: "larry", name: "Larry", harness: "custom", nodeId: node.id })).id;
  daemon = new NodeDaemon({ hub: url, token, name: "box", dir: path.join(dir, "node") }, () => {}, { custom: fake });
  daemon.start();
  await waitFor(async () => (await owner.agents()).find((a) => a.status === "online"));
  // its hello (a greeting run) is out of the way first
  await idle();
}, 180_000);

afterAll(async () => {
  daemon?.stop();
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("follow-ups sent while it's answering", () => {
  it("are answered once, together, in one next run (not one answer each)", async () => {
    let release!: () => void;
    gate = new Promise((r) => (release = r));
    reply = (input) => (input.prompt.includes("robot") ? "Title: Unit 7. A short robot story." : "A long baker story.");
    const before = calls.length;
    const repliesBefore = agentReplies().length;
    await send("Write a 250-word story about a baker in a mountain village.");
    await waitFor(() => calls.length > before || undefined);
    // three more while it's still writing the first
    await send("Actually, make the baker a robot.");
    await send("Keep it under 120 words.");
    await send("And give it a title.");
    // nothing new goes to the device while the first answer is on its way
    await new Promise((r) => setTimeout(r, 300));
    expect(calls.length).toBe(before + 1);
    gate = null;
    release();
    await idle();
    // two runs and two answers, not four
    expect(calls.length).toBe(before + 2);
    expect(agentReplies().length).toBe(repliesBefore + 2);
    // the new part of its prompt (what came before is the conversation so far)
    const next = calls.at(-1)!.prompt.slice(calls.at(-1)!.prompt.indexOf("New messages from"));
    expect(next).toContain("sent one after another while you were busy");
    expect(next).toMatch(/make the baker a robot[\s\S]*Keep it under 120 words[\s\S]*And give it a title/);
    expect(next).not.toContain("mountain village");
    // one run took all three: the newest is its trigger, the other two folded in
    const run = hub.store.db.prepare("SELECT extra_json FROM runs WHERE kind IS NULL ORDER BY created_at DESC LIMIT 1").get() as { extra_json: string };
    expect(JSON.parse(run.extra_json).folded).toHaveLength(2);
  });

  it("a message after the answer landed starts its own run as before", async () => {
    const before = calls.length;
    reply = () => "Sure.";
    await send("Thanks!");
    await idle();
    expect(calls.length).toBe(before + 1);
    expect(calls.at(-1)!.prompt).toContain("New message from");
    expect(calls.at(-1)!.prompt).not.toContain("while you were busy");
  });
});

describe("an edited message", () => {
  it("is answered again as it now reads, and the answer quotes it", async () => {
    reply = (input) => (input.prompt.includes("17 times 24") ? "408" : "391");
    const asked = await send("What's 17 times 23? Just the number.");
    await idle();
    expect(agentReplies().at(-1)!.body).toBe("391");
    const before = calls.length;
    await owner.request("PATCH", `/api/messages/${asked.id}`, { body: "What's 17 times 24? Just the number." });
    await idle();
    expect(calls.length).toBe(before + 1);
    expect(calls.at(-1)!.prompt).toContain("changed a message you already answered");
    expect(calls.at(-1)!.prompt).toContain(`It used to say: "What's 17 times 23? Just the number."`);
    const answer = agentReplies().at(-1)!;
    expect(answer.body).toBe("408");
    expect(hub.store.withReplyQuote(answer).replyTo?.id).toBe(asked.id);
  });

  it("isn't asked again when it's an older message (the chat moved on)", async () => {
    reply = () => "Noted.";
    const old = await send("My favourite colour is green.");
    await idle();
    await send("What's the weather like?");
    await idle();
    const before = calls.length;
    await owner.request("PATCH", `/api/messages/${old.id}`, { body: "My favourite colour is blue." });
    await new Promise((r) => setTimeout(r, 300));
    await idle();
    expect(calls.length).toBe(before);
  });

  it("isn't asked again for the same words", async () => {
    reply = () => "Hi.";
    const hi = await send("Hello there");
    await idle();
    const before = calls.length;
    await owner.request("PATCH", `/api/messages/${hi.id}`, { body: "Hello there " });
    await new Promise((r) => setTimeout(r, 300));
    expect(calls.length).toBe(before);
  });
});

describe("a thread", () => {
  it("gets the main chat up to where it started, and the quote its first message replied to", async () => {
    reply = (input) => (input.prompt.includes("Double") ? "782" : "391");
    await send("What's 17 times 23? Just the number.");
    await idle();
    const answer = agentReplies().at(-1)!;
    const doubled = await send("Double that number.", { replyToId: answer.id });
    await idle();
    reply = () => "391 × 2 = 782.";
    const before = calls.length;
    const inThread = await send("Explain how you got that, step by step.", { threadId: doubled.id });
    await idle();
    expect(calls.length).toBe(before + 1);
    // the thread starts a session of its own, so it's sent the conversation it came from
    const parts = await hub.buildRunParts(agentId, dm().id, doubled.id, inThread.id);
    expect(parts.context).toContain("In the main chat, before it started:");
    expect(parts.context).toContain("What's 17 times 23?");
    expect(parts.context).toMatch(/Double that number\. \(replying to @larry: "391"\)/);
    expect(parts.prompt).toContain("Explain how you got that");
  });
});

describe("reading a chat on one screen", () => {
  it("tells your other screens (and only yours) it's read", async () => {
    const heard: { event: ClientEvent; only?: (userId: string) => boolean }[] = [];
    const real = hub.broadcast.bind(hub);
    hub.broadcast = (workspaceId, event, only) => {
      heard.push({ event, only });
      return real(workspaceId, event, only);
    };
    try {
      await owner.request("POST", `/api/channels/${dm().id}/read`, {});
      const read = heard.find((h) => h.event.type === "read");
      expect(read?.event).toMatchObject({ type: "read", channelId: dm().id });
      expect(read?.only?.(me)).toBe(true);
      expect(read?.only?.("usr_someone_else")).toBe(false);
    } finally {
      hub.broadcast = real;
    }
  });
});
