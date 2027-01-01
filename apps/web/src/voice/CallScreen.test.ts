import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientEvent } from "@bubble-ai/core";
import { useStore } from "../store.ts";
import { find, mount, words, type Mounted } from "../views/testHooks.ts";
import { api } from "../api.ts";
import { AskPill, askFrom } from "./ask.tsx";
import { AGAIN } from "./call.ts";
import { CallHost, CallTyping } from "./CallScreen.tsx";
import type { LineOptions } from "./line.ts";
import { startCall, useLive } from "./live.ts";
import { holdPicks, takeHeldPicks } from "../desktopLaunch.ts";
import { postSaid } from "./outgoing.ts";

// The call as it's wired in the page: its voice turned off at the bar, and telling the Mac app when you speak.

vi.mock("react", async (original) => (await import("../views/testHooks.ts")).hookMocks(await original()));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, useAppearance: () => ({ resolvedMode: "light" }) }));
vi.mock("../store.ts", async (original) => {
  const real = await original<typeof import("../store.ts")>();
  return { ...real, useStore: Object.assign((select: (s: ReturnType<typeof real.useStore.getState>) => unknown) => select(real.useStore.getState()), real.useStore) };
});
vi.mock("./live.ts", async (original) => {
  const real = await original<typeof import("./live.ts")>();
  return { ...real, useLive: Object.assign((select: (s: ReturnType<typeof real.useLive.getState>) => unknown) => select(real.useLive.getState()), real.useLive) };
});
const page = vi.hoisted(() => ({ hear: (_e: ClientEvent) => {}, speaking: vi.fn(), said: [] as string[], cancel: vi.fn(), heard: null as null | { activity(on: boolean): void; final(text: string): void }, sure: true, finish: () => {}, line: null as null | LineOptions, live: false, listens: vi.fn(async () => {}), hush: vi.fn(), closed: vi.fn() }));
vi.mock("../api.ts", async (original) => ({
  ...(await original<typeof import("../api.ts")>()),
  api: vi.fn(async (_method: string, path: string) => (path === "/api/voice/settings" ? { listen: "device", speak: "openai", openaiKey: "k", elevenlabsKey: "" } : path.startsWith("/api/voice/live?") ? { ok: true } : path.endsWith("/decide") ? { id: path.split("/")[3], status: "approved" } : {})),
  observeEvents: (fn: (e: ClientEvent) => void) => { page.hear = fn; return () => {}; },
}));
vi.mock("./providers.ts", async (original) => ({
  ...(await original<typeof import("./providers.ts")>()),
  listenPlan: () => ({ engine: "device", problem: null }),
  effectiveListen: () => "device",
  inDesktopApp: () => true,
  createListener: (_settings: unknown, callbacks: { activity(on: boolean): void; final(text: string): void }) => { page.heard = callbacks; return { start: page.listens, stop: () => {}, sure: () => page.sure }; },
  // one that plays until it's cancelled
  createSpeaker: () => {
    let done = () => {};
    return { speak: (text: string) => { page.said.push(text); return new Promise<void>((resolve) => { done = page.finish = resolve; }); }, cancel: () => { page.cancel(); done(); }, prepare: () => {} };
  },
}));
vi.mock("./engine.ts", async (original) => ({ ...(await original<typeof import("./engine.ts")>()), micAvailable: () => true }));
vi.mock("./macWork.ts", () => ({ liveBridge: () => ({ speaking: page.speaking }), macBridge: () => undefined, leaveMac: vi.fn() }));
vi.mock("./line.ts", async (original) => ({
  ...(await original<typeof import("./line.ts")>()),
  canGoLive: () => page.live,
  openLine: async (line: LineOptions) => { page.line = line; return { mute: () => {}, hush: page.hush, close: page.closed }; },
}));
vi.mock("./outgoing.ts", () => ({ postSaid: vi.fn(async () => ({ id: "sent" })) }));

const mounted: Mounted[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  page.said.length = 0;
  page.live = false;
  page.sure = true;
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal("window", {});
  useStore.setState({ agents: [{ id: "a1", name: "Scout", handle: "scout", status: "online", settings: {} }] as never, connected: true, messages: {}, threads: {}, approvals: {} });
});
afterEach(() => {
  mounted.splice(0).forEach((m) => m.dispose());
  useLive.setState({ call: null, state: null, controls: null, quiet: false, sharing: null, record: null });
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const reply = (id: string, body: string): ClientEvent => ({ type: "message", message: { id, channelId: "dm1", threadId: null, author: { kind: "agent", id: "a1" }, body, parts: [], hop: 1, createdAt: new Date().toISOString() } });

async function onCall(mention = false) {
  startCall({ agentId: "a1", channelId: "dm1", mention });
  const host = mount(() => CallHost());
  mounted.push(host);
  const [one, strip] = host.tree.props.children;
  // a Mac app that can share its screen keeps its own bar
  expect(strip).toBe(false);
  mounted.push(mount(() => one.type(one.props)));
  await vi.advanceTimersByTimeAsync(0);
}

describe("the call in the page", () => {
  it("stops talking the moment its voice is turned off at the bar, and plays nothing more", async () => {
    await onCall();
    useLive.getState().controls!.type("How did it go");
    await vi.advanceTimersByTimeAsync(0);
    page.hear(reply("r1", "All six went."));
    expect(page.said).toEqual(["All six went."]);
    page.cancel.mockClear();
    useLive.setState({ quiet: true });
    expect(page.cancel).toHaveBeenCalledOnce();
    useLive.getState().controls!.type("And the rest");
    await vi.advanceTimersByTimeAsync(0);
    page.hear(reply("r2", "Sam has the list."));
    await vi.advanceTimersByTimeAsync(0);
    expect(page.said).toEqual(["All six went."]);
    useLive.setState({ quiet: false });
    useLive.getState().controls!.type("Thanks, anything else");
    await vi.advanceTimersByTimeAsync(0);
    page.hear(reply("r3", "That's all."));
    expect(page.said.at(-1)).toBe("That's all.");
  });

  it("tells the Mac app when you begin and stop speaking", async () => {
    await onCall();
    page.heard!.activity(true);
    page.heard!.activity(false);
    expect(page.speaking.mock.calls).toEqual([[true], [false]]);
  });

  const shared = (channelId: string) => ({ id: 1, agentId: "a1", channelId }) as never;
  it("turns a live call's voice off too", async () => {
    page.live = true;
    await onCall();
    expect(useLive.getState().speak).toBe("live");
    expect(page.hush).toHaveBeenLastCalledWith(false);
    useLive.setState({ quiet: true });
    expect(page.hush).toHaveBeenLastCalledWith(true);
  });

  it("goes on the ordinary way once a screen is shared in its chat, so the agent sees it", async () => {
    page.live = true;
    await onCall();
    useLive.setState({ sharing: shared("another") });
    await vi.advanceTimersByTimeAsync(0);
    expect(useLive.getState().speak).toBe("live");
    useLive.setState({ sharing: shared("dm1") });
    await vi.advanceTimersByTimeAsync(0);
    expect(page.closed).toHaveBeenCalled();
    expect(useLive.getState().speak).not.toBe("live");
    useLive.getState().controls!.type("What's this?");
    await vi.advanceTimersByTimeAsync(0);
    expect(postSaid).toHaveBeenCalledWith(expect.objectContaining({ channelId: "dm1", body: "What's this?" }));
  });

  it("stays muted when it goes on the ordinary way, and still says the answer that was on its way", async () => {
    page.live = true;
    await onCall();
    useLive.getState().controls!.mute();
    useLive.getState().controls!.type("How did it go");
    await vi.advanceTimersByTimeAsync(0);
    useLive.setState({ sharing: shared("dm1") });
    await vi.advanceTimersByTimeAsync(0);
    expect(useLive.getState().speak).not.toBe("live");
    expect(page.listens).not.toHaveBeenCalled();
    page.hear(reply("r1", "All six went."));
    expect(page.said).toEqual(["All six went."]);
    // the microphone is back when they say so
    useLive.getState().controls!.mute();
    await vi.advanceTimersByTimeAsync(0);
    expect(page.listens).toHaveBeenCalledOnce();
  });

  it("starts the ordinary way when the screen is shared already, or something pointed at waits for it", async () => {
    page.live = true;
    useLive.setState({ sharing: shared("dm1") });
    await onCall();
    expect(useLive.getState().speak).not.toBe("live");
    expect(page.closed).not.toHaveBeenCalled();
  });

  it("gives way when something is pointed at for the call", async () => {
    page.live = true;
    const said: Record<string, () => void> = {};
    vi.stubGlobal("window", { addEventListener: (n: string, f: () => void) => { said[n] = f; }, removeEventListener: (n: string) => { delete said[n]; }, dispatchEvent: (e: Event) => { said[e.type]?.(); return true; } });
    await onCall();
    holdPicks("dm1", null, [{ pick: { id: "p1", n: 1 } }] as never, "", { said: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(useLive.getState().speak).not.toBe("live");
    expect(takeHeldPicks("dm1").picks).toHaveLength(1);
    // only what wakes its voice still listens, for as long as the call is on
    expect(Object.keys(said).sort()).toEqual(["keydown", "pointerdown"]);
  });
});

describe("a question that waits for a yes, during a call", () => {
  /** The agent asks before it does this: in the chat, or in the thread of another job of its own. */
  const asks = (id: string, summary: string, threadId: string | null = null) => {
    useStore.setState((s) => ({ approvals: { ...s.approvals, [id]: { id, agentId: "a1", channelId: "dm1", threadId, status: "pending", summary, createdAt: new Date().toISOString() } as never } }));
    const e = reply(`card ${id}`, `Can I go ahead? ${summary}`) as Extract<ClientEvent, { type: "message" }>;
    page.hear({ ...e, message: { ...e.message, threadId, parts: [{ type: "approval", approvalId: id }] } });
  };
  /** The call's page as it is now, with the question it shows, and time going by. */
  let pill: { id: string; at: Mounted } | null = null;
  const show = async (ms = 0) => {
    mounted.forEach((m) => m.render());
    const ask = askFrom(useStore.getState().approvals, "a1", "dm1", "owner", useLive.getState());
    if (pill && pill.id !== ask?.id) { pill.at.dispose(); mounted.splice(mounted.indexOf(pill.at), 1); pill = null; }
    if (ask && !pill) mounted.push((pill = { id: ask.id, at: mount(() => AskPill({ ask, onAnswered: () => useLive.getState().controls!.answered() })) }).at);
    await vi.advanceTimersByTimeAsync(ms);
    mounted.forEach((m) => m.render());
    return pill ? words(pill.at.tree) : "";
  };
  const say = async (text: string) => { page.heard!.final(text); await vi.advanceTimersByTimeAsync(0); };
  const listenToIt = async () => { await vi.advanceTimersByTimeAsync(3000); page.finish(); await vi.advanceTimersByTimeAsync(0); };
  const decided = () => vi.mocked(api).mock.calls.filter(([, path]) => path.endsWith("/decide")).map(([, path, body]) => [path.split("/")[3], (body as { approve: boolean }).approve]);
  const sent = () => vi.mocked(postSaid).mock.calls.map(([m]) => m.body);
  beforeEach(() => { pill = null; });

  it("isn't answered by a yes to what the agent said, when another job of its asks it", async () => {
    await onCall();
    asks("email", "Email the landlord that you're moving out", "job");
    // its card has buttons, and doesn't offer a yes
    expect(await show(3000)).toMatch(/^Email the landlord that you're moving outAllowNot now$/);
    await say("When's my flight?");
    page.hear(reply("r1", "At nine. Want me to add it to your calendar?"));
    await listenToIt();
    await show(3000);
    await say("Yes.");
    expect(decided()).toEqual([]);
    expect(sent()).toEqual(["When's my flight?", "Yes."]);
    // typed into the call it's no different
    page.hear(reply("r2", "Added. Anything else?"));
    await listenToIt();
    useLive.getState().controls!.type("yes");
    await vi.advanceTimersByTimeAsync(0);
    expect(decided()).toEqual([]);
    // what comes of its button isn't said here, so the call doesn't wait for it
    page.hear(reply("r3", "Okay."));
    await listenToIt();
    await show();
    find(pill!.at.tree, (e) => e.props.children === "Allow").props.onClick();
    await vi.advanceTimersByTimeAsync(0);
    expect(decided()).toEqual([["email", true]]);
    await show();
    expect(useLive.getState().state!.waiting).toBe(false);
  });

  it("isn't answered by a yes to something it said after, in the same chat", async () => {
    await onCall();
    await say("Email my landlord");
    asks("email", "Email the landlord that you're moving out");
    await listenToIt();
    expect(await show(3000)).toContain("Say yes, or");
    const own = reply("own", "I found a flight, want me to book it?") as Extract<ClientEvent, { type: "message" }>;
    page.hear({ ...own, message: { ...own.message, parts: [{ type: "status", text: "Finished on its own" }] } });
    await vi.advanceTimersByTimeAsync(1000);
    await listenToIt();
    expect(page.said.at(-1)).toBe("I found a flight, want me to book it?");
    expect(await show(3000)).not.toContain("Say yes, or");
    await say("Yes.");
    expect(decided()).toEqual([]);
    expect(sent().at(-1)).toBe("Yes.");
  });

  it("is answered by a yes once it was read out, and one more yes doesn't reach the next one", async () => {
    await onCall();
    asks("older", "Pay the last month's rent");
    await vi.advanceTimersByTimeAsync(10);
    await say("Email my landlord");
    asks("email", "Email the landlord that you're moving out");
    await vi.advanceTimersByTimeAsync(10);
    // asked in the same breath, but never read out
    asks("text", "Text Sam about the keys");
    await listenToIt();
    expect(await show(3000)).toBe("Email the landlord that you're moving outSay yes, orAllowNot now");
    await say("Yes.");
    expect(decided()).toEqual([["email", true]]);
    expect(await show(3000)).toBe("Text Sam about the keysAllowNot now");
    await say("Yes.");
    expect(decided()).toEqual([["email", true]]);
  });

  it("is this call's in a team's chat, in the thread under something it sent", async () => {
    await onCall(true);
    await say("Email my landlord");
    asks("other", "Pay the rent", "someone else's");
    asks("email", "Email the landlord that you're moving out", "sent");
    await listenToIt();
    expect(await show(3000)).toContain("Email the landlord that you're moving outSay yes, or");
    await say("Yes.");
    expect(decided()).toEqual([["email", true]]);
  });

  it("doesn't count as seen while the window is out of sight, but does once it was read out", async () => {
    vi.stubGlobal("document", { visibilityState: "hidden", addEventListener() {} });
    await onCall();
    asks("silent", "Pay the last month's rent");
    expect(await show(3000)).toBe("Pay the last month's rentAllowNot now");
    // the strip over the Mac's screen shows it as well as this window would
    useLive.setState({ sharing: { id: 1, agentId: "a1", channelId: "dm1" } as never });
    expect(await show()).toContain("Say yes, or");
    useLive.setState({ sharing: null });
    await show();
    await say("Yes.");
    expect(decided()).toEqual([]);
    asks("email", "Email the landlord that you're moving out");
    await listenToIt();
    expect(await show()).toContain("Email the landlord that you're moving outSay yes, or");
    await say("Yes.");
    expect(decided()).toEqual([["email", true]]);
  });

  it("asks once more when a yes was too soft: on its card, or aloud when nobody can see that", async () => {
    await onCall();
    await say("Email my landlord");
    asks("email", "Email the landlord that you're moving out");
    await listenToIt();
    await show(3000);
    page.sure = false;
    await say("Yes.");
    expect(await show()).toContain("Say it again, or");
    expect(page.said).not.toContain(AGAIN);
    vi.stubGlobal("document", { visibilityState: "hidden", addEventListener() {} });
    await say("Yes.");
    expect(page.said.at(-1)).toBe(AGAIN);
    await listenToIt();
    expect([decided(), sent()]).toEqual([[], ["Email my landlord"]]);
    page.sure = true;
    await show(1000);
    await say("Yes.");
    expect(decided()).toEqual([["email", true]]);
  });

  it("isn't answered by a yes to what live voice asks by itself", async () => {
    page.live = true;
    await onCall();
    asks("email", "Email the landlord that you're moving out");
    expect(await show(3000)).toContain("Say yes, or");
    const turn = (id: string, role: "user" | "assistant", transcript: string) => { page.line!.event({ type: "turn.created", turn: { id, role } }); page.line!.event({ type: "turn.done", turn: { id, role, transcript } }); };
    turn("1", "assistant", "Want me to add your flight to your calendar?");
    turn("2", "user", "Yes.");
    await vi.advanceTimersByTimeAsync(0);
    expect(decided()).toEqual([]);
  });

  it("knows when they began to write a yes", () => {
    const onSend = vi.fn((_text: string, _began: number) => true);
    const box = mount(() => CallTyping({ name: "Scout", onSend, onClose: () => {} }));
    mounted.push(box);
    const input = () => find(box.tree, (e) => e.type === "input")!.props;
    const began = Date.now();
    input().onChange({ target: { value: "ye" } }); box.render();
    vi.advanceTimersByTime(2000);
    input().onChange({ target: { value: "yes" } }); box.render();
    find(box.tree, (e) => e.type === "form")!.props.onSubmit({ preventDefault() {} });
    expect(onSend).toHaveBeenCalledExactlyOnceWith("yes", began);
  });
});
