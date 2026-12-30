import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { HarnessAdapter } from "@bubble-ai/adapters";
import { WispClient } from "@bubble-ai/sdk";
import { NodeDaemon } from "../../node/src/daemon.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

/** The real device daemon between the hub and an AI app: sub-agents go up, more words and stop come down. */

let dir: string;
let close: () => Promise<void>;
let daemon: NodeDaemon;
let owner: WispClient;
let hub: Hub;
let agent: { id: string };
let ran: { prompt: string; heard: string[]; stopped: boolean; end: () => void }[] = [];

const fake: HarnessAdapter = {
  id: "custom",
  label: "Fake",
  binary: "true",
  run(input, onEvent) {
    return new Promise((resolve, reject) => {
      const run = { prompt: input.prompt, heard: [] as string[], stopped: false, end: () => resolve({ finalText: `done: ${run.heard.join(", ")}`, sessionId: null }) };
      ran.push(run);
      input.signal?.addEventListener("abort", () => {
        run.stopped = true;
        reject(new Error("cancelled"));
      });
      onEvent({ type: "subagent", id: "s1", name: "scout", task: "look around", state: "working" });
      input.onSteerable?.(async (text) => {
        run.heard.push(text);
        return true;
      });
    });
  },
};

const until = async <T>(fn: () => T | undefined | false | null | Promise<T | undefined | false | null>, ms = 8000): Promise<T> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("timed out");
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-sessions-node-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  hub.sessions.progressMs = 40;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  const { node, token } = await owner.request("POST", "/api/nodes", { name: "box" });
  agent = await owner.request("POST", "/api/agents", { handle: "dot", name: "Dot", harness: "custom", nodeId: node.id });
  daemon = new NodeDaemon({ hub: url, token, name: "box", dir: path.join(dir, "node") }, () => {}, { custom: fake });
  daemon.start();
  await until(() => hub.isNodeOnline(node.id));
});

afterAll(async () => {
  await daemon.stop(1000);
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("a session through the device daemon", () => {
  it("shows the app's sub-agent, hands it more words, and a stop reaches it", async () => {
    const dm = hub.store.dmChannel(hub.store.agent(agent.id)!.workspaceId, (await owner.request("GET", "/api/me")).user.id, agent.id).id;
    await owner.send(dm, "go and look");
    const id = `${agent.id}~${dm}~`;
    const s = await until(async () => {
      const s = (await owner.sessions()).sessions.find((x) => x.id === id);
      return s?.steerable && s.subAgents.length ? s : undefined;
    });
    expect(s.subAgents).toEqual([expect.objectContaining({ name: "scout", task: "look around", state: "working" })]);
    expect(await owner.sendToSession(id, "check the basement too")).toMatchObject({ delivery: "added" });
    const run = ran.find((r) => r.prompt.includes("go and look"))!;
    expect(run.heard).toEqual(["check the basement too"]);
    expect(await owner.stopSession(id)).toMatchObject({ stopped: 1 });
    await until(() => run.stopped);
    expect((await owner.session(id)).session).toMatchObject({ state: "stopped", steerable: false, subAgents: [{ state: "stopped" }] });
  }, 20_000);

  it("does a new session at the same time as the main chat, and what's in one lane in turn", async () => {
    const dm = hub.store.dmChannel(hub.store.agent(agent.id)!.workspaceId, (await owner.request("GET", "/api/me")).user.id, agent.id).id;
    const on = (words: string) => ran.find((r) => r.prompt.includes(`:\n${words}`));
    await owner.send(dm, "plan the order");
    await until(() => on("plan the order"));
    const { threadId } = await owner.request("POST", `/api/agents/${agent.id}/sessions`, { text: "make the poster" });
    // both are going, neither has ended
    const poster = await until(() => on("make the poster"));
    expect((await owner.sessions({ agent: agent.id })).sessions.filter((s) => s.state === "working")).toHaveLength(2);
    // more for the same session waits for it, not for the other
    await owner.request("POST", `/api/channels/${dm}/messages`, { body: "and a flyer", threadId });
    await new Promise((r) => setTimeout(r, 300));
    expect(on("and a flyer")).toBeUndefined();
    poster.end();
    const flyer = await until(() => on("and a flyer"));
    expect(on("plan the order")!.stopped).toBe(false);
    flyer.end();
    on("plan the order")!.end();
    await until(async () => (await owner.sessions({ agent: agent.id })).sessions.every((s) => s.state !== "working"));
  }, 20_000);
});
