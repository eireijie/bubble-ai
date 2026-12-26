/**
 * How devices connect, with every part its own process: a hub, two devices, and a stand-in AI, so it
 * costs nothing. Not part of `npm test` (it starts and kills processes, and waits on real clocks).
 *
 *   npx tsx apps/hub/test/live/devices.live.ts                  # every scenario
 *   npx tsx apps/hub/test/live/devices.live.ts crash silent     # only those
 *
 * Scenarios: join (link and code, and being turned down), hub (the hub restarts and is killed while an
 * agent works), crash (a device dies while an agent works), silent (the connection dies without a
 * goodbye, as when a laptop sleeps), twice (the same device started twice), remove, thin.
 */
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { HarnessAdapter } from "@bubble-ai/adapters";
import type { DeviceCapabilities } from "@bubble-ai/core";
import { ComputerHost } from "../../../node/src/computers/index.ts";
import { NodeDaemon } from "../../../node/src/daemon.ts";
import { joinWisp } from "../../../node/src/join.ts";

const FILE = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(FILE), "../../../..");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `wait 5s` in a message makes it work that long; the answer repeats the last word. */
const standIn: HarnessAdapter = {
  id: "custom",
  label: "Stand-in",
  binary: "true",
  async run(input, onEvent) {
    onEvent({ type: "session", id: "s" });
    const said = input.prompt.slice(input.prompt.lastIndexOf("New message"));
    const secs = Number(/wait (\d+)s/.exec(said)?.[1] ?? 0);
    for (const end = Date.now() + secs * 1000; Date.now() < end && !input.signal?.aborted; ) await sleep(50);
    return { finalText: `did ${/task-\w+/.exec(said)?.[0] ?? "it"}`, sessionId: "s" };
  },
};

/** One device: joins when it's given a link, then stays connected. Never a VM or this screen. */
async function device(dir: string, name: string, link?: string) {
  class Host extends ComputerHost {
    async capabilities(): Promise<DeviceCapabilities> {
      return { platform: process.platform, arch: process.arch, memoryGb: 8, screen: { ok: false, off: true, detail: "off" }, vm: { ok: false, detail: "off in this test" } };
    }
  }
  if (link) await joinWisp({ dir, name, address: link, service: false });
  const saved = JSON.parse(await fs.readFile(path.join(dir, "node.json"), "utf8"));
  const daemon = new NodeDaemon({ hub: saved.hub, token: saved.token, name, dir, noPrepare: true, shareFiles: false, discoverHome: dir }, (m) => console.log(m), { custom: standIn }, new Host({ dir, log: () => {} }));
  Object.assign(daemon, { apple: null });
  daemon.onRejected = () => { console.log("REJECTED"); process.exit(3); };
  daemon.onReplaced = () => { console.log("REPLACED"); process.exit(4); };
  daemon.start();
}

async function main(want: string[]) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-devices-live-"));
  const env = { PATH: process.env.PATH!, HOME: path.join(dir, "home"), TMPDIR: process.env.TMPDIR ?? os.tmpdir(), LANG: "en_US.UTF-8" };
  await fs.mkdir(env.HOME, { recursive: true });
  const children = new Set<ChildProcess>();
  type Proc = { child: ChildProcess; out: () => string; exit: Promise<number | null> };
  const start = (args: string[], extra: Record<string, string> = {}): Proc => {
    const child = spawn(process.execPath, ["--import", "tsx", ...args], { cwd: ROOT, env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
    children.add(child);
    let out = "";
    child.stdout!.on("data", (d) => (out += d));
    child.stderr!.on("data", (d) => (out += d));
    return { child, out: () => out, exit: new Promise((r) => child.on("exit", (code) => { children.delete(child); r(code); })) };
  };
  const freePort = () => new Promise<number>((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as net.AddressInfo; s.close(() => r(port)); }); });
  const until = async <T>(what: string, fn: () => T | Promise<T>, ms = 20_000): Promise<NonNullable<T>> => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
      const v = await Promise.resolve().then(fn).catch(() => null);
      if (v) return v as NonNullable<T>;
    }
    throw new Error(`timed out: ${what}`);
  };

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let hub!: Proc;
  const startHub = async () => {
    hub = start(["apps/hub/src/main.ts"], { PORT: String(port), HOST: "127.0.0.1", BUBBLE_DATA_DIR: path.join(dir, "hub"), BUBBLE_DISCOVER: "0", BUBBLE_SIGNIN_RELAY: "off", BUBBLE_TAILSCALE: "/nonexistent", BUBBLE_SETUP_CODE: "synthetic-setup-code" });
    await until("the hub to answer", async () => (await fetch(`${base}/api/setup`)).ok);
  };
  let owner = "";
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(base + url, { method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(owner ? { authorization: `Bearer ${owner}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  };
  const api = async (method: string, url: string, body?: unknown): Promise<any> => {
    const r = await call(method, url, body);
    if (r.status >= 300) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const nodes = async (): Promise<{ id: string; name: string; online: boolean }[]> => api("GET", "/api/nodes");
  const online = async (id: string) => !!(await nodes()).find((n) => n.id === id)?.online;
  const devices: [string, Proc][] = [];
  const runDevice = (name: string, link?: string) => {
    const proc = start([FILE, "device", path.join(dir, name), name, ...(link ? [link] : [])]);
    devices.push([name, proc]);
    return proc;
  };
  /** The whole way in: a link from Bubble AI, the code on both sides, Approve. */
  const join = async (name: string) => {
    const { url } = await api("POST", "/api/join/invites");
    const proc = runDevice(name, `${base}${new URL(url).pathname}`);
    const code = await until("the code", () => /\b(\d{3}) (\d{3})\b/.exec(proc.out())?.slice(1).join(""));
    const request = await until("the request", async () => (await api("GET", "/api/join/requests")).find((r: { name: string }) => r.name === name));
    await api("POST", `/api/join/requests/${request.id}/approve`);
    const node = await until(`${name} to connect`, async () => (await nodes()).find((n) => n.name === name && n.online));
    return { id: node.id, proc, sameCode: request.code === code };
  };
  const agent = async (name: string, nodeId: string) => {
    const a = await api("POST", "/api/agents", { name, handle: name.toLowerCase(), harness: "custom", nodeId, greet: "later" });
    const dm = await api("POST", `/api/dm/${a.id}`);
    return { id: a.id as string, dm: dm.id as string };
  };
  const say = (dm: string, body: string) => api("POST", `/api/channels/${dm}/messages`, { body });
  const said = async (dm: string) => (await api("GET", `/api/channels/${dm}/messages?limit=50`)).messages.map((m: { author: { kind: string; id: string }; body: string; parts: { text?: string }[] }) => ({ who: m.author.id === "system" ? "system" : m.author.kind, text: [m.body, ...m.parts.map((p) => p.text ?? "")].join(" ").trim() })) as { who: string; text: string }[];
  const did = async (dm: string, task: string) => (await said(dm)).filter((m) => m.who === "agent" && m.text.includes(`did ${task}`)).length;
  const working = async (id: string) => (await api("GET", "/api/agents")).find((a: { id: string; status: string }) => a.id === id)?.status === "busy";

  await startHub();
  owner = (await api("POST", "/api/setup", { email: "lab@example.com", name: "Alex", password: `lab-${Date.now()}-pw`, features: "everything", workspaceName: "Lab", setupCode: "synthetic-setup-code" })).token;
  let laptop = await join("laptop");
  const ada = await agent("Ada", laptop.id);

  const scenarios: Record<string, () => Promise<[boolean, string][]>> = {
    async join() {
      const no = runDevice("stranger", `${base}/join/not-a-real-link`);
      const refused = (await no.exit) !== 0 && /can't be used/.test(no.out());
      const { url } = await api("POST", "/api/join/invites");
      const denied = runDevice("visitor", `${base}${new URL(url).pathname}`);
      const request = await until("the request", async () => (await api("GET", "/api/join/requests")).find((r: { name: string }) => r.name === "visitor"));
      await api("POST", `/api/join/requests/${request.id}/deny`);
      const turnedDown = (await denied.exit) !== 0 && /wasn't approved/.test(denied.out());
      await say(ada.dm, "task-hello");
      return [
        [laptop.sameCode, "the same code shows on both sides"],
        [refused, "a made-up link is refused"],
        [turnedDown, "a denied device is told so and gets nothing"],
        [!(await nodes()).some((n) => ["stranger", "visitor"].includes(n.name)), "neither is listed"],
        [!!(await until("an answer", () => did(ada.dm, "task-hello"))), "an agent there answers"],
      ];
    },
    async hub() {
      await say(ada.dm, "task-restart wait 4s");
      await until("it to start", () => working(ada.id));
      await sleep(500);
      hub.child.kill("SIGTERM");
      await hub.exit;
      await sleep(4500); // it finishes while the hub is away
      await startHub();
      const answered = await until("the answer from before", () => did(ada.dm, "task-restart")).catch(() => 0);
      await say(ada.dm, "task-kill wait 2s");
      await until("it to start", () => working(ada.id));
      hub.child.kill("SIGKILL");
      await hub.exit;
      await startHub();
      const again = await until("the answer from before", () => did(ada.dm, "task-kill")).catch(() => 0);
      await say(ada.dm, "task-instant");
      hub.child.kill("SIGKILL"); // before the device can have it, or just as it gets it
      await hub.exit;
      await startHub();
      const instant = await until("the answer from before", () => did(ada.dm, "task-instant")).catch(() => 0);
      return [
        [instant === 1, `work handed out in the hub's last moment still gets done, once (${instant}×)`],
        [answered === 1, `work finished while the hub was restarting is delivered (${answered}×)`],
        [again === 1, `and when the hub was killed (${again}×)`],
      ];
    },
    async crash() {
      await say(ada.dm, "task-lost wait 60s");
      await until("it to start", () => working(ada.id));
      await sleep(500);
      laptop.proc.child.kill("SIGKILL");
      await until("the device to show offline", async () => !(await online(laptop.id)));
      await say(ada.dm, "task-later");
      laptop = { ...laptop, proc: runDevice("laptop") };
      await until("the device to come back", () => online(laptop.id));
      const later = await until("the next answer", () => did(ada.dm, "task-later"), 15_000).catch(() => 0);
      const talk = await said(ada.dm);
      const told = talk.slice(talk.findIndex((m) => m.text.includes("task-lost"))).filter((m) => m.who !== "user").map((m) => m.text.slice(0, 160));
      const again = talk.some((m) => m.text.includes("task-lost") && m.who === "user") && talk.filter((m) => /did task-lost/.test(m.text)).length === 0;
      return [
        [again, "work that was cut off isn't done over by itself"],
        [!!later, "a message sent while it was off is answered once it's back"],
        [!(await working(ada.id)), "the agent isn't stuck \"working\" on what was lost"],
        [told.some((t) => /stopped|lost|restart|interrupted|cut off/i.test(t)), `the chat says what happened to it (${JSON.stringify(told)})`],
      ];
    },
    async silent() {
      // a way in that can go quiet without closing, like Wi-Fi going away under a sleeping laptop
      const pipes: { a: net.Socket; b: net.Socket }[] = [];
      let quiet = false;
      const proxy = net.createServer((a) => {
        if (quiet) return void a.destroy();
        const b = net.connect(port, "127.0.0.1");
        a.on("error", () => {}); b.on("error", () => {});
        a.on("data", (d) => pipes.some((p) => p.a === a) && b.write(d));
        b.on("data", (d) => pipes.some((p) => p.a === a) && a.write(d));
        a.on("close", () => pipes.some((p) => p.a === a) && b.destroy());
        b.on("close", () => pipes.some((p) => p.a === a) && a.destroy());
        pipes.push({ a, b });
      });
      await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
      const far = `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`;
      const { node, token } = await api("POST", "/api/nodes", { name: "travel" });
      await fs.mkdir(path.join(dir, "travel"), { recursive: true });
      await fs.writeFile(path.join(dir, "travel", "node.json"), JSON.stringify({ hub: far, token, nodeId: node.id, name: "travel" }));
      runDevice("travel");
      await until("it to connect", () => online(node.id));
      const bo = await agent("Bo", node.id);
      await say(bo.dm, "task-first");
      await until("an answer", () => did(bo.dm, "task-first"));
      // both sides keep a socket that looks open; nothing gets through it any more
      const old = pipes.splice(0);
      quiet = true;
      const t = Date.now();
      const noticed = await until("the hub to notice", async () => !(await online(node.id)), 45_000).then(() => Math.round((Date.now() - t) / 1000), () => null);
      await say(bo.dm, "task-second");
      quiet = false;
      const answered = await until("the answer once it's back", () => did(bo.dm, "task-second"), 45_000).then(() => Math.round((Date.now() - t) / 1000), () => null);
      const times = await did(bo.dm, "task-second");
      for (const p of old) { p.a.destroy(); p.b.destroy(); }
      proxy.close();
      return [
        [noticed !== null, `the hub notices a dead connection (${noticed === null ? "never, in 45s" : `${noticed}s`})`],
        [answered !== null && times === 1, `the device comes back by itself and answers once (${answered === null ? "never" : `${answered}s after it went quiet, ${times}×`})`],
      ];
    },
    async twice() {
      const copy = runDevice("laptop");
      const gone = await Promise.race([copy.exit.then((c) => ["the copy", c] as const), laptop.proc.exit.then((c) => ["the first", c] as const), sleep(20_000).then(() => ["neither", null] as const)]);
      const left = gone[0] === "the first" ? copy : laptop.proc;
      if (gone[0] === "the first") laptop = { ...laptop, proc: copy };
      await until("one to be connected", () => online(laptop.id));
      await say(ada.dm, "task-twin");
      await until("an answer", () => did(ada.dm, "task-twin"));
      await sleep(1500);
      return [
        [gone[1] === 4 && left.child.exitCode === null, `the same device started twice settles on one (${gone[0]} stopped)`],
        [(await did(ada.dm, "task-twin")) === 1, "and the agent answers once"],
      ];
    },
    async thin() {
      const kiosk = await join("kiosk");
      const set = await call("PATCH", `/api/nodes/${kiosk.id}`, { kind: "thin" });
      const refused = await call("POST", "/api/agents", { name: "Kit", handle: "kit", harness: "custom", nodeId: kiosk.id, greet: "later" });
      const blocked = await call("PATCH", `/api/nodes/${laptop.id}`, { kind: "thin" });
      kiosk.proc.child.kill("SIGTERM");
      return [
        [set.status === 200, "a device can be made a thin one"],
        [refused.status >= 400, `agents can't be put on it (${refused.status} ${refused.data?.error ?? ""})`],
        [blocked.status === 409, `one with agents can't become thin (${blocked.data?.error ?? blocked.status})`],
      ];
    },
    async remove() {
      const old = await join("old-pc");
      await api("DELETE", `/api/nodes/${old.id}`);
      const code = await Promise.race([old.proc.exit, sleep(8_000).then(() => "still running")]);
      if (code === "still running") old.proc.child.kill("SIGTERM");
      const back = runDevice("old-pc");
      const refused = await Promise.race([back.exit, sleep(8_000).then(() => "still running")]);
      if (refused === "still running") back.child.kill("SIGTERM");
      return [
        [code === 3, `a removed device is hung up on at once (${code})`],
        [refused === 3, `and can't come back with what it had (${refused})`],
        [!(await nodes()).some((n) => n.name === "old-pc"), "it's gone from the list"],
      ];
    },
  };

  let bad = false;
  try {
    for (const name of want.length ? want : Object.keys(scenarios)) {
      const t = Date.now();
      const results = await scenarios[name]().catch((err: Error): [boolean, string][] => [[false, err.message]]);
      console.log(`\n${name} (${Math.round((Date.now() - t) / 1000)}s)`);
      for (const [ok, what] of results) {
        console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
        bad ||= !ok;
      }
    }
  } finally {
    for (const c of children) c.kill("SIGKILL");
    await sleep(300);
  }
  if (bad) for (const [name, p] of devices) console.log(`\n--- ${name}\n${p.out().split("\n").slice(-25).join("\n")}`);
  console.log(bad ? `\nSOMETHING FAILED (${dir})` : "\nall worked");
  if (!bad) await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  process.exit(bad ? 1 : 0);
}

if (process.argv[2] === "device") await device(process.argv[3], process.argv[4], process.argv[5]);
else await main(process.argv.slice(2));
