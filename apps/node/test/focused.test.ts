import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { ComputerSpec, FocusedBox } from "@bubble-ai/core";
import { AgentScreen } from "../src/computers/agent-screens.ts";
import { AgentWindow, findBrowser } from "../src/computers/agent-window.ts";
import { DockerVm } from "../src/computers/docker.ts";
import { exec, perform } from "../src/computers/driver.ts";
import { FOCUSED_SCRIPT } from "../src/computers/focused.ts";

// "which box does typing go to?" against a real (headless) Chrome, where this machine has one
const CHROME = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => fs.existsSync(p));
const START_MS = 90_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Pages by path. `frame` is another site's: a frame there is a process, and a target, of its own.
 * `near` is another origin of the same site (another port): a frame there stays in the page's process.
 */
const PAGES: Record<string, ((frame: string, near: string) => string) | undefined> = {
  "/form": () => `<title>Sign up</title>
    <input id="search" placeholder="Search the shop" value="typed already">
    <input id="pw" type="password" aria-label="Password" value="hunter2">
    <input id="shown" type="text" name="userPassword" value="hunter2">
    <input id="otp" autocomplete="one-time-code">
    <label>Expiry <input id="exp" autocomplete="cc-exp"></label>
    <input id="masked" style="-webkit-text-security: disc" title="Answer">
    <input id="pin" name="userPin">
    <input id="card" name="card_number">
    <label for="cvc">Security code</label><input id="cvc">
    <input id="key" aria-label="API key">
    <input id="ship" name="shippingAddress" aria-label="Shipping address">
    <label id="pick">Country <select id="country"><option>Narnia</option><option>Oz</option></select> <textarea>a draft nobody should see</textarea></label>
    <span id="notes-label">Notes</span><div id="notes" contenteditable aria-labelledby="notes-label notes">private words</div>
    <button id="go">Place the order</button>
    <div id="host"></div><my-vault id="vault"></my-vault>
    <iframe id="same" src="/inner"></iframe>
    <script>
      host.attachShadow({ mode: "open" }).innerHTML = '<input id="deep" aria-label="Recovery code">';
      customElements.define("my-vault", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "closed", delegatesFocus: true }).innerHTML = "<input type=password>"; } });
    </script>`,
  "/inner": () => `<label>Gift note <input id="gift"></label>`,
  "/pay": (frame) => `<title>Checkout</title><style>body{margin:0}iframe{border:0;width:300px;height:80px}</style><iframe src="${frame}/card"></iframe>`,
  "/signin": (_frame, near) => `<title>Sign in</title><style>body{margin:0}iframe{border:0;width:300px;height:80px}</style><iframe src="${near}/card"></iframe>`,
  "/card": () => `<title>Card</title><style>body{margin:0}input{width:200px;height:40px}</style><input name="cardnumber" autocomplete="cc-number" aria-label="Card number">`,
};

let shop: http.Server;
let bank: http.Server;
let help: http.Server;
let shopUrl: string;
let bankUrl: string;
let helpUrl: string;

async function serve(): Promise<[http.Server, number]> {
  const server = http.createServer((q, r) => {
    const page = PAGES[q.url!.split("?")[0]];
    r.writeHead(page ? 200 : 404, { "content-type": "text/html" }).end(page?.(bankUrl, helpUrl) ?? "");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return [server, (server.address() as { port: number }).port];
}

beforeAll(async () => {
  const [a, aPort] = await serve();
  const [b, bPort] = await serve();
  const [c, cPort] = await serve();
  (shop = a), (bank = b), (help = c);
  // two sites as the browser sees them (one by address, one by name), and another origin of the first
  shopUrl = `http://127.0.0.1:${aPort}`;
  bankUrl = `http://localhost:${bPort}`;
  helpUrl = `http://127.0.0.1:${cPort}`;
});
afterAll(() => {
  shop.close();
  bank.close();
  help.close();
});

describe.skipIf(!CHROME)("the box typing goes to in a VM's Chrome", () => {
  let chrome: ChildProcess | undefined;
  let profile: string;
  let port: number;
  let page: { send: (method: string, params?: object) => Promise<any>; close: () => void };

  async function session(url: string) {
    const ws = new WebSocket(url);
    await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
    const waiting = new Map<number, (v: unknown) => void>();
    let n = 0;
    ws.onmessage = (m) => {
      const r = JSON.parse(String(m.data));
      waiting.get(r.id)?.(r);
    };
    return { send: (method: string, params: object = {}) => new Promise<any>((r) => (waiting.set(++n, r), ws.send(JSON.stringify({ id: n, method, params })))), close: () => ws.close() };
  }
  const evaluate = async (expression: string) => (await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
  const go = async (url: string) => {
    await page.send("Page.navigate", { url });
    for (let i = 0; i < 200 && !(await evaluate(`location.href === ${JSON.stringify(url)} && document.readyState === "complete"`)); i++) await sleep(25);
    await sleep(150);
  };
  const focused = async (env: Record<string, string> = {}): Promise<FocusedBox | null> => {
    const r = await exec(process.execPath, ["--input-type=module", "-e", FOCUSED_SCRIPT], { env: { CDP_PORT: String(port), ...env }, timeoutMs: 15_000 });
    expect(r.code, r.stderr).toBe(0);
    return JSON.parse(r.stdout.toString().trim().split("\n").pop()!);
  };
  const on = async (id: string) => (await evaluate(`document.getElementById(${JSON.stringify(id)}).focus()`), focused());
  const click = async (x: number, y: number) => {
    for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    await sleep(200);
  };

  beforeAll(async () => {
    profile = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-focus-"));
    chrome = spawn(CHROME!, ["--headless=new", "--disable-gpu", "--use-mock-keychain", "--password-store=basic", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
    for (const end = Date.now() + START_MS; !port; await sleep(50)) {
      if (Date.now() > end) throw new Error("Chrome's debugging port didn't open");
      try {
        port = Number(fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]);
      } catch {}
    }
    let target: { type: string; webSocketDebuggerUrl: string } | undefined;
    for (let i = 0; i < 100 && !target; i++) target = ((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as any[]).find((t) => t.type === "page") ?? (await sleep(50), undefined);
    page = await session(target!.webSocketDebuggerUrl);
    // a headless window has no focus of its own: this stands in for the person's window in the VM
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  }, START_MS + 30_000);
  afterAll(async () => {
    page?.close();
    if (chrome) {
      const gone = new Promise((r) => chrome!.once("exit", r));
      chrome.kill();
      await gone;
    }
    // Chrome's helpers write in it a moment longer than Chrome itself runs; a leftover temp folder is no failure
    await fs.promises.rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  });

  it("names a box by its label, never by what's in it", async () => {
    await go(`${shopUrl}/form?token=abc#part`);
    expect(await on("search")).toEqual({ secret: false, role: "textbox", name: "Search the shop", url: `${shopUrl}/form`, title: "Sign up" });
    expect(await on("country")).toMatchObject({ role: "combobox", name: "Country", secret: false });
    expect(await on("notes")).toEqual({ secret: false, role: "textbox", name: "Notes", url: `${shopUrl}/form`, title: "Sign up" });
    expect(await on("go")).toEqual({ secret: false, role: "button", url: `${shopUrl}/form`, title: "Sign up" });
    const all = JSON.stringify([await on("search"), await on("country"), await on("notes"), await on("pw"), await on("go")]);
    for (const content of ["typed already", "Narnia", "draft", "private words", "hunter2", "Place the order"]) expect(all).not.toContain(content);
  }, 60_000);

  it("knows what's private: passwords, codes, cards and keys, shown or hidden", async () => {
    await go(`${shopUrl}/form`);
    for (const id of ["pw", "shown", "otp", "exp", "masked", "pin", "card", "cvc", "key"]) expect((await on(id))?.secret, id).toBe(true);
    for (const id of ["search", "country", "ship", "notes"]) expect((await on(id))?.secret, id).toBe(false);
  }, 60_000);

  it("looks into open shadow roots and frames of the same site, and says it can't tell past a closed one", async () => {
    await go(`${shopUrl}/form`);
    await evaluate(`host.shadowRoot.getElementById("deep").focus()`);
    expect(await focused()).toMatchObject({ name: "Recovery code", secret: true });
    await evaluate(`same.contentDocument.getElementById("gift").focus()`);
    expect(await focused()).toEqual({ secret: false, role: "textbox", name: "Gift note", url: `${shopUrl}/form`, title: "Sign up" });
    await evaluate(`document.getElementById("vault").focus()`);
    expect(await focused()).toBeNull();
    // on the page itself: nothing to type into but the page
    await evaluate(`document.activeElement.blur()`);
    expect(await focused()).toEqual({ secret: false, role: "document", url: `${shopUrl}/form`, title: "Sign up" });
  }, 60_000);

  // clicked again until it lands: Chrome can drop a click into a frame that has only just loaded
  const clickedBox = async () => expect.poll(async () => (await click(20, 20), focused()), { timeout: 20_000 });

  it("follows typing into a frame it can't read, of another site or the same, with the address of the page around it", async () => {
    await go(`${shopUrl}/pay`);
    await (await clickedBox()).toEqual({ secret: true, role: "textbox", name: "Card number", url: `${shopUrl}/pay`, title: "Checkout" });
    await go(`${shopUrl}/signin`);
    await (await clickedBox()).toEqual({ secret: true, role: "textbox", name: "Card number", url: `${shopUrl}/signin`, title: "Sign in" });
  }, 60_000);

  it("can't tell when no page has the focus, or there's no browser", async () => {
    await go(`${shopUrl}/form`);
    await on("search");
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: false });
    // Chrome without a window on Linux always says the page has it, so there's nothing to tell apart there
    if (!(await evaluate("document.hasFocus()"))) expect(await focused()).toBeNull();
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    expect(await focused({ CDP_PORT: "1" })).toBeNull();
  }, 60_000);

  it("answers quickly", async () => {
    await go(`${shopUrl}/form`);
    await on("search");
    const took: number[] = [];
    for (let i = 0; i < 5; i++) {
      const from = performance.now();
      await focused();
      took.push(Math.round(performance.now() - from));
    }
    console.log(`focused: ${took.join(", ")} ms a run, Node's start included`);
    expect(Math.min(...took)).toBeLessThan(2000);
  }, 60_000);
});

describe.skipIf(!findBrowser())("the box typing goes to in an agent's own window", () => {
  let win: AgentWindow;
  let dir: string;
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-focus-window-"));
    const ports = [shopUrl, bankUrl, helpUrl].map((u) => Number(new URL(u).port));
    win = new AgentWindow({ dir: path.join(dir, "w"), name: "Scout's window", lookup: async () => ["127.0.0.1"], allowAddress: (_ip, port) => ports.includes(port) });
  });
  afterAll(async () => {
    await win.stop();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const at = (p: string) => `http://shop.test:${new URL(shopUrl).port}${p}`;

  it("is null while it's closed, without opening it", async () => {
    expect(await perform(win, { action: "focused" })).toEqual({ focused: null });
    expect(win.running).toBe(false);
  });

  it("answers for the page in front, and frames of other sites or the same in it", async () => {
    bankUrl = `http://bank.test:${new URL(bankUrl).port}`;
    helpUrl = `http://shop.test:${new URL(helpUrl).port}`;
    await win.open(at("/form"));
    await (win as any).ask("Runtime.evaluate", { expression: `document.getElementById("pw").focus()` });
    expect(await perform(win, { action: "focused" })).toEqual({ focused: { secret: true, role: "textbox", name: "Password", url: at("/form"), title: "Sign up" } });
    for (const [path, title] of [["/pay", "Checkout"], ["/signin", "Sign in"]]) {
      await win.open(at(path));
      await expect.poll(async () => (await win.click(20, 20, "left", 1), win.focused()), { timeout: 20_000 }).toEqual({ secret: true, role: "textbox", name: "Card number", url: at(path), title });
    }
    const from = performance.now();
    for (let i = 0; i < 10; i++) await win.focused();
    console.log(`focused in an agent's window, inside another frame: ${((performance.now() - from) / 10).toFixed(1)} ms`);
  }, 60_000);
});

describe("asking a computer which box has focus", () => {
  const box: FocusedBox = { secret: false, role: "textbox", url: "https://shop.example/" };

  it("is null on a computer that can't say, and when asking fails", async () => {
    expect(await perform({ label: "x" } as never, { action: "focused" })).toEqual({ focused: null });
    expect(await perform({ label: "x", focused: async () => Promise.reject(new Error("gone")) } as never, { action: "focused" })).toEqual({ focused: null });
  });

  it("asks the Chrome on the agent's own screen", async () => {
    const asked: number[] = [];
    const screen = new AgentScreen({ label: "Desk", screen: async () => ({ display: 11, vncPort: 5911, cdpPort: 9311 }), focused: async (port: number) => (asked.push(port), box), files: {}, sh: () => null, vm: {} } as never, "agt_1");
    expect(await perform(screen, { action: "focused" })).toEqual({ focused: box });
    expect(asked).toEqual([9311]);
  });

  it.skipIf(process.platform === "win32")("runs the script in the VM, on the port asked", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-focus-vm-"));
    const engine = path.join(dir, "docker");
    fs.writeFileSync(engine, `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\necho '${JSON.stringify(box)}'\n`, { mode: 0o755 });
    const spec: ComputerSpec = { id: "cmp_1", name: "Desk", kind: "vm", config: {} };
    const vm = new DockerVm(spec, dir, { bin: engine, kind: "docker" });
    (vm as any).ready = async () => {};
    expect(await vm.focused(9311)).toEqual(box);
    const args = fs.readFileSync(path.join(dir, "args"), "utf8");
    expect(args).toContain("-e\nCDP_PORT=9311\n");
    expect(args).toContain("--input-type=module\n-e\n");
  });
});
