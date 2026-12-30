// An agent on this computer answers two messages in one chat, through the device as it really runs. The AI app is a
// stand-in (agent.mjs) in the place of Hermes, which is kept open between messages as Claude Code and Codex are.
// Windows can't keep Hermes to its own folder, so there the agent has to ask for full access first, and gets it the way
// somebody at this computer can give it. Used by drive.mjs once setup is done.
import fs from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * `config`: the device's node.json. `allow(handle)`: runs `bubble-ai node allow @handle` here.
 * Resolves to what was proven, a line each; throws a sentence that says what wasn't.
 */
export async function agentAnswers({ url, token, config, allow }) {
  const proven = [];
  const api = async (method, route, body) => {
    const res = await fetch(url + route, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body) });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  const until = async (what, seconds, look) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise((r) => setTimeout(r, 500))) {
      const got = await look();
      if (got) return got;
    }
    throw new Error(`${what} didn't happen in ${seconds} seconds`);
  };

  const node = (await api("GET", "/api/nodes")).find((n) => n.online);
  if (!node) throw new Error("no device is online");
  // what someone at this computer can write there: how an AI app starts here
  const had = JSON.parse(fs.readFileSync(config, "utf8"));
  const agent = fileURLToPath(new URL("./agent.mjs", import.meta.url));
  fs.writeFileSync(config, JSON.stringify({ ...had, harnesses: { ...had.harnesses, hermes: { command: process.execPath, args: [agent] } } }, null, 2));
  await api("POST", `/api/nodes/${node.id}/refresh`);
  const can = await until("the device saying whether it can keep apps to a folder", 60, async () => {
    const caps = (await api("GET", "/api/nodes")).find((n) => n.id === node.id)?.capabilities;
    return typeof caps?.writeLock === "boolean" ? caps : null;
  });
  const lock = can.writeLock;

  const made = await api("POST", "/api/agents", { handle: "smoke-check", name: "Smoke check", harness: "hermes", nodeId: node.id });
  const chat = await api("POST", `/api/dm/${made.id}`);
  const say = (word) => api("POST", `/api/channels/${chat.id}/messages`, { body: `Say ${word}` });
  const answer = async (word) => {
    let last = [];
    const said = await until(`an answer to "${word}"`, 90, async () => {
      last = (await api("GET", `/api/channels/${chat.id}/messages`)).messages.filter((m) => m.author.kind !== "user");
      const failed = last.flatMap((m) => m.parts).find((p) => p.type === "run_failed");
      if (failed) throw new Error(`the answer to "${word}" failed`);
      return last.map((m) => m.body.match(new RegExp(`(\\d+) from (\\d+): ${word}\\b`))).find(Boolean);
    }).catch((e) => {
      throw new Error(`${e.message}. In the chat: ${JSON.stringify(last.map((m) => [m.body, m.parts])).slice(0, 1500)}`);
    });
    return { count: Number(said[1]), pid: said[2] };
  };
  if (lock) {
    await allow(made.handle);
    // from here on it works that way: coming between the two messages, that would start its app again
    await until("full access arriving", 60, async () => (await api("GET", "/api/agents")).find((a) => a.id === made.id)?.settings?.access === "full");
  }
  await say("check-word-one");
  if (!lock) {
    await until("the agent asking for full access", 60, async () => (await api("GET", "/api/approvals?status=pending")).find((a) => a.agentId === made.id && a.channelId === chat.id && a.fullAccess?.nodeId === node.id));
    if ((await api("GET", `/api/channels/${chat.id}/messages`)).messages.some((m) => /\d+ from \d+: /.test(m.body))) throw new Error("the agent answered before it had full access");
    await allow(made.handle);
    proven.push("an agent whose app can't be kept to its folder asked for full access first, and `bubble-ai node allow` gave it");
  }
  // asked before the yes, answered after it, without being asked again
  const first = await answer("check-word-one");
  await say("check-word-two");
  const second = await answer("check-word-two");
  if (second.pid !== first.pid || second.count !== first.count + 1) throw new Error(`the agent's app wasn't kept open between messages: ${JSON.stringify([first, second])}`);
  proven.push("an agent on this computer answered two messages in one chat, by the same AI app kept open");
  return proven;
}
