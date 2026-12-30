import { execFile, spawn } from "node:child_process";
import type { Duplex } from "node:stream";
import { killProcessTree } from "@bubble-ai/adapters";
import { AGENT_SCREEN, MAX_TRANSFER_BYTES, parseKeys, toScreen, type ComputerAction, type FileData, type KeyCombo, type LoginFillResult, type PageElement, type RunOutput, type Screenshot, type WindowPage, type FocusedBox, type Inspected } from "@bubble-ai/core";
import { findProgram, programPath } from "@bubble-ai/core/src/programs.ts";
import type { Clipboard, Files } from "./transfer.ts";
import type { DeviceFiles } from "./device-files.ts";

export interface Size {
  width: number;
  height: number;
}

/** What `inspect` asks a computer, in its screen's own pixels (core's `inspect` action). */
export interface Look {
  x: number;
  y: number;
  up: number;
  any?: boolean;
  rect?: { x: number; y: number; width: number; height: number };
  window?: number;
}

export type Button = "left" | "right" | "middle";
export type Direction = "up" | "down" | "left" | "right";

/** A JPEG of the screen, already scaled to fit the requested box. */
export interface Shot {
  jpeg: Buffer;
  width: number;
  height: number;
}

/**
 * One computer's screen, mouse and keyboard. Coordinates are in the computer's own input space
 * (points on macOS, pixels elsewhere); `screenSize` reports that space.
 */
export interface Driver {
  readonly label: string;
  screenSize(): Promise<Size>;
  screenshot(box?: Size): Promise<Shot>;
  move(x: number, y: number): Promise<void>;
  click(x: number, y: number, button: Button, count: number): Promise<void>;
  mouse(x: number, y: number, button: Button, down: boolean): Promise<void>;
  drag(x: number, y: number, toX: number, toY: number): Promise<void>;
  scroll(x: number, y: number, direction: Direction, amount: number): Promise<void>;
  type(text: string): Promise<void>;
  key(combo: KeyCombo): Promise<void>;
  open(target: string): Promise<void>;
  /** VMs: a localhost URL of the device it runs on, as its browser reaches that device */
  hostUrl?(url: string): Promise<string>;
  /** a shell command on the computer; undefined where agents use their own shell */
  /** `secretEnv`: variables for this one command (Vault values), passed on stdin, never as arguments */
  run?(command: string, timeoutSec: number, secretEnv?: Record<string, string>): Promise<RunOutput>;
  start?(onStatus?: (text: string) => void): Promise<void>;
  stop?(): Promise<void>;
  destroy?(): Promise<void>;
  status?(): Promise<{ status: "ready" | "stopped" | "starting" | "error"; detail: string }>;
  /** a connection to its VNC server, for smooth live view; absent = live view uses screenshots */
  vnc?(): Promise<Duplex>;
  /** VMs: whether a harness that comes with the VM is signed in there (null: it doesn't come with it) */
  signedIn?(harness: string): Promise<boolean | null>;
  /** VMs: open a terminal on the screen that signs a harness in */
  openSignIn?(harness: string): Promise<void>;
  /** VMs and agents' windows: what's under a screen point or in a place of it, and in which window */
  inspect?(look: Look): Promise<Inspected>;
  /** VMs and agents' windows: the box typing goes to in the browser (focused.ts); null when it can't tell */
  focused?(): Promise<FocusedBox | null>;
  /** VMs: put a login into the page open in the browser people see, only if it's on `site` */
  fillLogin?(login: { site: string; username: string; password: string; otp?: string }): Promise<LoginFillResult>;
  /** an agent's own window: the page in front */
  page?(): Promise<WindowPage>;
  /** its clipboard, to copy and paste between it and people's devices */
  clipboard?: Clipboard;
  /** its files, to move them between it and people's devices */
  files?: Files;
  /** a person's own device: its files for agents using it from elsewhere (device tools) */
  deviceFiles?: DeviceFiles;
}

export class ActionError extends Error {}

/** Do one action on a driver. Coordinates arrive in the space of the screenshot the caller saw. */
export async function perform(driver: Driver, a: ComputerAction): Promise<unknown> {
  const at = async (x: number, y: number, space?: Size) => toScreen(x, y, space, space ? await driver.screenSize() : { width: 0, height: 0 });
  switch (a.action) {
    case "screenshot": {
      const shot = await driver.screenshot(AGENT_SCREEN);
      const page = await driver.page?.();
      return { image: shot.jpeg.toString("base64"), mime: "image/jpeg", width: shot.width, height: shot.height, ...(page ? { page } : {}) } satisfies Screenshot;
    }
    case "click": {
      const p = await at(a.x, a.y, a.space);
      await driver.click(p.x, p.y, a.button ?? "left", a.double ? 2 : 1);
      return { ok: true };
    }
    case "move": {
      const p = await at(a.x, a.y, a.space);
      await driver.move(p.x, p.y);
      return { ok: true };
    }
    case "mouse": {
      const p = await at(a.x, a.y, a.space);
      await driver.mouse(p.x, p.y, a.button ?? "left", a.down);
      return { ok: true };
    }
    case "drag": {
      const [p, q] = await Promise.all([at(a.x, a.y, a.space), at(a.toX, a.toY, a.space)]);
      await driver.drag(p.x, p.y, q.x, q.y);
      return { ok: true };
    }
    case "scroll": {
      const p = await at(a.x, a.y, a.space);
      await driver.scroll(p.x, p.y, a.direction, a.amount ?? 3);
      return { ok: true };
    }
    case "type":
      await driver.type(a.text);
      return { ok: true };
    case "key": {
      let combo: KeyCombo;
      try {
        combo = parseKeys(a.keys);
      } catch (err) {
        throw new ActionError((err as Error).message);
      }
      await driver.key(combo);
      return { ok: true };
    }
    case "open": {
      if (!a.viaHost) {
        await driver.open(a.target);
        return { ok: true };
      }
      if (!driver.hostUrl) throw new ActionError(`${driver.label} can't reach this device's own localhost pages`);
      const [, prefix = "", url] = /^(view-source:)?(.*)$/is.exec(a.target.trim())!;
      const target = prefix + (await driver.hostUrl(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `http://${url}`));
      await driver.open(target);
      return { ok: true, opened: target };
    }
    case "run":
      if (!driver.run) throw new ActionError(`${driver.label} doesn't take shell commands from Bubble AI; use your own shell tool`);
      if (a.secretEnv && Object.keys(a.secretEnv).length) return driver.run(a.command, a.timeout ?? 120, a.secretEnv);
      return driver.run(a.command, a.timeout ?? 120);
    case "start":
      await driver.start?.();
      return driver.status ? driver.status() : { status: "ready", detail: "" };
    case "stop":
      if (!driver.stop) throw new ActionError(`${driver.label} can't be stopped from Bubble AI`);
      await driver.stop();
      return { ok: true };
    case "destroy":
      await driver.destroy?.();
      return { ok: true };
    case "status":
      return driver.status ? driver.status() : { status: "ready", detail: "" };
    case "harness_status":
      return { signedIn: driver.signedIn ? await driver.signedIn(a.harness) : null };
    case "signin":
      if (!driver.openSignIn) throw new ActionError(`${driver.label} can't sign harnesses in`);
      await driver.openSignIn(a.harness);
      return { ok: true };
    case "inspect": {
      if (!driver.inspect) return { element: null };
      // nothing there, no browser or a screen that won't answer: no element, never an error. A place that
      // couldn't be asked about may hold a private box, so that's said: without it a picture would be taken
      try {
        const p = await at(a.x, a.y, a.space);
        const look: Look = { x: p.x, y: p.y, up: a.up ?? 0 };
        if (a.any) look.any = true;
        if (a.window !== undefined) look.window = a.window;
        if (a.rect) {
          const corner = await at(a.rect.x, a.rect.y, a.space), size = await at(a.rect.width, a.rect.height, a.space);
          look.rect = { ...corner, width: size.x, height: size.y };
        }
        const found = await driver.inspect(look);
        // asked the old way, answered the old way
        const answer = look.any || look.rect || look.window !== undefined ? found : { element: found.element };
        // where things are, in the same pixels as the question
        return a.space ? inSpace(answer, a.space, await driver.screenSize()) : answer;
      } catch {
        return a.rect ? { element: null, unsure: true } : { element: null };
      }
    }
    case "focused":
      return { focused: driver.focused ? await driver.focused().catch(() => null) : null };
    case "fill_login":
      if (!driver.fillLogin) throw new ActionError(`${driver.label} can't fill logins: only VMs can`);
      return driver.fillLogin({ site: a.site, username: a.username, password: a.password, ...(a.otp ? { otp: a.otp } : {}) });
    case "clipboard_get":
      return { text: await clipboardOf(driver).get() };
    case "clipboard_set":
      await clipboardOf(driver).set(a.text);
      return { ok: true };
    case "files_list":
      return filesOf(driver).list(a.path);
    case "file_read": {
      const f = await filesOf(driver).read(a.path);
      return { name: f.name, size: f.data.length, data: f.data.toString("base64") } satisfies FileData;
    }
    case "file_write": {
      const data = Buffer.from(a.data, "base64");
      if (data.length > MAX_TRANSFER_BYTES) throw new ActionError(`files bigger than ${MAX_TRANSFER_BYTES / 1024 / 1024} MB can't be sent`);
      return { path: await filesOf(driver).write(a.folder, a.name, data) };
    }
    case "file_mkdir":
      return { path: await filesOf(driver).mkdir(a.folder, a.name) };
    case "fs_list":
      return deviceFilesOf(driver).list(a.path);
    case "fs_read":
      return deviceFilesOf(driver).read(a.path, a.offset, a.limit);
    case "fs_write":
      return deviceFilesOf(driver).write(a.path, a.content);
    case "fs_edit":
      return deviceFilesOf(driver).edit(a.path, a.find, a.replace, a.all);
    case "fs_search":
      return deviceFilesOf(driver).search(a.query, a.by, a.path, a.limit);
    case "fs_delete":
      return deviceFilesOf(driver).remove(a.paths);
    case "fs_get": {
      const f = await deviceFilesOf(driver).get(a.path);
      return { name: f.name, size: f.data.length, data: f.data.toString("base64"), path: f.path };
    }
    case "fs_put":
      return deviceFilesOf(driver).put(a.path, Buffer.from(a.data, "base64"));
  }
}

type Place = { x: number; y: number; width: number; height: number };

/** An answer's places in the pixels of the picture it was asked in. */
function inSpace(found: Inspected, space: Size, screen: Size): Inspected {
  const sx = space.width / screen.width, sy = space.height / screen.height;
  const scale = (r: Place) => ({ x: Math.round(r.x * sx), y: Math.round(r.y * sy), width: Math.round(r.width * sx), height: Math.round(r.height * sy) });
  // a private box only ever grows: rounded in, an edge of what it holds could show
  const cover = (r: Place) => {
    const x = Math.floor(r.x * sx), y = Math.floor(r.y * sy);
    return { x, y, width: Math.ceil((r.x + r.width) * sx) - x, height: Math.ceil((r.y + r.height) * sy) - y };
  };
  const answer: Inspected = { ...found };
  if (found.element?.rect) answer.element = { ...found.element, rect: scale(found.element.rect) };
  if (found.window) answer.window = { ...found.window, rect: scale(found.window.rect) };
  if (found.things) answer.things = found.things.map((t) => ({ ...t, rect: scale(t.rect) }));
  if (found.secrets) answer.secrets = found.secrets.map(cover);
  return answer;
}

function deviceFilesOf(driver: Driver): DeviceFiles {
  if (!driver.deviceFiles) throw new ActionError(`${driver.label} has no device file tools; use its own shell`);
  return driver.deviceFiles;
}

function clipboardOf(driver: Driver): Clipboard {
  if (!driver.clipboard) throw new ActionError(`${driver.label} can't share its clipboard`);
  return driver.clipboard;
}

function filesOf(driver: Driver): Files {
  if (!driver.files) throw new ActionError(`${driver.label} can't share its files`);
  return driver.files;
}

// --- process helpers ---------------------------------------------------------------------------

export interface ExecResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/** The most `exec` holds of what a command prints: far past the biggest file moved to or from a computer. */
const OUTPUT_MAX = 256 * 1024 * 1024;

/** Run a command to completion and collect its output; never throws for a non-zero exit. */
/** `signal`: aborting it stops the command (SIGTERM, so a build can wind down); it then ends with code -1. */
export function exec(cmd: string, args: string[], opts: { input?: string | Buffer; timeoutMs?: number; env?: Record<string, string>; cwd?: string; signal?: AbortSignal; /** end what it started too, not only it */ tree?: boolean } = {}): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return resolve({ code: -1, stdout: Buffer.alloc(0), stderr: "(cancelled)" });
    // a group of its own, so the whole of it can be ended (Windows ends a process's tree by its id)
    const group = !!opts.tree && process.platform !== "win32";
    const child = spawn(programPath(cmd), args, { env: { ...process.env, ...opts.env }, cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"], detached: group });
    const kill = (signal: NodeJS.Signals) => {
      if (opts.tree && !group) return void killProcessTree(child);
      if (group && child.pid) {
        try {
          return void process.kill(-child.pid, signal);
        } catch {
          // the group is gone already
        }
      }
      child.kill(signal);
    };
    const out: Buffer[] = [];
    let err = "";
    let killed = false;
    let cancelled = false;
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          killed = true;
          kill("SIGKILL");
        }, opts.timeoutMs)
      : null;
    const onAbort = () => {
      cancelled = true;
      kill(opts.tree ? "SIGKILL" : "SIGTERM");
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    // some of this runs in VMs, where an agent could make a command answer without end
    let size = 0;
    child.stdout.on("data", (b: Buffer) => {
      if ((size += b.length) <= OUTPUT_MAX) return void out.push(b);
      killed = true;
      kill("SIGKILL");
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (c: string) => (err = (err + c).slice(-8000)));
    child.on("error", (e) => {
      if (timer) clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve({ code: killed || cancelled ? -1 : (code ?? -1), stdout: Buffer.concat(out), stderr: killed ? `${err}\n(${size > OUTPUT_MAX ? "stopped: too much output" : "timed out"})`.trim() : cancelled ? `${err}\n(cancelled)`.trim() : err });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(opts.input ?? "");
  });
}

/** exec, but a non-zero exit is an error carrying the last line of stderr. */
export async function must(cmd: string, args: string[], opts: Parameters<typeof exec>[2] = {}): Promise<Buffer> {
  const r = await exec(cmd, args, opts);
  if (r.code !== 0) throw new ActionError(r.stderr.trim().split("\n").pop() || `${cmd} exited with code ${r.code}`);
  return r.stdout;
}

/** Is this binary on PATH? */
export function has(binary: string): Promise<boolean> {
  if (process.platform === "win32") return Promise.resolve(!!findProgram(binary, { scripts: true }));
  return new Promise((resolve) => execFile("which", [binary], (err) => resolve(!err)));
}

/** Width and height from a JPEG's frame header. */
export function jpegSize(buf: Buffer): Size | null {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    // SOF0..SOF15, except DHT (c4), JPG (c8) and DAC (cc)
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}

/** Caches a value for `ms`. */
export function cached<T>(ms: number, load: () => Promise<T>): () => Promise<T> {
  let value: Promise<T> | null = null;
  let at = 0;
  return () => {
    if (!value || Date.now() - at > ms) {
      at = Date.now();
      value = load().catch((e) => {
        value = null;
        throw e;
      });
    }
    return value;
  };
}
