import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { BrowserProxy } from "../src/computers/browser-proxy.ts";
import { PRIVATE_IN_PAGE } from "../src/computers/private-boxes.ts";
import type { PrivateBox } from "../src/computers/private-values.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 100_000 });

// made-up pages with made-up values, in a (headless) Chrome of this test's own
const CHROME = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => fs.existsSync(p));
/** The real tools (Playwright MCP, the version docker/computer installs), where they are: BUBBLE_PLAYWRIGHT_MCP, or on the PATH. */
const TOOLS = process.env.BUBBLE_PLAYWRIGHT_MCP ?? (spawnSync("sh", ["-c", "command -v playwright-mcp"]).stdout?.toString().trim() || undefined);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const TILL = (other: string) => `<title>Till</title><h1>Till</h1>
  <label>Till PIN <input id="pin"></label>
  <input type="password" id="nolabel" placeholder="Your word"><input type="password" id="bare">
  <label>One moment <input id="otp" autocomplete="one-time-code"></label>
  <label>Year <input id="year" autocomplete="cc-exp-year"></label>
  <input id="dots" aria-label="Answer" style="-webkit-text-security: disc">
  <label>City <input id="city"></label><label>Notes <textarea id="notes"></textarea></label>
  <div id="digits">${"<input maxlength=1 aria-label=Digit>".repeat(6)}</div>
  <div id="host"></div><iframe src="${other}/card" title="pay"></iframe>
  <div id="phrase" contenteditable role="textbox" aria-label="Recovery phrase"><p>ripple candle orbit fence</p><p>velvet</p></div><input type="hidden" name="otp_required" value="Lisbon">
  <button id="go" onclick="console.log('pin is ' + pin.value); fetch('/api', { method: 'POST', body: JSON.stringify({ a: pin.value, b: nolabel.value }) })">Go</button>
  <button id="leave" onclick="location.href = '/done?ref=' + encodeURIComponent(nolabel.value)">Leave</button>
  <script>host.attachShadow({ mode: "open" }).innerHTML = "<label>Card number <input id=c></label>";</script>`;
/** What a page has around its boxes: a frame shut off from the page, one a script filled, and an embed far down that hasn't loaded. */
const EMBEDS = (other: string) => `<title>Post</title><label>City <input value="Lisbon"></label><label>Password <input type="password" value="amber-kite-9"></label>
  <iframe sandbox srcdoc="<label>Passcode <input value='slate-owl-5'></label>"></iframe><iframe id="filled"></iframe>
  <script>filled.contentDocument.body.innerHTML = "<label>Secret key <input value='coral-fox-3'></label>"; filled.contentDocument.close();</script>
  <div style="height: 20000px"></div><iframe loading="lazy" src="${other}/card" title="video"></iframe>`;
const LONG = "Your answer to the question we asked when you opened the account. ".repeat(8).trim();
/**
 * Boxes the tools may name differently from the page's own reading: stars and colons, words nobody is
 * shown, a label that's only an icon, and a very long one. Their values are short or plain words, which
 * aren't looked for just anywhere.
 */
const LABELS = `<title>Sign in</title><style>.after::after { content: " *" } .before::before { content: "* " } .lock::before { content: "\\f023" }</style>
  <p><label>Code<span>*</span> <input autocomplete="one-time-code" value="482193"></label>
  <p><label for="mui">Code<span aria-hidden="true"> *</span></label><input id="mui" autocomplete="one-time-code" value="730516">
  <p><label class="after">Digits <input autocomplete="one-time-code" value="915274"></label>
  <p><label class="before">Number <input autocomplete="one-time-code" value="268351"></label>
  <p><label>Answer <span aria-hidden="true">(needed)</span> <input type="password" value="sunflower"></label>
  <p><label>Heslo <span style="display: none">Wrong, try again</span> <input type="password" value="marigold"></label>
  <p><label>Passord <span style="visibility: hidden">Required</span> <input type="password" value="bluebell"></label>
  <p><span id="said">Lozinka <span hidden>is too short</span></span> <input type="password" aria-labelledby="said" value="foxglove">
  <p><label><svg width="9" height="9"></svg> <input type="password" placeholder="Password" value="lavender"></label> <a href="/forgot">Forgot it?</a> <button>Next</button>
  <p><label for="fa"><i class="lock"></i></label><input id="fa" type="password" placeholder="Password" value="snowdrop">
  <p><label><span aria-hidden="true">Digits</span> <input type="number" autocomplete="one-time-code" value="604417"></label>
  <p><label>${LONG} <input type="password" value="hyacinth"></label>
  <p><label><svg width="9" height="9"></svg> <input placeholder="Email" value="sam"></label>`;
const FILL = `pin.value = "4821"; nolabel.value = "zebra's quartz & co"; bare.value = "mango-77"; otp.value = "993311"; year.value = "2031"; dots.value = "rosebud lane"; city.value = "Lisbon"; notes.value = "call Sam";
  [...document.querySelectorAll("#digits input")].forEach((e, i) => (e.value = "605142"[i])); host.shadowRoot.querySelector("input").value = "4000 1234 1234 1234"; 1`;
const SECRETS = ["4821", "zebra", "quartz", "mango", "993311", "rosebud", "605142", "4000 1234", "4000123412341234", "737", "ripple", "velvet"];

describe.skipIf(!CHROME)("what's in private boxes on a page", () => {
  let shop: http.Server, bank: http.Server, chrome: ChildProcess, dir: string, port: number, url: string;
  const serve = async (page: (q: http.IncomingMessage) => string) => {
    const s = http.createServer((q, r) => r.writeHead(200, { "content-type": "text/html" }).end(page(q)));
    await new Promise<void>((r) => s.listen(0, r));
    return s;
  };
  beforeAll(async () => {
    bank = await serve(() => `<label>Security code <input value="737"></label>`);
    const other = `http://localhost:${(bank.address() as { port: number }).port}`;
    shop = await serve((q) => (q.url === "/" ? TILL(other) : q.url === "/post" ? EMBEDS(other) : q.url === "/labels" ? LABELS : `<title>Done</title><p>Thanks, all set in 2031</p>`));
    url = `http://127.0.0.1:${(shop.address() as { port: number }).port}/`;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-private-"));
    chrome = spawn(CHROME!, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--use-mock-keychain", "about:blank"], { stdio: "ignore" });
    const file = path.join(dir, "DevToolsActivePort");
    for (let i = 0; i < 900 && !(fs.existsSync(file) && fs.readFileSync(file, "utf8").includes("\n")); i++) await sleep(100);
    port = Number(fs.readFileSync(file, "utf8").split("\n")[0]);
  });
  afterAll(async () => {
    chrome?.kill();
    shop?.close();
    bank?.close();
    await sleep(500);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  /** A tab of this test's own on a page: code run in it, and closing it. */
  const open = async (at: string) => {
    const t = (await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(at)}`, { method: "PUT" })).json()) as { id: string; webSocketDebuggerUrl: string };
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((r) => (ws.onopen = r));
    let n = 0;
    const evaluate = (expression: string) =>
      new Promise<any>((r) => {
        const id = ++n;
        ws.addEventListener("message", (m) => ((a) => a.id === id && r(a.result?.result?.value))(JSON.parse(String(m.data))));
        ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
      });
    const close = async () => {
      ws.close();
      await fetch(`http://127.0.0.1:${port}/json/close/${t.id}`);
    };
    return { evaluate, close };
  };

  it("finds them by what they are, not only by name, and leaves ordinary ones out", async () => {
    const { evaluate, close } = await open(url);
    for (let i = 0; i < 200 && !(await evaluate("document.readyState === 'complete' && !!document.querySelector('#host')?.shadowRoot")); i++) await sleep(50);
    await evaluate(FILL);
    const boxes = (await evaluate(`(${PRIVATE_IN_PAGE})("")`)) as PrivateBox[];
    expect(boxes.map((b) => b.v).sort()).toEqual(["4821", "zebra's quartz & co", "mango-77", "993311", "2031", "rosebud lane", "4000 1234 1234 1234", "ripple candle orbit fence\n\nvelvet", ..."605142", "605142"].sort());
    expect(boxes.find((b) => b.v === "2031")).toEqual({ v: "2031", names: ["Year"], common: true });
    expect(boxes.find((b) => b.v === "4821")!.names).toEqual(["Till PIN"]);
    // as dots for a picture, then just as it was
    const look = `[pin, city, dots].map((e) => getComputedStyle(e).webkitTextSecurity).join() + pin.getAttribute("style")`;
    await evaluate(`(${PRIVATE_IN_PAGE})("on")`);
    expect(await evaluate(look)).toMatch(/^disc,none,disc-webkit/);
    await evaluate(`(${PRIVATE_IN_PAGE})("off")`);
    expect(await evaluate(look)).toMatch(/^none,none,disc(null)?$/);
    await close();
  });

  it("also gives a label's words without the parts nobody is shown, last: the name shown to a person stays the whole one", async () => {
    const { evaluate, close } = await open(`${url}labels`);
    for (let i = 0; i < 200 && !(await evaluate("document.readyState === 'complete' && !!document.querySelector('#said')")); i++) await sleep(50);
    const names = new Map(((await evaluate(`(${PRIVATE_IN_PAGE})("")`)) as PrivateBox[]).map((b) => [b.v, b.names]));
    expect(names.get("sunflower")).toEqual(["Answer (needed)", "Answer"]);
    expect(names.get("marigold")).toEqual(["Heslo Wrong, try again", "Heslo"]);
    expect(names.get("bluebell")).toEqual(["Passord Required", "Passord"]);
    expect(names.get("foxglove")).toEqual(["Lozinka is too short", "Lozinka"]);
    // nothing to leave out, nothing added
    expect(names.get("915274")).toEqual(["Digits"]);
    await close();
  });

  const tools = () => {
    const out: any[] = [];
    const proxy = new BrowserProxy({ command: [process.execPath, TOOLS!, "--cdp-endpoint", `http://127.0.0.1:${port}`, "--snapshot-mode", "none", "--output-dir", path.join(dir, "out")], toolsFile: path.join(dir, "tools.json"), start: async () => {}, free: async () => null, write: (m) => void out.push(m) });
    let id = 0;
    const took: number[] = [];
    const use = async (name: string, args: Record<string, unknown> = {}) => {
      const mine = ++id, from = performance.now();
      await proxy.handle({ jsonrpc: "2.0", id: mine, method: "tools/call", params: { name, arguments: args } });
      for (let i = 0; i < 12_000 && !out.some((m) => m.id === mine); i++) await sleep(5);
      took.push(performance.now() - from);
      const r = out.find((m) => m.id === mine);
      return { text: (r.result.content as { text?: string }[]).map((c) => c.text ?? "").join("\n"), content: r.result.content as { type: string }[] };
    };
    return { proxy, out, took, use };
  };

  it.skipIf(!TOOLS)("isn't taken for unknown because of a frame with no page in it, and frames without an address are still asked", { timeout: 150_000 }, async () => {
    const { proxy, out, took, use } = tools();
    await use("browser_navigate", { url: `${url}post` });
    took.length = 0;
    expect((await use("browser_evaluate", { function: "() => 'amber-kite-9 slate-owl-5 coral-fox-3'" })).text).toMatch(/"\(private\) \(private\) \(private\)"/);
    expect((await use("browser_take_screenshot")).content.some((c) => c.type === "image")).toBe(true);
    if (process.env.BUBBLE_TIMES) console.log("ms per call with an embed that hasn't loaded:", took.map(Math.round).join(" "));
    // this version of the tools takes 30 seconds to outline a page with one, with or without the stand-in
    const page = await use("browser_snapshot");
    expect(page.text).toMatch(/textbox "City" .*: Lisbon/);
    for (const name of ["Password", "Passcode", "Secret key"]) expect(page.text, name).toMatch(new RegExp(`textbox "${name}" .*: \\(private, filled in\\)`));
    expect(JSON.stringify(out)).not.toMatch(/kite|slate-owl|coral/);
    await proxy.close();
  });

  it.skipIf(!TOOLS)("is hidden in its box however the tools themselves spell the box's name", async () => {
    const { proxy, out, use } = tools();
    await use("browser_navigate", { url: `${url}labels` });
    const page = await use("browser_snapshot");
    expect(page.text.split("\n").filter((l) => /- (textbox|spinbutton|\/placeholder|text: \(|text: sam)/.test(l)).map((l) => l.trim().replace(/ \[ref=\w+\]/, ""))).toEqual([
      '- textbox "Code*": (private, filled in)',
      '- textbox "Code": (private, filled in)',
      '- textbox "Digits *": (private, filled in)',
      '- textbox "* Number": (private, filled in)',
      '- textbox "Answer": (private, filled in)',
      '- textbox "Heslo": (private, filled in)',
      '- textbox "Passord": (private, filled in)',
      '- textbox "Lozinka": (private, filled in)',
      ...["- textbox:", "- /placeholder: Password", "- text: (private, filled in)"],
      ...['- textbox "\uf023":', "- /placeholder: Password", "- text: (private, filled in)"],
      "- spinbutton: (private, filled in)",
      `- textbox "${LONG}": (private, filled in)`,
      ...["- textbox:", "- /placeholder: Email", "- text: sam"],
    ]);
    // a search answers with a few lines around what it finds, here without that box's hint
    const found = (await use("browser_find", { text: '"Next"' })).text;
    expect(found).toMatch(/- textbox \[ref=\w+\]:\n\s+\.\.\.\n\s+- text: \(private, filled in\)/);
    expect(JSON.stringify(out)).not.toMatch(/482193|730516|915274|268351|604417|sunflower|marigold|bluebell|foxglove|lavender|snowdrop|hyacinth/);
    await proxy.close();
  });

  it.skipIf(!TOOLS)("is in no answer of the real tools", async () => {
    const { proxy, out, took, use } = tools();
    await use("browser_navigate", { url });
    // as a person would: nothing of it goes through the agent's tools
    const tab = ((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { url: string; webSocketDebuggerUrl: string }[]).find((x) => x.url === url)!;
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((r) => (ws.onopen = r));
    ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: FILL } }));
    await new Promise((r) => (ws.onmessage = r));

    const page = await use("browser_snapshot");
    for (const name of ["Till PIN", "Your word", "One moment", "Year", "Answer", "Card number", "Security code"]) expect(page.text, name).toMatch(new RegExp(`textbox "${name}" .*: \\(private, filled in\\)`));
    expect(page.text).toMatch(/textbox "Recovery phrase" .*:\n\s+- paragraph \[ref=\w+\]: \(private, filled in\)/);
    expect(page.text).toMatch(/textbox "City" .*: Lisbon/);
    expect(page.text).toMatch(/textbox "Notes" .*: call Sam/);
    expect((await use("browser_find", { text: "PIN" })).text).toContain("(private, filled in)");
    expect((await use("browser_evaluate", { function: "() => [pin.value, nolabel.value, city.value]" })).text).toMatch(/"\(private\)",\s+"\(private\)",\s+"Lisbon"/);
    const clicked = await use("browser_click", { element: "Go", target: "#go" });
    expect(clicked.text).not.toContain(".yml");
    expect((await use("browser_console_messages", { level: "info" })).text).toContain("pin is (private)");
    const sent = await use("browser_network_requests", { filter: "api" });
    const index = Number(/^(\d+)\. \[POST\]/m.exec(sent.text)![1]);
    expect((await use("browser_network_request", { index, part: "request-body" })).text).toContain("(private)");
    const picture = await use("browser_take_screenshot");
    expect(picture.content.some((c) => c.type === "image")).toBe(true);
    // the page is gone with its boxes, and its address still says what was in one
    const left = await use("browser_click", { element: "Leave", target: "#leave" });
    expect(left.text + (await use("browser_snapshot")).text).toMatch(/done\?ref=\(private\)/);
    // a card's year is an ordinary word anywhere else
    expect((await use("browser_snapshot")).text).toContain("all set in 2031");
    // without pictures, ports and times, which can hold any digits
    const seen = JSON.stringify(out, (k, v) => (k === "data" ? "" : v)).replace(/(localhost|127\.0\.0\.1):\d+|T[\d-]+Z/g, "");
    for (const s of SECRETS) expect(seen, s).not.toContain(s);
    expect(fs.existsSync(path.join(dir, "out")) ? fs.readdirSync(path.join(dir, "out")).filter((f) => f.endsWith(".yml")) : []).toEqual([]);
    if (process.env.BUBBLE_TIMES) console.log("ms per call:", took.map(Math.round).join(" "));
    ws.close();
    await proxy.close();
  });
});
