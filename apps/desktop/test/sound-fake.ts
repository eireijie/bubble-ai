// A made-up Mac for the tests of the Mac's own sound: the screen as bubble-eyes lists it, a bubble-sound and a
// bubble-listen that run no program, and sound.cjs on top of them. Nothing is heard, played or listed for real.
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { vi } from "vitest";

const require = createRequire(import.meta.url);
const { createSound } = require("../src/sound.cjs");

export const NUMBERS = { id: 42, pid: 100, app: "com.apple.iWork.Numbers", name: "Numbers", frame: { x: 100, y: 100, width: 600, height: 400 }, layer: 0, private: false };
export const MAIL = { id: 7, pid: 101, app: "com.apple.mail", name: "Mail", frame: { x: 800, y: 300, width: 500, height: 400 }, layer: 0, private: false };
/** On the screen to the right of the shared one. */
export const MUSIC = { id: 9, pid: 104, app: "com.apple.Music", name: "Music", frame: { x: 1600, y: 100, width: 500, height: 400 }, layer: 0, private: false };
export const SAFARI = { id: 20, pid: 110, app: "com.apple.Safari", name: "Safari", frame: { x: 200, y: 200, width: 700, height: 500 }, layer: 0, private: false };
export const DOCK = { id: 3, pid: 103, app: "com.apple.dock", name: "Dock", frame: { x: 0, y: 860, width: 1440, height: 40 }, layer: 20, private: false };
export const bubble = (pid: number, app: string) => ({ id: 500 + pid, pid, app, name: "Bubble AI", frame: { x: 0, y: 0, width: 800, height: 600 }, layer: 0, private: false });

export const WINDOW = { kind: "window", id: 42, app: "Numbers", name: "Sales" };
export const SCREEN = { kind: "display", id: "1", name: "Main screen" };
const DISPLAYS = [{ id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 } }, { id: 2, bounds: { x: 1440, y: 0, width: 1920, height: 1080 } }];

/** Lets everything that waits on a made-up answer run, without the clock moving. */
export const settle = async () => { for (let i = 0; i < 100; i++) await null; };

export class Helper extends EventEmitter {
  stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} });
  stderr = new EventEmitter();
  events = new EventEmitter();
  /** what was written to it */
  requests: any[] = [];
  audio: Buffer[] = [];
  killed = false;
  stdin: any;
  stdio: any[];
  constructor(readonly path: string, readonly args: string[], readonly options: any, answer: (h: Helper, request: any) => void) {
    super();
    this.stdin = Object.assign(new EventEmitter(), {
      write: (data: any, done?: (e?: Error) => void) => {
        if (path === "/listen") this.audio.push(Buffer.from(data));
        else {
          const request = JSON.parse(String(data));
          this.requests.push(request);
          answer(this, request);
        }
        done?.();
        return true;
      },
      end: vi.fn(),
    });
    this.stdio = [this.stdin, this.stdout, this.stderr, this.events];
  }
  kill() { this.killed = true; return true; }
  /** a line it says: bubble-sound on fd 3, bubble-listen on stdout */
  say(event: object) { (this.path === "/sound" ? this.events : this.stdout).emit("data", `${JSON.stringify(event)}\n`); }
  /** the last list of apps it was told to take the sound of */
  get apps(): number[] | undefined { return this.requests.findLast((r) => r.op === "apps")?.pids; }
}

export function world(o: { windows?: any[]; platform?: string; release?: string; helper?: string | null; listenHelper?: string | null } = {}) {
  const desk = {
    windows: o.windows ?? [NUMBERS, MAIL],
    /** windows bubble-eyes doesn't list: minimised, or on another desktop */
    out: [] as any[],
    browsers: [SAFARI.pid] as number[],
    /** windows bubble-sound doesn't list: it was given no title for them */
    untitled: [] as number[],
    /** false: bubble-sound doesn't say which windows there are */
    answers: true,
    /** false: bubble-eyes can't list the windows */
    lists: true,
    /** false: macOS finds none of the apps named, so nothing is taken */
    takes: true,
  };
  const spawned: Helper[] = [];
  const spawn = vi.fn((path: string, args: string[], options: object) => {
    const made = new Helper(path, args, options, (h, request) => {
      if (request.op === "apps") queueMicrotask(() => h.say({ type: "hearing", on: desk.takes && request.pids.length > 0 }));
      if (request.op !== "windows" || !desk.answers) return;
      const there = [...desk.windows, ...desk.out].filter((w) => w.layer === 0 && request.pids.includes(w.pid) && !desk.untitled.includes(w.id));
      queueMicrotask(() => h.say({ id: request.id, windows: there.map(({ id, pid }) => ({ id, pid })), browsers: desk.browsers.filter((p) => request.pids.includes(p)) }));
    });
    spawned.push(made);
    return made;
  });
  const listeners = new Map<string, Set<(e: any) => void>>();
  const eyes = {
    available: () => true,
    windows: vi.fn(async (): Promise<any> => (desk.lists ? { ok: true, windows: desk.windows } : { ok: false, code: "busy" })),
    on(event: string, fn: (e: any) => void) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
      return () => void listeners.get(event)!.delete(fn);
    },
  };
  const emit = async (event = "window") => { for (const fn of [...(listeners.get(event) ?? [])]) fn({}); await settle(); };
  const listening = () => [...listeners.values()].reduce((n, set) => n + set.size, 0);
  const onChange = vi.fn();
  const logged: string[] = [];
  const sound = createSound({
    platform: o.platform ?? "darwin", release: o.release ?? "24.1.0", helper: o.helper === undefined ? "/sound" : o.helper,
    listenHelper: o.listenHelper === undefined ? "/listen" : o.listenHelper, eyes, screen: { getAllDisplays: () => DISPLAYS }, spawn, onChange, log: (line: string) => logged.push(line),
  });
  const of = (path: string) => spawned.filter((h) => h.path === path);
  /** the bubble-sound and bubble-listen in use */
  const taker = () => of("/sound").at(-1)!;
  const ears = () => of("/listen").at(-1)!;
  /** on, and looked once */
  const on = async (surface: object = WINDOW) => {
    const answer = sound.on(surface);
    await settle();
    return answer as boolean;
  };
  /** a turn the words' helper finished */
  const final = async (text: string, from = ears()) => { from.say({ type: "final", text }); await settle(); };
  const said = () => (sound.lines() as { what: string }[]).map((l) => l.what);
  return { sound, desk, eyes, emit, listening, spawn, spawned, of, taker, ears, on, final, said, onChange, logged };
}
