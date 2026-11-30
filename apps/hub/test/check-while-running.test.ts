import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { HarnessAdapter, RunInput } from "@bubble-ai/adapters";
import { WispClient } from "@bubble-ai/sdk";
import { NodeDaemon } from "../../node/src/daemon.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

let dir: string;
let close: () => Promise<void>;
let daemon: NodeDaemon;
let owner: WispClient;
let hub: Hub;
let agentId: string;
const calls: RunInput[] = [];
let checkAnswer: Promise<string> | undefined;
const isCheck = (input: RunInput) => input.prompt.includes("Is this asked for?");

// the agent's own run makes a call that needs a check, and waits for the check's answer before it finishes:
// like a harness waiting on a tool call the action gate is checking
const fake: HarnessAdapter = {
  id: "custom",
  label: "Fake",
  binary: "true",
  async run(input) {
    calls.push(input);
    if (isCheck(input)) return { finalText: `{"run": true, "source": 1, "sentence": "x"}`, sessionId: null };
    const agent = hub.store.agent(agentId)!;
    checkAnswer = hub.gate.harnessChecker(agent, "Is this asked for?", null);
    return { finalText: `checked: ${await checkAnswer}`, sessionId: null };
  },
};

const waitFor = async <T>(fn: () => Promise<T | undefined> | T | undefined, ms = 8000): Promise<T> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out");
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-check-running-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  const { node, token } = await owner.request("POST", "/api/nodes", { name: "box" });
  agentId = (await owner.request("POST", "/api/agents", { handle: "dot", name: "Dot", harness: "custom", nodeId: node.id, greet: "later" })).id;
  daemon = new NodeDaemon({ hub: url, token, name: "box", dir: path.join(dir, "node") }, () => {}, { custom: fake });
  daemon.start();
  await waitFor(async () => (await owner.agents()).find((a) => a.id === agentId && a.status !== "offline"));
});

afterAll(async () => {
  daemon.stop();
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("an action check while the agent's own run waits on it", () => {
  it("runs on the device right away instead of queueing behind that run", async () => {
    const dm = await owner.request("POST", `/api/dm/${agentId}`);
    await owner.send(dm.id, "email Bob");
    // the check answers within seconds, so the agent's run finishes with it (it used to wait for the check timeout)
    const reply = await waitFor(() => hub.store.messages(dm.id).find((m) => m.body.startsWith("checked:")));
    expect(reply.body).toContain('"run": true');
    expect(calls.filter(isCheck)).toHaveLength(1);
    expect(calls.filter((c) => !isCheck(c))).toHaveLength(1);
  }, 20_000);
});
