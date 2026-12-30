/** The desktop app's two words about this window (window-shown.cjs): put away, which counts as being away, and covered, which doesn't. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** what the hub was asked about control: true to take, false to give back */
const asked = vi.hoisted(() => [] as boolean[]);
vi.mock("./api.ts", () => ({ api: vi.fn(async (_method: string, _path: string, body: { take: boolean }) => (asked.push(body.take), null)), getToken: () => "token" }));
// you have control of the computer "desk", as the hub says it
vi.mock("./store.ts", () => {
  const state = { me: { user: { id: "me" } }, computers: [{ id: "desk", controller: { kind: "user", id: "me" } }] };
  return { useStore: { getState: () => state, setState: () => {}, subscribe: () => () => {} } };
});

/** the app's word to the page */
let say: (shown: boolean, covered?: boolean) => void;

beforeEach(() => {
  // seen.ts and useControl.ts keep what they know for as long as their page lives
  vi.resetModules();
  asked.length = 0;
  vi.stubGlobal("window", { addEventListener: () => {}, wispDesktop: { onShown: (fn: typeof say) => ((say = fn), () => {}) } });
  vi.stubGlobal("document", { visibilityState: "visible", addEventListener: () => {} });
  vi.stubGlobal("BroadcastChannel", class { postMessage() {} addEventListener() {} });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("counts a covered window as unseen, but not as away", async () => {
  const seen = await import("./seen.ts");
  const heard = vi.fn();
  seen.onSeen(heard);
  say(true, true);
  expect([seen.windowVisible(), seen.windowAway()]).toEqual([false, false]);
  say(true, false);
  expect([seen.windowVisible(), seen.windowAway()]).toEqual([true, false]);
  expect(heard).toHaveBeenCalledTimes(2);
});

it("takes one word, as an older app says it, as before", async () => {
  const seen = await import("./seen.ts");
  seen.onSeen(() => {});
  say(false);
  expect([seen.windowVisible(), seen.windowAway()]).toEqual([false, true]);
  say(true);
  expect([seen.windowVisible(), seen.windowAway()]).toEqual([true, false]);
});

it("doesn't hand control of a computer back because the window got covered", async () => {
  vi.useFakeTimers();
  const { control } = await import("./computer/useControl.ts");
  const { UNSEEN } = await import("./computer/control.ts");
  const { windowVisible } = await import("./seen.ts");
  await control().join({ computerId: "desk", agentId: null }).take();
  say(true, true);
  await vi.advanceTimersByTimeAsync(UNSEEN * 10);
  expect(windowVisible()).toBe(false);
  expect(asked).toEqual([true]);
  // put away instead, it goes back as before
  say(false);
  await vi.advanceTimersByTimeAsync(UNSEEN);
  expect(asked).toEqual([true, false]);
});
