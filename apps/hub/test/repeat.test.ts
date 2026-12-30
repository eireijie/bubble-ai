import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import { repeat } from "../src/repeat.ts";

// what nobody caught, which ends the hub (the test runner's own ear is taken off meanwhile, or it would fail the run)
const uncaught: unknown[] = [];
const hear = (e: unknown) => void uncaught.push(e);
let theirs: NodeJS.UnhandledRejectionListener[] = [];

/** Long enough for Node to say so. */
const settled = () => new Promise((r) => setTimeout(r, 20));
/** Something to wait for until it's let go. */
const held = () => {
  let go!: () => void;
  const wait = new Promise<void>((r) => (go = r));
  return { go, wait };
};

beforeEach(() => {
  uncaught.length = 0;
  theirs = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", hear);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await settled();
  process.off("unhandledRejection", hear);
  for (const l of theirs) process.on("unhandledRejection", l);
});

it("does its job every so often until it's stopped", () => {
  const job = vi.fn(async () => {});
  const stop = repeat(1000, job);
  vi.advanceTimersByTime(3500);
  expect(job).toHaveBeenCalledTimes(3);
  stop();
  vi.advanceTimersByTime(5000);
  expect(job).toHaveBeenCalledTimes(3);
});

it("says a failure while it's going, and not that of a job still at it when it was stopped", async () => {
  const stop = repeat(1000, async () => { throw new Error("a real fault"); });
  vi.advanceTimersByTime(1000);
  await settled();
  expect(uncaught).toMatchObject([{ message: "a real fault" }]);
  stop();

  uncaught.length = 0;
  const { go, wait } = held();
  const halt = repeat(1000, async () => { await wait; throw new Error("the database is closed"); });
  vi.advanceTimersByTime(1000);
  halt();
  go();
  await settled();
  expect(uncaught).toEqual([]);
});

it("a hub closes cleanly with a tidy, a routine and a look at an app under way", { timeout: 60_000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-repeat-"));
  const { app, hub } = await buildHub({ dataDir: dir, setupCode: false });
  await app.inject({ method: "POST", url: "/api/setup", payload: { email: "me@example.com", name: "Sam", password: "password123", features: "everything" } });
  const { id: workspaceId } = hub.store.db.prepare("SELECT id FROM workspaces").get() as { id: string };

  const { go, wait } = held();
  const tidy = vi.spyOn(hub.autoMemory, "tidy").mockImplementation(() => wait);
  const look = vi.spyOn(hub.watches as unknown as { listen: () => Promise<void> }, "listen").mockImplementation(() => wait);
  const may = vi.spyOn(hub.taught.schedules, "mayTick").mockImplementation(async () => { await wait; return true; });
  vi.spyOn(hub.store, "scheduledRoutines").mockReturnValue([{ id: "r1", workspaceId, schedule: "* * * * *", timezone: "UTC", lastRunAt: null }] as never);
  vi.advanceTimersByTime(30_000);
  for (const at of [tidy, look, may]) expect(at).toHaveBeenCalled();

  await app.close();
  expect(hub.store.db.open).toBe(false);
  go();
  await settled();
  expect(uncaught).toEqual([]);
  await fs.rm(dir, { recursive: true, force: true });
});
