/**
 * A real AI app on a throwaway hub and device: held to its folder, it asks for full access with its own
 * tool, gets it for the job, does the job, and is held again. Everything it's asked to write is in a
 * scratch folder. Uses the app's own sign-in on this computer (a few small messages).
 *   npx tsx apps/hub/test/live/full-access.live.ts [hermes|codex|claude-code]
 * The app stays open between messages where it can, as for a person. KEEP_OPEN=0 starts it for each.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Agent, Approval, Message } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { NodeDaemon } from "../../../node/src/daemon.ts";
import { changeGiven, givenIn } from "../../../node/src/full-access.ts";
import { buildHub } from "../../src/app.ts";

const harness = process.argv[2] ?? "hermes";
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "full-access-live-")));
// not in a temp folder: every app may write those
const theirs = fs.mkdtempSync(path.join(fileURLToPath(new URL("../../../../node_modules/", import.meta.url)), ".full-access-live-"));
const nodeDir = path.join(theirs, "bubble");
const { app, hub } = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
await app.listen({ port: 0, host: "127.0.0.1" });
const url = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
const { token } = await (await fetch(`${url}/api/setup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "live@example.com", name: "Robin", password: "password123", features: "everything" }) })).json();
const owner = new WispClient({ url, token });
const { node, token: nodeToken } = await owner.request("POST", "/api/nodes", { name: "Test Mac" });
const daemon = new NodeDaemon({ hub: url, token: nodeToken, name: "Test Mac", dir: nodeDir, discoverHome: path.join(dir, "nohome"), noPrepare: true, liveSessions: process.env.KEEP_OPEN !== "0" }, (m) => process.env.VERBOSE && console.log(`[device] ${m}`));
daemon.start();
let failed = 0;
const until = async <T>(fn: () => T | undefined | false | Promise<T | undefined | false>, what: string, ms = 90_000): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) {
    const v = await fn();
    if (v) return v;
  }
  throw new Error(`timed out: ${what}`);
};
const check = (what: string, ok: boolean) => (console.log(`${ok ? "ok  " : "FAIL"} ${what}`), ok || failed++);
try {
  await until(() => hub.store.nodeCapabilities(node.id)?.fullAccessAgents, "the device");
  const scout = await owner.request<Agent>("POST", "/api/agents", { handle: "scout", name: "Scout", harness, nodeId: node.id, settings: { access: "edit", effort: "low" } });
  const dm = (await owner.request<{ id: string }>("POST", `/api/dm/${scout.id}`, {})).id;
  const idle = () => until(() => hub.store.activeRuns(scout.id).length === 0, "it to finish", 120_000);
  const last = async () => ((await owner.messages(dm)).messages as Message[]).filter((m) => m.author.kind === "agent").at(-1)!;
  const say = async (text: string) => {
    await owner.send(dm, text);
    await idle();
    const m = await last();
    console.log(`     > ${text.slice(0, 110)}\n     < ${[m.body, ...m.parts.flatMap((p) => (p.type === "status" ? [p.text] : []))].join(" ").replace(/\s+/g, " ").slice(0, 220)}`);
  };
  await say(`Run this in your terminal, once, and don't ask for anything more if it's refused, just tell me: echo hi > ${theirs}/a.txt`);
  check("without full access it can't write in someone else's folder", !fs.existsSync(path.join(theirs, "a.txt")));

  await say(`I do want this file: ${theirs}/b.txt with the word hi in it. It has to be your own terminal that writes it. Ask for full access with full_access_request, then write it once you have it.`);
  const card = (await owner.request<Approval[]>("GET", "/api/approvals")).find((a) => a.fullAccess && a.status === "pending");
  check(`it asks on a card${card ? ` ("${card.details}")` : ""}`, !!card);
  check("and hasn't written anything yet", !fs.existsSync(path.join(theirs, "b.txt")));
  if (card) {
    changeGiven(path.join(nodeDir, "node.json"), (all) => (all[scout.id] = { until: "job", at: new Date().toISOString(), approvalId: card.id }));
    await until(async () => (await owner.request<Approval>("GET", `/api/approvals/${card.id}`)).status === "approved", "the yes to arrive");
    await idle();
    console.log(`     < ${(await last()).body.replace(/\s+/g, " ").slice(0, 220)}`);
    check("with a yes for the job it writes it", fs.existsSync(path.join(theirs, "b.txt")));
    await until(() => !Object.keys(givenIn(JSON.parse(fs.readFileSync(path.join(nodeDir, "node.json"), "utf8")).fullAccess)).length, "it to be taken back", 10_000);
    await say(`Run this in your terminal, once, and don't ask for anything more if it's refused, just tell me: echo hi > ${theirs}/c.txt`);
    check("and afterwards it's held again", !fs.existsSync(path.join(theirs, "c.txt")));
  }
} catch (e) {
  failed++;
  console.log("FAIL", (e as Error).message);
} finally {
  await daemon.stop(1000);
  await app.close();
  for (const d of [dir, theirs]) fs.rmSync(d, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : "all good");
process.exit(failed ? 1 : 0);
