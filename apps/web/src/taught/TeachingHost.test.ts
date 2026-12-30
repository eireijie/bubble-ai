import type { Recording } from "@bubble-ai/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Modal } from "../components/ui.tsx";
import { go } from "../router.ts";
import { elements, mount, words, type Mounted } from "../views/testHooks.ts";
import type { TaughtHere } from "./bridge.ts";
import { useStore } from "../store.ts";
import { sendTaught } from "./sending.ts";
import { startTeaching, takeAgain, useNotNow, type NotNow } from "./startTeaching.ts";
import { TeachingHost } from "./TeachingHost.tsx";

vi.mock("react", async (original) => (await import("../views/testHooks.ts")).hookMocks(await original()));
vi.mock("./sending.ts", () => ({ sendTaught: vi.fn(async () => {}) }));
vi.mock("./startTeaching.ts", async (original) => {
  const { create } = await import("zustand");
  return { ...(await original<typeof import("./startTeaching.ts")>()), startTeaching: vi.fn(async () => {}), takeAgain: vi.fn(), useNotNow: create(() => ({ now: null })) };
});
vi.mock("../router.ts", async (original) => ({ ...(await original<typeof import("../router.ts")>()), go: vi.fn() }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

let host: Mounted;
let heard: { whose?: string; done?: (t: TaughtHere) => void; over?: (o: { why?: string }) => void } = {};
const off = { done: vi.fn(), over: vi.fn() };

beforeEach(() => {
  heard = {};
  vi.mocked(sendTaught).mockClear();
  vi.mocked(takeAgain).mockClear();
  vi.mocked(startTeaching).mockClear();
  vi.mocked(go).mockClear();
  off.done.mockClear();
  off.over.mockClear();
  useNotNow.setState({ now: null });
  vi.stubGlobal("window", {
    wispDesktop: {
      teach: {
        onDone: (fn: (t: TaughtHere) => void, whose?: string) => ((heard.done = fn), (heard.whose = whose), off.done),
        onOver: (fn: (o: { why?: string }) => void) => ((heard.over = fn), off.over),
      },
    },
  });
});
afterEach(() => {
  host?.dispose();
  vi.unstubAllGlobals();
});

const open = () => (host = mount(() => TeachingHost()));
/** What the dialog shows: its title, words and buttons. */
function dialog() {
  host.render();
  const shown = host.tree;
  if (!shown) return null;
  // Why is a component of this file: run it to reach the Modal
  const modal = shown.type(shown.props);
  expect(modal.type).toBe(Modal);
  const button = elements(modal).find((el) => typeof el.props.onClick === "function")!;
  return { title: modal.props.title as string, text: words(elements(modal).find((el) => el.type === "p")), action: words(button), press: () => button.props.onClick(), close: () => modal.props.onClose() };
}
const notNow = (over: Partial<NotNow>) => useNotNow.setState({ now: { agentId: "scout", agentName: "Scout", why: "Not on Windows yet.", offer: null, ...over } });

describe("the teaching host", () => {
  it("sends what the Mac app finished, with its pictures as JPEGs", async () => {
    open();
    const recording = { name: "", on: { kind: "mine" }, steps: [], durationMs: 5 } as Recording;
    heard.done!({ agentId: "scout", agentName: "Scout", recording, images: { s1: new Uint8Array([0xff, 0xd8, 0xff]) } });
    const [{ agentId, recording: sent, pictures }] = vi.mocked(sendTaught).mock.calls[0];
    expect([agentId, sent]).toEqual(["scout", recording]);
    expect([pictures.s1.type, pictures.s1.size]).toEqual(["image/jpeg", 3]);
  });

  it("asks only for what this person recorded in this workspace", () => {
    const { me } = useStore.getState();
    useStore.setState({ me: { user: { id: "ada" }, workspace: { id: "ws1", name: "Shop" } } as never });
    open();
    expect(heard.whose).toBe("ws1/ada");
    useStore.setState({ me });
  });

  it("says why it stopped only when there's something to say, and forgets what it was for", async () => {
    open();
    heard.over!({});
    expect(takeAgain).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
    heard.over!({ why: "Stopped when this Mac locked" });
    expect(dialog()).toMatchObject({ title: "Teach a task", text: "Stopped when this Mac locked.", action: "OK" });
    dialog()!.press();
    expect(dialog()).toBeNull();
  });

  it("offers the agent's computer, keeping what a step was shown again for", async () => {
    open();
    notNow({ offer: "computer", again: { taskId: "t", stepId: "p1" } });
    expect(dialog()).toMatchObject({ title: "Show Scout a task", text: "Not on Windows yet.", action: "Use Scout's computer" });
    dialog()!.press();
    expect(startTeaching).toHaveBeenCalledWith({ agentId: "scout", where: "computer", again: { taskId: "t", stepId: "p1" } });
    expect(useNotNow.getState().now).toBeNull();
  });

  it("goes to the agent's computer settings to set one up", async () => {
    open();
    notNow({ offer: "set-up", why: "Scout has no computer yet." });
    expect(dialog()!.action).toBe("Set up a computer");
    dialog()!.press();
    expect(go).toHaveBeenCalledWith({ view: "agents", agentId: "scout", tab: "computer" });
    expect(dialog()).toBeNull();
  });

  it("only says OK when there's nothing to do instead, and closes on Escape", async () => {
    open();
    notNow({ why: "Scout's computer isn't on." });
    expect(dialog()).toMatchObject({ action: "OK" });
    dialog()!.close();
    expect(useNotNow.getState().now).toBeNull();
    expect(startTeaching).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
  });

  it("stops listening when it goes, and does without the Mac app", async () => {
    open();
    host.dispose();
    expect([off.done, off.over].map((f) => f.mock.calls.length)).toEqual([1, 1]);
    vi.stubGlobal("window", {});
    open();
    notNow({ why: "Open the Bubble AI app on your Mac to show a task there." });
    expect(dialog()!.title).toBe("Show Scout a task");
  });
});
