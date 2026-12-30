#!/usr/bin/env node
// A tiny ACP agent that stays up, for the live-session tests. Its reply says which process
// answered, what it was asked before, and what its tools' run file said. Prompts: "hang" (waits for
// a cancel), "deaf" (ignores one), "crash" (dies mid-turn), "fail" (answers with an error).
// FAKE_ACP_PICTURES=1: it says it takes pictures in a prompt; the reply names the ones it got.
// FAKE_ACP_LOG: file each received method is appended to.
// FAKE_ACP_LOOKS: which time it's given its tools it looks at them (1 by default, 0 for never), when they're at an address.
import fs from "node:fs";
import readline from "node:readline";

const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const update = (sessionId, u) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: u } });
const say = (sessionId, text) => update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const history = [];
let tools = [];
let session = null;
let hanging = null;
let effort = "medium";
let total = 0;
let given = 0;
const looks = Number(process.env.FAKE_ACP_LOOKS ?? 1);
const askTools = async (s) => {
  const headers = { "content-type": "application/json", ...Object.fromEntries(s.headers.map((h) => [h.name, h.value])) };
  const ask = (method, params) => fetch(s.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json());
  await ask("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "fake", version: "1" } });
  return (await ask("tools/list")).result.tools.map((t) => t.name);
};

readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const m = JSON.parse(line);
  if (process.env.FAKE_ACP_LOG && m.method) fs.appendFileSync(process.env.FAKE_ACP_LOG, m.method + "\n");
  const reply = (result) => send({ jsonrpc: "2.0", id: m.id, result });
  switch (m.method) {
    case "initialize":
      return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, ...(process.env.FAKE_ACP_PICTURES ? { promptCapabilities: { image: true } } : {}) } });
    case "session/new":
    case "session/load":
      tools = m.params.mcpServers;
      if (m.method === "session/load" && !m.params.sessionId.startsWith("sess-")) return send({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "no such session" } });
      if (++given === looks) for (const t of tools) if (t.type === "http") t.found = await askTools(t);
      session = m.params.sessionId ?? `sess-${process.pid}`;
      return reply({ sessionId: session, configOptions: [{ id: "think", category: "thought_level", currentValue: "medium", options: [{ value: "low" }, { value: "medium" }, { value: "high" }] }] });
    case "session/set_config_option":
      if (m.params.configId === "think") effort = m.params.value;
      return reply({});
    case "session/cancel":
      if (!hanging) return;
      say(session, "LATE WORDS");
      hanging({ stopReason: "cancelled" });
      // and more once the turn is answered: nobody's by then
      setTimeout(() => say(session, "LATER STILL"), 50);
      hanging = null;
      return;
    case "session/prompt": {
      const text = m.params.prompt.find((b) => b.type === "text").text;
      const pictures = m.params.prompt.filter((b) => b.type === "image").map((b) => `${b.mimeType}:${b.data}`);
      history.push(text);
      if (text === "crash") return process.exit(1);
      if (text === "deaf") return;
      if (text === "hang") return void (hanging = reply);
      if (text === "fail") return send({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "overloaded" } });
      update(session, { sessionUpdate: "tool_call_update", toolCallId: "from-before", status: "completed", title: "old" });
      const file = tools[0]?.env?.find((e) => e.name === "BUBBLE_RUN_FILE")?.value;
      say(session, JSON.stringify({ pid: process.pid, history, session, effort, run: file ? fs.readFileSync(file, "utf8") : null, file, given, ...(pictures.length ? { pictures } : {}), found: Object.fromEntries(tools.filter((t) => t.found).map((t) => [t.name, t.found])) }));
      total += 100;
      return reply({ stopReason: "end_turn", usage: { totalTokens: total, inputTokens: total, outputTokens: 0 } });
    }
    default:
      if (m.id !== undefined) reply({});
  }
});
