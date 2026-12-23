import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HarnessAdapter, RunInput } from "@bubble-ai/adapters";
import { NodeDaemon } from "../src/daemon.ts";

let dir: string;
let daemon: NodeDaemon;
let sent: Array<Record<string, unknown>>;
let calls: string[];
let gate: Promise<void>;
let release: () => void;
let agentsGate: Promise<void> | null;

const adapter: HarnessAdapter = {
  id: "custom",
  label: "Fake",
  binary: "true",
  async run(input: RunInput) {
    calls.push(input.prompt);
    if (input.prompt === "first") await gate;
    return { finalText: `done ${input.prompt}`, sessionId: null };
  },
} as HarnessAdapter;

const run = (runId: string, prompt: string) => ({ runId, agentId: "a1", channelId: "c1", threadId: "t-" + runId, aside: true, bare: true, prompt });
const send = (m: unknown) => (daemon as unknown as { onMessage(m: unknown): Promise<void> }).onMessage(m);
const wait = async (fn: () => boolean) => {
  const end = Date.now() + 3000;
  while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  expect(fn()).toBe(true);
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-cancel-queued-"));
  sent = [];
  calls = [];
  agentsGate = null;
  gate = new Promise((r) => (release = r));
  daemon = new NodeDaemon({ hub: "http://127.0.0.1:1", token: "t", name: "box", dir, liveSessions: false, noPrepare: true } as never, () => {}, { custom: adapter });
  const d = daemon as unknown as Record<string, unknown>;
  d.send = (m: Record<string, unknown>) => void sent.push(m);
  d.api = {
    request: async () => {
      if (agentsGate) await agentsGate;
      return [{ id: "a1", handle: "dot", name: "Dot", harness: "custom", settings: {} }];
    },
  };
});

afterEach(async () => {
  release();
  await daemon.stop(200);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("cancelling a run that hasn't started", () => {
  it("a side question queued behind another in its lane never runs", async () => {
    await send({ type: "run", run: { ...run("r1", "first"), threadId: "t" } });
    await send({ type: "run", run: { ...run("r2", "second"), threadId: "t" } });
    await wait(() => calls.length === 1);
    await send({ type: "cancel", runId: "r2" });
    release();
    await wait(() => sent.some((m) => m.type === "run_failed" && m.runId === "r2"));
    await wait(() => sent.some((m) => m.type === "run_done" && m.runId === "r1"));
    expect(calls).toEqual(["first"]);
    expect(sent.filter((m) => m.type === "run_failed" && m.runId === "r2")).toEqual([expect.objectContaining({ error: "cancelled" })]);
    expect((daemon as unknown as { aborts: Map<string, unknown> }).aborts.size).toBe(0);
  });

  it("a run still getting ready (waiting on the hub's agent list) never reaches the harness", async () => {
    let open!: () => void;
    agentsGate = new Promise((r) => (open = r));
    await send({ type: "run", run: run("r3", "third") });
    await new Promise((r) => setTimeout(r, 20));
    await send({ type: "cancel", runId: "r3" });
    open();
    await wait(() => sent.some((m) => m.type === "run_failed" && m.runId === "r3"));
    expect(calls).toEqual([]);
    expect(sent.filter((m) => m.type === "run_failed" && m.runId === "r3")).toEqual([expect.objectContaining({ error: "cancelled" })]);
    expect(sent.some((m) => m.type === "run_done")).toBe(false);
  });
});
