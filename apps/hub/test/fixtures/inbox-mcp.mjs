#!/usr/bin/env node
// A tiny MCP server over stdio with no dependencies, for tests and live runs of app watches: an
// "inbox" kept in a JSON file (INBOX_FILE). list_messages only reads (and says so); send_message
// writes, so Bubble AI must never call it on its own. Add a message to the file to make news.
import fs from "node:fs";

const file = process.env.INBOX_FILE;
const read = () => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return { messages: [] };
  }
};
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const tools = [
  { name: "list_messages", description: "List the newest messages in the inbox.", inputSchema: { type: "object", properties: { limit: { type: "number" } } }, annotations: { readOnlyHint: true } },
  { name: "send_message", description: "Send a message.", inputSchema: { type: "object", properties: { to: { type: "string" }, text: { type: "string" } }, required: ["to", "text"] } },
];

function handle(m) {
  if (m.id === undefined) return;
  const ok = (result) => send({ jsonrpc: "2.0", id: m.id, result });
  if (m.method === "initialize") return ok({ protocolVersion: m.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "inbox", version: "1" } });
  if (m.method === "ping") return ok({});
  if (m.method === "tools/list") return ok({ tools });
  if (m.method === "tools/call") {
    const { name, arguments: args = {} } = m.params ?? {};
    if (name === "list_messages") {
      const messages = read().messages.slice(-(args.limit ?? 20)).reverse();
      return ok({ content: [{ type: "text", text: JSON.stringify({ messages }) }] });
    }
    if (name === "send_message") {
      const box = read();
      box.sent = [...(box.sent ?? []), { to: args.to, text: args.text }];
      fs.writeFileSync(file, JSON.stringify(box, null, 2));
      return ok({ content: [{ type: "text", text: "sent" }] });
    }
    return ok({ content: [{ type: "text", text: `no tool ${name}` }], isError: true });
  }
  send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `no method ${m.method}` } });
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) {
      try {
        handle(JSON.parse(line));
      } catch {}
    }
  }
});
