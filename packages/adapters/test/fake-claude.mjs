#!/usr/bin/env node
// A tiny stand-in for `claude -p --input-format stream-json --output-format stream-json` for tests.
// Each user message gets one turn: init, streamed text, assistant message, result. The reply text is
// JSON: { pid, turn, heard, history, resume, model, run } so tests can see which process answered,
// what it remembers, and which run Bubble AI's tools would name (from BUBBLE_RUN_FILE in the MCP config).
// Messages: "crash" exits mid-turn; "hang" waits for an interrupt; "ask" asks the host to approve a tool;
// "fail" ends the turn with an error result; "bg" starts a background sub-agent, ends with a result, then
// finishes it and says more with a second result (as Claude Code does); "bg-hang" never finishes it. FAKE_CLAUDE_LOG: file to append "start <pid> <args>" to.
// A message with pictures is answered with { heard, pictures: [mime:length], ... }. FAKE_CLAUDE_PICTURES=refused plays
// Claude Code when the API turns a picture down: it says so in a message of its own, then answers without it;
// =broken ends the turn with the API's error instead.
import fs from "node:fs";
import readline from "node:readline";

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const resume = flag("--resume") ?? null;
const model = flag("--model") ?? null;
const sessionId = resume ?? `sess-${process.pid}`;
if (process.env.FAKE_CLAUDE_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, `start ${process.pid} ${JSON.stringify(args)}\n`);
if (!args.includes("--input-format")) {
  console.error("fake claude: expected --input-format stream-json");
  process.exit(2);
}
if (resume === "gone") {
  console.error("No conversation found with session ID: gone");
  process.exit(1);
}

const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const runFile = () => {
  try {
    const cfg = JSON.parse(fs.readFileSync(flag("--mcp-config"), "utf8"));
    const f = cfg.mcpServers?.wisp?.env?.BUBBLE_RUN_FILE;
    return f ? fs.readFileSync(f, "utf8") : null;
  } catch {
    return null;
  }
};

let turn = 0;
const history = [];
let waiting = null; // a turn waiting for an interrupt or a control response
process.stdout.write("fake claude banner, not json\n");

const finish = (text, extra = {}) => {
  const id = `msg-${process.pid}-${turn}`;
  send({ type: "stream_event", event: { type: "message_start", message: { id } } });
  send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
  send({ type: "assistant", message: { id, model: "claude-haiku", content: [{ type: "text", text }], usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 } } });
  send({ type: "result", subtype: "success", is_error: false, result: text, session_id: sessionId, usage: { input_tokens: 10, output_tokens: 5 }, modelUsage: { "claude-haiku": { contextWindow: 200000 } }, ...extra });
};

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type === "control_request" && m.request?.subtype === "interrupt") {
    send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: {} } });
    if (waiting?.kind === "hang") {
      waiting = null;
      send({ type: "result", subtype: "error_during_execution", is_error: true, result: "", session_id: sessionId });
    }
    return;
  }
  if (m.type === "control_response") {
    if (waiting?.kind === "ask" && m.response?.request_id === waiting.id) {
      waiting = null;
      finish(`approval:${m.response.response?.behavior}`);
    }
    return;
  }
  if (m.type !== "user") return;
  const blocks = Array.isArray(m.message.content) ? m.message.content : null;
  const heard = blocks ? blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n") : m.message.content;
  const pictures = (blocks ?? []).filter((b) => b.type === "image").map((b) => `${b.source.media_type}:${b.source.data}`);
  turn++;
  send({ type: "system", subtype: "init", session_id: sessionId, cwd: process.cwd(), slash_commands: ["compact", "review"], tools: [] });
  if (heard === "crash") {
    console.error("fake claude crashed");
    process.exit(3);
  }
  if (heard === "hang") {
    waiting = { kind: "hang" };
    return;
  }
  if (heard === "ask") {
    waiting = { kind: "ask", id: `ask-${turn}` };
    send({ type: "control_request", request_id: waiting.id, request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } });
    return;
  }
  if (heard === "bg" || heard === "bg-hang") {
    send({ type: "assistant", message: { id: `a-${turn}`, content: [{ type: "tool_use", id: "toolu_bg", name: "Agent", input: { subagent_type: "general-purpose", description: "wait a bit", run_in_background: true } }] } });
    send({ type: "system", subtype: "task_started", task_id: "task_1", tool_use_id: "toolu_bg", subagent_type: "general-purpose", description: "wait a bit", task_type: "local_agent", is_backgrounded: true });
    send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_bg", content: "Async agent launched successfully." }] }, parent_tool_use_id: null });
    finish("Launched.");
    if (heard === "bg-hang") return;
    setTimeout(() => {
      send({ type: "assistant", message: { id: `c-${turn}`, content: [{ type: "text", text: "KIWI" }] }, parent_tool_use_id: "toolu_bg" });
      send({ type: "system", subtype: "task_notification", task_id: "task_1", tool_use_id: "toolu_bg", status: "completed", usage: { total_tokens: 42 } });
      turn++;
      finish("The background agent returned KIWI.");
    }, 150);
    return;
  }
  if (heard === "fail") {
    send({ type: "result", subtype: "success", is_error: true, result: "API Error: overloaded", session_id: sessionId });
    return;
  }
  if (pictures.length && process.env.FAKE_CLAUDE_PICTURES) {
    const refusal = "API Error: 400 this model does not support image input";
    send({ type: "assistant", message: { id: `r-${turn}`, model: "<synthetic>", content: [{ type: "text", text: refusal }] } });
    if (process.env.FAKE_CLAUDE_PICTURES === "broken") return send({ type: "result", subtype: "success", is_error: true, result: refusal, session_id: sessionId });
  }
  history.push(heard);
  finish(JSON.stringify({ pid: process.pid, turn, heard, history, resume, model, run: runFile(), ...(blocks ? { pictures, last: blocks.at(-1).type } : {}) }));
});
