import type { Agent, TaughtTaskView } from "@bubble-ai/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api.ts";
import { KitCard, KitRow } from "../components/kit.tsx";
import { elements, find, mount, words, type Mounted } from "../views/testHooks.ts";
import { useSending } from "./sending.ts";
import { startTeaching } from "./startTeaching.ts";
import { TaughtList } from "./TaughtList.tsx";
import { sales } from "./testTask.ts";

vi.mock("react", async (original) => (await import("../views/testHooks.ts")).hookMocks(await original()));
const state = vi.hoisted(() => ({ role: "owner", teach: true, routines: true, touch: false, heard: null as null | ((e: { type: string }) => void) }));
vi.mock("../store.ts", () => ({ useStore: (select: (s: unknown) => unknown) => select({ me: { role: state.role }, routinesVersion: 0 }), usePrefs: () => ({ clock: "12h" }) }));
vi.mock("../features.ts", () => ({ useFeature: (key: "teach" | "routines") => state[key] }));
vi.mock("../api.ts", () => ({
  api: vi.fn(),
  observeEvents: (on: never) => {
    state.heard = on;
    return () => {};
  },
}));
vi.mock("../components/ui.tsx", async (original) => ({ ...(await original<typeof import("../components/ui.tsx")>()), touchFirst: () => state.touch }));
vi.mock("./sending.ts", async () => {
  const { create } = await import("zustand");
  return { useSending: create(() => ({ now: null })) };
});
vi.mock("./startTeaching.ts", () => ({ startTeaching: vi.fn(async () => {}) }));
vi.mock("./TaughtCard.tsx", () => ({ standing: (task: TaughtTaskView) => ({ text: task.writing ? "Writing it up" : "Ready to read", tone: task.writing ? undefined : "ok" }) }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

const agent = { id: "scout", name: "Scout" } as Agent;
const task = (id: string, name: string, over: Partial<TaughtTaskView> = {}) => ({ id, plan: { ...sales(), name }, recording: { name: "" }, writing: false, ...over }) as TaughtTaskView;
let list: Mounted;
let answer: TaughtTaskView[] | Error = [];

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(state, { role: "owner", teach: true, routines: true, touch: false, heard: null });
  answer = [];
  useSending.setState({ now: null });
  vi.mocked(startTeaching).mockClear();
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async () => {
      if (answer instanceof Error) throw answer;
      return answer;
    });
  vi.stubGlobal("window", {});
});
afterEach(() => {
  list?.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = async (active = true) => {
  list = mount(() => TaughtList({ agent, active }));
  await vi.advanceTimersByTimeAsync(0);
  list.render();
  return list;
};
const settle = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
  list.render();
};
const rows = () => elements(list.tree).filter((el) => el.type === KitRow);
const label = (row: { props: { label: unknown } }) => words(row.props.label);
const text = () => words(list.tree);

describe("the taught tasks in an agent's routines", () => {
  it("lists each with how it stands, opening its page, and ends with Teach a task", async () => {
    answer = [task("t1", "Save monthly sales"), task("t2", "File expenses", { writing: true })];
    await open();
    expect(api).toHaveBeenCalledWith("GET", "/api/taught?agent=scout");
    expect(rows().map((r) => [label(r), words(r.props.sub), r.props.href])).toEqual([
      ["Save monthly sales", "Ready to read", "#/taught/t1"],
      ["File expenses", "Writing it up", "#/taught/t2"],
      ["Teach a task", "", undefined],
    ]);
    expect(rows()[0].props.tone).toBe("ok");
    expect(find(list.tree, (el) => el.type === KitCard)).toBeTruthy();
    expect(text()).toContain("Taught tasks");
    expect(text()).toContain("Routines");
  });

  it("is empty but for the row that teaches, and shows nothing when teaching isn't added", async () => {
    await open();
    expect(rows().map(label)).toEqual(["Teach a task"]);
    state.teach = false;
    list.render();
    expect(list.tree).toBeNull();
    list.dispose();
    answer = [task("t1", "Save monthly sales")];
    await open();
    expect(rows().map(label)).toEqual(["Save monthly sales"]);
  });

  it("names the routines under it only when there are any to come", async () => {
    state.routines = false;
    await open();
    expect(rows().map(label)).toEqual(["Teach a task"]);
    expect(text()).not.toContain("Routines");
  });

  it("asks nothing and shows nothing to a guest", async () => {
    state.role = "guest";
    await open();
    expect(list.tree).toBeNull();
    expect(api).not.toHaveBeenCalled();
  });

  it("shows the task on this Mac from a desktop, and on the agent's computer from a phone", async () => {
    await open();
    rows()[0].props.onClick();
    expect(startTeaching).toHaveBeenLastCalledWith({ agentId: "scout", where: "mine" });
    state.touch = true;
    rows()[0].props.onClick();
    expect(startTeaching).toHaveBeenLastCalledWith({ agentId: "scout", where: "computer" });
    // the Mac app on a touch screen still records on the Mac
    Object.assign(window, { wispDesktop: {} });
    rows()[0].props.onClick();
    expect(startTeaching).toHaveBeenLastCalledWith({ agentId: "scout", where: "mine" });
  });

  it("shows one that hasn't been sent yet, so it isn't lost", async () => {
    useSending.setState({ now: { agentId: "scout", recording: {} as never, busy: false, error: "Couldn't reach Bubble AI. Check your connection and try again." } });
    await open();
    expect(rows()[0].props).toMatchObject({ href: "#/taught/new", label: "New task", tone: "bad", sub: "Couldn't reach Bubble AI. Check your connection and try again." });
    useSending.setState({ now: { agentId: "scout", recording: {} as never, busy: true, error: null } });
    list.render();
    expect(rows()[0].props.sub).toBe("Sending");
    useSending.setState({ now: { agentId: "nova", recording: {} as never, busy: true, error: null } });
    list.render();
    expect(rows().map(label)).toEqual(["Teach a task"]);
  });

  it("says it couldn't load them, tries again, and can still teach", async () => {
    answer = new Error("offline");
    await open();
    expect(text()).toContain("Couldn’t load taught tasks. Retrying…");
    expect(rows().map(label)).toEqual(["Teach a task"]);
    answer = [task("t1", "Save monthly sales")];
    await settle(5000);
    expect(rows().map(label)).toEqual(["Save monthly sales", "Teach a task"]);
    expect(text()).not.toContain("Couldn’t load");
  });

  it("reads them again when the hub says one changed, once at a time", async () => {
    await open();
    expect(text()).not.toContain("Loading");
    answer = [task("t1", "Save monthly sales")];
    state.heard!({ type: "taught_changed" });
    state.heard!({ type: "taught_changed" });
    state.heard!({ type: "taught_changed" });
    await settle();
    await settle();
    expect(rows().map(label)).toEqual(["Save monthly sales", "Teach a task"]);
    // three in a row ask twice, not three times
    expect(api).toHaveBeenCalledTimes(3);
    state.heard!({ type: "routines_changed" });
    await settle();
    expect(api).toHaveBeenCalledTimes(3);
  });

  it("waits until its page is open to ask", async () => {
    await open(false);
    expect(api).not.toHaveBeenCalled();
    expect(text()).toContain("Loading…");
  });
});
