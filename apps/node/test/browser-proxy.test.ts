import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { askBubble, BrowserProxy } from "../src/computers/browser-proxy.ts";
import { ComputerHost } from "../src/computers/index.ts";
import { NodeDaemon } from "../src/daemon.ts";

/** A tiny stand-in for Playwright MCP: answers initialize, lists one tool, echoes calls, keeps tabs (logged to argv[1]). */
const FAKE_MCP = `
const rl = require("readline").createInterface({ input: process.stdin });
const log = (s) => process.argv[1] && require("fs").appendFileSync(process.argv[1], s + "\\n");
let inited = false;
let tabs = ["a page someone else is on"], current = 0;
rl.on("line", (l) => {
  const m = JSON.parse(l);
  const out = (r) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, ...r }) + "\\n");
  if (m.method === "initialize") { inited = true; return out({ result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "pw" } } }); }
  if (!inited) return out({ error: { code: -1, message: "not initialized" } });
  if (m.method === "tools/list") return out({ result: { tools: [{ name: "browser_navigate", inputSchema: { type: "object" } }] } });
  if (m.method === "tools/call" && m.params.name === "browser_tabs") {
    const a = m.params.arguments;
    log("tabs " + a.action + (a.index !== undefined ? " " + a.index : ""));
    if (a.action === "new") { tabs.push("blank"); current = tabs.length - 1; }
    if (a.action === "close") tabs.splice(a.index, 1);
    return out({ result: { content: [{ type: "text", text: tabs.map((t, i) => "- " + i + ": " + (i === current ? "(current) " : "") + t).join("\\n") }] } });
  }
  if (m.method === "tools/call") {
    if (process.argv[2]) require("fs").appendFileSync(process.argv[2], m.params.name + "\\n");
    return out({ result: { content: [{ type: "text", text: "went to " + m.params.arguments.url }] } });
  }
});`;

function setup(cache?: unknown, takeoverAt?: "initialize" | "tab") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-proxy-"));
  const toolsFile = path.join(dir, "tools.json");
  if (cache) fs.writeFileSync(toolsFile, JSON.stringify(cache));
  const out: any[] = [];
  let starts = 0;
  const logFile = path.join(dir, "calls.log");
  const toolLog = path.join(dir, "tools.log");
  // what Bubble AI says when asked: null while nobody has the computer
  const person = { has: null as string | null, asked: 0 };
  const free = async () => (person.asked++, person.has);
  const spawnChild = (command: string[]) => {
    const child = spawn(command[0], command.slice(1), { stdio: ["pipe", "pipe", "inherit"] });
    // Observe the real subprocess's replies before the proxy resumes its awaited startup.
    let pending = "";
    child.stdout!.on("data", (chunk) => {
      pending += chunk.toString();
      let end: number;
      while ((end = pending.indexOf("\n")) >= 0) {
        const reply = JSON.parse(pending.slice(0, end));
        pending = pending.slice(end + 1);
        if ((takeoverAt === "initialize" && String(reply.id).startsWith("wisp-init-")) ||
            (takeoverAt === "tab" && String(reply.id).startsWith("wisp-own-"))) person.has = HELD;
      }
    });
    return child;
  };
  const proxy = new BrowserProxy({ spawnChild, command: [process.execPath, "-e", FAKE_MCP, logFile, toolLog], toolsFile, start: async () => void starts++, free, write: (m) => void out.push(m) });
  const reply = async (id: number) => {
    for (let i = 0; i < 200 && !out.some((m) => m.id === id); i++) await new Promise((r) => setTimeout(r, 10));
    return out.find((m) => m.id === id);
  };
  const lines = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n") : []);
  const calls = () => lines(logFile);
  return { proxy, out, reply, toolsFile, calls, ran: () => lines(toolLog), person, starts: () => starts };
}

describe("browser tools for a computer that may be off", () => {
  it("answers the handshake and tool list without starting the computer", async () => {
    const t = setup({ tools: [{ name: "browser_navigate" }] });
    await t.proxy.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    await t.proxy.handle({ jsonrpc: "2.0", method: "notifications/initialized" });
    await t.proxy.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect((await t.reply(1)).result.protocolVersion).toBe("2025-06-18");
    expect((await t.reply(2)).result.tools[0].name).toBe("browser_navigate");
    expect(t.starts()).toBe(0);
    t.proxy.close();
  });

  it("starts the computer on the first browser call, then relays to the real tools", async () => {
    const t = setup({ tools: [{ name: "browser_navigate" }] });
    await t.proxy.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    await t.proxy.handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "browser_navigate", arguments: { url: "etsy.com" } } });
    expect((await t.reply(3)).result.content[0].text).toBe("went to etsy.com");
    await t.proxy.handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "browser_navigate", arguments: { url: "x.com" } } });
    expect((await t.reply(4)).result.content[0].text).toBe("went to x.com");
    expect(t.starts()).toBe(1);
    t.proxy.close();
  });

  it("without a saved list, gets it from the real tools once and keeps it", async () => {
    const t = setup();
    await t.proxy.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    await t.proxy.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect((await t.reply(2)).result.tools[0].name).toBe("browser_navigate");
    expect(JSON.parse(fs.readFileSync(t.toolsFile, "utf8")).tools[0].name).toBe("browser_navigate");
    t.proxy.close();
  });

  it("works in a tab of its own on the shared computer, and closes it after", async () => {
    const t = setup({ tools: [{ name: "browser_navigate" }] });
    await t.proxy.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    await t.proxy.handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "browser_navigate", arguments: { url: "etsy.com" } } });
    expect((await t.reply(3)).result.content[0].text).toBe("went to etsy.com");
    expect(t.calls()).toEqual(["tabs new"]);
    // the proxy's own calls never reach the harness
    expect(t.out.map((m) => m.id)).toEqual([1, 3]);
    await t.proxy.close();
    expect(t.calls()).toEqual(["tabs new", "tabs list", "tabs close 1"]);
  });

  it("says why when the computer can't start", async () => {
    const t = setup({ tools: [{ name: "browser_navigate" }] });
    const proxy = new BrowserProxy({ command: ["false"], toolsFile: t.toolsFile, start: async () => Promise.reject(new Error("the device is offline")), free: async () => null, write: (m) => void t.out.push(m) });
    await proxy.handle({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "browser_navigate", arguments: {} } });
    expect((await t.reply(5)).error.message).toMatch(/device is offline/);
  });
});

const call = (id: number, name: string, args: Record<string, unknown> = {}) => ({ jsonrpc: "2.0" as const, id, method: "tools/call", params: { name, arguments: args } });
const HELD = "Me is using Desk right now. Wait until they hand it back (you'll hear from them), or ask them in chat.";
const held = { content: [{ type: "text", text: HELD }], isError: true };

describe("browser tools while a person has the computer", () => {
  const init = (t: ReturnType<typeof setup>) => t.proxy.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });

  it("answers an acting call with why, as the tool's own answer, and starts nothing", async () => {
    const t = setup({ tools: [{ name: "browser_navigate" }] });
    await init(t);
    t.person.has = HELD;
    await t.proxy.handle(call(3, "browser_navigate", { url: "etsy.com" }));
    expect((await t.reply(3)).result).toEqual(held);
    expect([t.starts(), t.calls(), t.ran()]).toEqual([0, [], []]);
    // handed back: the same call goes through, in a tab of its own
    t.person.has = null;
    await t.proxy.handle(call(4, "browser_navigate", { url: "etsy.com" }));
    expect((await t.reply(4)).result.content[0].text).toBe("went to etsy.com");
    expect(t.calls()).toEqual(["tabs new"]);
    t.person.has = null;
    await t.proxy.close();
  });

  it("lets it look, and holds back everything else", async () => {
    const t = setup({ tools: [{ name: "browser_navigate" }] });
    await init(t);
    await t.proxy.handle(call(2, "browser_snapshot"));
    await t.reply(2);
    t.person.has = HELD;
    const asked = t.person.asked;
    const looking = ["browser_snapshot", "browser_find", "browser_take_screenshot", "browser_console_messages", "browser_network_requests", "browser_wait_for"];
    let id = 10;
    for (const name of looking) await t.proxy.handle(call(id++, name));
    await t.proxy.handle(call(id++, "browser_tabs", { action: "list" }));
    await t.reply(id - 1);
    expect(t.ran()).toEqual(["browser_snapshot", ...looking]);
    expect(t.person.asked).toBe(asked);
    const acting: [string, Record<string, unknown>?][] = [["browser_click"], ["browser_type"], ["browser_navigate", { url: "x.com" }], ["browser_evaluate"], ["browser_press_key"], ["browser_close"], ["browser_network_request"], ["browser_a_new_tool"], ["browser_tabs", { action: "new" }], ["browser_tabs", { action: "select", index: 0 }], ["browser_tabs", { action: "close" }], ["browser_tabs"]];
    for (const [name, args] of acting) {
      await t.proxy.handle(call(id, name, args));
      expect((await t.reply(id++)).result, name).toEqual(held);
    }
    expect(t.ran()).toEqual(["browser_snapshot", ...looking]);
    expect(t.calls()).toEqual(["tabs new", "tabs list"]);
    await t.proxy.close();
  });

  it("doesn't start while it's held, even to look or list: starting opens a tab", async () => {
    const t = setup();
    await init(t);
    t.person.has = HELD;
    await t.proxy.handle(call(2, "browser_snapshot"));
    expect((await t.reply(2)).result).toEqual(held);
    await t.proxy.handle({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    expect((await t.reply(3)).error.message).toBe(HELD);
    expect(t.calls()).toEqual([]);
  });

  it.each(["initialize", "tab"] as const)("holds the pending action when takeover happens during %s startup", async (stage) => {
    const t = setup({ tools: [{ name: "browser_navigate" }] }, stage);
    await init(t);
    try {
      await t.proxy.handle(call(3, "browser_navigate", { url: "etsy.com" }));
      expect((await t.reply(3)).result).toEqual(held);
      expect(t.calls()).toEqual(stage === "initialize" ? [] : ["tabs new"]);
      expect(t.ran()).toEqual([]);
    } finally {
      await t.proxy.close();
    }
  });

  it("checks each call of a batch", async () => {
    const t = setup({ tools: [{ name: "browser_navigate" }] });
    await init(t);
    await t.proxy.handle(call(2, "browser_snapshot"));
    await t.reply(2);
    t.person.has = HELD;
    await t.proxy.handle([call(7, "browser_click"), call(8, "browser_snapshot")] as never);
    expect((await t.reply(7)).result).toEqual(held);
    await t.reply(8);
    expect(t.ran()).toEqual(["browser_snapshot", "browser_snapshot"]);
    await t.proxy.close();
  });

  it("leaves its tab open when a person has the computer as it ends", async () => {
    const t = setup({ tools: [{ name: "browser_navigate" }] });
    await init(t);
    await t.proxy.handle(call(2, "browser_snapshot"));
    await t.reply(2);
    t.person.has = HELD;
    await t.proxy.close();
    expect(t.calls()).toEqual(["tabs new"]);
  });
});

/** A stand-in for Bubble AI's HTTP API: answers with `say`, and keeps what was asked. */
async function fakeHub(say: () => { status: number; body: unknown }) {
  const asked: { url: string; method: string; headers: http.IncomingHttpHeaders }[] = [];
  const server = http.createServer((q, r) => {
    asked.push({ url: q.url!, method: q.method!, headers: q.headers });
    const a = say();
    r.writeHead(a.status, { "content-type": "application/json" }).end(JSON.stringify(a.body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { url, asked, close: () => new Promise((r) => server.close(r)) };
}

describe("asking Bubble AI whether a person has the computer", () => {
  it("goes ahead when it's free, and with a Bubble AI from before this; says why when it isn't", async () => {
    let answer = { status: 200, body: { ok: true } as unknown };
    const hub = await fakeHub(() => answer);
    const { free } = askBubble({ BUBBLE_URL: hub.url, BUBBLE_TOKEN: "tok" });
    expect(await free()).toBeNull();
    answer = { status: 404, body: { error: "not found" } };
    expect(await free()).toBeNull();
    answer = { status: 409, body: { error: HELD } };
    expect(await free()).toBe(HELD);
    answer = { status: 502, body: "<html>" };
    expect(await free()).toMatch(/Try again in a moment/);
    expect(hub.asked[0]).toMatchObject({ url: "/api/computers/mine/free", method: "GET", headers: { authorization: "Bearer tok" } });
    await hub.close();
    expect(await free()).toMatch(/couldn't be reached.*Try again in a moment/);
  });

  it("names its run plainly, never with the key some runs carry", async () => {
    const hub = await fakeHub(() => ({ status: 200, body: {} }));
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bubble-run-")), "run");
    await askBubble({ BUBBLE_URL: hub.url, BUBBLE_RUN: "run_first.secretkey" }).free();
    fs.writeFileSync(file, "run_now.otherkey\n");
    await askBubble({ BUBBLE_URL: hub.url, BUBBLE_RUN: "run_first", BUBBLE_RUN_FILE: file }).free();
    fs.writeFileSync(file, "");
    await askBubble({ BUBBLE_URL: hub.url, BUBBLE_RUN: "run_first", BUBBLE_RUN_FILE: file }).free();
    expect(hub.asked.map((a) => a.headers["x-wisp-run"])).toEqual(["run_first", "run_now", undefined]);
    await hub.close();
  });

  it("doesn't ask to start a computer that's already up", async () => {
    const hub = await fakeHub(() => ({ status: 200, body: {} }));
    await askBubble({ BUBBLE_URL: hub.url, BUBBLE_BROWSER_UP: "1" }).start();
    expect(hub.asked).toEqual([]);
    await askBubble({ BUBBLE_URL: hub.url }).start();
    expect(hub.asked).toMatchObject([{ url: "/api/computers/mine/act", method: "POST" }]);
    await hub.close();
  });
});

describe.skipIf(process.platform === "win32")("the browser tools of a harness inside its VM", () => {
  let run: ChildProcess | undefined;
  afterEach(() => run?.kill());

  it("are the same stand-in, copied into the VM as one file, and hold back what acts", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-inside-"));
    let person: string | null = null;
    const hub = await fakeHub(() => (person ? { status: 409, body: { error: person } } : { status: 200, body: { ok: true } }));
    // the VM's browser tools, as the image's command: the fake, and what it was given
    fs.writeFileSync(path.join(dir, "fake.js"), FAKE_MCP);
    const toolLog = path.join(dir, "tools.log");
    const browserBin = path.join(dir, "browser-mcp");
    fs.writeFileSync(browserBin, `#!/bin/sh\necho "$WISP_AGENT" > "${dir}/agent"\nexec "${process.execPath}" -e "$(cat "${dir}/fake.js")" "${dir}/tabs.log" "${toolLog}"\n`, { mode: 0o755 });
    const daemon = new NodeDaemon({ hub: hub.url, token: "device", name: "box", dir: path.join(dir, "node") }, () => {}, {}, new ComputerHost({ dir: path.join(dir, "node") }));
    (daemon as any).harnessToken = async () => "agent-token";
    const vm = { name: "wisp-cmp_1", user: "wisp", shared: true, home: path.join(dir, "vm-home"), hubUrl: async () => hub.url, writeFile: async (p: string, code: string) => (fs.mkdirSync(path.dirname(p), { recursive: true }), fs.writeFileSync(p, code)) };
    const spec = await (daemon as any).vmBrowserSpec("agt_1", "run_abc", vm, browserBin);
    expect(spec).toMatchObject({ command: "node", args: [path.join(vm.home, ".bubble-ai", "bubble-ai-browser.mjs")], env: { BUBBLE_URL: hub.url, BUBBLE_TOKEN: "agent-token", BUBBLE_RUN: "run_abc", BUBBLE_BROWSER_CMD: JSON.stringify([browserBin]), BUBBLE_BROWSER_UP: "1", WISP_AGENT: "agt_1" } });

    run = spawn(process.execPath, spec.args, { env: { ...process.env, ...spec.env }, stdio: ["pipe", "pipe", "inherit"] });
    const got: any[] = [];
    readline.createInterface({ input: run.stdout! }).on("line", (l) => got.push(JSON.parse(l)));
    const ask = async (m: { id: number }) => {
      run!.stdin!.write(JSON.stringify(m) + "\n");
      for (let i = 0; i < 500 && !got.some((r) => r.id === m.id); i++) await new Promise((r) => setTimeout(r, 10));
      return got.find((r) => r.id === m.id);
    };
    await ask({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } } as never);
    person = HELD;
    expect((await ask(call(2, "browser_click"))).result).toEqual(held);
    person = null;
    expect((await ask(call(3, "browser_navigate", { url: "etsy.com" }))).result.content[0].text).toBe("went to etsy.com");
    expect(fs.readFileSync(toolLog, "utf8").trim()).toBe("browser_navigate");
    expect(fs.readFileSync(path.join(dir, "agent"), "utf8").trim()).toBe("agt_1");
    // never a start asked of Bubble AI: the VM is up
    expect(hub.asked.map((a) => a.url)).not.toContain("/api/computers/mine/act");
    run.stdin!.end();
    await new Promise((r) => run!.once("exit", r));
    daemon.stop();
    await hub.close();
  }, 30_000);
});
