// A little made-up Mac for the tests of what an agent sees and marks: a screen or two, windows front to
// back and the things in them, answering as bubble-eyes' bridge (eyes.cjs) does. Nothing real is read.
import { vi } from "vitest";

export type Rect = { x: number; y: number; width: number; height: number };
export const rect = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
export const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const holds = (r: Rect, p: { x: number; y: number }) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

export interface Win { id: number; pid: number; app: string; name: string; title: string; frame: Rect; layer: number; private: boolean }
export interface Thing { role: string; name: string; value?: string; frame: Rect; secret?: boolean; path?: string[]; can?: string[] }

export const win = (id: number, name: string, title: string, frame: Rect, more: Partial<Win> = {}): Win =>
  ({ id, pid: 100 + id, app: `com.example.${name.toLowerCase().replace(/ /g, "-")}`, name, title, frame, layer: 0, private: false, ...more });
export const thing = (role: string, name: string, frame: Rect, more: Partial<Thing> = {}): Thing => ({ role, name, frame, ...more });

export const MAIN = { id: 1, bounds: rect(0, 0, 1440, 900) };
export const SIDE = { id: 2, bounds: rect(1440, 0, 1920, 1080) };

export interface Desk {
  /** front to back */
  windows: Win[];
  things: Record<number, Thing[]>;
  /** words a picture of a window would read, by window id */
  words: Record<number, { text: string; frame: Rect }[]>;
  pointer: { x: number; y: number };
  selection: any;
  idle: number;
}
export const desk = (more: Partial<Desk> = {}): Desk => ({ windows: [], things: {}, words: {}, pointer: { x: 0, y: 0 }, selection: { ok: true, text: "" }, idle: 60, ...more });

export function fakeEyes(d: Desk) {
  const listeners = new Map<string, Set<(e: any) => void>>();
  const byId = (id: number) => d.windows.find((w) => w.id === id);
  const eyes = {
    available: () => true,
    windows: vi.fn(async (): Promise<any> => ({ ok: true, windows: d.windows.map((w) => ({ ...w, title: w.private ? "" : w.title })) })),
    region: vi.fn(async (r: Rect, o?: { window?: number }): Promise<any> => {
      if (o?.window !== undefined && byId(o.window)?.private) return { ok: true, private: true, text: "", elements: [], windows: [] };
      const all = o?.window !== undefined ? d.things[o.window] ?? [] : Object.values(d.things).flat();
      const elements = all.filter((t) => overlaps(t.frame, r)).map(({ path, can, ...t }) => ({ ...t }));
      return { ok: true, readBy: "app", text: elements.filter((e) => !e.secret).map((e) => e.name).join(" "), elements, windows: [] };
    }),
    at: vi.fn(async (p: { x: number; y: number }): Promise<any> => {
      const w = d.windows.find((x) => holds(x.frame, p));
      if (!w) return { ok: true, sure: 0, up: 0 };
      const app = { name: w.name, id: w.app };
      if (w.private) return { ok: true, private: true, app, window: { id: w.id, frame: w.frame } };
      // the smallest thing there, as a click would find it
      const t = [...(d.things[w.id] ?? [])].filter((x) => holds(x.frame, p)).sort((a, b) => a.frame.width * a.frame.height - b.frame.width * b.frame.height)[0];
      const element = t && { role: t.role, name: t.name, ...(t.value !== undefined && !t.secret ? { value: t.value } : {}), path: t.path ?? [], can: t.can ?? [], frame: t.frame, ...(t.secret ? { secret: true } : {}) };
      return { ok: true, app, window: { id: w.id, title: w.title, frame: w.frame }, element, sure: 1, up: 0 };
    }),
    text: vi.fn(async (): Promise<any> => d.selection),
    picture: vi.fn(async (o: any): Promise<any> => {
      const whole = o.window !== undefined ? byId(o.window)!.frame : [MAIN, SIDE].find((x) => x.id === Number(o.display))!.bounds;
      const shown = o.part ? rect(whole.x + o.part.x * whole.width, whole.y + o.part.y * whole.height, o.part.width * whole.width, o.part.height * whole.height) : whole;
      return { ok: true, image: "c2VlbiBwaWN0dXJl", width: shown.width, height: shown.height, scale: 1, rect: shown, blanked: 0 };
    }),
    read: vi.fn(async (o: any): Promise<any> => {
      const lines = (d.words[o.window] ?? []).map((l) => ({ ...l, sure: 0.9 }));
      return { ok: true, text: lines.map((l) => l.text).join("\n"), lines, blanked: 0, reading: "accurate" };
    }),
    person: vi.fn(async (): Promise<any> => ({ ok: true, idle: d.idle })),
    follow: vi.fn(async (_windows: number[]): Promise<any> => ({ ok: true })),
    on(event: string, fn: (e: any) => void) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
      return () => void listeners.get(event)!.delete(fn);
    },
    emit(event: string, payload: any) { for (const fn of listeners.get(event) ?? []) fn(payload); },
  };
  return eyes;
}

export function fakeScreen(d: Desk, displays = [MAIN, SIDE]) {
  const changes = new Map<string, (() => void)[]>();
  return {
    getCursorScreenPoint: () => d.pointer,
    getAllDisplays: () => displays,
    on: (event: string, fn: () => void) => void changes.set(event, [...(changes.get(event) ?? []), fn]),
    emit: (event: string) => { for (const fn of changes.get(event) ?? []) fn(); },
  };
}

/** An answer that comes when the test says. */
export function later<T = any>() {
  let answer!: (v: T) => void;
  const promise = new Promise<T>((resolve) => (answer = resolve));
  return { promise, answer };
}
