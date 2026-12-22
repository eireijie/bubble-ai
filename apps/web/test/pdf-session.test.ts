/** Saving an open PDF: small batches, a version on each, and nothing lost when it doesn't go through. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DELAY, release, Session, sessionFor, type Loaded, type Server, type Store } from "../src/views/files/pdf/session.ts";
import type { Sheet, Step, Values } from "../src/views/files/pdf/model.ts";

/** A server holding one file: its version, its fields, and how many pages of marks it has taken. */
function fakeServer() {
  const state = { version: 1, values: { Name: "", Notes: "" } as Values, sent: [] as { ops: unknown[]; ifVersion: number }[], down: false, lose: false, refuse: null as null | { status: number; message: string }, mine: new Set<number>() };
  const history = new Map<number, Values>([[1, { ...state.values }]]);
  const fail = (status: number | undefined, message: string) => Promise.reject(Object.assign(new Error(message), status === undefined ? {} : { status }));
  const server: Server = {
    async edit(ops, ifVersion) {
      if (state.down) return fail(undefined, "offline");
      if (state.refuse) return fail(state.refuse.status, state.refuse.message);
      if (ifVersion !== state.version) return fail(409, "changed");
      state.sent.push({ ops, ifVersion });
      for (const op of ops) if (op.type === "fill") Object.assign(state.values, op.fields);
      state.version++;
      state.mine.add(state.version);
      history.set(state.version, { ...state.values });
      // it arrived, but the answer didn't come back
      if (state.lose) return ((state.lose = false), fail(undefined, "cut off"));
      return { version: state.version };
    },
    async restore(version, ifVersion) {
      if (ifVersion !== state.version) return fail(409, "changed");
      state.values = { ...history.get(version)! };
      state.version++;
      history.set(state.version, { ...state.values });
      return { version: state.version };
    },
    async madeByMe(version) {
      if (state.down) return fail(undefined, "offline");
      return state.mine.has(version);
    },
  };
  /** someone else changes the file */
  const other = (values: Values) => {
    Object.assign(state.values, values);
    state.version++;
    history.set(state.version, { ...state.values });
  };
  return { state, server, other };
}

function fakeStore(): Store & { all: Map<string, string> } {
  const all = new Map<string, string>();
  return { all, getItem: (k) => all.get(k) ?? null, setItem: (k, v) => void all.set(k, v), removeItem: (k) => void all.delete(k) };
}

const pages = (): Sheet[] => [
  { key: `p${Math.random()}`, src: 1, turn: 0, width: 612, height: 792 },
  { key: `q${Math.random()}`, src: 2, turn: 0, width: 612, height: 792 },
];
const loaded = (f: ReturnType<typeof fakeServer>): Loaded => ({ version: f.state.version, sheets: pages(), values: { ...f.state.values }, words: async (src) => `page ${src}` });
let n = 0;
const fill = (name: string, value: string, before = ""): Step => ({ id: `s${n++}`, edits: [{ kind: "fill", name, value, before }] });
const mark = (page: string): Step => ({ id: `s${n++}`, edits: [{ kind: "mark", mark: { id: `m${n}`, type: "check", page, turn: 0, x: 1, y: 2, width: 14, height: 14 } }] });

async function setup(store = fakeStore(), f = fakeServer()) {
  const s = new Session("k", f.server, store);
  await s.load(loaded(f));
  return { s, f, store };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("saving", () => {
  it("waits for typing to stop, then sends one fill with the version it was made on", async () => {
    const { s, f } = await setup();
    for (const value of ["M", "Ma", "May", "Maya"]) {
      s.add(fill("Name", value), true);
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(f.state.sent).toEqual([]);
    expect(s.unsaved).toBe(true);
    await vi.advanceTimersByTimeAsync(DELAY.fill);
    expect(f.state.sent).toEqual([{ ifVersion: 1, ops: [{ type: "fill", fields: { Name: "Maya" } }] }]);
    expect([s.state, s.version, s.unsaved]).toEqual(["saved", 2, false]);
  });

  it("doesn't wait for ever while typing goes on", async () => {
    const { s, f } = await setup();
    for (let i = 1; i <= 20; i++) {
      s.add(fill("Name", "x".repeat(i)), true);
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(f.state.sent.length).toBeGreaterThanOrEqual(1);
  });

  it("sends what was changed while a save was on its way in the next one", async () => {
    const { s, f } = await setup();
    s.add(fill("Name", "A"));
    const first = s.send();
    s.add(fill("Notes", "B"));
    await first;
    expect(s.queue).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(DELAY.fill);
    expect(f.state.sent.map((x) => x.ifVersion)).toEqual([1, 2]);
  });

  it("keeps changes on the device when there's no connection, and sends them when there is", async () => {
    const { s, f, store } = await setup();
    f.state.down = true;
    s.add(fill("Name", "Maya"));
    await vi.advanceTimersByTimeAsync(DELAY.fill);
    expect(s.state).toBe("error");
    expect(s.error).toBe("No connection. Your changes are kept on this device.");
    expect(store.all.get("k")).toContain("Maya");
    f.state.down = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.state.values.Name).toBe("Maya");
    expect(store.all.size).toBe(0);
  });

  it("brings back what a closed tab hadn't saved", async () => {
    const store = fakeStore();
    const f = fakeServer();
    const first = await setup(store, f);
    f.state.down = true;
    first.s.add(fill("Name", "Maya"));
    first.s.dispose();
    f.state.down = false;
    const { s } = await setup(store, f);
    expect(s.shownValues.Name).toBe("Maya");
    await vi.advanceTimersByTimeAsync(DELAY.longest);
    expect(f.state.values.Name).toBe("Maya");
  });

  it("doesn't send twice a change that arrived without an answer", async () => {
    const { s, f } = await setup();
    f.state.lose = true;
    s.add(mark(s.sheets[0]!.key));
    await s.send();
    expect(s.state).toBe("error");
    await s.retry();
    expect(f.state.sent).toHaveLength(1);
    expect(s.stale).toBe(true);
    expect(s.queue).toEqual([]);
  });

  it("sends fields again after a lost answer, so another change of mine can't stand in for them", async () => {
    const { s, f } = await setup();
    f.state.down = true;
    s.add(fill("Name", "Maya"));
    await s.send();
    // the same person changes the file from somewhere else: version 2 is theirs, but it isn't this save
    f.other({ Notes: "from my phone" });
    f.state.mine.add(f.state.version);
    f.state.down = false;
    await s.retry();
    expect(s.stale).toBe(true);
    await s.load(loaded(f));
    await s.send();
    expect(f.state.values).toEqual({ Name: "Maya", Notes: "from my phone" });
  });

  it("stops and says why when the change itself is refused", async () => {
    const { s, f } = await setup();
    f.state.refuse = { status: 422, message: "That picture isn't a PNG or JPG." };
    s.add(mark(s.sheets[0]!.key));
    await s.send();
    await vi.advanceTimersByTimeAsync(120_000);
    expect([s.state, s.stuck, s.error]).toEqual(["error", true, "That picture isn't a PNG or JPG."]);
    await s.undo();
    expect([s.state, s.unsaved]).toEqual(["idle", false]);
  });
});

describe("closing the screen", () => {
  it("goes on saving, and keeps the same one when the file is opened again before that", async () => {
    const f = fakeServer();
    const first = sessionFor("again", f.server);
    await first.load(loaded(f));
    f.state.down = true;
    first.add(fill("Name", "Maya"));
    release("again");
    await vi.advanceTimersByTimeAsync(0);
    expect(sessionFor("again", f.server)).toBe(first);
    f.state.down = false;
    await first.retry();
    // it's on screen again: saving doesn't let it go
    expect(sessionFor("again", f.server)).toBe(first);
    release("again");
    await vi.advanceTimersByTimeAsync(0);
    expect(sessionFor("again", f.server)).not.toBe(first);
    expect(f.state.values.Name).toBe("Maya");
  });
});

describe("when the file changed meanwhile", () => {
  it("loads it again and puts its own changes on top", async () => {
    const { s, f } = await setup();
    s.add(fill("Name", "Maya"));
    f.other({ Notes: "from Atlas" });
    await s.send();
    expect(s.stale).toBe(true);
    await s.load(loaded(f));
    expect(s.clashes).toEqual([]);
    await s.send();
    expect(f.state.values).toEqual({ Name: "Maya", Notes: "from Atlas" });
  });

  it("asks when both changed the same field, and does what the person says", async () => {
    for (const mine of [true, false]) {
      const { s, f } = await setup();
      s.add(fill("Name", "Maya"));
      f.other({ Name: "Sam" });
      await s.send();
      await s.load(loaded(f));
      expect(s.clashes.map((c) => c.label)).toEqual(["Name"]);
      expect(s.unsaved).toBe(true);
      s.resolve(mine);
      await s.send();
      expect(f.state.values.Name).toBe(mine ? "Maya" : "Sam");
      expect(s.unsaved).toBe(false);
    }
  });
});

describe("undo and redo", () => {
  it("drops a change that was never sent", async () => {
    const { s, f } = await setup();
    s.add(mark(s.sheets[0]!.key));
    await s.undo();
    await vi.advanceTimersByTimeAsync(DELAY.longest);
    expect(f.state.sent).toEqual([]);
    expect([s.steps.length, s.canRedo]).toEqual([0, true]);
    s.redo();
    await vi.advanceTimersByTimeAsync(DELAY.longest);
    expect(f.state.sent).toHaveLength(1);
  });

  it("saves the old value again for a fill already sent", async () => {
    const { s, f } = await setup();
    s.add(fill("Name", "Maya"));
    await s.send();
    await s.undo();
    await s.send();
    expect(f.state.values.Name).toBe("");
  });

  it("goes back to the earlier version for a mark already sent, keeping what else went with it", async () => {
    const { s, f } = await setup();
    s.add(fill("Name", "Maya"));
    s.add(mark(s.sheets[0]!.key));
    await s.send();
    expect(f.state.version).toBe(2);
    await s.undo();
    expect([f.state.version, f.state.values.Name, s.stale]).toEqual([3, "", true]);
    await s.load(loaded(f));
    await s.send();
    // the fill from the same save is put back; the mark isn't
    expect(f.state.values.Name).toBe("Maya");
    expect(f.state.sent.at(-1)!.ops).toEqual([{ type: "fill", fields: { Name: "Maya" } }]);
  });

  it("can't undo past someone else's change", async () => {
    const { s, f } = await setup();
    s.add(mark(s.sheets[0]!.key));
    await s.send();
    f.other({ Notes: "x" });
    await s.load(loaded(f));
    expect(s.canUndo).toBe(false);
  });

  it("takes an unsent mark back out to move it", async () => {
    const { s, f } = await setup();
    const step = mark(s.sheets[0]!.key);
    s.add(step);
    expect(s.take(step.id)).toEqual(step);
    expect(s.unsaved).toBe(false);
    s.add(step);
    await s.send();
    expect(s.take(step.id)).toBeNull();
    expect(f.state.sent).toHaveLength(1);
  });
});
