import type { Agent } from "@bubble-ai/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api.ts";
import { mayLeave } from "../router.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { elements, find, mount, words, type Mounted } from "../views/testHooks.ts";
import { useLive } from "../voice/live.ts";
import { listenBridge, listenOnMac } from "../voice/native.ts";
import { sendTaught } from "./sending.ts";
import { takeAgain } from "./startTeaching.ts";
import { TeachBar, teachSink } from "./TeachBar.tsx";

vi.mock("react", async (original) => (await import("../views/testHooks.ts")).hookMocks(await original()));
vi.mock("../store.ts", async (original) => {
  const actual = await original<typeof import("../store.ts")>();
  return { ...actual, useStore: Object.assign((select: (s: ReturnType<typeof actual.useStore.getState>) => unknown) => select(actual.useStore.getState()), actual.useStore) };
});
vi.mock("../api.ts", () => ({ api: vi.fn(), uploadFile: vi.fn(), getToken: () => "token", ApiError: class extends Error {} }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
vi.mock("./sending.ts", () => ({ sendTaught: vi.fn() }));
vi.mock("./startTeaching.ts", () => ({ takeAgain: vi.fn() }));
vi.mock("../voice/native.ts", () => ({ listenBridge: vi.fn(), listenOnMac: vi.fn() }));

const agent = { id: "scout", name: "Scout", settings: {} } as unknown as Agent;
const computer = { id: "vm", name: "Desk", kind: "vm", online: true, paused: false, controller: { kind: "user", id: "me", since: "now" } } as unknown as ComputerInfo;
const screen = { current: { snapshot: () => "data:image/jpeg;base64,/9j/4AAQ", flush: vi.fn(), size: () => ({ width: 1280, height: 800 }) } };
const initial = useStore.getState();
let skills = true;
const sent: { method: string; path: string; body: unknown }[] = [];
let bar: Mounted;
let desktop: { listen?: object; microphone?: Record<string, ReturnType<typeof vi.fn>> } | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  skills = true;
  desktop = undefined;
  sent.length = 0;
  screen.current.flush.mockClear();
  vi.mocked(sendTaught).mockReset();
  vi.mocked(takeAgain).mockReset();
  vi.mocked(listenBridge).mockReset();
  vi.mocked(listenOnMac).mockReset();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) }));
  vi.stubGlobal("location", { hash: "#/computers/vm/teach/scout", host: "localhost", protocol: "http:" });
  vi.stubGlobal("confirm", vi.fn(() => false));
  vi.mocked(api).mockReset().mockImplementation(async (method: string, path: string, body?: unknown) => {
    sent.push({ method, path, body });
    if (path === "/api/settings/agents") return { learnSkills: skills };
    if (path.endsWith("/act")) return {};
    return {};
  });
  useStore.setState({ me: { user: { id: "me" }, role: "owner" } as never });
});
afterEach(() => {
  bar?.dispose();
  useStore.setState(initial, true);
  useLive.setState({ call: null });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
  bar.render();
};
async function open(over: Partial<ComputerInfo> = {}) {
  bar?.dispose();
  bar = mount(() => TeachBar({ agent, computer: { ...computer, ...over } as ComputerInfo, screen: screen as never }));
  await settle();
  return bar;
}
const line = () => words(find(bar.tree, (el) => el.props.role === "status"));
const text = () => words(bar.tree);
/** A button by its name: what it says, or what it's called when it's only an icon. */
const button = (name: string) => find(bar.tree, (el) => el.type === "button" && (el.props["aria-label"] === name || words(el).trim() === name));
const off = (name: string) => !!button(name)!.props.disabled;
const press = async (name: string) => {
  button(name)!.props.onClick();
  await settle();
};
const click = async () => {
  teachSink.current!.press();
  teachSink.current!.input({ kind: "click", x: 10, y: 10 });
  await settle();
};
const type = async (value: string) => {
  teachSink.current!.typing();
  teachSink.current!.input({ kind: "type", text: value });
  await settle();
};
const key = async (keys: string) => {
  teachSink.current!.input({ kind: "key", keys });
  await settle();
};
const released = () => sent.filter((c) => c.path === "/api/computers/vm/control" && (c.body as { take: boolean }).take === false).length;

describe("the recording bar", () => {
  it("says to do the task first, with nothing to take back, mark, note or finish yet", async () => {
    await open();
    expect(line()).toBe("Do the task as you always do");
    for (const name of ["Undo step", "Important", "Note", "Done"]) expect(off(name)).toBe(true);
    expect(off("Pause")).toBe(false);
    await click();
    expect(line()).toBe("Click here");
    expect(text()).toContain("1 step");
    for (const name of ["Undo step", "Important", "Note", "Done"]) expect(off(name)).toBe(false);
  });

  it("says Typing until it knows what was typed may be shown, then the words", async () => {
    await open();
    await type("red lamp");
    expect(line()).toBe("Typing");
    expect(text()).not.toContain("red lamp");
    await settle(12_000);
    expect(text()).not.toContain("red lamp");
    await key("Tab");
    await press("Undo step");
    expect(line()).toBe("Type “red lamp”");
  });

  it("pauses and goes on, keeping nothing done meanwhile", async () => {
    await open();
    await click();
    await press("Pause");
    expect(line()).toBe("Paused");
    expect(button("Resume")).toBeTruthy();
    await click();
    await key("Enter");
    expect(text()).toContain("1 step");
    await press("Resume");
    await key("Enter");
    expect(text()).toContain("2 steps");
    expect(screen.current.flush).toHaveBeenCalled();
  });

  it("takes steps back one by one, and marks the last thing done", async () => {
    await open();
    await click();
    await key("Tab");
    const star = () => button("Important")!.props["aria-pressed"];
    expect(star()).toBe(false);
    await press("Important");
    expect(star()).toBe(true);
    await press("Important");
    expect(star()).toBe(false);
    await press("Undo step");
    await press("Undo step");
    expect(line()).toBe("Do the task as you always do");
    expect(off("Undo step")).toBe(true);
  });

  it("opens a line for a note, closes it with Escape and adds it with Return", async () => {
    await open();
    await click();
    const form = () => find(bar.tree, (el) => el.type === "form");
    const input = () => find(bar.tree, (el) => el.props.placeholder === "Add a note")!;
    await press("Note");
    expect(button("Note")!.props["aria-expanded"]).toBe(true);
    input().props.onKeyDown({ key: "Escape", stopPropagation: vi.fn(), preventDefault: vi.fn() });
    await settle();
    expect(form()).toBeUndefined();
    await press("Note");
    input().props.onChange({ target: { value: "Use last month" } });
    bar.render();
    form()!.props.onSubmit({ preventDefault: vi.fn() });
    await settle();
    expect(form()).toBeUndefined();
    expect(line()).toBe("Note: Use last month");
    expect(text()).toContain("2 steps");
  });

  it("goes at once with nothing recorded, and asks before throwing steps away", async () => {
    await open();
    await press("Cancel");
    expect(location.hash).toBe("#/computers/vm/watch");
    expect(released()).toBe(1);
    expect(takeAgain).toHaveBeenCalled();

    location.hash = "#/computers/vm/teach/scout";
    await open();
    await click();
    await click();
    await press("Cancel");
    const question = () => find(bar.tree, (el) => el.props.role === "alertdialog");
    expect(words(question())).toContain("Throw away 2 steps?");
    await press("Keep going");
    expect(question()).toBeUndefined();
    expect(location.hash).toBe("#/computers/vm/teach/scout");
    await press("Cancel");
    await press("Throw away");
    expect(location.hash).toBe("#/computers/vm/watch");
    expect(sendTaught).not.toHaveBeenCalled();
  });

  it("asks before leaving by the address, but not for the page itself or one that opens over it", async () => {
    await open();
    expect(mayLeave("#/c/chat")).toBe(true);
    await click();
    await click();
    expect(mayLeave("#/c/chat")).toBe(false);
    expect(confirm).toHaveBeenLastCalledWith("Throw away 2 steps?");
    for (const to of ["#/computers/vm/teach/scout", "#/settings", "#/agents/scout/routines"]) expect(mayLeave(to)).toBe(true);
    // another computer, or its live view without teaching, is leaving
    expect(mayLeave("#/computers/other/teach/scout")).toBe(false);
    expect(mayLeave("#/computers/vm/watch")).toBe(false);
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    bar.dispose();
    expect(mayLeave("#/c/chat")).toBe(true);
  });

  it("asks on a phone before a page that takes the whole screen", async () => {
    Object.assign(window, { matchMedia: () => ({ matches: true }) });
    await open();
    await click();
    expect(mayLeave("#/settings")).toBe(false);
  });

  it("stops at 500 steps and offers only Done", async () => {
    await open();
    for (let i = 0; i < 500; i++) teachSink.current!.input({ kind: "key", keys: "Tab" });
    await settle();
    expect(line()).toBe("That's 500 steps, the most it can hold");
    for (const name of ["Pause", "Undo step", "Important", "Note"]) expect(off(name)).toBe(true);
    expect(off("Done")).toBe(false);
  });

  it("hands what was shown to be sent, gives the computer back and lets the person go", async () => {
    await open();
    await click();
    await press("Done");
    await settle(20_000);
    expect(sendTaught).toHaveBeenCalledWith({ agentId: "scout", recording: expect.objectContaining({ name: "", on: { kind: "computer", computerId: "vm" }, steps: [expect.objectContaining({ kind: "click" })] }), pictures: { s1: expect.any(Blob) } });
    expect(released()).toBe(1);
    expect(mayLeave("#/c/chat")).toBe(true);
    bar.dispose();
    await vi.advanceTimersByTimeAsync(0);
    expect(takeAgain).not.toHaveBeenCalled();
  });

  it("says when nothing was recorded, and carries on", async () => {
    await open();
    await type("a");
    await key("Backspace");
    await press("Done");
    await settle(20_000);
    expect(line()).toBe("Nothing was recorded.");
    expect(sendTaught).not.toHaveBeenCalled();
    expect(button("Pause")).toBeTruthy();
    await click();
    expect(line()).toBe("Click here");
  });

  it("forgets what it was for when the page is left without sending", async () => {
    await open();
    await click();
    bar.dispose();
    await vi.advanceTimersByTimeAsync(0);
    expect(takeAgain).toHaveBeenCalledTimes(1);
  });

  it("keeps what was shown when the page is built again, as when a phone is turned on its side", async () => {
    await open();
    await click();
    await click();
    bar.dispose();
    await open();
    expect(text()).toContain("2 steps");
    await click();
    expect(text()).toContain("3 steps");
    expect(takeAgain).not.toHaveBeenCalled();
    // another agent's recording is its own
    bar.dispose();
    bar = mount(() => TeachBar({ agent: { ...agent, id: "nova" }, computer, screen: screen as never }));
    await settle();
    expect(line()).toBe("Do the task as you always do");
    expect(takeAgain).toHaveBeenCalledTimes(1);
  });

  it("sends once when Done is pressed again after the page was built again", async () => {
    await open();
    await click();
    await press("Done");
    await open();
    await press("Done");
    await settle(20_000);
    expect(sendTaught).toHaveBeenCalledTimes(1);
  });

  it("takes control of the screen again when it's let go while showing", async () => {
    await open({ controller: null } as never);
    expect(sent.filter((c) => c.path === "/api/computers/vm/control").map((c) => c.body)).toEqual([{ take: true }]);
  });

  it("says who has control and when the computer is gone, instead of asking them to do the task", async () => {
    await open({ controller: { kind: "user", id: "someone", since: "now" } } as never);
    expect(line()).toBe("Someone else has control");
    bar.dispose();
    await open({ online: false, controller: null } as never);
    expect(line()).toBe("The computer is offline");
  });

  it("says saving skills is off, with the way to turn it on, and records nothing", async () => {
    skills = false;
    await open();
    expect(text()).toContain("Saving skills is off");
    expect(elements(bar.tree).some((el) => el.type === "a" && el.props.href === "#/settings/skills")).toBe(true);
    expect(teachSink.current).toBeNull();
    expect(button("Done")).toBeUndefined();
    await press("Cancel");
    expect(location.hash).toBe("#/computers/vm/watch");
  });
});

/** The Mac app hearing: what it was told to listen to, and how to say words to the bar. */
function ears(status = "granted") {
  const bridge = { start: vi.fn(), audio: vi.fn(), stop: vi.fn(), onEvent: vi.fn() };
  const tracks = [{ stop: vi.fn() }];
  let heard!: Parameters<typeof listenOnMac>[0];
  const off = vi.fn();
  vi.mocked(listenBridge).mockReturnValue(bridge);
  vi.mocked(listenOnMac).mockImplementation(async (o) => {
    heard = o;
    return off;
  });
  desktop = { listen: bridge, microphone: { status: vi.fn(async () => status), request: vi.fn(async () => true), openSettings: vi.fn(async () => {}) } };
  Object.assign(window, { wispDesktop: desktop });
  vi.stubGlobal("navigator", { platform: "MacIntel", language: "en-US", mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => tracks })) } });
  return { bridge, off, tracks, say: (kind: "partial" | "final", value: string) => heard[kind](value) };
}
const micButton = () => button("Record what you say");

describe("voice notes", () => {
  it("has no microphone where the Mac app can't listen", async () => {
    await open();
    expect(micButton()).toBeUndefined();
  });

  it("is on when macOS already allows it: what's said shows as it's said and is kept when it's done", async () => {
    const mac = ears();
    await open();
    await settle();
    expect(micButton()!.props["aria-pressed"]).toBe(true);
    mac.say("partial", "always use");
    await settle();
    expect(line()).toBe("always use");
    mac.say("final", "Always use last month");
    await settle();
    expect(line()).toBe("“Always use last month”");
    expect(text()).toContain("1 step");
  });

  it("stops while paused, keeping what was half said, and starts again", async () => {
    const mac = ears();
    await open();
    await settle();
    mac.say("partial", "half a sentence");
    await press("Pause");
    await settle();
    expect(mac.off).toHaveBeenCalled();
    expect(mac.tracks[0].stop).toHaveBeenCalled();
    expect(text()).toContain("1 step");
    await press("Resume");
    await settle();
    expect(vi.mocked(listenOnMac)).toHaveBeenCalledTimes(2);
    expect(line()).toBe("“half a sentence”");
  });

  it("starts off when macOS hasn't been asked, and asks on the first press", async () => {
    ears("not-determined");
    desktop!.microphone!.status = vi.fn(async () => "not-determined");
    await open();
    await settle();
    expect(micButton()!.props["aria-pressed"]).toBe(false);
    expect(listenOnMac).not.toHaveBeenCalled();
    desktop!.microphone!.status.mockResolvedValueOnce("not-determined").mockResolvedValue("granted");
    await press("Record what you say");
    await settle();
    expect(desktop!.microphone!.request).toHaveBeenCalled();
    expect(micButton()!.props["aria-pressed"]).toBe(true);
    await press("Record what you say");
    expect(micButton()!.props["aria-pressed"]).toBe(false);
  });

  it("opens System Settings when it was refused", async () => {
    ears("denied");
    await open();
    await settle();
    await press("Record what you say");
    expect(desktop!.microphone!.openSettings).toHaveBeenCalled();
    expect(micButton()!.props["aria-pressed"]).toBe(false);
    expect(micButton()!.props.title).toBe("Allow the microphone in System Settings");
  });

  it("leaves the microphone to a call", async () => {
    ears();
    useLive.setState({ call: { id: 1, agentId: "scout", channelId: "c", mention: false } });
    await open();
    await settle();
    expect(micButton()).toBeUndefined();
    expect(listenOnMac).not.toHaveBeenCalled();
  });
});
