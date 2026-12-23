import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import { isSideQuestion, SIDE_QUESTION } from "../src/hub.ts";
import { runLane } from "../../node/src/daemon.ts";

// A voice call keeps talking while an agent's long work goes on: what the person says meanwhile is
// a side question, answered in its own thread (its own reply queue and harness session) beside it.
let built: Awaited<ReturnType<typeof buildHub>>, dir: string, owner: string;
async function api(method: "GET" | "POST" | "PATCH", url: string, body?: object, token = owner) {
  return built.app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload: body });
}
const run = (messageId: string) => built.hub.store.db.prepare("SELECT id, status, thread_id AS threadId FROM runs WHERE trigger_message_id = ?").get(messageId) as { id: string; status: string; threadId: string | null } | undefined;
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-voice-aside-"));
  built = await buildHub({ dataDir: dir, setupCode: false });
  owner = (await api("POST", "/api/setup", { email: "me@example.com", name: "Me", password: "password123", features: "everything", workspaceName: "Lab" }, "")).json().token;
});
afterAll(async () => { await built.app.close(); await fs.rm(dir, { recursive: true, force: true }); });

async function dmWith(handle: string) {
  const agent = (await api("POST", "/api/agents", { handle, name: handle, harness: "custom" })).json() as { id: string };
  const dm = (await api("POST", `/api/dm/${agent.id}`)).json() as { id: string };
  return { agent, dm };
}

describe("side questions on a call", () => {
  it("are marked, and answered in their own thread instead of waiting behind the work", async () => {
    const { dm } = await dmWith("sorter");
    const work = (await api("POST", `/api/channels/${dm.id}/messages`, { body: "Sort every photo", voice: true })).json();
    expect(run(work.id)?.threadId).toBeNull();
    const aside = (await api("POST", `/api/channels/${dm.id}/messages`, { body: "What's the weather like", voice: true, aside: true })).json();
    expect(aside.parts).toContainEqual({ type: "status", text: "Voice message" });
    expect(aside.parts).toContainEqual({ type: "status", text: SIDE_QUESTION });
    expect(isSideQuestion(aside)).toBe(true);
    // its own reply: not folded into the work's, and in a thread under the question
    expect(run(aside.id)).toMatchObject({ threadId: aside.id });
    expect(run(aside.id)!.id).not.toBe(run(work.id)!.id);
  });
  it("is only a side question when spoken, by a person, at the top of the chat", async () => {
    const { dm } = await dmWith("plain");
    const typed = (await api("POST", `/api/channels/${dm.id}/messages`, { body: "typed aside", aside: true })).json();
    expect(isSideQuestion(typed)).toBe(false);
    expect(typed.parts).not.toContainEqual({ type: "status", text: SIDE_QUESTION });
    const root = (await api("POST", `/api/channels/${dm.id}/messages`, { body: "root" })).json();
    const inThread = (await api("POST", `/api/channels/${dm.id}/messages`, { body: "in a thread", voice: true, aside: true, threadId: root.id })).json();
    expect(isSideQuestion(inThread)).toBe(false);
    expect((await api("POST", `/api/channels/${dm.id}/messages`, { body: "x", voice: true, aside: "yes" })).statusCode).toBe(400);
  });
  it("tells the agent its longer work goes on and not to redo it; a plain voice message isn't told that", async () => {
    const { agent, dm } = await dmWith("painter");
    const work = (await api("POST", `/api/channels/${dm.id}/messages`, { body: "Repaint the whole site", voice: true })).json();
    built.hub.store.setRunStatus(run(work.id)!.id, "running");
    const aside = (await api("POST", `/api/channels/${dm.id}/messages`, { body: "How long will that take", voice: true, aside: true })).json();
    const prompt = await built.hub.buildPrompt(agent.id, dm.id, aside.id, aside.id);
    expect(prompt).toContain("You're on a voice call");
    expect(prompt).toContain('your work on "Repaint the whole site" keeps running');
    expect(prompt).toContain("Don't start that work again");
    const plain = (await api("POST", `/api/channels/${dm.id}/messages`, { body: "Another thing", voice: true })).json();
    expect(await built.hub.buildPrompt(agent.id, dm.id, null, plain.id)).not.toContain("keeps running");
  });
  it("stopping a side question can leave the background work running", async () => {
    const { agent, dm } = await dmWith("keeper");
    const work = (await api("POST", `/api/channels/${dm.id}/messages`, { body: "Back up the laptop", voice: true })).json();
    const aside = (await api("POST", `/api/channels/${dm.id}/messages`, { body: "Is it raining", voice: true, aside: true })).json();
    const background = run(work.id)!.id;
    const res = await api("POST", "/api/voice/stop", { agentId: agent.id, channelId: dm.id, messageIds: [work.id, aside.id], keep: [background] });
    expect(res.json()).toEqual({ stopped: 1 });
    expect(run(work.id)!.status).not.toBe("cancelled");
    expect(run(aside.id)!.status).toBe("cancelled");
    // without `keep` everything the call started stops
    expect((await api("POST", "/api/voice/stop", { agentId: agent.id, channelId: dm.id, messageIds: [work.id, aside.id] })).json()).toEqual({ stopped: 1 });
    expect(run(work.id)!.status).toBe("cancelled");
    expect((await api("POST", "/api/voice/stop", { agentId: agent.id, channelId: dm.id, keep: Array.from({ length: 21 }, (_, i) => `r${i}`) })).statusCode).toBe(400);
  });
});

describe("the device's side lane", () => {
  it("runs a side question in a thread beside the agent's work, everything else in the agent's one queue", () => {
    expect(runLane({ agentId: "a1", threadId: null })).toBe("a1");
    expect(runLane({ agentId: "a1", threadId: "t1" })).toBe("a1");
    expect(runLane({ agentId: "a1", threadId: "t1", aside: true })).toBe("a1:aside");
    // with no thread of its own it would share the work's harness session: it waits its turn
    expect(runLane({ agentId: "a1", threadId: null, aside: true })).toBe("a1");
  });
});
