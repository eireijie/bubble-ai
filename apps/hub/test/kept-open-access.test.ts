import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACP_KEEP_OPEN, writeLockWorks, type HarnessAdapter, type LiveSession } from "@bubble-ai/adapters";
import type { Agent, Approval, Message } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { NodeDaemon, switchedFullAccess } from "../../node/src/daemon.ts";
import { changeGiven } from "../../node/src/full-access.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

// an app kept open between messages (Hermes, on calls) and what it may do on the computer, with the system's real lock
const AGENT = fileURLToPath(new URL("./scripted-acp-agent.mjs", import.meta.url));
const lock = await writeLockWorks();

describe.skipIf(!lock)("an app kept open never has more access than its agent has now", () => {
  let dir: string, person: string, configFile: string, files: string;
  let hub: Hub, close: () => Promise<void>, daemon: NodeDaemon, owner: WispClient, scout: Agent, dm: string;
  const until = async <T>(fn: () => T | undefined | false | null | Promise<T | undefined | false | null>, what: string, ms = 20_000): Promise<T> => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 40))) {
      const v = await fn();
      if (v) return v;
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  const idle = () => until(() => hub.store.activeRuns(scout.id).length === 0, "its work to end");
  const say = async (text: string) => {
    const sent = await owner.send(dm, text);
    const body = await until(async () => ((await owner.messages(dm)).messages as Message[]).find((m) => m.author.kind === "agent" && m.createdAt > sent.createdAt)?.body, `a reply to "${text.slice(0, 40)}"`);
    await idle();
    return body;
  };
  /** A file in the agent's own folder. */
  const mine = (name: string) => fs.readFileSync(path.join(files, fs.readdirSync(files).find((f) => fs.existsSync(path.join(files, f, name)))!, name), "utf8").trim();
  /** The process that answered: a shell's parent. Written in its own folder, which it may always change. */
  const pid = async () => {
    expect(await say("RUN echo $PPID > pid.txt")).toBe("done");
    return Number(mine("pid.txt"));
  };
  const alive = (p: number) => {
    try {
      process.kill(p, 0);
      return true;
    } catch {
      return false;
    }
  };

  beforeAll(async () => {
    ACP_KEEP_OPEN["acp:scripted"] = { home: () => dir };
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kept-open-")));
    // the person's own files: not in a temp folder, which every app may write
    person = fs.mkdtempSync(path.join(fileURLToPath(new URL("../../../node_modules/", import.meta.url)), ".kept-open-test-"));
    const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
    hub = built.hub;
    close = () => built.app.close();
    await built.app.listen({ port: 0, host: "127.0.0.1" });
    const url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
    const r = await (await fetch(`${url}/api/setup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Yuvi", password: "password123", features: "everything" }) })).json();
    owner = new WispClient({ url, token: r.token });
    const { node, token } = await owner.request("POST", "/api/nodes", { name: "MacBook Air" });
    const nodeDir = path.join(person, "bubble");
    configFile = path.join(nodeDir, "node.json");
    files = path.join(nodeDir, "agents");
    fs.mkdirSync(nodeDir);
    const cfg = { hub: url, token, name: "MacBook Air", harnesses: { "acp:scripted": { label: "Scripted", command: process.execPath, args: [AGENT] } } };
    fs.writeFileSync(configFile, JSON.stringify(cfg));
    daemon = new NodeDaemon({ ...cfg, dir: nodeDir, discoverHome: path.join(dir, "nohome"), harnessHome: path.join(dir, "nohome"), noPrepare: true }, () => {});
    daemon.start();
    scout = await owner.request("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "acp:scripted", nodeId: node.id, settings: { access: "edit" } });
    dm = (await owner.request<{ id: string }>("POST", `/api/dm/${scout.id}`)).id;
    await until(() => hub.isNodeOnline(node.id) && hub.store.nodeCapabilities(node.id)?.fullAccessAgents, "the computer");
    await idle();
  }, 60_000);

  afterAll(async () => {
    delete ACP_KEEP_OPEN["acp:scripted"];
    await daemon?.stop(500);
    await close();
    for (const d of [dir, person]) fs.rmSync(d, { recursive: true, force: true });
  });

  it("stays open between messages, held to its folder, with its scratch folder still there", async () => {
    const first = await pid();
    expect(await say('RUN echo x > "$TMPDIR/x"')).toBe("done");
    expect(await say('RUN test -f "$TMPDIR/x"')).toBe("done");
    expect(await say(`RUN echo x > ${person}/a`)).toBe("refused");
    expect(await pid()).toBe(first);
    expect(fs.readdirSync(person)).toEqual(["bubble"]);
  }, 60_000);

  it("full access starts it again, and taking that back closes it at once, before anyone writes", async () => {
    const held = await pid();
    changeGiven(configFile, (all) => (all[scout.id] = { until: "off", at: new Date().toISOString() }));
    await owner.request("PATCH", `/api/agents/${scout.id}`, { settings: { access: "full" } });
    await until(async () => (await say(`RUN echo x > ${person}/b`)) === "done", "full access");
    const full = await pid();
    expect(full).not.toBe(held);
    await until(() => !alive(held), "the old one to end");
    changeGiven(configFile, (all) => delete all[scout.id]);
    await until(() => !alive(full), "the one with full access to end", 10_000);
    expect(await say(`RUN echo x > ${person}/c`)).toBe("refused");
    expect(fs.existsSync(path.join(person, "c"))).toBe(false);
  }, 90_000);

  it("taken back within a second of being given, it's closed too", async () => {
    // right after the computer looked at its settings, so it sees only the end of this
    await new Promise((r) => setTimeout(r, 1500));
    changeGiven(configFile, (all) => (all[scout.id] = { until: "off", at: new Date().toISOString() }));
    const config = hub.store.agent(scout.id)!.settings.access;
    if (config !== "full") await owner.request("PATCH", `/api/agents/${scout.id}`, { settings: { access: "full" } });
    expect(await say(`RUN echo $PPID > ${person}/quick`)).toBe("done");
    changeGiven(configFile, (all) => delete all[scout.id]);
    const full = Number(fs.readFileSync(path.join(person, "quick"), "utf8"));
    await until(() => !alive(full), "the one with full access to end", 10_000);
  }, 60_000);

  it("the switch for every agent closes it too, once it's off", async () => {
    const flip = (on: boolean) => fs.writeFileSync(configFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(configFile, "utf8")), ...switchedFullAccess(on) }));
    if (hub.store.agent(scout.id)!.settings.access !== "full") await owner.request("PATCH", `/api/agents/${scout.id}`, { settings: { access: "full" } });
    flip(true);
    await until(async () => (await say(`RUN echo x > ${person}/e`)) === "done", "full access");
    const full = await pid();
    flip(false);
    await until(() => !alive(full), "the one with full access to end", 10_000);
    expect(await say(`RUN echo x > ${person}/f`)).toBe("refused");
    expect(fs.existsSync(path.join(person, "f"))).toBe(false);
  }, 90_000);

  it("a yes for one job is never kept, and what stayed open before it starts again knowing the job", async () => {
    await owner.request("PATCH", `/api/agents/${scout.id}`, { settings: { access: "edit" } });
    const before = await pid();
    await owner.send(dm, `LATER echo $PPID > ${person}/job\nASK To install a driver`);
    const card = await until(async () => (await owner.request<Approval[]>("GET", "/api/approvals")).find((a) => a.status === "pending"), "a card");
    await idle();
    changeGiven(configFile, (all) => (all[scout.id] = { until: "job", at: new Date().toISOString(), approvalId: card.id }));
    const job = Number(await until(() => fs.existsSync(path.join(person, "job")) && fs.readFileSync(path.join(person, "job"), "utf8").trim(), "the job"));
    await idle();
    await until(() => !alive(job) && !alive(before), "both to end");
    expect(await say(`RUN echo x > ${person}/d`)).toBe("refused");
  }, 90_000);

  it("leaves nothing running or lying about when the computer's part stops", async () => {
    const last = await pid();
    expect(await say('RUN echo "$TMPDIR" > scratch.txt')).toBe("done");
    const scratch = mine("scratch.txt");
    expect(fs.existsSync(scratch)).toBe(true);
    await daemon.stop(500);
    await until(() => !alive(last), "it to end");
    expect(fs.existsSync(path.dirname(scratch))).toBe(false);
  }, 60_000);
});

// Claude Code keeps its process after a cancel, so one cancelled before it got going is still there
it("an app that was still starting when full access was taken back isn't kept", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kept-starting-"));
  const nodeDir = path.join(dir, "node");
  const configFile = path.join(nodeDir, "node.json");
  const { app, hub } = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  let daemon: NodeDaemon | undefined;
  try {
    await app.listen({ port: 0, host: "127.0.0.1" });
    const url = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    const r = await (await fetch(`${url}/api/setup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Yuvi", password: "password123", features: "everything" }) })).json();
    const owner = new WispClient({ url, token: r.token });
    const { node, token } = await owner.request("POST", "/api/nodes", { name: "MacBook Air" });
    const opened: { closed: boolean }[] = [];
    let taken = false;
    const claude: HarnessAdapter = {
      id: "claude-code",
      label: "Claude Code",
      binary: "claude",
      systemPrompt: true,
      run: async () => ({ finalText: "ok", sessionId: null }),
      live: async (input) => {
        if (input.access === "full" && !taken) {
          taken = true;
          changeGiven(configFile, (all) => delete all[scout.id]);
          await new Promise((done) => input.signal!.addEventListener("abort", done, { once: true }));
        }
        const one = { closed: false };
        opened.push(one);
        return {
          get alive() {
            return !one.closed;
          },
          busy: false,
          lastUsed: opened.length,
          compatible: () => true,
          turn: async (i) => {
            if (i.signal?.aborted) throw new Error("cancelled");
            return { finalText: "ok", sessionId: null };
          },
          close: async () => void (one.closed = true),
        } satisfies LiveSession;
      },
    };
    fs.mkdirSync(nodeDir);
    const cfg = { hub: url, token, name: "MacBook Air" };
    fs.writeFileSync(configFile, JSON.stringify(cfg));
    daemon = new NodeDaemon({ ...cfg, dir: nodeDir, discoverHome: path.join(dir, "nohome"), harnessHome: path.join(dir, "nohome"), noPrepare: true }, () => {}, { "claude-code": claude });
    daemon.start();
    const scout: Agent = await owner.request("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "claude-code", nodeId: node.id, settings: { access: "edit" } });
    const dm = (await owner.request<{ id: string }>("POST", `/api/dm/${scout.id}`)).id;
    const until = async (fn: () => unknown, what: string) => {
      for (const end = Date.now() + 20_000; !fn(); await new Promise((r) => setTimeout(r, 40))) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    };
    await until(() => hub.isNodeOnline(node.id) && hub.store.nodeCapabilities(node.id)?.fullAccessAgents, "the computer");
    await until(() => hub.store.activeRuns(scout.id).length === 0, "its hello");
    changeGiven(configFile, (all) => (all[scout.id] = { until: "off", at: new Date().toISOString() }));
    await until(() => hub.store.agent(scout.id)!.settings.access === "full", "full access");
    await owner.send(dm, "hello");
    await until(() => taken && opened.length, "it to start");
    await until(() => hub.store.activeRuns(scout.id).length === 0, "its work to end");
    await until(() => opened.every((o) => o.closed), "the app to be closed");
  } finally {
    await daemon?.stop(500);
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 90_000);
