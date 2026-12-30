import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { fitInto, type FocusedBox, type Inspected, type InspectedWindow, type KeyCombo, type PageElement, type WindowPage } from "@bubble-ai/core";
import { CdpPipe, type CdpEvent } from "./cdp-pipe.ts";
import { ActionError, type Button, type Direction, type Driver, type Look, type Shot, type Size } from "./driver.ts";
import { FOCUSED_IN_PAGE, type FocusAnswer } from "./focused.ts";
import { areaExpression, inspectExpression } from "./inspect-page.ts";
import { saidTitle } from "./x11-windows.ts";
import { PublicOnlyProxy, type Lookup } from "./public-only-proxy.ts";
import { localFiles, type Clipboard, type Files } from "./transfer.ts";

/**
 * An agent's own window: a browser that belongs to the agent, on a device that needn't run virtual
 * computers. It's the browser already installed here, started apart from the person's:
 *
 *   - It has no window on this screen. People watch it, and take it over, inside Bubble AI.
 *   - It has a profile of its own, so the person's tabs, sign-ins, passwords and extensions aren't in it.
 *   - Clicks and keys go to the page over a pipe, never to this computer's mouse or keyboard.
 *   - It opens public websites only (public-only-proxy.ts): no files, nothing on this computer or its network.
 *   - Downloads land in a folder of its own.
 */

/** Browsers this works with, best first: where each keeps its program. */
export function browserPlaces(platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): { name: string; bin: string }[] {
  if (platform === "darwin") {
    const app = (name: string, file = name) => ["/Applications", path.join(home, "Applications")].map((d) => ({ name, bin: path.join(d, `${name}.app/Contents/MacOS/${file}`) }));
    return [...app("Google Chrome"), ...app("Chromium"), ...app("Microsoft Edge"), ...app("Brave Browser")];
  }
  if (platform === "win32") {
    const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter((r): r is string => !!r);
    const exe = (name: string, rel: string) => roots.map((r) => ({ name, bin: path.win32.join(r, rel) }));
    return [...exe("Google Chrome", "Google\\Chrome\\Application\\chrome.exe"), ...exe("Microsoft Edge", "Microsoft\\Edge\\Application\\msedge.exe"), ...exe("Brave Browser", "BraveSoftware\\Brave-Browser\\Application\\brave.exe")];
  }
  const dirs = (env.PATH ?? "/usr/bin:/usr/local/bin").split(":").filter(Boolean);
  return [["Google Chrome", "google-chrome-stable"], ["Google Chrome", "google-chrome"], ["Chromium", "chromium"], ["Chromium", "chromium-browser"], ["Microsoft Edge", "microsoft-edge-stable"], ["Brave Browser", "brave-browser"]].flatMap(([name, file]) => dirs.map((d) => ({ name, bin: path.posix.join(d, file) })));
}

export function findBrowser(places = browserPlaces()): { name: string; bin: string } | null {
  return places.find((p) => fs.existsSync(p.bin)) ?? null;
}

/** What a device says about giving agents a window of their own. */
export function windowCapability(browser = findBrowser()): { ok: boolean; detail: string; browser?: string } {
  return browser ? { ok: true, detail: `Uses ${browser.name}, apart from yours`, browser: browser.name } : { ok: false, detail: "Needs Google Chrome or Microsoft Edge on this computer" };
}

const DEFAULT_SIZE: Size = { width: 1280, height: 800 };
/** The id `inspect` gives its one window. */
const WINDOW_ID = 1;
const LOAD_MS = 15_000;

/** A web address someone gave: with https:// when they left it out. Anything that isn't a website is refused. */
export function websiteUrl(target: string): string {
  const t = target.trim();
  if (t === "about:blank") return t;
  const named = /^[a-z][a-z0-9+.-]*:/i.test(t) && !/^[^/:]+:\d+(\/|$)/.test(t);
  let u: URL;
  try {
    u = new URL(named ? t : `https://${t}`);
  } catch {
    throw new ActionError(`"${t.slice(0, 200)}" isn't a web address`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new ActionError("This window opens websites only, not files or apps");
  if (!named && !u.hostname.includes(".")) throw new ActionError(`"${t.slice(0, 200)}" isn't a web address. This window opens websites only`);
  return u.href;
}

/** Keys as a page hears them: [key, code, Windows key code]. */
const KEYS: Record<string, [string, string, number, string?]> = {
  Enter: ["Enter", "Enter", 13, "\r"],
  Escape: ["Escape", "Escape", 27],
  Tab: ["Tab", "Tab", 9],
  Backspace: ["Backspace", "Backspace", 8],
  Delete: ["Delete", "Delete", 46],
  Insert: ["Insert", "Insert", 45],
  Space: [" ", "Space", 32, " "],
  Up: ["ArrowUp", "ArrowUp", 38],
  Down: ["ArrowDown", "ArrowDown", 40],
  Left: ["ArrowLeft", "ArrowLeft", 37],
  Right: ["ArrowRight", "ArrowRight", 39],
  Home: ["Home", "Home", 36],
  End: ["End", "End", 35],
  PageUp: ["PageUp", "PageUp", 33],
  PageDown: ["PageDown", "PageDown", 34],
  CapsLock: ["CapsLock", "CapsLock", 20],
  Ctrl: ["Control", "ControlLeft", 17],
  Alt: ["Alt", "AltLeft", 18],
  Shift: ["Shift", "ShiftLeft", 16],
  Meta: ["Meta", "MetaLeft", 91],
};
const MOD_BIT = { alt: 1, ctrl: 2, meta: 4, shift: 8 } as const;
const BUTTON_BIT: Record<Button, number> = { left: 1, right: 2, middle: 4 };

function keyOf(key: string, shift: boolean): { key: string; code: string; vk: number; text?: string } {
  const named = KEYS[key];
  if (named) return { key: named[0], code: named[1], vk: named[2], ...(named[3] ? { text: named[3] } : {}) };
  const fn = /^F(\d{1,2})$/.exec(key);
  if (fn) return { key, code: key, vk: 111 + Number(fn[1]) };
  const ch = shift ? key.toUpperCase() : key;
  const up = key.toUpperCase();
  if (/^[A-Z]$/.test(up)) return { key: ch, code: `Key${up}`, vk: up.charCodeAt(0), text: ch };
  if (/^[0-9]$/.test(key)) return { key: ch, code: `Digit${key}`, vk: key.charCodeAt(0), text: ch };
  return { key: ch, code: "", vk: 0, text: ch };
}

interface Tab {
  targetId: string;
  sessionId: string;
  url: string;
  title: string;
}

export interface AgentWindowOptions {
  /** its folder: the browser's profile and what it downloads */
  dir: string;
  name: string;
  size?: Size;
  browser?: { name: string; bin: string } | null;
  /** tests: look names up elsewhere, and let one address through */
  lookup?: Lookup;
  allowAddress?: (ip: string, port: number) => boolean;
  /** it opened, or closed (asked to, or on its own) */
  onStatus?: (status: "ready" | "stopped") => void;
}

export class AgentWindow implements Driver {
  readonly label: string;
  private child: ChildProcess | null = null;
  private cdp: CdpPipe | null = null;
  private proxy: PublicOnlyProxy | null = null;
  private starting: Promise<void> | null = null;
  private stopping: Promise<void> | null = null;
  private removed = false;
  private tabs: Tab[] = [];
  private active: Tab | null = null;
  /** pages waiting for their first setup, so an action right after a popup opens lands on it */
  private opening = new Set<Promise<unknown>>();
  /** who's waiting for a tab to finish loading; each load is known by its own id, so an earlier page's never counts */
  private loads = new Set<{ sessionId: string; done: (loaderId: string | null) => void }>();
  private pointer = { x: 0, y: 0 };
  private held = 0;
  private notice: string | null = null;
  private copied = "";
  private browserName = "Browser";
  private size: Size;
  readonly downloads: string;

  constructor(private o: AgentWindowOptions) {
    this.label = o.name;
    this.size = o.size ?? DEFAULT_SIZE;
    this.downloads = path.join(o.dir, "downloads");
  }

  // --- starting and stopping -----------------------------------------------------------------------

  get running(): boolean {
    return !!this.cdp && !this.cdp.closed;
  }

  async start(): Promise<void> {
    // two browsers can't use one profile: the old one is gone before a new one opens
    await this.stopping;
    if (this.removed) throw new ActionError(`${this.label} was removed`);
    if (this.running) return;
    this.starting ??= this.launch().finally(() => (this.starting = null));
    return this.starting;
  }

  private async launch() {
    const browser = this.o.browser === undefined ? findBrowser() : this.o.browser;
    if (!browser) throw new ActionError("There's no browser for it on this computer. Install Google Chrome or Microsoft Edge, then try again.");
    this.browserName = browser.name;
    const profile = path.join(this.o.dir, "browser");
    fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.downloads, { recursive: true, mode: 0o700 });
    fs.chmodSync(this.o.dir, 0o700);
    const proxy = new PublicOnlyProxy(this.o.lookup, this.o.allowAddress);
    const port = await proxy.listen();
    const child = spawn(browser.bin, browserArgs({ profile, proxyPort: port, size: this.size }), { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env: browserEnv(), windowsHide: true });
    const failed = new Promise<never>((_, reject) => {
      child.once("error", (e) => reject(new ActionError(`${browser.name} couldn't start: ${e.message}`)));
      child.once("exit", (code) => reject(new ActionError(`${browser.name} closed as it was starting${code ? ` (code ${code})` : ""}`)));
    });
    failed.catch(() => {});
    this.tabs = [];
    this.active = null;
    this.held = 0;
    const cdp = new CdpPipe(child.stdio[3] as Writable, child.stdio[4] as Readable, (e) => this.event(e));
    this.child = child;
    this.cdp = cdp;
    this.proxy = proxy;
    child.once("exit", () => {
      proxy.close();
      if (this.child !== child) return;
      this.child = this.cdp = this.proxy = null;
      this.tabs = [];
      this.active = null;
      this.o.onStatus?.("stopped");
    });
    try {
      await Promise.race([this.setUp(cdp), failed]);
      this.o.onStatus?.("ready");
    } catch (err) {
      await this.stop();
      throw err;
    }
  }

  private async setUp(cdp: CdpPipe) {
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: this.downloads });
    // nobody's there to answer "allow?", and an agent has no business with this computer's camera or whereabouts
    for (const name of ["camera", "microphone", "geolocation", "notifications", "clipboard-read", "midi", "display-capture", "local-network-access"]) await cdp.send("Browser.setPermission", { permission: { name }, setting: "denied" }).catch(() => {});
    await cdp.send("Target.setDiscoverTargets", { discover: true });
    if (!this.active) {
      const { targetInfos } = await cdp.send<{ targetInfos: { targetId: string; type: string; url: string; title: string }[] }>("Target.getTargets");
      const page = targetInfos.find((t) => t.type === "page");
      if (page) await this.adopt(page);
      else await cdp.send("Target.createTarget", { url: "about:blank" });
    }
    await this.settled();
  }

  async stop(): Promise<void> {
    this.stopping ??= this.close().finally(() => (this.stopping = null));
    return this.stopping;
  }

  private async close() {
    const child = this.child;
    if (!child) return;
    // it never started: there's nothing to wait for
    if (child.pid === undefined) {
      this.proxy?.close();
      this.child = this.cdp = this.proxy = null;
      return;
    }
    const gone = new Promise<void>((resolve) => (child.exitCode !== null || child.signalCode ? resolve() : child.once("exit", () => resolve())));
    // asked nicely first, so what sites saved (sign-ins) reaches the disk
    await this.cdp?.send("Browser.close", {}, undefined, 3000).catch(() => {});
    const late = setTimeout(() => child.kill("SIGKILL"), 5000);
    await gone;
    clearTimeout(late);
  }

  async destroy(): Promise<void> {
    this.removed = true;
    await this.starting?.catch(() => {});
    await this.stop();
    await fs.promises.rm(this.o.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  async status() {
    return this.running ? { status: "ready" as const, detail: "" } : { status: "stopped" as const, detail: "" };
  }

  // --- its tabs ----------------------------------------------------------------------------------------

  private event(e: CdpEvent) {
    const p = e.params;
    if (e.method === "Target.targetCreated" && p.targetInfo.type === "page") this.track(this.adopt(p.targetInfo));
    else if (e.method === "Target.targetInfoChanged") {
      const t = this.tabs.find((x) => x.targetId === p.targetInfo.targetId);
      if (t) Object.assign(t, { url: p.targetInfo.url, title: p.targetInfo.title });
    } else if (e.method === "Target.targetDestroyed" || e.method === "Target.targetCrashed") this.lost(p.targetId);
    else if (e.method === "Page.lifecycleEvent" && p.name === "load") {
      // the page itself, not a frame inside it (a page's main frame has its tab's id)
      const t = this.tabs.find((x) => x.sessionId === e.sessionId);
      if (t && t.targetId === p.frameId) this.loaded(t.sessionId, p.loaderId);
    } else if (e.method === "Page.frameNavigated" && p.type === "BackForwardCacheRestore" && e.sessionId) this.loaded(e.sessionId, null);
    else if (e.method === "Page.javascriptDialogOpening" && e.sessionId) {
      // a page's own pop-up question freezes it and shows in no picture: answered here, and said
      const agree = p.type === "alert" || p.type === "beforeunload";
      if (p.type !== "beforeunload") this.notice = `The page ${p.type === "alert" ? "said" : "asked"}: "${String(p.message).slice(0, 300)}"${agree ? "" : " (answered Cancel)"}`;
      void this.cdp?.send("Page.handleJavaScriptDialog", { accept: agree }, e.sessionId).catch(() => {});
    }
  }

  private loaded(sessionId: string, loaderId: string | null) {
    for (const w of this.loads) if (w.sessionId === sessionId) w.done(loaderId);
  }

  private track(p: Promise<unknown>) {
    const done = p.catch(() => {}).finally(() => this.opening.delete(done));
    this.opening.add(done);
  }

  private async settled() {
    while (this.opening.size) await Promise.all([...this.opening]);
  }

  private adopting = new Map<string, Promise<void>>();
  /** Take a page on as a tab of this window and bring it to the front, as a browser does with a new one. */
  private adopt(info: { targetId: string; url: string; title: string }): Promise<void> {
    if (this.tabs.some((t) => t.targetId === info.targetId)) return Promise.resolve();
    let p = this.adopting.get(info.targetId);
    if (!p) {
      p = (async () => {
        const cdp = this.cdp!;
        const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: info.targetId, flatten: true });
        const tab: Tab = { targetId: info.targetId, sessionId, url: info.url, title: info.title };
        await cdp.send("Page.enable", {}, sessionId);
        await cdp.send("Page.setLifecycleEventsEnabled", { enabled: true }, sessionId);
        await cdp.send("Emulation.setDeviceMetricsOverride", { ...this.size, deviceScaleFactor: 1, mobile: false }, sessionId);
        this.tabs.push(tab);
        await this.show(tab);
      })().finally(() => this.adopting.delete(info.targetId));
      this.adopting.set(info.targetId, p);
    }
    return p;
  }

  private async show(tab: Tab) {
    this.active = tab;
    await this.cdp?.send("Target.activateTarget", { targetId: tab.targetId }).catch(() => {});
  }

  private lost(targetId: string) {
    const gone = this.tabs.find((t) => t.targetId === targetId);
    if (!gone) return;
    this.tabs = this.tabs.filter((t) => t !== gone);
    if (this.active !== gone) return;
    this.active = null;
    const last = this.tabs.at(-1);
    // the last tab closing doesn't close the window
    this.track(last ? this.show(last) : (this.cdp?.send("Target.createTarget", { url: "about:blank" }) ?? Promise.resolve()));
  }

  /** The tab in front, starting the window when it's off. */
  private async tab(): Promise<Tab> {
    await this.start();
    await this.settled();
    if (!this.active) throw new ActionError(`${this.label} has no page open`);
    return this.active;
  }

  private async ask<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const tab = await this.tab();
    try {
      return await this.cdp!.send<T>(method, params, tab.sessionId);
    } catch (err) {
      throw new ActionError((err as Error).message);
    }
  }

  /** What's in front: its address and title, and anything a page's pop-up said since last asked. */
  async page(): Promise<WindowPage> {
    const info = await this.front();
    const notice = this.notice;
    this.notice = null;
    return { ...info, ...(notice ? { notice } : {}) };
  }

  /** The same for people watching, who don't use up what the agent has yet to hear. */
  async front(): Promise<WindowPage> {
    const tab = await this.tab();
    const { targetInfo } = await this.cdp!.send<{ targetInfo: { url: string; title: string } }>("Target.getTargetInfo", { targetId: tab.targetId });
    return { url: targetInfo.url.slice(0, 4000), title: targetInfo.title.slice(0, 500), tabs: this.tabs.length };
  }

  // --- its screen ----------------------------------------------------------------------------------------

  async screenSize(): Promise<Size> {
    return this.size;
  }

  async screenshot(box: Size = this.size): Promise<Shot> {
    const { width, height } = fitInto(this.size.width, this.size.height, box);
    // the part to picture is measured from the top of the page, so a scrolled page needs to say how far down it is
    const { cssVisualViewport: at } = await this.ask<{ cssVisualViewport: { pageX: number; pageY: number } }>("Page.getLayoutMetrics");
    const { data } = await this.ask<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: 75, clip: { x: at.pageX, y: at.pageY, ...this.size, scale: width / this.size.width }, captureBeyondViewport: false });
    return { jpeg: Buffer.from(data, "base64"), width, height };
  }

  /**
   * What's under a point of its screen or in a place of it (screenshot pixels are the page's here), for
   * Point and Chat and recordings. It never opens the window, and reads apart from the page's scripts.
   */
  async inspect(look: Look): Promise<Inspected> {
    const cdp = this.cdp, tab = this.active;
    const asked = look.window !== undefined;
    // closed: there is no such window now, and nobody can say which private boxes its last picture shows
    if (!cdp || cdp.closed || !tab) return { element: null, ...(asked ? { window: null } : {}), ...(look.rect ? { unsure: true } : {}) };
    const more = look.any || look.rect || asked;
    const window = more ? await this.said(cdp, tab) : undefined;
    const mine = !asked || look.window === WINDOW_ID;
    if (look.rect) return this.inPlace(cdp, tab, look.rect, mine ? window : null, asked);
    if (asked) return { element: null, window: mine ? window : null };
    const element = await this.evaluate<PageElement>(cdp, tab, inspectExpression(look.x, look.y, look.up, look.any));
    return more ? { element, window } : { element };
  }

  private async inPlace(cdp: CdpPipe, tab: Tab, rect: NonNullable<Look["rect"]>, window: InspectedWindow | null | undefined, asked: boolean): Promise<Inspected> {
    type Place = NonNullable<Look["rect"]>;
    const got = await this.evaluate<{ things: NonNullable<Inspected["things"]>; text: string; secrets: Place[] }>(cdp, tab, areaExpression(rect));
    const across = Math.min(rect.x + rect.width, this.size.width) - Math.max(rect.x, 0), down = Math.min(rect.y + rect.height, this.size.height) - Math.max(rect.y, 0);
    const holds = across > 0 && down > 0 && across * down >= 0.9 * rect.width * rect.height;
    const answer: Inspected = { element: null, window: asked || holds ? window : null };
    if (!got) return { ...answer, unsure: true };
    const round = (r: Place) => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
    // another window was asked about: nothing of this one is in it, though its boxes still count
    const mine = !asked || !!window;
    answer.things = mine ? got.things.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x).slice(0, 60).map((t) => ({ ...t, rect: round(t.rect) })) : [];
    answer.text = mine ? got.text : "";
    answer.secrets = got.secrets.map((r) => ({ x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.x + r.width) - Math.floor(r.x), height: Math.ceil(r.y + r.height) - Math.floor(r.y) }));
    return answer;
  }

  /** Its one window as `inspect` says it: the whole of its screen. Undefined when the browser won't say. */
  private async said(cdp: CdpPipe, tab: Tab): Promise<InspectedWindow | undefined> {
    try {
      const { targetInfo } = await cdp.send<{ targetInfo: { url: string; title: string } }>("Target.getTargetInfo", { targetId: tab.targetId }, undefined, 5000);
      // never what comes after "?" or "#": it can hold sign-in codes and keys
      const at = URL.canParse(targetInfo.url) ? new URL(targetInfo.url) : null;
      const url = at && /^https?:$/.test(at.protocol) ? (at.origin + at.pathname).slice(0, 2000) : "";
      return { id: WINDOW_ID, title: saidTitle(targetInfo.title).slice(0, 300), app: this.browserName, rect: { x: 0, y: 0, ...this.size }, ...(url ? { url } : {}) };
    } catch {
      return undefined;
    }
  }

  /** What an expression says of the page in front, in a world its scripts can't reach; null when it can't be asked. */
  private async evaluate<T>(cdp: CdpPipe, tab: Tab, expression: string): Promise<T | null> {
    try {
      const { frameTree } = await cdp.send<{ frameTree: { frame: { id: string } } }>("Page.getFrameTree", {}, tab.sessionId, 5000);
      const { executionContextId } = await cdp.send<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "bubble-inspect" }, tab.sessionId, 5000);
      const r = await cdp.send<{ result: { value?: T | null }; exceptionDetails?: unknown }>("Runtime.evaluate", { contextId: executionContextId, returnByValue: true, expression }, tab.sessionId, 5000);
      return r.exceptionDetails ? null : (r.result.value ?? null);
    } catch {
      return null;
    }
  }

  // --- mouse ------------------------------------------------------------------------------------------------

  private async point(type: string, x: number, y: number, extra: Record<string, unknown> = {}) {
    this.pointer = { x, y };
    await this.ask("Input.dispatchMouseEvent", { type, x, y, buttons: this.held, ...extra });
  }

  async move(x: number, y: number) {
    await this.point("mouseMoved", x, y);
  }

  async mouse(x: number, y: number, button: Button, down: boolean) {
    if (this.pointer.x !== x || this.pointer.y !== y) await this.move(x, y);
    this.held = down ? this.held | BUTTON_BIT[button] : this.held & ~BUTTON_BIT[button];
    await this.point(down ? "mousePressed" : "mouseReleased", x, y, { button, clickCount: 1 });
  }

  async click(x: number, y: number, button: Button, count: number) {
    await this.move(x, y);
    for (let n = 1; n <= count; n++) {
      this.held |= BUTTON_BIT[button];
      await this.point("mousePressed", x, y, { button, clickCount: n });
      this.held &= ~BUTTON_BIT[button];
      await this.point("mouseReleased", x, y, { button, clickCount: n });
    }
  }

  async drag(x: number, y: number, toX: number, toY: number) {
    await this.move(x, y);
    await this.mouse(x, y, "left", true);
    const steps = 12;
    for (let i = 1; i <= steps; i++) await this.point("mouseMoved", x + ((toX - x) * i) / steps, y + ((toY - y) * i) / steps, { button: "left" });
    await this.mouse(toX, toY, "left", false);
  }

  async scroll(x: number, y: number, direction: Direction, amount: number) {
    const by = amount * 100;
    await this.move(x, y);
    await this.point("mouseWheel", x, y, { deltaX: direction === "left" ? -by : direction === "right" ? by : 0, deltaY: direction === "up" ? -by : direction === "down" ? by : 0 });
  }

  // --- keyboard ----------------------------------------------------------------------------------------------

  private async press(k: { key: string; code: string; vk: number; text?: string }, modifiers = 0, commands?: string[]) {
    // with ctrl, alt or cmd held, a letter is a shortcut, not text
    const text = modifiers & ~MOD_BIT.shift ? undefined : k.text;
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, modifiers };
    await this.ask("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...base, ...(text ? { text } : {}), ...(commands ? { commands } : {}) });
    await this.ask("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }

  async type(text: string) {
    // long text goes in at once, like a paste
    if (text.length > 400) return void (await this.ask("Input.insertText", { text }));
    for (const ch of text.replace(/\r\n?/g, "\n")) {
      if (ch === "\n") await this.press(keyOf("Enter", false));
      else if (ch === "\t") await this.press(keyOf("Tab", false));
      else if (/^[ -~]$/.test(ch)) await this.press(keyOf(ch === " " ? "Space" : ch, /^[A-Z]$/.test(ch)), /^[A-Z]$/.test(ch) ? MOD_BIT.shift : 0);
      else await this.ask("Input.insertText", { text: ch });
    }
  }

  async key(combo: KeyCombo) {
    const mods = new Set(combo.mods);
    const main = mods.has("ctrl") || mods.has("meta");
    const key = combo.key.length === 1 ? combo.key.toLowerCase() : combo.key;
    // shortcuts a browser's own window answers, which this one has no buttons for
    if (main && key === "t") return void (await this.newTab("about:blank"));
    if (main && key === "w") return void (await this.closeTab());
    if (main && key === "Tab") return void (await this.nextTab(mods.has("shift") ? -1 : 1));
    if ((main && key === "r") || key === "F5") return void (await this.loading(() => this.ask<undefined>("Page.reload")));
    if ((mods.has("alt") && (key === "Left" || key === "Right")) || (mods.has("meta") && (key === "[" || key === "]"))) return this.history(key === "Left" || key === "[" ? -1 : 1);
    if (main && (key === "c" || key === "x")) {
      this.copied = await this.selection();
      if (key === "x" && this.copied) await this.press(keyOf("Delete", false));
      return;
    }
    if (main && key === "v") return void (this.copied && (await this.ask("Input.insertText", { text: this.copied })));
    const commands = main && key === "a" ? ["selectAll"] : main && key === "z" ? [mods.has("shift") ? "redo" : "undo"] : undefined;
    const bits = combo.mods.reduce((n, m) => n | MOD_BIT[m], 0);
    await this.press(keyOf(combo.key, mods.has("shift")), bits, commands);
  }

  /** Its clipboard is its own too: copying here never touches the person's. */
  clipboard: Clipboard = {
    get: async () => this.copied,
    set: async (text) => void (this.copied = text),
  };

  /** The selected text, read apart from the page's own scripts. */
  private async selection(): Promise<string> {
    const tab = await this.tab();
    const { frameTree } = await this.cdp!.send<{ frameTree: { frame: { id: string } } }>("Page.getFrameTree", {}, tab.sessionId);
    const { executionContextId } = await this.cdp!.send<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId: frameTree.frame.id }, tab.sessionId);
    const r = await this.cdp!.send<{ result: { value?: unknown } }>(
      "Runtime.evaluate",
      { contextId: executionContextId, returnByValue: true, expression: `(() => { const e = document.activeElement; if (e && /^(INPUT|TEXTAREA)$/.test(e.tagName) && e.type !== "password" && e.selectionStart != null) return e.value.slice(e.selectionStart, e.selectionEnd); return String(getSelection()); })()` },
      tab.sessionId,
    );
    return typeof r.result.value === "string" ? r.result.value.slice(0, 1_000_000) : "";
  }

  /** The box typing goes to in the page in front (focused.ts); a closed window isn't opened to find out. */
  async focused(): Promise<FocusedBox | null> {
    if (!this.running) return null;
    const tab = await this.tab();
    // keys go to this tab whether or not the browser says it has focus, so the page needn't say so.
    // A page's main frame has its tab's id
    const page = await this.focusIn(tab.sessionId, tab.targetId, false);
    if (!page || !("frame" in page)) return page?.focused ?? null;
    const box = await this.focusedInFrame(tab.sessionId, page.frameId);
    return box ? { ...box, url: page.url, title: page.title || undefined } : null;
  }

  /** The box in a frame its page can't read, asked by id: in the page's process, or a target of its own. */
  private async focusedInFrame(sessionId: string, frameId: string | undefined, depth = 0): Promise<FocusedBox | null> {
    if (!frameId || depth > 8) return null;
    const { targetInfos } = await this.cdp!.send<{ targetInfos: { targetId: string }[] }>("Target.getTargets", { filter: [{ type: "iframe" }] });
    const own = targetInfos.some((t) => t.targetId === frameId) ? (await this.cdp!.send<{ sessionId: string }>("Target.attachToTarget", { targetId: frameId, flatten: true })).sessionId : null;
    try {
      const at = await this.focusIn(own ?? sessionId, frameId, false);
      if (!at || !("frame" in at)) return at?.focused ?? null;
      return await this.focusedInFrame(own ?? sessionId, at.frameId, depth + 1);
    } finally {
      if (own) await this.cdp?.send("Target.detachFromTarget", { sessionId: own }).catch(() => {});
    }
  }

  /** What one frame says has the focus (FOCUSED_IN_PAGE), from a world its scripts can't reach; with the id of a frame it can't read. */
  private async focusIn(sessionId: string, frameId: string, needFocus: boolean): Promise<FocusAnswer | null> {
    const cdp = this.cdp!;
    const { executionContextId: contextId } = await cdp.send<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId, worldName: "bubble-focus" }, sessionId);
    const r = await cdp.send<{ result: { value?: FocusAnswer | null } }>("Runtime.evaluate", { contextId, returnByValue: true, expression: `(${FOCUSED_IN_PAGE})(${needFocus})` }, sessionId);
    const answer = r.result.value ?? null;
    if (!answer || !("frame" in answer)) return answer;
    const el = await cdp.send<{ result: { objectId?: string } }>("Runtime.evaluate", { contextId, expression: "bubbleFocusFrame" }, sessionId);
    const { node } = await cdp.send<{ node: { frameId?: string } }>("DOM.describeNode", { objectId: el.result.objectId }, sessionId);
    return { ...answer, frameId: node.frameId };
  }

  // --- going places --------------------------------------------------------------------------------------------

  /**
   * Do something that loads a page, and wait until it has (or long enough). `go` may say which load it
   * started (its loader's id); without one, whichever load finishes next is it.
   */
  private async loading<T extends { loaderId?: string } | undefined>(go: () => Promise<T>, named = false): Promise<T> {
    const tab = await this.tab();
    const seen = new Set<string | null>();
    let wake: () => void = () => {};
    const waiter = { sessionId: tab.sessionId, done: (id: string | null) => (seen.add(id), wake()) };
    this.loads.add(waiter);
    try {
      const r = await go();
      // only the #part of the address changed: nothing loads
      if (named && !r?.loaderId) return r;
      const end = Date.now() + LOAD_MS;
      while (!(r?.loaderId ? seen.has(r.loaderId) : seen.size) && Date.now() < end && this.tabs.includes(tab)) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 250);
          wake = () => (clearTimeout(t), resolve());
        });
      }
      return r;
    } finally {
      this.loads.delete(waiter);
    }
  }

  async open(target: string) {
    const url = websiteUrl(target);
    const to = new URL(url);
    const host = to.hostname.replace(/^\[|\]$/g, "");
    const inside = () => new ActionError(`${host} is on this computer or its own network. This window opens public websites only.`);
    await this.start();
    // refused before leaving, so the page it was on stays
    if (host && (await this.proxy?.refuses(host, Number(to.port) || (to.protocol === "http:" ? 80 : 443)))) throw inside();
    const r = await this.loading(async () => {
      const r = await this.ask<{ loaderId?: string; errorText?: string; isDownload?: boolean }>("Page.navigate", { url });
      // a link straight to a file downloads it and leaves the page as it was
      return r.isDownload ? { ...r, loaderId: undefined } : r;
    }, true);
    if (this.proxy?.refused.has(host)) throw inside();
    if (r.errorText && !r.isDownload && r.errorText !== "net::ERR_ABORTED") throw new ActionError(`${host || url} didn't open (${r.errorText.replace(/^net::/, "")})`);
  }

  private async newTab(url: string) {
    await this.start();
    const { targetId } = await this.cdp!.send<{ targetId: string }>("Target.createTarget", { url });
    await this.adopt({ targetId, url, title: "" });
  }

  private async closeTab() {
    const tab = await this.tab();
    await this.cdp!.send("Target.closeTarget", { targetId: tab.targetId });
    this.lost(tab.targetId);
    await this.settled();
  }

  private async nextTab(by: number) {
    const tab = await this.tab();
    const n = this.tabs.length;
    await this.show(this.tabs[(this.tabs.indexOf(tab) + by + n) % n]);
  }

  private async history(by: number) {
    const { currentIndex, entries } = await this.ask<{ currentIndex: number; entries: { id: number }[] }>("Page.getNavigationHistory");
    const to = entries[currentIndex + by];
    if (to) await this.loading(() => this.ask<undefined>("Page.navigateToHistoryEntry", { entryId: to.id }));
  }

  /** What it downloaded, and nothing else on this computer. */
  get files(): Files {
    fs.mkdirSync(this.downloads, { recursive: true, mode: 0o700 });
    return localFiles(this.downloads);
  }
}

/** The person's environment holds keys and settings a browser has no use for. */
function browserEnv(): NodeJS.ProcessEnv {
  const keep = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TZ", "TMPDIR", "TEMP", "TMP", "SYSTEMROOT", "WINDIR", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "COMSPEC", "XDG_RUNTIME_DIR"];
  return Object.fromEntries(keep.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])));
}

export function browserArgs(o: { profile: string; proxyPort: number; size: Size }): string[] {
  return [
    "--headless=new",
    "--remote-debugging-pipe",
    `--user-data-dir=${o.profile}`,
    `--window-size=${o.size.width},${o.size.height}`,
    // every connection goes through the proxy, localhost too (which browsers leave out unless told)
    `--proxy-server=http://127.0.0.1:${o.proxyPort}`,
    "--proxy-bypass-list=<-loopback>",
    "--disable-quic",
    // calls between browsers (WebRTC) would send packets around the proxy; newer browsers know the first name, older ones the second
    "--webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    // its passwords and cookies stay in its own folder: no asking for this computer's keychain
    "--use-mock-keychain",
    "--password-store=basic",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-sync",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-features=Translate,MediaRouter,DialMediaRouteProvider,OptimizationHints",
    "--deny-permission-prompts",
    "--mute-audio",
    "about:blank",
  ];
}
