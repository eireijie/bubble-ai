#!/usr/bin/env node
// An ACP agent that does what the newest message tells it, for full-access.test.ts:
//   RUN <shell command>        runs it itself, asking nobody, and replies with how it went
//   ASK <task>                 asks for full access through Bubble AI, as its own tool would
//   WAIT                       works until it's stopped
//   LATER <shell command>      runs it once it's told it has full access
import { spawnSync } from "node:child_process";
import readline from "node:readline";

const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
let env = {};
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const m = JSON.parse(line);
  if (!m.method) return;
  const reply = (result) => m.id !== undefined && send({ jsonrpc: "2.0", id: m.id, result });
  if (m.method === "initialize") return reply({ protocolVersion: 1, agentCapabilities: {} });
  if (m.method === "session/new") {
    for (const v of m.params.mcpServers.find((s) => s.name === "wisp")?.env ?? []) env[v.name] = v.value;
    return reply({ sessionId: "s" });
  }
  if (m.method !== "session/prompt") return reply({});
  const text = m.params.prompt[0].text;
  const say = (t) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } } } });
  const run = (c) => say(spawnSync("/bin/sh", ["-c", c]).status === 0 ? "done" : "refused");
  // the newest instruction in what it was sent
  const last = [...text.matchAll(/\b(RUN|ASK|WAIT|LATER|Yes: you have full access)\b([^\n]*)/g)].filter((x) => x[1] !== "LATER").pop();
  const later = [...text.matchAll(/\bLATER ([^\n]*)/g)].pop()?.[1];
  if (last?.[1] === "WAIT") return; // never answers
  if (last?.[1] === "ASK") {
    const r = await fetch(`${env.BUBBLE_URL}/api/full-access`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${env.BUBBLE_TOKEN}`, "x-wisp-run": env.BUBBLE_RUN }, body: JSON.stringify({ say: "I need more here.", task: last[2].trim() }) });
    if (!r.ok) say(`asking failed: ${(await r.json()).error}`);
  } else if (last?.[1] === "RUN") run(last[2].trim());
  else if (last && later) run(later);
  reply({ stopReason: "end_turn" });
});
