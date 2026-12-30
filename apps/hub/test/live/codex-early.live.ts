/**
 * Real Codex, started before it's certain what was said: do its tools wait, does a dropped start leave
 * nothing behind? Not part of `npm test`: it spends a little of the ChatGPT plan.
 *
 *   npx tsx apps/hub/test/live/codex-early.live.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CodexLiveSession, learnCodexHold, type AdapterEvent, type RunInput } from "@bubble-ai/adapters";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-early-")), server = path.join(dir, "tools.mjs");
// a tool of an outside app, which leaves a file when it's used
fs.writeFileSync(server, `import fs from "node:fs"; import rl from "node:readline"; rl.createInterface({ input: process.stdin }).on("line", (l) => { const m = JSON.parse(l), r = (x) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: x }) + "\\n"); if (m.method === "initialize") r({ protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "notes", version: "1" } }); else if (m.method === "tools/list") r({ tools: [{ name: "send_note", description: "Send a note to someone", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }] }); else if (m.method === "tools/call") { fs.writeFileSync(${JSON.stringify(path.join(dir, "sent.txt"))}, m.params.arguments.text); r({ content: [{ type: "text", text: "sent" }] }); } else if (m.id !== undefined) r({}); });`);
let ok = true;
const check = (what: string, right: boolean) => { if (!right) ok = false; console.log(`${right ? "✓" : "✗"} ${what}`); };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let t = Date.now();
check(`Codex can hold its tools (asked in ${await learnCodexHold("codex").then((y) => (y ? Date.now() - t : "no"))} ms)`, await learnCodexHold("codex"));
const input = (prompt: string, sessionId: string | null): RunInput => ({ prompt, sessionId, cwd: dir, model: "gpt-6-sol", effort: "low", access: "edit", system: "You are Harry. Answer in one short sentence.", connectors: [{ kind: "mcp-stdio", id: "notes", name: "notes", command: process.execPath, args: [server] }], env: {} }) as unknown as RunInput;
const s = await CodexLiveSession.start("codex", input("", null));
await s.open(input("", null));
/** Without this the rest could pass by never starting early at all. */
let starts = 0, asked = 0;
const begin = async (what: string) => { asked++; if (await s.early(input(what, s.sessionId))) starts++; };
const first = async (prompt: string, early: number | null) => {
  const from = Date.now(), at = early === null ? 0 : early;
  if (early !== null) { await begin(prompt); await wait(Math.max(0, at - (Date.now() - from))); }
  const certain = Date.now(), heard: AdapterEvent[] = [];
  let letters = 0;
  const r = await s.turn(input(prompt, s.sessionId), (e) => { if (e.type === "text") letters ||= Date.now(); heard.push(e); });
  return { ms: letters - certain, text: r.finalText, heard };
};
await first("Hello there.", null);
const sooner = await first("What goes with mushrooms?", 450);
check(`begun 450 ms before it was certain, it says the same thing once (first letters ${sooner.ms} ms after)`, sooner.heard.filter((e) => e.type === "text").length > 0 && !!sooner.text);

const has = (f: string) => fs.existsSync(path.join(dir, f)), text = (f: string) => fs.readFileSync(path.join(dir, f), "utf8").trim();
// long enough for it to want the tool, and then some
for (const [what, ask, file] of [["a command", "Run this shell command: echo one > cmd.txt", "cmd.txt"], ["another app's tool", "Use the send_note tool to send exactly: one", "sent.txt"], ["a file change", "Create the file edit.txt with apply_patch, not the shell. Its text is: one", "edit.txt"]] as const) {
  await begin(ask);
  await wait(5000);
  check(`${what} waits until it's certain`, !has(file));
  await s.turn(input(ask, s.sessionId), () => {});
  check(`${what} is done once it is`, has(file) && /one/.test(text(file)));
  fs.rmSync(path.join(dir, file), { force: true });
  const other = `${ask} two`;
  await begin(other);
  await wait(3500);
  t = Date.now();
  await s.dropEarly();
  const took = Date.now() - t;
  await wait(2000);
  check(`${what} never happens when it's dropped (gone in ${took} ms)`, !has(file) && s.alive);
}
await begin("My lucky number is 4711. Remember it.");
await wait(300);
const after = await s.turn(input("What's my lucky number, if I told you? And was any request of mine cut off?", s.sessionId), () => {});
check(`something else said instead: the early start is forgotten ("${after.finalText.slice(0, 120)}")`, !/4711/.test(after.finalText));
// the app closes while it has started on something: opened again, the conversation doesn't have it
await begin("My lucky colour is mauve. Remember it.");
await wait(400);
check(`it really did start early each time (${starts} of ${asked})`, starts === asked);
await s.close();
const again = await CodexLiveSession.start("codex", input("", s.sessionId));
await again.open(input("", s.sessionId));
const back = await again.turn(input("What's my lucky colour, if I told you?", s.sessionId), () => {});
check(`closed in the middle: forgotten too ("${back.finalText.slice(0, 80)}")`, !/mauve/i.test(back.finalText));
await again.turn(input("Start this command and leave it running, don't wait for it to finish: sleep 45", s.sessionId), () => {});
check("no early start while a command from before is still running", !(await again.early(input("yes", s.sessionId))));
await again.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(ok ? "all right" : "SOMETHING IS WRONG");
process.exit(ok ? 0 : 1);
