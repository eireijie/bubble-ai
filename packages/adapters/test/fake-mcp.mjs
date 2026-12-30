#!/usr/bin/env node
// A tiny MCP server for the ready-tools tests: fake-mcp.mjs <name> [ms to start in]. Its tools: one
// named after it, which says what it was asked and its process; "slow", which waits for a cancel; "die".
// FAKE_MCP_LOG: file each received method is appended to.
import fs from "node:fs";
import readline from "node:readline";

const [name, wait = "0"] = process.argv.slice(2);
if (name === "broken") {
  console.error("no such module");
  process.exit(1);
}
if (Number(wait)) await new Promise((r) => setTimeout(r, Number(wait)));
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
console.log("a banner, not JSON");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (process.env.FAKE_MCP_LOG && m.method) fs.appendFileSync(process.env.FAKE_MCP_LOG, `${m.method} ${JSON.stringify(m.params ?? null)}\n`);
  if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name, version: "1" } } });
  if (m.method === "tools/list") return send({ id: m.id, result: { tools: [name, "slow", "die"].map((n) => ({ name: n, inputSchema: { type: "object" } })) } });
  if (m.method !== "tools/call") return m.id !== undefined && send({ id: m.id, error: { code: -32601, message: "what?" } });
  if (m.params.name === "die") process.exit(3);
  if (m.params.name === "slow") return;
  send({ id: m.id, result: { content: [{ type: "text", text: JSON.stringify({ pid: process.pid, cwd: process.cwd(), asked: m.params.arguments, env: process.env.FROM_BUBBLE }) }] } });
});
