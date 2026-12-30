import type { TaughtTaskView } from "@bubble-ai/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../api.ts";
import { find, mount, words, type Mounted } from "../views/testHooks.ts";
import { standing, TaughtCard } from "./TaughtCard.tsx";
import { sales } from "./testTask.ts";

vi.mock("react", async (original) => (await import("../views/testHooks.ts")).hookMocks(await original()));
const state = vi.hoisted(() => ({ version: 0, heard: null as null | ((e: { type: string; taskId: string }) => void) }));
vi.mock("../store.ts", () => ({ useStore: Object.assign((select: (s: unknown) => unknown) => select({ routinesVersion: state.version }), { subscribe: () => () => {} }), usePrefs: () => ({ clock: "12h" }) }));
vi.mock("../api.ts", () => ({
  api: vi.fn(),
  observeEvents: (on: never) => {
    state.heard = on;
    return () => {};
  },
  ApiError: class extends Error {
    constructor(
      message: string,
      readonly status: number,
    ) {
      super(message);
    }
  },
}));
vi.mock("../components/AgentCards.tsx", () => ({ ChatCard: (p: unknown) => p }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

const at = new Date(2026, 11, 24, 14, 14).toISOString();
const view = (over: Partial<TaughtTaskView> = {}): TaughtTaskView => ({
  id: "t", agentId: "a", createdBy: "u", status: "review", plan: sales(), recording: { name: "", on: { kind: "mine" }, steps: [], durationMs: 1 }, skillId: null, version: 0,
  createdAt: at, updatedAt: at, writing: false, chat: null, changed: true, schedule: null, trying: null, lastTry: null, ...over,
});
const tried = (ok: boolean, why?: string) => ({ tried: { version: 0, at, ok, steps: [{ id: "p1", ok, ...(why ? { why } : {}) }] }, lastTry: { id: "x", step: null, status: ok ? ("worked" as const) : ("failed" as const), at } });

describe("how a task stands", () => {
  const now = new Date(2026, 11, 24, 15, 0);
  const said = (v: Partial<TaughtTaskView>) => standing(view(v), "12h", now);
  it("says what it's waiting for, or how the last go went", () => {
    expect(said({ writing: true, plan: null })).toEqual({ text: "Writing it up" });
    expect(said({ plan: null })).toEqual({ text: "Writing it up" });
    expect(said({ plan: null, stopped: "The request ended." })).toEqual({ text: "Couldn't write it up", tone: "bad" });
    expect(said({})).toEqual({ text: "Ready to read" });
    expect(said({ status: "saved", version: 1 })).toEqual({ text: "Not tried yet" });
    expect(said(tried(true))).toEqual({ text: "Worked today 2:14 PM", tone: "ok" });
    expect(said(tried(false, "No Export button"))).toEqual({ text: "Didn't work: No Export button", tone: "bad" });
    expect(said({ ...tried(false, "An old reason"), lastTry: { id: "x", step: null, status: "failed", note: "The till asked to sign in", at } })).toEqual({ text: "Didn't work: The till asked to sign in", tone: "bad" });
    expect(said({ ...tried(false), trying: { id: "x", step: null, status: "running", since: at } })).toEqual({ text: "Trying it now" });
    expect(said({ trying: { id: "x", step: null, status: "waiting", since: at } })).toEqual({ text: "Waiting for you to start it" });
  });

  it("shows when it runs, unless the last try didn't work", () => {
    const schedule = { routineId: "r", enabled: true, schedule: "0 8 1 * *", timezone: "UTC", version: 1, inputs: {} };
    expect(said({ status: "saved", schedule })).toEqual({ text: "1st of each month, 8:00 AM" });
    expect(said({ status: "saved", schedule: { ...schedule, enabled: false } })).toEqual({ text: "Not tried yet" });
    expect(said({ status: "saved", schedule, ...tried(false) })).toMatchObject({ tone: "bad" });
  });
});

let answers: Record<string, TaughtTaskView | Error> = {};
const asked = () => vi.mocked(api).mock.calls.map(([, path]) => path);
const cards: Mounted[] = [];
let n = 0;
/** A card for a task of its own, so what one test learned never reaches the next. */
const card = (id: string, name = "Save the sales") => {
  const m = mount(() => TaughtCard({ taskId: id, name }));
  cards.push(m);
  return m;
};
const next = () => `task-${++n}`;
const show = async (m: Mounted) => {
  await vi.advanceTimersByTimeAsync(0);
  m.render();
  return m;
};
const link = (m: Mounted) => (m.tree.type === "a" ? (m.tree.props.href as string) : null);
const text = (m: Mounted) => words(m.tree);
/** The hub telling the page a task changed. */
const changed = (taskId: string) => state.heard!({ type: "taught_changed", taskId });

beforeEach(() => {
  vi.useFakeTimers();
  state.version = 0;
  answers = {};
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (_method: string, path: string) => {
      const a = answers[path.split("/").pop()!];
      if (a instanceof Error) throw a;
      return a;
    });
});
afterEach(() => {
  cards.splice(0).forEach((m) => m.dispose());
  vi.useRealTimers();
});

describe("the card in a chat", () => {
  it("shows the message's name, then the task's and how it stands, all of it a link", async () => {
    const id = next();
    answers[id] = view({ id });
    const m = card(id, "New task");
    expect(text(m)).toBe("New task");
    expect(link(m)).toBeNull();
    await show(m);
    expect(text(m)).toBe("Save monthly salesReady to read");
    expect(link(m)).toBe(`#/taught/${id}`);
    expect(find(m.tree, (el) => el.props.title === "Save monthly sales")).toBeTruthy();
  });

  it("shows only the name, and no link, to someone who may not see it", async () => {
    const id = next();
    answers[id] = new ApiError("That task isn't here.", 404);
    const m = await show(card(id));
    expect(text(m)).toBe("Save the sales");
    expect(link(m)).toBeNull();
  });

  it("keeps the link when the hub couldn't be reached", async () => {
    const id = next();
    answers[id] = new TypeError("offline") as never;
    const m = await show(card(id));
    expect(link(m)).toBe(`#/taught/${id}`);
  });

  it("asks once however many cards show one task", async () => {
    const id = next();
    answers[id] = view({ id });
    const many = [card(id), card(id), card(id)];
    for (const m of many) await show(m);
    expect(asked()).toEqual([`/api/taught/${id}`]);
    expect(many.map(link)).toEqual([`#/taught/${id}`, `#/taught/${id}`, `#/taught/${id}`]);
  });

  it("asks again when the task changes, and once after a reconnect", async () => {
    const id = next();
    answers[id] = view({ id, writing: true, plan: null });
    const m = await show(card(id));
    expect(text(m)).toContain("Writing it up");
    answers[id] = view({ id });
    changed(id);
    changed("another");
    await show(m);
    expect(text(m)).toContain("Ready to read");
    expect(asked()).toHaveLength(2);
    state.version = 1;
    m.render();
    await show(m);
    expect(asked()).toHaveLength(3);
    m.render();
    expect(asked()).toHaveLength(3);
  });
});
