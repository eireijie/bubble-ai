// Stands in for an agent's AI app (it speaks ACP, on stdin and stdout) in answer.mjs: no AI and no sign-in. It
// answers "3 from 1234: words", its third message in this process 1234, so whoever asks sees that it stayed open.
import readline from "node:readline";

const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
let count = 0;
const lines = readline.createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const reply = (result) => send({ id, result });
  if (method === "initialize") return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
  if (method === "session/new" || method === "session/load") return reply({ sessionId: params.sessionId ?? `check-${process.pid}` });
  if (method !== "session/prompt") return reply({});
  const asked = params.prompt.map((b) => b.text ?? "").join("\n").match(/check-word-\w+/g)?.at(-1) ?? "nothing I know";
  send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `${++count} from ${process.pid}: ${asked}` } } } });
  reply({ stopReason: "end_turn" });
});
lines.on("close", () => process.exit(0));
