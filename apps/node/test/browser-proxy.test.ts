import { afterEach, describe, expect, it, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { askBubble, BrowserProxy } from "../src/computers/browser-proxy.ts";
import { PrivateValues } from "../src/computers/private-values.ts";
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
  if (m.method === "tools/call" && m.params.name === "browser_run_code_unsafe" && m.params.arguments.code.includes("BUBBLE-BOXES")) {
    const look = process.argv[3] && JSON.parse(require("fs").readFileSync(process.argv[3], "utf8"));
    // a look that takes too long: answered all the same, when nobody waits for it any more
    if (look && look.after) return setTimeout(() => out({ result: { content: [{ type: "text", text: "### Error\\nError: BUBBLE-BOXES " + JSON.stringify(look) }], isError: true } }), look.after);
    log("look" + (/evaluate\\(inPage, "(on|off)"/.exec(m.params.arguments.code)?.[1] ?? ""));
    return out({ result: { content: [{ type: "text", text: look === null ? "### Error\\nno page" : "### Error\\nError: BUBBLE-BOXES " + JSON.stringify(look || { sure: true, boxes: [] }) }], isError: true } });
  }
  if (m.method === "tools/call" && m.params.arguments.echo) return out({ result: { content: [...m.params.arguments.echo, { type: "text", text: "given " + JSON.stringify(m.params.arguments.filename ?? null) }] } });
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
  const person = { has: null as string | null, asked: 0, acting: [] as (boolean | undefined)[], marks: false, takesNext: false };
  const free = async (acting?: boolean) => (person.asked++, person.acting.push(acting), person.has);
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
            ((takeoverAt === "tab" || person.takesNext) && String(reply.id).startsWith("wisp-own-"))) person.has = HELD;
      }
    });
    return child;
  };
  const command = [process.execPath, "-e", FAKE_MCP, logFile, toolLog, path.join(dir, "look.json")];
  const proxy = new BrowserProxy({ spawnChild, command, toolsFile, start: async () => void starts++, free, showing: async () => person.marks, write: (m) => void out.push(m) });
  const reply = async (id: number) => {
    for (let i = 0; i < 1200 && !out.some((m) => m.id === id); i++) await new Promise((r) => setTimeout(r, 10));
    return out.find((m) => m.id === id);
  };
  const lines = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n") : []);
  // what the pages say of their private boxes; null: they can't be asked
  const lookFile = path.join(dir, "look.json");
  const pages = (look: unknown) => fs.writeFileSync(lookFile, JSON.stringify(look));
  pages({ sure: true, boxes: [] });
  const calls = () => lines(logFile).filter((l) => !l.startsWith("look"));
  const looks = () => lines(logFile).filter((l) => l.startsWith("look")).map((l) => l.slice(4));
  return { proxy, command, out, reply, toolsFile, calls, ran: () => lines(toolLog), person, pages, looks, starts: () => starts };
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

  it("leaves its tab open while something it marked there is still up, and says which calls change the page", async () => {
    const t = setup({ tools: [{ name: "browser_navigate" }] });
    await init(t);
    await t.proxy.handle(call(3, "browser_navigate", { url: "etsy.com" }));
    await t.reply(3);
    // once as the agent's own, for the call; what's asked while its tab opens, and right before it goes, isn't
    expect(t.person.acting[0]).toBe(true);
    expect(t.person.acting.slice(1).every((x) => x === undefined)).toBe(true);
    t.person.marks = true;
    await t.proxy.close();
    expect(t.calls()).toEqual(["tabs new"]);
  });

  it("closing its tab is asked for as that, not as the agent working there again", async () => {
    let help: string | null = "Sign in to the shop";
    const hub = await fakeHub((url) => {
      // what the hub does: any other question means the agent is back at work, so a hand it asked for is over
      if (!url.includes("ending=1")) help = null;
      return { status: 200, body: { ok: true, marks: false, asked: !!help } };
    });
    const t = setup({ tools: [{ name: "browser_navigate" }] });
    const { free, showing } = askBubble({ BUBBLE_URL: hub.url, BUBBLE_TOKEN: "tok" });
    const proxy = new BrowserProxy({ command: t.command, toolsFile: t.toolsFile, start: async () => {}, free, showing, write: (m) => void t.out.push(m) });
    await proxy.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    await proxy.handle(call(3, "browser_navigate", { url: "etsy.com" }));
    await t.reply(3);
    help = "Sign in to the shop";
    await proxy.close();
    expect(help).toBe("Sign in to the shop");
    // and the page it needs that on is still there
    expect(t.calls()).toEqual(["tabs new"]);
    await hub.close();
  });

  it("holds back a call when someone took the computer while the pages were asked for their private boxes", async () => {
    const t = setup({ tools: [{ name: "browser_navigate" }] });
    await init(t);
    await t.proxy.handle(call(3, "browser_navigate", { url: "etsy.com" }));
    await t.reply(3);
    t.person.takesNext = true;
    await t.proxy.handle(call(4, "browser_navigate", { url: "ebay.com" }));
    expect((await t.reply(4)).result).toEqual(held);
    expect(t.ran()).toEqual(["browser_navigate"]);
    await t.proxy.close();
  });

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

describe("what's in private boxes", () => {
  const text = (t: string) => ({ type: "text", text: t });
  const SNAPSHOT = '### Page\n- Page URL: https://till.example/\n### Snapshot\n```yaml\n- textbox "Your word" [ref=e5]: "4821"\n- textbox "City" [ref=e6]: Lisbon\n```';
  const WORD = { v: "4821", names: ["Your word"] };
  const start = async () => {
    const t = setup({ tools: [{ name: "browser_snapshot" }] });
    await t.proxy.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    return t;
  };
  const said = async (t: ReturnType<typeof setup>, id: number, name: string, args: Record<string, unknown>) => {
    await t.proxy.handle(call(id, name, args));
    return (await t.reply(id)).result.content as { type: string; text?: string }[];
  };

  it("never reaches the harness, whichever tool answers, while ordinary boxes still show", async () => {
    const t = await start();
    t.pages({ sure: true, boxes: [WORD] });
    const [page] = await said(t, 2, "browser_snapshot", { echo: [text(SNAPSHOT)] });
    expect(page.text).toContain('"Your word" [ref=e5]: (private, filled in)');
    expect(page.text).toContain('"City" [ref=e6]: Lisbon');
    // gone from the page by the time the answer comes: it was seen before the call
    t.pages({ sure: true, boxes: [] });
    expect((await said(t, 3, "browser_console_messages", { echo: [text("[LOG] pin is 4821")] }))[0].text).toBe("[LOG] pin is (private)");
    expect(JSON.stringify(t.out)).not.toContain("4821");
    // nor does this one's own asking
    expect(JSON.stringify(t.out)).not.toContain("BUBBLE-BOXES");
    expect(t.out.map((m) => m.id)).toEqual([1, 2, 3]);
    await t.proxy.close();
  });

  it("keeps a look that's answered too late to itself", async () => {
    const t = await start();
    t.pages({ sure: true, boxes: [WORD], after: 4300 });
    const content = await said(t, 2, "browser_snapshot", { echo: [text(SNAPSHOT)] });
    expect(content[0].text).not.toMatch(/4821|Lisbon/);
    // both looks came in by now, the one before the call and the one after it
    await new Promise((r) => setTimeout(r, 1500));
    expect(t.out.map((m) => m.id)).toEqual([1, 2]);
    expect(JSON.stringify(t.out)).not.toMatch(/4821|BUBBLE-BOXES/);
    await t.proxy.close();
  }, 30_000);

  it("says so when an answer can't be cleaned, instead of leaving the agent waiting", async () => {
    const t = await start();
    const clean = vi.spyOn(PrivateValues.prototype, "message").mockImplementationOnce(() => {
      throw new RangeError("Maximum call stack size exceeded");
    });
    expect((await said(t, 2, "browser_snapshot", { echo: [text(SNAPSHOT)] }))[0].text).toContain("couldn't be checked for private boxes");
    clean.mockRestore();
    const learn = vi.spyOn(PrivateValues.prototype, "learn").mockImplementationOnce(() => {
      throw new URIError("URI malformed");
    });
    expect((await said(t, 3, "browser_snapshot", { echo: [text(SNAPSHOT)] }))[0].text).toContain('"City" [ref=e6]: Lisbon');
    learn.mockRestore();
    await t.proxy.close();
  });

  it("shows no text box's value while the pages can't be asked", async () => {
    const t = await start();
    t.pages(null);
    const [page] = await said(t, 2, "browser_snapshot", { echo: [text(SNAPSHOT)] });
    expect(page.text).not.toMatch(/4821|Lisbon/);
    t.pages({ sure: false, boxes: [WORD] });
    expect((await said(t, 3, "browser_snapshot", { echo: [text(SNAPSHOT)] }))[0].text).not.toMatch(/4821|Lisbon/);
    await t.proxy.close();
  });

  it("shows them as dots in a picture, and gives none when it couldn't", async () => {
    const t = await start();
    const image = { type: "image", data: "AAAA", mimeType: "image/png" };
    expect((await said(t, 2, "browser_take_screenshot", { echo: [image], filename: "a.png" }))[0]).toEqual(image);
    expect(t.looks().slice(-2)).toEqual(["on", "off"]);
    expect((t.out.at(-1).result.content as { text?: string }[]).at(-1)!.text).toBe('given "a.png"');
    t.pages({ sure: false, boxes: [] });
    const none = await said(t, 3, "browser_take_screenshot", { echo: [image] });
    expect(none).toEqual([text(expect.stringContaining("No picture") as never)]);
    await t.proxy.close();
  });

  it("gives the answer instead of saving it to a file, which nothing would clean", async () => {
    const t = await start();
    const out = await said(t, 2, "browser_snapshot", { echo: [text(SNAPSHOT)], filename: "page.yml" });
    expect(out[1].text).toBe("given null");
    expect(out[2].text).toContain("instead of saved to page.yml");
    await t.proxy.close();
  });

  it("answers in order, however long the pages take", async () => {
    const t = await start();
    await Promise.all([2, 3, 4].map((id) => t.proxy.handle(call(id, "browser_navigate", { url: `${id}.example` }))));
    await t.reply(4);
    expect(t.out.map((m) => m.id)).toEqual([1, 2, 3, 4]);
    await t.proxy.close();
  });
});

/** A stand-in for Bubble AI's HTTP API: answers with `say`, and keeps what was asked. */
async function fakeHub(say: (url: string) => { status: number; body: unknown }) {
  const asked: { url: string; method: string; headers: http.IncomingHttpHeaders }[] = [];
  const server = http.createServer((q, r) => {
    asked.push({ url: q.url!, method: q.method!, headers: q.headers });
    const a = say(q.url!);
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
    const { free, showing } = askBubble({ BUBBLE_URL: hub.url, BUBBLE_TOKEN: "tok" });
    expect(await free()).toBeNull();
    expect(await showing!()).toBe(false);
    answer = { status: 200, body: { ok: true, marks: true } };
    expect(await showing!()).toBe(true);
    await free(true);
    expect(hub.asked.at(-1)!.url).toBe("/api/computers/mine/free?acting=1");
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
