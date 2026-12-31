import type { Recording, TaughtStep } from "@bubble-ai/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, uploadFile } from "../api.ts";
import { go, goReplace } from "../router.ts";
import { sendAgain, sendTaught, throwAway, useSending, why } from "./sending.ts";
import { takeAgain } from "./startTeaching.ts";

// picking again on an agent's computer needs the whole app's store, which has no window to live in here
vi.mock("../components/pointing/refresh.ts", () => ({ canRefreshComputer: () => false, refreshComputerPick: vi.fn() }));
vi.mock("../api.ts", () => ({
  api: vi.fn(),
  uploadFile: vi.fn(),
  ApiError: class extends Error {
    constructor(
      message: string,
      readonly status: number,
    ) {
      super(message);
    }
  },
}));
vi.mock("../router.ts", () => ({
  go: vi.fn(() => {
    location.hash = "#/taught/new";
  }),
  goReplace: vi.fn((r: { taskId: string }) => {
    location.hash = `#/taught/${r.taskId}`;
  }),
}));
vi.mock("./startTeaching.ts", () => ({ takeAgain: vi.fn(() => null) }));

const step = (id: string, over: Partial<TaughtStep> = {}): TaughtStep => ({ id, at: 1000, kind: "click", on: { name: "Export CSV", role: "button" }, ...over });
const recording = (steps: TaughtStep[] = [step("s1"), step("s2"), step("s3")]): Recording => ({ name: "", on: { kind: "computer", computerId: "pc" }, steps, durationMs: 4000 });
const picture = (bytes = 3) => new Blob([new Uint8Array(bytes)], { type: "image/jpeg" });
const pictures = (...ids: string[]) => Object.fromEntries(ids.map((id) => [id, picture()]));

const posted = () => vi.mocked(api).mock.calls.filter(([m, p]) => m === "POST" && p === "/api/taught").map(([, , body]) => body as { agentId: string; recording: Recording });
const uploaded = () => vi.mocked(uploadFile).mock.calls.map(([file, channel, options]) => ({ name: (file as File).name, channel, options }));
const deleted = () => vi.mocked(api).mock.calls.filter(([m, p]) => m === "DELETE" && String(p).startsWith("/api/files/")).map(([, p]) => String(p).split("/").pop());
const made = () => ({ task: { id: "t1" } });

/** Calls that wait until they're let go, so the order of things can be watched. */
function held<T>(result: () => T) {
  const waiting: (() => void)[] = [];
  return {
    call: () => new Promise<T>((resolve) => waiting.push(() => resolve(result()))),
    release: async (n = 1) => {
      for (let i = 0; i < n; i++) waiting.shift()?.();
      await vi.advanceTimersByTimeAsync(0);
    },
    get count() {
      return waiting.length;
    },
  };
}

let next = 0;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("location", { hash: "#/computers/pc/teach/scout" });
  vi.stubGlobal("navigator", { platform: "MacIntel" }); // whose keys the words name
  next = 0;
  vi.mocked(go).mockClear();
  vi.mocked(goReplace).mockClear();
  vi.mocked(takeAgain).mockReset().mockReturnValue(null);
  vi.mocked(uploadFile)
    .mockReset()
    .mockImplementation(async () => ({ id: `f${++next}`, name: "p", size: 3, mime: "image/jpeg" }));
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (method: string, path: string) => (method === "POST" && path === "/api/taught" ? made() : {}));
});
afterEach(async () => {
  // nothing is left on its way for the next test
  while (useSending.getState().now) throwAway();
  await vi.advanceTimersByTimeAsync(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const unload = () => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};

describe("a recording thrown away", () => {
  it("takes its pictures off the server when it was refused", async () => {
    vi.mocked(api).mockImplementation((async (m: string) => {
      if (m === "POST") throw new ApiError("You keep what's on your screen on your own computers.", 409);
      return {};
    }) as never);
    void sendTaught({ agentId: "scout", recording: recording(), pictures: pictures("s1", "s2") });
    await vi.advanceTimersByTimeAsync(0);
    expect(useSending.getState().now!.error).toContain("on your own computers");
    // kept while they may still try again
    expect(deleted()).toEqual([]);
    throwAway();
    expect(deleted()).toHaveLength(2);
  });

  it("takes back one that lands after it was thrown away", async () => {
    const uploads = held(() => ({ id: `late${++next}`, name: "p", size: 3, mime: "image/jpeg" }));
    vi.mocked(uploadFile).mockImplementation(uploads.call as never);
    void sendTaught({ agentId: "scout", recording: recording(), pictures: pictures("s1", "s2") });
    await uploads.release(1);
    throwAway();
    await uploads.release(1);
    expect(deleted().sort()).toEqual(["late1", "late2"]);
    expect(posted()).toEqual([]);
  });
});

describe("sending what was shown", () => {
  it("opens the task's page at once, uploads the pictures privately and makes the task", async () => {
    const done = sendTaught({ agentId: "scout", recording: recording(), pictures: pictures("s1", "s3") });
    expect(go).toHaveBeenCalledWith({ view: "taught", taskId: "new" });
    expect(useSending.getState().now).toMatchObject({ agentId: "scout", busy: true, error: null });
    await done;
    expect(uploaded()).toEqual([
      { name: "step-1.jpg", channel: undefined, options: { private: true } },
      { name: "step-3.jpg", channel: undefined, options: { private: true } },
    ]);
    const [body] = posted();
    expect(body.agentId).toBe("scout");
    expect(body.recording.steps.map((s) => s.imageFileId)).toEqual(["f1", undefined, "f2"]);
    expect(body.recording.steps.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
    expect(goReplace).toHaveBeenCalledWith({ view: "taught", taskId: "t1" });
    expect(useSending.getState().now).toBeNull();
  });

  it("sends a few pictures at a time and keeps the steps in order", async () => {
    const uploads = held(() => ({ id: `f${++next}`, name: "p", size: 3, mime: "image/jpeg" }));
    vi.mocked(uploadFile).mockImplementation(uploads.call as never);
    const steps = Array.from({ length: 8 }, (_, i) => step(`s${i + 1}`));
    const done = sendTaught({ agentId: "scout", recording: recording(steps), pictures: pictures(...steps.map((s) => s.id)) });
    await vi.advanceTimersByTimeAsync(0);
    expect(uploads.count).toBe(3);
    await uploads.release(1);
    expect(uploads.count).toBe(3);
    // the page can show what's up already
    expect(useSending.getState().now!.recording.steps[0].imageFileId).toBe("f1");
    await uploads.release(3);
    await uploads.release(3);
    await uploads.release(1);
    await done;
    expect(posted()[0].recording.steps.map((s) => s.id)).toEqual(steps.map((s) => s.id));
    expect(new Set(posted()[0].recording.steps.map((s) => s.imageFileId)).size).toBe(8);
  });

  it("never sends a password or card said or written down, or a picture of a private step", async () => {
    const steps = [
      step("s1", { kind: "say", text: "the card is 4242 4242 4242 4242", on: undefined }),
      step("s2", { kind: "note", text: "password: swordfish", on: undefined }),
      step("s3", { kind: "say", text: "then I press send", on: undefined }),
      step("s4", { kind: "fill", secret: true, text: "hunter2", on: { name: "Password" } }),
    ];
    await sendTaught({ agentId: "scout", recording: recording(steps), pictures: pictures("s4") });
    const all = JSON.stringify(posted());
    expect(all).not.toMatch(/4242|swordfish|hunter2/);
    expect(posted()[0].recording.steps.map((s) => [!!s.secret, s.text])).toEqual([[true, undefined], [true, undefined], [false, "then I press send"], [true, undefined]]);
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it("says why it didn't go, and sends what's left when tried again", async () => {
    vi.mocked(uploadFile).mockImplementationOnce(async () => ({ id: "f1", name: "p", size: 3, mime: "image/jpeg" })).mockImplementationOnce(async () => {
      throw new TypeError("Failed to fetch");
    });
    await sendTaught({ agentId: "scout", recording: recording([step("s1"), step("s2")]), pictures: pictures("s1", "s2") });
    expect(useSending.getState().now).toMatchObject({ busy: false, error: "Couldn't reach Bubble AI. Check your connection and try again." });
    expect(posted()).toEqual([]);
    vi.mocked(uploadFile).mockClear();
    await sendAgain();
    // the first picture is up already
    expect(uploaded().map((u) => u.name)).toEqual(["step-2.jpg"]);
    expect(posted()[0].recording.steps.map((s) => s.imageFileId)).toEqual(["f1", "f1"]);
    expect(useSending.getState().now).toBeNull();
  });

  it("keeps everything when the task can't be made, and doesn't upload again", async () => {
    vi.mocked(api).mockImplementationOnce(async () => {
      throw new ApiError("Scout only answers the people it was set up for.", 403);
    });
    await sendTaught({ agentId: "scout", recording: recording([step("s1")]), pictures: pictures("s1") });
    expect(useSending.getState().now).toMatchObject({ error: "Scout only answers the people it was set up for." });
    vi.mocked(uploadFile).mockClear();
    await sendAgain();
    expect(uploadFile).not.toHaveBeenCalled();
    expect(posted()).toHaveLength(2);
    expect(useSending.getState().now).toBeNull();
  });

  // the server clears a picture that no task has named within a day, and would then refuse the whole recording
  const refuseTask = () =>
    vi.mocked(api).mockImplementationOnce(async () => {
      throw new ApiError("Saving skills is off.", 403);
    });
  const later = (hours: number) => vi.setSystemTime(Date.now() + hours * 3_600_000);

  it("sends a picture again once the server may have cleared it, and not before", async () => {
    refuseTask();
    await sendTaught({ agentId: "scout", recording: recording([step("s1")]), pictures: pictures("s1") });
    later(11);
    refuseTask();
    await sendAgain();
    expect(uploaded()).toHaveLength(1);
    later(2);
    await sendAgain();
    expect(uploaded().map((u) => u.name)).toEqual(["step-1.jpg", "step-1.jpg"]);
    expect(posted().map((b) => b.recording.steps[0].imageFileId)).toEqual(["f1", "f1", "f2"]);
    // the first copy doesn't stay behind on the server
    expect(deleted()).toEqual(["f1"]);
    expect(useSending.getState().now).toBeNull();
  });

  it("goes without a picture that's refused the second time, never with one that may be gone", async () => {
    refuseTask();
    await sendTaught({ agentId: "scout", recording: recording([step("s1")]), pictures: pictures("s1") });
    later(25);
    vi.mocked(uploadFile).mockImplementationOnce(async () => {
      throw new ApiError("Payload Too Large", 413);
    });
    await sendAgain();
    expect(posted()[1].recording.steps[0].imageFileId).toBeUndefined();
    expect(useSending.getState().now).toBeNull();
  });

  it("lets a step go without a picture that will never be taken", async () => {
    vi.mocked(uploadFile).mockImplementationOnce(async () => {
      throw new ApiError("Payload Too Large", 413);
    });
    await sendTaught({ agentId: "scout", recording: recording([step("s1"), step("s2")]), pictures: { s1: picture(), s2: picture(0) } });
    expect(posted()[0].recording.steps.map((s) => s.imageFileId)).toEqual([undefined, undefined]);
    expect(useSending.getState().now).toBeNull();
  });

  it("sends once when the same one is handed in twice", async () => {
    const one = recording([step("s1")]);
    const first = sendTaught({ agentId: "scout", recording: one, pictures: {} });
    const second = sendTaught({ agentId: "scout", recording: one, pictures: {} });
    await Promise.all([first, second]);
    expect(posted()).toHaveLength(1);
  });

  it("goes on while the person is elsewhere without pulling them back, and asks before the window closes", async () => {
    const make = held(made);
    vi.mocked(api).mockImplementation(make.call as never);
    const done = sendTaught({ agentId: "scout", recording: recording([step("s1")]), pictures: {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(unload()).toBe(true);
    location.hash = "#/c/chat";
    await make.release();
    await done;
    expect(goReplace).not.toHaveBeenCalled();
    expect(unload()).toBe(false);
  });

  it("makes no task once it's thrown away, and takes back one that was made anyway", async () => {
    const uploads = held(() => ({ id: "f1", name: "p", size: 3, mime: "image/jpeg" }));
    vi.mocked(uploadFile).mockImplementationOnce(uploads.call as never);
    void sendTaught({ agentId: "scout", recording: recording([step("s1")]), pictures: pictures("s1") });
    await vi.advanceTimersByTimeAsync(0);
    throwAway();
    expect(useSending.getState().now).toBeNull();
    await uploads.release();
    expect(posted()).toEqual([]);
    expect(unload()).toBe(false);

    const make = held(made);
    vi.mocked(api).mockImplementation(make.call as never);
    void sendTaught({ agentId: "scout", recording: recording([step("s1")]), pictures: {} });
    await vi.advanceTimersByTimeAsync(0);
    throwAway();
    await make.release();
    expect(vi.mocked(api).mock.calls.at(-1)).toEqual(["DELETE", "/api/taught/t1"]);
    expect(goReplace).not.toHaveBeenCalled();
  });

  it("shows a newer one in place of one that failed, and brings the failed one back after", async () => {
    vi.mocked(api).mockImplementationOnce(async () => {
      throw new TypeError("offline");
    });
    await sendTaught({ agentId: "scout", recording: recording([step("s1")]), pictures: {} });
    await sendTaught({ agentId: "nova", recording: recording([step("s2")]), pictures: {} });
    // the newer one went, and the older one is there to try again
    expect(useSending.getState().now).toMatchObject({ agentId: "scout", busy: false, error: expect.stringContaining("Couldn't reach") });
    await sendAgain();
    expect(posted().map((b) => b.agentId)).toEqual(["scout", "nova", "scout"]);
    expect(useSending.getState().now).toBeNull();
  });
});

describe("showing one step again", () => {
  const task = { id: "t9", plan: { name: "Sales", steps: [{ id: "p1", say: "Open the till", otherwise: "ask", from: [] }, { id: "p2", say: "Export", otherwise: "skip", final: true, from: [] }], description: "", says: [], inputs: [], result: "", needs: [], logins: [], runs: "own" } };
  beforeEach(() => {
    vi.mocked(takeAgain).mockReturnValue({ taskId: "t9", stepId: "p2" });
    vi.mocked(api).mockImplementation(async (method: string) => (method === "GET" ? task : {}));
  });

  it("replaces that step of the plan, with no new task and no pictures", async () => {
    await sendTaught({ agentId: "scout", recording: recording([step("s1"), step("s2", { kind: "key", keys: "enter", on: undefined })]), pictures: pictures("s1") });
    expect(uploadFile).not.toHaveBeenCalled();
    expect(posted()).toEqual([]);
    const put = vi.mocked(api).mock.calls.find(([m]) => m === "PUT")!;
    expect(put[1]).toBe("/api/taught/t9/plan");
    const steps = (put[2] as { plan: { steps: { say: string; final?: boolean; otherwise: string }[] } }).plan.steps;
    expect(steps.map((s) => s.say)).toEqual(["Open the till", "Click Export CSV", "Press Return"]);
    expect(steps.at(-1)).toMatchObject({ final: true, otherwise: "skip" });
    expect(goReplace).toHaveBeenCalledWith({ view: "taught", taskId: "t9" });
  });

  it("says when the step is gone, and keeps the recording", async () => {
    vi.mocked(takeAgain).mockReturnValue({ taskId: "t9", stepId: "gone" });
    await sendTaught({ agentId: "scout", recording: recording([step("s1")]), pictures: {} });
    expect(useSending.getState().now).toMatchObject({ error: "That step isn't in the task anymore.", busy: false });
    expect(vi.mocked(api).mock.calls.some(([m]) => m === "PUT")).toBe(false);
  });
});

describe("why it didn't go", () => {
  it("is said in plain words", () => {
    expect(why(new ApiError("unknown agent", 400))).toBe("Unknown agent.");
    expect(why(new ApiError("Internal Server Error", 500))).toBe("Bubble AI couldn't take it just now. Try again.");
    expect(why(new ApiError("steps.0.kind: Invalid option", 400))).toBe("Bubble AI couldn't read that recording.");
    expect(why(new Error("boom"))).toMatch(/Check your connection/);
  });
});
