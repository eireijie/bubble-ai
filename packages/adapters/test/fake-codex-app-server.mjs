#!/usr/bin/env node
// A stand-in for `codex app-server`: answers initialize, thread/start (or resume) and turn/start,
// then plays a turn as notifications: a line of commentary, a tool that returns a picture, a
// command, and the answer in pieces. FAKE_CODEX_MODE=no-server exits like a Codex without one.
import fs from "node:fs";
import readline from "node:readline";

// FAKE_CODEX_REFUSES=a,b: those models aren't this account's; the one asked for is `-c model="x"`, else the config's
const refuses = (process.env.FAKE_CODEX_REFUSES ?? "").split(",").filter(Boolean);
if (process.argv[2] === "debug" && refuses.length) {
  process.stdout.write(JSON.stringify({ models: [["gpt-c", 3], ["gpt-b", 1], ["gpt-hidden", 0], ["gpt-a", 2]].map(([slug, priority]) => ({ slug, priority, display_name: slug.toUpperCase(), visibility: slug === "gpt-hidden" ? "hide" : "list" })) }));
  process.exit(0);
}
const asked = process.argv.map((a) => /^model="(.+)"$/.exec(a)?.[1]).find(Boolean) ?? process.env.FAKE_CODEX_DEFAULT;
if (process.argv[2] !== "app-server" || process.env.FAKE_CODEX_MODE === "no-server") {
  process.stderr.write(`error: unrecognized subcommand '${process.argv[2]}'\n`);
  process.exit(2);
}
const send = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const note = (method, params) => send({ method, params });
const thread = process.env.FAKE_CODEX_THREAD ?? "thr_1";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return send({ id: m.id, result: { userAgent: "fake" } });
  if (m.method === "thread/start" || m.method === "thread/resume") {
    // FAKE_CODEX_SAVE=file: what the thread was started with, for a test to read
    if (process.env.FAKE_CODEX_SAVE) fs.writeFileSync(process.env.FAKE_CODEX_SAVE, JSON.stringify(m.params));
    if (process.env.FAKE_CODEX_ARGS) send({ method: "fake/args", params: { argv: process.argv.slice(2), params: m.params } });
    send({ id: m.id, result: { thread: { id: m.params.threadId ?? thread } } });
    if (m.method === "thread/start") note("thread/started", { thread: { id: thread } });
    return;
  }
  // FAKE_CODEX_MODE=steer: the turn waits for more words, then answers with them
  if (m.method === "turn/steer") {
    if (m.params.expectedTurnId !== "turn_1") return send({ id: m.id, error: { message: "no such turn" } });
    send({ id: m.id, result: { turnId: "turn_1" } });
    const t = { threadId: thread, turnId: "turn_1" };
    note("item/completed", { ...t, item: { type: "agentMessage", id: "s1", text: `Heard: ${m.params.input[0].text}` } });
    note("turn/completed", { threadId: thread, turn: { id: "turn_1", status: "completed", error: null } });
    return;
  }
  if (m.method === "turn/start") {
    // FAKE_CODEX_MODE=pictures: says what it was given; =no-pictures: a turn with a picture can't start
    const mode = process.env.FAKE_CODEX_MODE;
    const pictures = m.params.input.filter((i) => i.type === "image").map((i) => i.url);
    if (mode === "no-pictures" && pictures.length) return send({ id: m.id, error: { code: -32602, message: "unknown input type: image" } });
    if (mode === "pictures" || mode === "no-pictures") {
      send({ id: m.id, result: { turn: { id: "turn_1", status: "inProgress" } } });
      note("item/completed", { threadId: thread, turnId: "turn_1", item: { type: "agentMessage", id: "p1", text: JSON.stringify({ pictures, order: m.params.input.map((i) => i.type), said: m.params.input.find((i) => i.type === "text").text }) } });
      return note("turn/completed", { threadId: thread, turn: { id: "turn_1", status: "completed", error: null } });
    }
    send({ id: m.id, result: { turn: { id: "turn_1", status: "inProgress" } } });
    if (process.env.FAKE_CODEX_MODE === "steer") return;
    if (refuses.includes(asked)) {
      const message = JSON.stringify({ type: "error", status: 400, error: { type: "invalid_request_error", message: `The '${asked}' model is not supported when using Codex with a ChatGPT account.`, code: "model_not_found" } });
      note("error", { threadId: thread, error: { message }, willRetry: false });
      note("turn/completed", { threadId: thread, turn: { id: "turn_1", status: "failed", error: { message } } });
      return;
    }
    const t = { threadId: thread, turnId: "turn_1" };
    note("item/started", { ...t, item: { type: "agentMessage", id: "a1", text: "" } });
    note("item/agentMessage/delta", { ...t, itemId: "a1", delta: "Looking " });
    note("item/agentMessage/delta", { ...t, itemId: "a1", delta: "now." });
    note("item/completed", { ...t, item: { type: "agentMessage", id: "a1", text: "Looking now." } });
    note("item/started", { ...t, item: { type: "mcpToolCall", id: "m1", server: "wisp", tool: "file_view", arguments: { id: "f1" }, status: "inProgress" } });
    // the server asks something mid-turn: it must get an answer, and the turn goes on
    send({ id: 900, method: "item/commandExecution/requestApproval", params: { ...t, itemId: "c1" } });
    note("item/completed", { ...t, item: { type: "mcpToolCall", id: "m1", server: "wisp", tool: "file_view", arguments: { id: "f1" }, status: "completed", result: { content: [{ type: "image", data: "iVBORw0KGgo".repeat(500), mimeType: "image/png" }], structuredContent: null } } });
    note("item/started", { ...t, item: { type: "commandExecution", id: "c1", command: "ls", status: "inProgress" } });
    note("item/completed", { ...t, item: { type: "commandExecution", id: "c1", command: "ls", aggregatedOutput: "notes.md\n", exitCode: 0, status: "completed" } });
    note("thread/tokenUsage/updated", { ...t, tokenUsage: { last: { inputTokens: 100, cachedInputTokens: 40, outputTokens: 7, reasoningOutputTokens: 3 } } });
    note("item/started", { ...t, item: { type: "agentMessage", id: "a2", text: "" } });
    for (const piece of ["A red ", "triangle ", "on yellow."]) note("item/agentMessage/delta", { ...t, itemId: "a2", delta: piece });
    note("item/completed", { ...t, item: { type: "agentMessage", id: "a2", text: "A red triangle on yellow." } });
    note("thread/tokenUsage/updated", { ...t, tokenUsage: { last: { inputTokens: 120, cachedInputTokens: 100, outputTokens: 9, reasoningOutputTokens: 0 } } });
    return;
  }
  // our answer to its question: then the turn ends
  if (m.id === 900 && !m.method) {
    if (process.env.FAKE_CODEX_ANSWERS) note("fake/answer", m.result);
    note("turn/completed", { threadId: thread, turn: { id: "turn_1", status: "completed", error: null } });
  }
});
rl.on("close", () => process.exit(0));
