import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { Inspected, PageElement } from "@bubble-ai/core";
import { AgentWindow, findBrowser } from "../src/computers/agent-window.ts";
import { LOOK_SCRIPT } from "../src/computers/look-script.ts";
import { perform } from "../src/computers/driver.ts";
import { VM_GEOMETRY } from "../src/computers/inspect-page.ts";

/** "What's under this point?" in an agent's computer, for Point and Chat. */

const geometry = new Function(`return ${VM_GEOMETRY}`)() as {
  area(m: Record<string, number>): { x: number; y: number; width: number; height: number; scale: number };
  toPage(x: number, y: number, m: Record<string, number>): { x: number; y: number } | null;
  toScreen(r: { x: number; y: number; width: number; height: number }, m: Record<string, number>): { x: number; y: number; width: number; height: number };
};

describe("a VM's screen and its page", () => {
  // a maximized window under a panel: tab strip and toolbar take 80 pixels, no side borders
  const plain = { screenX: 0, screenY: 28, outerWidth: 1280, outerHeight: 720, innerWidth: 1280, innerHeight: 640, dpr: 1, zoom: 1 };
  // the same window with the browser zoomed to 125%: fewer, bigger page pixels
  const zoomed = { ...plain, innerWidth: 1024, innerHeight: 512, dpr: 1.25, zoom: 1.25 };

  it("leaves out the toolbar and the window's frame", () => {
    expect(geometry.area(plain)).toEqual({ x: 0, y: 108, width: 1280, height: 640, scale: 1 });
    expect(geometry.toPage(500, 208, plain)).toEqual({ x: 500, y: 100 });
    expect(geometry.toPage(500, 100, plain)).toBeNull();
    expect(geometry.area({ ...plain, screenX: 10, outerWidth: 1288 })).toMatchObject({ x: 14, width: 1280, y: 104 });
  });

  it("is right when the browser is zoomed", () => {
    expect(geometry.area(zoomed)).toEqual({ x: 0, y: 108, width: 1280, height: 640, scale: 1.25 });
    expect(geometry.toPage(500, 233, zoomed)).toEqual({ x: 400, y: 100 });
    expect(geometry.toScreen({ x: 400, y: 100, width: 80, height: 24 }, zoomed)).toEqual({ x: 500, y: 233, width: 100, height: 30 });
    // without the zoom the device says, the device ratio is the zoom (a VM's screen has one pixel per point)
    expect(geometry.area({ ...zoomed, zoom: 0 })).toEqual(geometry.area(zoomed));
    // a screen twice as dense keeps the zoom apart from the screen's scale
    expect(geometry.area({ ...zoomed, dpr: 2.5 })).toMatchObject({ x: 0, y: 216, width: 2560, scale: 2.5 });
  });

  it("clips a box to the page", () => {
    expect(geometry.toScreen({ x: -20, y: -50, width: 100, height: 100 }, plain)).toEqual({ x: 0, y: 108, width: 80, height: 50 });
    expect(geometry.toScreen({ x: 1200, y: 600, width: 200, height: 200 }, plain)).toEqual({ x: 1200, y: 708, width: 80, height: 40 });
  });
});

const PAGE = `<!doctype html><title>Monthly sales</title><style>body{margin:0;font:14px/20px sans-serif}.at{position:absolute;margin:0;box-sizing:border-box}</style>
<div class="at" style="left:20px;top:10px;width:600px;height:200px">
  <h1 class="at" style="left:0;top:0;width:200px;height:30px;font-size:20px">Monthly sales</h1>
  <div role="toolbar" class="at" style="left:300px;top:0;width:300px;height:32px"><button id="export" class="at" style="left:100px;top:0;width:100px;height:32px"><span>Export</span> <b>CSV</b></button></div>
  <table class="at" style="left:0;top:50px;width:400px;border-collapse:collapse"><caption>Weekly</caption>
    <tr style="height:30px"><th style="width:200px">Week</th><th style="width:200px">Orders</th></tr><tr style="height:30px"><td>Nov 1 to 7</td><td>412</td></tr></table>
</div>
<form class="at" style="left:20px;top:220px;width:600px;height:340px">
  <label class="at" for="user" style="left:0;top:0;width:80px">Email</label><input id="user" class="at" style="left:100px;top:0;width:200px;height:30px" value="orders@maplestreet.example">
  <label class="at" for="pw" style="left:0;top:40px;width:80px">Password</label><input id="pw" type="password" class="at" style="left:100px;top:40px;width:200px;height:30px" value="hunter2-secret">
  <input type="password" class="at" style="left:100px;top:80px;width:200px;height:30px" value="another-secret">
  <input autocomplete="one-time-code" class="at" style="left:100px;top:120px;width:200px;height:30px" value="123456-code" placeholder="Code">
  <input autocomplete="cc-number" class="at" style="left:100px;top:160px;width:200px;height:30px" value="4242424242424242">
  <textarea class="at" style="left:100px;top:200px;width:200px;height:30px">typed private notes</textarea>
  <label class="at" style="left:320px;top:200px;width:250px;height:30px">Extra <textarea style="width:100px;height:20px">inside the label</textarea></label>
  <select class="at" aria-label="Location" style="left:100px;top:240px;width:200px;height:30px"><option selected>Maple Street</option><option>Elm Street</option></select>
  <input type="submit" class="at" style="left:100px;top:280px;width:100px;height:30px" value="Sign in">
  <input type="checkbox" checked aria-label="Remember me" class="at" style="left:220px;top:285px;width:20px;height:20px">
  <div contenteditable="true" class="at" style="left:320px;top:280px;width:200px;height:30px">draft words typed</div>
</form>
<my-card class="at" style="left:660px;top:20px;width:300px;height:100px;display:block"></my-card>
<iframe class="at" style="left:660px;top:150px;width:300px;height:150px;border:5px solid #000;padding:7px" srcdoc="<body style='margin:0'><button style='position:absolute;left:20px;top:20px;width:120px;height:30px'>Framed button</button></body>"></iframe>
<a class="at" href="/next" style="left:660px;top:330px;width:200px;height:40px"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="Open the report" style="width:200px;height:40px"></a>
<input class="at" style="left:660px;top:390px;width:200px;height:30px;opacity:0" value="tok-unseen">
<input type="checkbox" checked aria-label="Drawn tick" class="at" style="left:900px;top:395px;width:20px;height:20px;opacity:0">
<input class="at" aria-label="Short box" style="left:660px;top:430px;width:80px;height:30px" value="tok-runs-past-the-end-of-this-narrow-box">
<div class="at" style="left:660px;top:470px;width:100px;height:30px;overflow:hidden"><input aria-label="Cut off" style="width:200px;height:30px" value="tok-cut"></div>
<div contenteditable="true" class="at" aria-label="Dots" style="left:660px;top:510px;width:200px;height:30px;-webkit-text-security:disc">tok-dots-edit</div>
<div role="textbox" tabindex="0" class="at" style="left:660px;top:550px;width:200px;height:30px;-webkit-text-security:disc">tok-dots-role</div>
<div role="textbox" tabindex="0" class="at" aria-label="Recovery code" style="left:660px;top:590px;width:200px;height:30px">tok-shown-plain</div>
<button class="at" style="left:660px;top:630px;width:200px;height:30px"><span style="opacity:0">tok-hidden-words</span> Visible words</button>
<textarea class="at" aria-label="Tall notes" style="left:900px;top:690px;width:200px;height:400px">tok-below-the-fold</textarea>
<button class="at" style="left:20px;top:1500px;width:100px;height:30px">Far down</button>
<div style="height:3000px"></div>
<script>customElements.define("my-card", class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: "open" }).innerHTML = '<section aria-label="Card"><button style="position:absolute;left:10px;top:10px;width:150px;height:40px">Shadow action</button></section>'; } });</script>`;

/** Boxes and card forms where a page's own script finds them last, or not at all. */
const hidden = (pay: string) => `<!doctype html><title>Hidden</title><body style="margin:0"><object style="position:absolute;left:0;top:0;width:300px;height:200px" type="text/html" data="/inside"></object>
  <shut-box style="position:absolute;left:400px;top:0;width:200px;height:50px"></shut-box><open-box style="position:absolute;left:400px;top:100px;width:200px;height:50px">Plain words</open-box>
  <script>customElements.define("shut-box", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "closed" }).innerHTML = "<input type=password>"; } }); customElements.define("open-box", class extends HTMLElement {});
  document.body.append(...Array.from({ length: 21000 }, () => document.createElement("i"))); document.body.insertAdjacentHTML("beforeend", '<input type="password" style="position:absolute;box-sizing:border-box;left:0;top:300px;width:200px;height:30px">' + \`${FRAME(220, `${pay}/card`).replace("top:100px", "top:300px")}\`);</script>`;

/** The answer for a point of the window. */
const at = async (win: AgentWindow, x: number, y: number, up?: number) => ((await perform(win, { action: "inspect", x, y, ...(up !== undefined ? { up } : {}) })) as { element: PageElement | null }).element;

const CARD = "<body style='margin:0'><label>Number <input autocomplete='cc-number' value='4242-other-site'></label>";
const FRAME = (left: number, src: string) => `<iframe style="position:absolute;left:${left}px;top:100px;width:200px;height:80px;border:0" src="${src}"></iframe>`;
/** A shop's own page around card forms from another site, one of them in a frame of the shop's own. */
const till = (pay: string) => `<!doctype html><title>Till</title><body style="margin:0"><p style="margin:0">Pay here</p>${FRAME(0, `${pay}/card`)}${FRAME(220, "/own")}${FRAME(440, "/around")}
  <object style="position:absolute;left:660px;top:100px;width:200px;height:80px" type="text/html" data="${pay}/card"></object>
  <iframe style="position:absolute;left:0;top:300px;width:200px;height:80px;border:0;opacity:0" src="${pay}/card"></iframe>
  <iframe style="position:absolute;left:220px;top:300px;width:200px;height:80px;border:0" srcdoc="<p>Our own words</p>"></iframe>`;

describe.skipIf(!findBrowser())("what's under a point, in an agent's window", () => {
  let dir: string;
  let site: http.Server;
  let port: number;
  let win: AgentWindow;
  /** what "/slow" answers once a test lets it */
  const held: (() => void)[] = [];

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-inspect-"));
    site = http.createServer((q, r) => {
      const pay = `http://pay.example:${port}`;
      const pages: Record<string, string> = { "/untitled": "<p>Signed in</p>", "/card": CARD, "/till": till(pay), "/own": "<p>Our own frame</p>", "/inside": `<body style="margin:0"><input type="password" style="position:absolute;box-sizing:border-box;left:10px;top:10px;width:100px;height:30px">${FRAME(20, `${pay}/card`)}`, "/around": `<body style="margin:0">${FRAME(20, `${pay}/card`).replace("top:100px;width:200px", "top:30px;width:100px")}`, "/hidden": hidden(pay), "/late": `<title>Late</title>${FRAME(0, `${pay}/slow`)}` };
      const send = () => r.setHeader("content-type", "text/html").end(q.url === "/slow" ? CARD : (pages[q.url!.split("?")[0]] ?? PAGE));
      if (q.url === "/slow") held.push(send); else send();
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    port = (site.address() as net.AddressInfo).port;
    win = new AgentWindow({ dir: path.join(dir, "scout"), name: "Scout's window", lookup: async () => ["127.0.0.1"], allowAddress: (_ip, p) => p === port });
    await win.open(`http://shop.test:${port}/?session=tok-in-address#tok-after-hash`);
  }, 40_000);
  afterAll(async () => {
    await win.stop();
    site.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }, 20_000);

  it("names a button, where it is and what it sits in", async () => {
    expect(await at(win, 460, 26)).toEqual({
      url: `http://shop.test:${port}/`,
      title: "Monthly sales",
      role: "button",
      name: "Export CSV",
      selector: "#export",
      rect: { x: 420, y: 10, width: 100, height: 32 },
      path: ["Monthly sales", "toolbar"],
      can: ["press"],
    });
  });

  it("picks cells, then walks out to the row and the table", async () => {
    expect(await at(win, 60, 125)).toMatchObject({ role: "cell", name: "Nov 1 to 7", rect: { x: 20, y: 110, width: 200, height: 30 } });
    expect((await at(win, 60, 125))!.path).toEqual(["Monthly sales", "Weekly"]);
    expect(await at(win, 60, 125, 1)).toMatchObject({ role: "row", name: "Nov 1 to 7 412", rect: { x: 20, y: 110, width: 400, height: 30 } });
    expect(await at(win, 60, 125, 2)).toMatchObject({ role: "table", name: "Weekly" });
    // further than there's anything to hold it stops at the outermost thing
    expect((await at(win, 60, 125, 20))!.rect).toEqual({ x: 20, y: 10, width: 600, height: 200 });
  });

  it("says only that a password or code box is one, never what's in it", async () => {
    for (const [y, name] of [[275, "Password"], [315, ""], [355, "Code"], [395, ""]] as const) {
      const found = await at(win, 200, y);
      expect(found, `at ${y}`).toMatchObject({ role: "textbox", name, secret: true });
      expect(found).not.toHaveProperty("value");
      expect(JSON.stringify(found)).not.toMatch(/hunter2|another-secret|123456|4242/);
    }
  });

  it("reads what a field holds as its value, never as its name", async () => {
    expect(await at(win, 200, 235)).toMatchObject({ role: "textbox", name: "Email", value: "orders@maplestreet.example", can: ["edit"] });
    expect(await at(win, 200, 435)).toMatchObject({ role: "textbox", name: "", value: "typed private notes" });
    expect(await at(win, 345, 435)).toMatchObject({ role: "label", name: "Extra" });
    expect(await at(win, 200, 475)).toMatchObject({ role: "combobox", name: "Location", value: "Maple Street" });
    expect(await at(win, 150, 515)).toMatchObject({ role: "button", name: "Sign in", can: ["press"] });
    expect(await at(win, 250, 515)).toMatchObject({ role: "checkbox", name: "Remember me", value: "checked" });
    expect(await at(win, 400, 515)).toMatchObject({ role: "textbox", name: "", value: "draft words typed", can: ["edit"] });
  });

  it("says nothing of a box whose dots hide what's typed, whatever kind of box, nor of one called private", async () => {
    for (const [y, name] of [[525, "Dots"], [565, ""], [605, "Recovery code"]] as const) {
      const found = await at(win, 760, y);
      expect(found, `at ${y}`).toMatchObject({ role: "textbox", name, secret: true });
      expect(JSON.stringify(found)).not.toContain("tok-");
    }
  });

  it("holds nothing that couldn't be read on the screen", async () => {
    // see-through, longer than its box, cut off by what holds it, partly below the window
    for (const [x, y, name] of [[760, 405, ""], [700, 445, "Short box"], [700, 485, "Cut off"], [1000, 700, "Tall notes"]] as const) {
      const found = await at(win, x, y);
      expect(found, `at ${x},${y}`).toMatchObject({ role: "textbox", name });
      expect(found).not.toHaveProperty("value");
      expect(JSON.stringify(found)).not.toContain("tok-");
    }
    expect(await at(win, 760, 645)).toMatchObject({ role: "button", name: "Visible words" });
    // a tick the page draws itself still shows
    expect(await at(win, 910, 405)).toMatchObject({ role: "checkbox", value: "checked" });
    // and the address comes without what's after "?" or "#"
    expect((await at(win, 460, 26))!.url).toBe(`http://shop.test:${port}/`);
  });

  it("goes into shadow roots and frames, adding the frame's edges", async () => {
    expect(await at(win, 700, 50)).toMatchObject({ role: "button", name: "Shadow action", rect: { x: 670, y: 30, width: 150, height: 40 }, path: ["Card"] });
    expect(await at(win, 700, 195)).toMatchObject({ role: "button", name: "Framed button", rect: { x: 692, y: 182, width: 120, height: 30 } });
  });

  it("picks the link, not the picture in it", async () => {
    expect(await at(win, 700, 350)).toMatchObject({ role: "link", name: "Open the report", can: ["open"] });
  });

  it("has nothing for an empty stretch of the page", async () => {
    expect(await at(win, 1100, 600)).toBeNull();
  });

  it("answers in the pixels of the picture it was asked in", async () => {
    const found = ((await perform(win, { action: "inspect", x: 230, y: 13, space: { width: 640, height: 400 } })) as { element: PageElement }).element;
    expect(found).toMatchObject({ name: "Export CSV", rect: { x: 210, y: 5, width: 50, height: 16 } });
  });

  const ask = async (question: object) => (await perform(win, { action: "inspect", x: 0, y: 0, ...question })) as Inspected;

  it("says which window it is when asked: its one, the whole of its screen", async () => {
    const window = { id: 1, title: "Monthly sales", app: expect.stringMatching(/Chrome|Chromium|Edge|Brave/), rect: { x: 0, y: 0, width: 1280, height: 800 }, url: `http://shop.test:${port}/` };
    expect(await ask({ x: 460, y: 26, any: true })).toMatchObject({ element: { name: "Export CSV" }, window });
    expect(await ask({ window: 1 })).toEqual({ element: null, window });
    expect(await ask({ window: 7 })).toEqual({ element: null, window: null });
    // past the outermost thing is the window; without asking about windows it stays where it was
    expect(await ask({ x: 60, y: 125, up: 20, any: true })).toMatchObject({ element: null, window });
    expect((await ask({ x: 60, y: 125, up: 20 })).element).toMatchObject({ rect: { x: 20, y: 10, width: 600, height: 200 } });
  });

  it("says what's in a dragged place, with the private boxes and without what they hold", async () => {
    const found = await ask({ rect: { x: 0, y: 0, width: 640, height: 570 }, any: true });
    expect(found.window).toMatchObject({ id: 1 });
    expect(found.secrets).toEqual([260, 300, 340, 380].map((y) => ({ x: 120, y, width: 200, height: 30 })));
    expect(found.things!.map((t) => t.name)).toEqual(expect.arrayContaining(["Monthly sales", "Export CSV", "Week", "Orders", "Nov 1 to 7", "412", "Sign in"]));
    expect(found.things!.find((t) => t.name === "Email" && t.role === "textbox")).toMatchObject({ value: "orders@maplestreet.example" });
    // top to bottom
    expect(found.things!.map((t) => t.rect.y)).toEqual(found.things!.map((t) => t.rect.y).sort((a, b) => a - b));
    expect(found.text).toContain("Week Orders\nNov 1 to 7 412");
    expect(found.text).toContain("Export CSV");
    expect(JSON.stringify(found)).not.toMatch(/hunter2|another-secret|123456|4242/);
  });

  it("gives a line's words under the place, and only those", async () => {
    expect((await ask({ rect: { x: 20, y: 110, width: 100, height: 30 } })).text).toBe("Nov 1 to 7");
    expect((await ask({ rect: { x: 220, y: 80, width: 200, height: 60 } })).text).toBe("Orders\n412");
  });

  it("holds nothing that couldn't be read, in a place either", async () => {
    const found = await ask({ rect: { x: 640, y: 380, width: 640, height: 420 } });
    expect(JSON.stringify(found)).not.toContain("tok-");
    expect(found.text).toMatch(/Visible\s+words/);
    // the see-through boxes, and the dots
    expect(found.secrets!.length).toBeGreaterThanOrEqual(3);
  });

  it("answers a place in the pixels of the picture it was asked in", async () => {
    const found = await ask({ rect: { x: 0, y: 0, width: 320, height: 285 }, space: { width: 640, height: 400 } });
    expect(found.secrets).toEqual(expect.arrayContaining([{ x: 60, y: 130, width: 100, height: 15 }]));
    expect(found.window).toMatchObject({ rect: { x: 0, y: 0, width: 640, height: 400 } });
  });

  it("is right after the page scrolled", async () => {
    await win.scroll(1000, 600, "down", 14);
    let found: PageElement | null = null;
    for (let i = 0; i < 100 && found?.name !== "Far down"; i++) {
      await new Promise((r) => setTimeout(r, 30));
      found = await at(win, 60, 115);
    }
    expect(found).toMatchObject({ name: "Far down", rect: { x: 20, y: 100, width: 100, height: 30 } });
  }, 20_000);

  it("keeps a page's address out of its window's title too, when that's all the title it has", async () => {
    await win.open(`http://shop.test:${port}/untitled?code=tok-in-address#tok-after-hash`);
    const found = await ask({ x: 20, y: 25, any: true });
    expect(found.window!.title).toBe(`shop.test:${port}/untitled`);
    expect(JSON.stringify(found)).not.toContain("tok-");
  });

  const whole = { rect: { x: 0, y: 0, width: 1280, height: 800 }, any: true };
  const box = (x: number, y: number, width = 200, height = 80) => ({ x, y, width, height });
  it("counts all of another site's frame as private: beside the page, in a frame of its own, and as an object", async () => {
    await win.open(`http://shop.test:${port}/till`);
    await vi.waitFor(async () => expect((await ask(whole)).text).toContain("Our own frame"), { timeout: 15_000 });
    const found = await ask(whole);
    // the shop's own frames are read, and one nobody can see hides nothing
    expect(found.secrets).toHaveLength(3);
    expect(found.secrets).toEqual(expect.arrayContaining([box(0, 100), box(460, 130, 100, 50), box(660, 100)]));
    expect(found.text).toContain("Our own words");
    expect(JSON.stringify(found)).not.toMatch(/4242|Number/);
    // a place that only touches one, and one beside them all
    expect((await ask({ rect: { x: 150, y: 150, width: 60, height: 10 }, any: true })).secrets).toEqual([box(0, 100)]);
    expect((await ask({ rect: { x: 230, y: 110, width: 60, height: 20 }, any: true })).secrets).toEqual([]);
  }, 30_000);

  it("finds them inside an object, at the end of a very long page, and in a part that keeps to itself", async () => {
    await win.open(`http://shop.test:${port}/hidden`);
    const all = [box(10, 10, 100, 30), box(20, 100), box(400, 0, 200, 50), box(0, 300, 200, 30), box(220, 300)];
    await vi.waitFor(async () => expect((await ask(whole)).secrets).toHaveLength(all.length), { timeout: 15_000 });
    expect((await ask(whole)).secrets).toEqual(expect.arrayContaining(all));
  }, 30_000);

  it("and so does one that hasn't loaded yet, before and after", async () => {
    await win.open(`http://shop.test:${port}/late`);
    await vi.waitFor(() => expect(held).toHaveLength(1), { timeout: 15_000 });
    expect((await ask(whole)).secrets).toEqual([box(0, 100)]);
    held.shift()!();
    for (let i = 0; i < 10; i++) {
      expect((await ask(whole)).secrets).toEqual([box(0, 100)]);
      await new Promise((r) => setTimeout(r, 50));
    }
  }, 30_000);

  it("has nothing while the window isn't open, and doesn't open it", async () => {
    const off = new AgentWindow({ dir: path.join(dir, "idle"), name: "Idle window" });
    expect(await at(off, 10, 10)).toBeNull();
    expect(await perform(off, { action: "inspect", x: 0, y: 0, window: 1 })).toEqual({ element: null, window: null });
    expect(await perform(off, { action: "inspect", x: 0, y: 0, rect: { x: 0, y: 0, width: 10, height: 10 } })).toEqual({ element: null, unsure: true });
    expect(off.running).toBe(false);
  });
});

const table = JSON.parse(readFileSync(new URL("../../../packages/core/src/private-boxes.json", import.meta.url), "utf8")) as { private: string[]; ordinary: string[] };
const NAMES = [...table.private, ...table.ordinary];
const [COLS, CELL, ROW] = [6, 210, 24];
/** A box for every name in core's table, labelled with it. */
const BOXES = `<!doctype html><meta charset="utf-8"><title>Boxes</title><style>body{margin:0;font:9px/12px sans-serif}label{position:absolute;width:${CELL}px;height:${ROW}px;display:flex;align-items:center;gap:4px;white-space:nowrap;overflow:hidden}input{width:60px;height:18px;flex:none;box-sizing:border-box}</style>${NAMES.map((n, i) => `<label style="left:${(i % COLS) * CELL}px;top:${Math.floor(i / COLS) * ROW}px"><input value="v${i}">${n}</label>`).join("")}`;

describe.skipIf(!findBrowser())("which boxes are private, by core's own table", () => {
  let dir: string;
  let site: http.Server;
  let win: AgentWindow;

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-inspect-boxes-"));
    site = http.createServer((q, r) => r.setHeader("content-type", "text/html; charset=utf-8").end(BOXES));
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    const port = (site.address() as net.AddressInfo).port;
    win = new AgentWindow({ dir: path.join(dir, "vera"), name: "Vera's window", lookup: async () => ["127.0.0.1"], allowAddress: (_ip, p) => p === port });
    await win.open(`http://boxes.test:${port}/`);
  }, 40_000);
  afterAll(async () => {
    await win.stop();
    site.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }, 20_000);

  it("keeps what a private box holds, and reads an ordinary one", async () => {
    expect(Math.ceil(NAMES.length / COLS) * ROW).toBeLessThanOrEqual(720);
    const wrong: string[] = [];
    for (const [i, name] of NAMES.entries()) {
      const found = await at(win, (i % COLS) * CELL + 30, Math.floor(i / COLS) * ROW + 12);
      const want = i < table.private.length;
      const ok = want ? found?.secret === true && found.value === undefined : !found?.secret && found?.value === `v${i}`;
      if (!ok) wrong.push(`${name}: ${JSON.stringify(found)}`);
    }
    expect(wrong).toEqual([]);
  }, 60_000);
});

describe.skipIf(!findBrowser())("the VM's own script, against a zoomed browser", () => {
  let dir: string;
  let site: http.Server;
  let child: ChildProcess;
  let cdp: number;

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-inspect-vm-"));
    const profile = path.join(dir, "profile");
    await fs.mkdir(path.join(profile, "Default"), { recursive: true });
    // every page at 125%, as after Ctrl and + in the VM's browser
    await fs.writeFile(path.join(profile, "Default", "Preferences"), JSON.stringify({ partition: { default_zoom_level: { x: Math.log(1.25) / Math.log(1.2) } } }));
    site = http.createServer((q, r) => r.setHeader("content-type", "text/html").end(PAGE));
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    const page = `http://127.0.0.1:${(site.address() as net.AddressInfo).port}/`;
    child = spawn(findBrowser()!.bin, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1280,800", "--use-mock-keychain", "--password-store=basic", "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-background-networking", "--disable-component-update", page], { stdio: "ignore" });
    for (let i = 0; i < 200; i++) {
      await new Promise((r) => setTimeout(r, 50));
      const file = await fs.readFile(path.join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
      cdp = Number(file.split("\n")[0]);
      if (cdp) break;
    }
    for (let i = 0; i < 100; i++) {
      const pages = (await (await fetch(`http://127.0.0.1:${cdp}/json/list`)).json()) as { type: string; url: string; title: string }[];
      if (pages.some((p) => p.type === "page" && p.title === "Monthly sales")) break;
      await new Promise((r) => setTimeout(r, 50));
    }
  }, 40_000);
  afterAll(async () => {
    const gone = new Promise((r) => child.once("exit", r));
    child.kill();
    await gone;
    site.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }, 20_000);

  /** The VM's script, run as the VM runs it: on stdin, with the question as its argument. No X tools here, so no window list. */
  const script = async (x: number, y: number, up = 0) => {
    const run = promisify(execFile)(process.execPath, ["--input-type=module", "-", JSON.stringify({ x, y, up })], { env: { PATH: "/nowhere", CDP_PORT: String(cdp) }, timeout: 20_000 });
    run.child.stdin!.end(LOOK_SCRIPT);
    return (JSON.parse((await run).stdout.trim()) as { element: PageElement | null }).element;
  };

  /** Where the browser itself says a page point is on the screen: a mouse moved there reports its own screen position. */
  const onScreen = async (x: number, y: number) => {
    const pages = (await (await fetch(`http://127.0.0.1:${cdp}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
    const ws = new WebSocket(pages.find((p) => p.type === "page")!.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener("open", r, { once: true }));
    let n = 0;
    const send = (method: string, params: object) =>
      new Promise<any>((resolve) => {
        const id = ++n;
        const on = (m: MessageEvent) => {
          const d = JSON.parse(String(m.data));
          if (d.id !== id) return;
          ws.removeEventListener("message", on);
          resolve(d.result);
        };
        ws.addEventListener("message", on);
        ws.send(JSON.stringify({ id, method, params }));
      });
    await send("Runtime.evaluate", { expression: "addEventListener('mousemove', (e) => (window.moved = [e.screenX, e.screenY]), true)" });
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    let at: [number, number] | null = null;
    for (let i = 0; i < 100 && !at; i++) at = (await send("Runtime.evaluate", { expression: "window.moved", returnByValue: true })).result.value ?? null;
    ws.close();
    return at!;
  };

  it("maps the screen to the page and back through the zoom", async () => {
    // the Export button is at 420,10 100×32 in page pixels, 1.25 screen pixels each
    const [x, y] = await onScreen(470, 26);
    const found = await script(x, y);
    expect(found).toMatchObject({ role: "button", name: "Export CSV", title: "Monthly sales" });
    const [left, top] = await onScreen(420, 10);
    for (const [got, want] of [[found!.rect!.x, left], [found!.rect!.y, top], [found!.rect!.width, 125], [found!.rect!.height, 40]]) expect(Math.abs(got - want)).toBeLessThanOrEqual(1);
    expect(await script(x, y, 1)).toMatchObject({ role: "toolbar" });
  }, 30_000);

  it("never reads a password, and has nothing off the page", async () => {
    const secret = await script(...(await onScreen(220, 275)));
    expect(secret).toMatchObject({ secret: true, name: "Password" });
    expect(JSON.stringify(secret)).not.toContain("hunter2");
    expect(await script(2, 2)).toBeNull();
  }, 30_000);
});
