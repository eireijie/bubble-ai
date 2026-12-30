/** What was pointed at, in the message box: who takes it, what goes out, and that nothing of it leaves this window before then. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenPick } from "@bubble-ai/core";
import { api, uploadFile } from "../api.ts";
import { holdPicks, runLaunch, takeHeldPicks, type BoxId } from "../desktopLaunch.ts";
import { keepWords } from "../drafts.ts";
import type { PickedThing } from "../desktop.ts";
import { postSaid } from "../voice/outgoing.ts";
import { PickChips } from "../components/composer/PickChips.tsx";
import { PickSuggestions } from "../components/composer/PickSuggestions.tsx";
import { PlusMenu, usePointKeys } from "../components/composer/PlusMenu.tsx";
import { canRefresh, refreshPick, startPointing, useWordsOnly } from "../components/composer/pickStore.ts";
import { Composer, chatHandoff, composerDrafts, draftsOut, handedDrafts, leaveDrafts, moveDraft, popOutChat, shareDrafts, syncDraftsFromStorage } from "./ChannelView.tsx";

const h = vi.hoisted(() => ({ call: null as any, state: {} as any, refs: [] as { current: any }[], index: 0, effects: [] as (() => any)[], setters: [] as ReturnType<typeof vi.fn>[] }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (fn: () => any) => { h.effects.push(fn); },
  useLayoutEffect: () => {},
  useMemo: (fn: () => any) => fn(),
  useRef: (value: any) => h.refs[h.index++] ?? (h.refs[h.index - 1] = { current: value }),
  useState: (value: any) => { const set = vi.fn(); h.setters.push(set); return [typeof value === "function" ? value() : value, set]; },
  useSyncExternalStore: (_subscribe: unknown, get: () => any) => get(),
}));
vi.mock("../store.ts", () => ({
  useStore: Object.assign((select: (s: any) => any) => select(h.state), { getState: () => h.state, subscribe: () => () => {} }),
  conversationKey: (channelId: string, threadId?: string) => (threadId ? `${channelId}/t/${threadId}` : channelId),
  useNames: () => ({ agent: () => undefined }),
  usePrefs: () => ({ sendWith: "enter" }),
}));
vi.mock("../api.ts", async (original) => ({ ...(await original<typeof import("../api.ts")>()), api: vi.fn(), uploadFile: vi.fn() }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false }));
vi.mock("../voice/live.ts", () => ({ useLive: Object.assign((select: (s: any) => any) => select({ call: h.call, record: null }), { setState: vi.fn() }) }));
vi.mock("../features.ts", () => ({ useFeature: () => false }));
vi.mock("../components/Helpers.tsx", () => ({ HelpersCard: () => null, useChatSessions: () => {}, useHelperSpots: () => [], helpersLine: () => null }));

const CHAT = JSON.stringify(["picks", null]);
const THREAD = JSON.stringify(["picks", "t1"]);
const NEW = JSON.stringify(["picks", "new"]);
const OTHER = JSON.stringify(["other", null]);
const store = new Map<string, string>();
const desktop = { point: { start: vi.fn(async (_options: object) => true), sent: vi.fn(), marks: vi.fn() } };
let ids = 0;

/** One thing pointed at; ids are fresh each time, so one test's pictures never meet another's. */
function thing(name: string, image = true, n = 1): PickedThing {
  const pick = { id: `pick-${++ids}`, n, name, kind: "element", on: { kind: "mine" }, rect: { x: 0, y: 0, width: 1, height: 1 }, part: { x: 0, y: 0, width: 1, height: 1 }, sure: 1, at: "2026-12-24T12:00:00Z" } as ScreenPick;
  return { pick, ...(image ? { image: new Uint8Array([1, 2, 3]), around: new Uint8Array([4]) } : {}) };
}
const hold = (things: PickedThing[], box: BoxId = null, words = "") => holdPicks("picks", box, things, words);

function find(node: any, match: (n: any) => boolean): any {
  if (!node || typeof node !== "object") return null;
  if (match(node)) return node;
  return [node.props?.children].flat(Infinity).map((c) => find(c, match)).find(Boolean) ?? null;
}
function render(props: Partial<Parameters<typeof Composer>[0]> = {}) {
  h.refs = [];
  h.index = 0;
  h.effects = [];
  return Composer({ channelId: "picks", placeholder: "Message", ...props });
}
const mount = (props: Partial<Parameters<typeof Composer>[0]> = {}) => {
  const tree = render(props);
  for (const effect of h.effects) try { effect(); } catch {}
  return tree;
};
/** The same box again, its refs kept as React keeps them. */
const again = (props: Partial<Parameters<typeof Composer>[0]> = {}) => {
  h.index = 0;
  h.effects = [];
  const tree = Composer({ channelId: "picks", placeholder: "Message", ...props });
  for (const effect of h.effects) try { effect(); } catch {}
  return tree;
};
const box = (tree: any) => find(tree, (n) => n.type === "textarea");
const send = (tree: any) => find(tree, (n) => n.props?.["data-tour"] === "send");
const chips = (tree: any) => find(tree, (n) => n.type === PickChips);
const status = (tree: any) => find(tree, (n) => n.props?.role === "status");
const picksAt = (key: string) => composerDrafts.get(key)?.picks ?? [];
const textAt = (key: string) => composerDrafts.get(key)?.text ?? "";
const type = (value: string, props: Partial<Parameters<typeof Composer>[0]> = {}) => box(render(props)).props.onChange({ target: { value, selectionStart: value.length } });
const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
const uploaded = (f: File) => ({ id: `file-${f.name}`, name: f.name, size: f.size, mime: f.type });

beforeEach(() => {
  h.call = null;
  h.state = { channels: [{ id: "picks", name: "general", kind: "channel", settings: {}, pinnedIds: [] }], agents: [], computers: [], live: {}, me: { role: "owner" } };
  h.setters = [];
  store.clear();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  vi.stubGlobal("window", Object.assign(new EventTarget(), { matchMedia: () => ({ matches: true }), wispDesktop: desktop }));
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => run());
  desktop.point.start.mockClear().mockImplementation(async () => true);
  desktop.point.sent.mockClear();
  desktop.point.marks.mockClear();
  vi.mocked(api).mockReset().mockResolvedValue({} as never);
  vi.mocked(uploadFile).mockReset().mockImplementation(async (f: File) => uploaded(f));
});
afterEach(() => {
  for (const at of [null, "t1", "new"] as BoxId[]) takeHeldPicks("picks", at);
  for (const key of [CHAT, THREAD, NEW, OTHER]) composerDrafts.delete(key);
  syncDraftsFromStorage(true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("files Ask Bubble was chosen for in another app", () => {
  const PRICES = { id: "a1", name: "Prices.csv", size: 3 };
  const PLAN = { id: "a2", name: "Plan.pdf", size: 9 };
  const files = vi.fn(async (ids: string[]): Promise<any> => ids.map((id) => (id === "a1" ? { name: "Prices.csv", type: "text/csv", data: new Uint8Array([1, 2, 3]) } : { name: "Plan.pdf", type: "application/pdf", data: new Uint8Array([4]) })));
  const chip = (tree: any, name: string) => find(tree, (n) => n.props?.["aria-label"] === `Remove ${name}`);
  const calls = (method: string) => vi.mocked(api).mock.calls.filter(([m]) => m === method);
  const arrive = () => {
    (window as any).wispDesktop = { ...desktop, asked: { files } };
    holdPicks("picks", null, [], "", { asked: [PRICES, PLAN] });
    mount();
    return render();
  };
  beforeEach(() => void files.mockClear());

  it("are only named in the box: nothing is read, uploaded or stored before they're sent", async () => {
    const tree = arrive();
    expect(chip(tree, "Prices.csv")).toBeTruthy();
    expect(send(tree).props.disabled).toBe(false);
    await settle();
    expect(files).not.toHaveBeenCalled();
    expect(uploadFile).not.toHaveBeenCalled();
    expect(JSON.stringify([...store.values()])).not.toContain("Prices.csv");
  });

  it("are read and go up when the message is sent, without the one taken out", async () => {
    chip(arrive(), "Plan.pdf").props.onClick();
    type("Sum this up");
    await send(render()).props.onClick();
    expect(files).toHaveBeenCalledExactlyOnceWith(["a1"]);
    expect(vi.mocked(uploadFile).mock.calls.map(([f, channel]) => [(f as File).name, (f as File).type, (f as File).size, channel])).toEqual([["Prices.csv", "text/csv", 3, "picks"]]);
    const body = calls("POST")[0][2] as any;
    expect(body).toMatchObject({ body: "Sum this up", fileIds: ["file-Prices.csv"] });
    expect(body).not.toHaveProperty("picks");
    expect(composerDrafts.get(CHAT)).toMatchObject({ text: "", asked: [], sending: false });
    expect(desktop.point.sent).not.toHaveBeenCalled();
  });

  it("stay in the box when they can't be read or the message is refused, and what went up comes back down", async () => {
    arrive();
    files.mockResolvedValueOnce([{ name: "Prices.csv", type: "text/csv", data: new Uint8Array([1]) }, null]);
    await send(render()).props.onClick();
    expect(composerDrafts.get(CHAT)).toMatchObject({ asked: [PRICES, PLAN], error: '"Plan.pdf" can\'t be read any more. Remove it, or choose it again.', sending: false });
    files.mockResolvedValueOnce(false);
    await send(render()).props.onClick();
    expect(composerDrafts.get(CHAT)?.error).toBe("Press Send again to attach the files.");
    expect(uploadFile).not.toHaveBeenCalled();
    vi.mocked(api).mockRejectedValueOnce(new Error("No connection"));
    await send(render()).props.onClick();
    expect(composerDrafts.get(CHAT)).toMatchObject({ asked: [PRICES, PLAN], error: "No connection" });
    expect(calls("DELETE").map(([, at]) => at)).toEqual(["/api/files/file-Prices.csv", "/api/files/file-Plan.pdf"]);
  });

  it("go along to another agent's box, and to another window", () => {
    arrive();
    expect(chatHandoff("picks").picks).toEqual([{ threadId: null, picks: [], asked: [PRICES, PLAN] }]);
    expect(moveDraft("picks", "other")).toBeNull();
    expect(composerDrafts.get(OTHER)?.asked).toEqual([PRICES, PLAN]);
    expect(composerDrafts.get(CHAT)?.asked).toEqual([]);
    handedDrafts("other");
    expect(composerDrafts.get(OTHER)?.asked).toEqual([]);
  });

  it("take the words that couldn't be sent from elsewhere: storage isn't read while they're here", () => {
    vi.stubGlobal("StorageEvent", Event);
    arrive();
    type("Sum this up");
    expect(keepWords("picks", "and why?")).toBe(true);
    expect(textAt(CHAT)).toBe("Sum this up and why?");
  });

  it("stay for the box when something is said on a call before it took them, with files already up", async () => {
    h.call = { channelId: "picks" };
    holdPicks("picks", null, [thing("Prices", false).pick].map((pick) => ({ pick })), "", { asked: [PRICES], files: [{ id: "f1", name: "a.txt" }] });
    await postSaid({ channelId: "picks", body: "Compare it" });
    expect((calls("POST")[0][2] as any).picks).toHaveLength(1);
    mount();
    expect(composerDrafts.get(CHAT)).toMatchObject({ asked: [PRICES], files: [{ id: "f1" }], picks: [] });
    // files alone wait as well
    holdPicks("picks", "t1", [], "", { files: [{ id: "f2", name: "b.txt" }] });
    expect(takeHeldPicks("picks", "t1").files).toEqual([{ id: "f2", name: "b.txt" }]);
  });
});

describe("what's on its way when the window is closed", () => {
  it("is so from Return until the message has gone, or didn't", async () => {
    for (const pointed of [false, true]) {
      let done: { ok: () => void; no: () => void };
      vi.mocked(api).mockImplementation((method) => (method === "POST" ? new Promise((ok, no) => { done = { ok: () => ok({} as never), no: () => no(new Error("No connection")) }; }) : Promise.resolve({} as never)));
      if (pointed) hold([thing("Prices")]);
      mount();
      type("why");
      expect(draftsOut()).toEqual({ busy: false, errors: 0 });
      send(render()).props.onClick();
      expect(draftsOut()).toEqual({ busy: true, errors: 0 });
      await settle();
      expect(draftsOut("picks").busy).toBe(true);
      expect(draftsOut("other").busy).toBe(false);
      done!.no();
      await settle();
      expect(draftsOut()).toEqual({ busy: false, errors: 1 });
      send(render()).props.onClick();
      await settle();
      done!.ok();
      await settle();
      expect(draftsOut()).toEqual({ busy: false, errors: 0 });
    }
  });
});

describe("what the live session's bar pointed at during a call", () => {
  const point = (said: boolean, name = "Prices") => runLaunch({ agentId: null, channelId: "picks", route: null, call: false, files: [], picks: [thing(name)], ...(said ? { said } : {}) }, vi.fn());

  it("goes with what's said next, not into the chat's box, though it's on screen", async () => {
    h.call = { channelId: "picks" };
    await point(true);
    mount();
    expect(picksAt(CHAT)).toEqual([]);
    vi.mocked(api).mockClear();
    await postSaid({ channelId: "picks", body: "Compare it", agentId: "ada" });
    expect(vi.mocked(api).mock.calls.find(([method]) => method === "POST")).toMatchObject(["POST", "/api/channels/picks/messages", { body: "Compare it", picks: [{ name: "Prices" }] }]);
  });

  it("is the box's once the call is over, and what the box itself asked for always is", async () => {
    h.call = { channelId: "picks" };
    await point(true);
    h.call = null;
    mount();
    expect(picksAt(CHAT)).toHaveLength(1);
    composerDrafts.delete(CHAT);
    h.call = { channelId: "picks" };
    await point(false, "Mine");
    mount();
    expect(picksAt(CHAT).map((p) => p.name)).toEqual(["Mine"]);
  });
});

describe("who takes what was pointed at", () => {
  it("joins what's typed on after pointing straight to what came first, inside a word too", async () => {
    // as the Mac app sends it: the pick with what was typed so far, then the rest once this box is up
    await runLaunch({ agentId: null, channelId: "picks", route: null, call: false, files: [], picks: [thing("Prices")], text: "co" }, vi.fn());
    mount();
    await runLaunch({ agentId: null, channelId: "picks", route: null, call: false, files: [], text: "mpare this with May", follows: true }, vi.fn());
    mount();
    expect(textAt(CHAT)).toBe("compare this with May");
    // two of them before the box looks again
    hold([], null, " and 四");
    holdPicks("picks", null, [], "月", { follows: true });
    mount();
    expect(textAt(CHAT)).toBe("compare this with May and 四月");
    // words of their own (put back after a failed send, or the first typed since) still get a space
    hold([], null, "thanks");
    mount();
    expect(textAt(CHAT)).toBe("compare this with May and 四月 thanks");
  });

  it("the chat's box takes it once, shows its pictures from memory, and sends nothing anywhere", () => {
    hold([thing("Export CSV"), thing("Prices", false)]);
    mount();
    expect(picksAt(CHAT).map((p) => [p.n, p.name])).toEqual([[1, "Export CSV"], [2, "Prices"]]);
    expect(picksAt(CHAT)[0].url).toMatch(/^blob:/);
    expect(picksAt(CHAT)[0].image).toEqual(new Uint8Array([1, 2, 3]));
    expect(picksAt(CHAT)[1].url).toBeUndefined();
    expect(uploadFile).not.toHaveBeenCalled();
    expect(api).not.toHaveBeenCalled();
    expect(store.get("wisp.drafts") ?? "").not.toMatch(/Export CSV|Prices/);
    // handed to Expand's main window with their bytes, and nothing to wait for
    const handoff = chatHandoff("picks");
    expect(handoff).toMatchObject({ busy: false, errors: 0 });
    expect(handoff.picks).toEqual([{ threadId: null, picks: [{ pick: expect.objectContaining({ name: "Export CSV" }), image: new Uint8Array([1, 2, 3]), around: new Uint8Array([4]) }, { pick: expect.objectContaining({ name: "Prices" }) }] }]);
    expect(handoff.picks![0].picks[0].pick).not.toHaveProperty("url");
    expect(handoff.picks![0].picks[0].pick).not.toHaveProperty("image");
    // not twice, on the next run
    mount();
    expect(picksAt(CHAT)).toHaveLength(2);
  });

  it("shows the chips, and suggestions only while nothing is typed", () => {
    hold([thing("Export CSV", false)]);
    mount();
    let tree = render();
    expect(chips(tree).props.picks.map((p: ScreenPick) => p.name)).toEqual(["Export CSV"]);
    expect(find(tree, (n) => n.type === PickSuggestions)).toBeTruthy();
    expect(find(tree, (n) => n.props?.["data-tour"] === "input").props.className).toContain("has-picks");
    find(tree, (n) => n.type === PickSuggestions).props.onChoose("What does this do?");
    tree = render();
    expect(box(tree).props.value).toBe("What does this do?");
    expect(find(tree, (n) => n.type === PickSuggestions)).toBeNull();
  });

  it("each box takes only its own: a thread's, a new session's, the chat's", () => {
    hold([thing("For the thread", false)], "t1");
    hold([thing("For a new session", false)], "new");
    hold([thing("For the chat", false)]);
    mount();
    expect(picksAt(CHAT).map((p) => p.name)).toEqual(["For the chat"]);
    mount({ threadId: "t1" });
    expect(picksAt(THREAD).map((p) => p.name)).toEqual(["For the thread"]);
    mount({ onSend: vi.fn() });
    expect(picksAt(NEW).map((p) => p.name)).toEqual(["For a new session"]);
  });

  it("takes the words typed while pointing too, after what was there, with numbers that still mean them", () => {
    composerDrafts.set(CHAT, { text: "Compare", files: [], pending: [], sending: false, error: null, replyTo: null, picks: [{ ...thing("Old", false).pick }] });
    // numbered from 1 where nobody knew the box already had one
    hold([thing("New", false, 1)], null, "1 with mine");
    mount();
    expect(picksAt(CHAT).map((p) => [p.n, p.name])).toEqual([[1, "Old"], [2, "New"]]);
    expect(textAt(CHAT)).toBe("Compare 2 with mine");
  });

  it("waits while a message is on its way, and says the chat is busy", () => {
    const empty = { text: "", files: [], pending: [], sending: false, error: null, replyTo: null };
    composerDrafts.set(CHAT, { ...empty, sending: true });
    hold([thing("Later", false)]);
    mount();
    expect(picksAt(CHAT)).toEqual([]);
    expect(chatHandoff("picks").busy).toBe(true);
    composerDrafts.set(CHAT, { ...empty });
    mount();
    expect(picksAt(CHAT).map((p) => p.name)).toEqual(["Later"]);
    expect(chatHandoff("picks").busy).toBe(false);
  });

  it("says so past nine, and lets go of the pictures left out", () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    hold(Array.from({ length: 11 }, (_, i) => thing(`T${i + 1}`)));
    mount();
    expect(picksAt(CHAT).map((p) => p.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(composerDrafts.get(CHAT)?.error).toBe("Up to 9 at a time.");
    expect(revoke).toHaveBeenCalledTimes(2);
  });
});

describe("sending what was pointed at", () => {
  const ready = (props: Partial<Parameters<typeof Composer>[0]> = {}) => {
    hold([thing("Export CSV"), thing("Prices", false)], props.onSend ? "new" : null);
    mount(props);
    return render(props);
  };
  const sentBody = () => vi.mocked(api).mock.calls[0][2] as { picks: ScreenPick[]; fileIds: string[]; body: string };

  it("uploads the pictures only then, posts them as picks, and tells the desktop app the numbers", async () => {
    const tree = ready();
    expect(send(tree).props.disabled).toBe(false);
    await send(tree).props.onClick();
    expect(vi.mocked(uploadFile).mock.calls.map(([f, channel]) => [(f as File).name, (f as File).type, channel])).toEqual([
      ["Export CSV.jpg", "image/jpeg", "picks"],
      ["Export CSV (around).jpg", "image/jpeg", "picks"],
    ]);
    expect(vi.mocked(api).mock.invocationCallOrder[0]).toBeGreaterThan(vi.mocked(uploadFile).mock.invocationCallOrder[1]);
    expect(vi.mocked(api).mock.calls[0].slice(0, 2)).toEqual(["POST", "/api/channels/picks/messages"]);
    const body = sentBody();
    expect([body.body, body.fileIds]).toEqual(["", []]);
    expect(body.picks.map((p) => [p.n, p.name, p.fileId, p.aroundFileId])).toEqual([[1, "Export CSV", "file-Export CSV.jpg", "file-Export CSV (around).jpg"], [2, "Prices", undefined, undefined]]);
    for (const p of body.picks) for (const local of ["image", "around", "url"]) expect(p).not.toHaveProperty(local);
    expect(desktop.point.sent).toHaveBeenCalledWith([{ id: body.picks[0].id, n: 1 }, { id: body.picks[1].id, n: 2 }], undefined);
    expect(composerDrafts.get(CHAT)).toMatchObject({ text: "", picks: [], sending: false });
  });

  it("keeps everything in the box while it goes: the words can't change, the chips are busy, no second send", async () => {
    let finish!: () => void;
    vi.mocked(uploadFile).mockReset().mockImplementation((f: File) => new Promise((resolve) => (finish = () => resolve(uploaded(f)))));
    ready();
    type("Compare 1 and 2");
    const going = send(render()).props.onClick();
    await settle();
    const tree = render();
    expect(box(tree).props.readOnly).toBe(true);
    expect(box(tree).props.value).toBe("Compare 1 and 2");
    expect(chips(tree).props.busy).toBe(true);
    expect(chips(tree).props.picks).toHaveLength(2);
    expect(send(tree).props.disabled).toBe(true);
    expect(chatHandoff("picks").busy).toBe(true);
    await send(tree).props.onClick();
    expect(uploadFile).toHaveBeenCalledOnce();
    // words said into the box meanwhile stay
    composerDrafts.set(CHAT, { ...composerDrafts.get(CHAT)!, text: "Compare 1 and 2 today" });
    finish();
    await settle();
    finish();
    await going;
    expect(sentBody().body).toBe("Compare 1 and 2");
    expect(textAt(CHAT)).toBe("today");
  });

  it("keeps the suggestions where they are, off, while it goes", async () => {
    vi.mocked(uploadFile).mockReset().mockImplementation(() => new Promise(() => {}));
    ready();
    void send(render()).props.onClick();
    await settle();
    expect(find(render(), (n) => n.type === PickSuggestions).props.disabled).toBe(true);
  });

  const deleted = () => vi.mocked(api).mock.calls.filter(([method]) => method === "DELETE").map(([, path]) => path);
  const posted = () => vi.mocked(api).mock.calls.filter(([method]) => method === "POST");

  it("a picture that doesn't upload keeps everything with one plain line, takes back what went up, and all of it goes again", async () => {
    vi.mocked(uploadFile).mockReset().mockImplementationOnce(async (f: File) => uploaded(f)).mockRejectedValue(new Error("offline"));
    ready();
    type("What is 1?");
    await send(render()).props.onClick();
    expect(posted()).toEqual([]);
    expect(deleted()).toEqual(["/api/files/file-Export%20CSV.jpg"]);
    expect(composerDrafts.get(CHAT)).toMatchObject({ text: "What is 1?", error: "A picture didn't upload.", sending: false });
    expect(picksAt(CHAT)[0]).not.toHaveProperty("fileId");
    vi.mocked(uploadFile).mockReset().mockImplementation(async (f: File) => uploaded(f));
    await send(render()).props.onClick();
    expect(vi.mocked(uploadFile).mock.calls.map(([f]) => (f as File).name)).toEqual(["Export CSV.jpg", "Export CSV (around).jpg"]);
    expect((posted()[0][2] as { picks: ScreenPick[] }).picks[0]).toMatchObject({ fileId: "file-Export CSV.jpg", aroundFileId: "file-Export CSV (around).jpg" });
    expect(composerDrafts.get(CHAT)).toMatchObject({ text: "", picks: [], error: null });
  });

  it("a message the server refuses stays with its words and picks, its pictures come back down, and the next send goes", async () => {
    ready();
    type("What is 1?");
    vi.mocked(api).mockRejectedValueOnce(new Error("Scout's model isn't on your computer"));
    await send(render()).props.onClick();
    expect(composerDrafts.get(CHAT)).toMatchObject({ text: "What is 1?", error: "Scout's model isn't on your computer", sending: false });
    expect(picksAt(CHAT).map((p) => p.name)).toEqual(["Export CSV", "Prices"]);
    expect(deleted()).toEqual(["/api/files/file-Export%20CSV.jpg", "/api/files/file-Export%20CSV%20(around).jpg"]);
    for (const p of picksAt(CHAT)) expect(p).not.toHaveProperty("fileId");
    expect(desktop.point.sent).not.toHaveBeenCalled();
    await send(render()).props.onClick();
    expect(uploadFile).toHaveBeenCalledTimes(4);
    expect(posted()).toHaveLength(2);
    expect(deleted()).toHaveLength(2);
    expect(composerDrafts.get(CHAT)).toMatchObject({ text: "", picks: [] });
  });

  it("shows once what the server says about a message it took, until you type", async () => {
    vi.mocked(api).mockResolvedValueOnce({ id: "m1", notice: "Scout's model isn't on your computer." } as never);
    ready();
    await send(render()).props.onClick();
    expect(status(render()).props.children).toBe("Scout's model isn't on your computer.");
    type("And");
    expect(status(render())).toBeNull();
  });

  it("is a new session's first message too, and its note waits in that session's box", async () => {
    const onSend = vi.fn(async () => ({ threadId: "t9", notice: "Kept on your computer." }));
    await send(ready({ onSend })).props.onClick();
    expect(onSend).toHaveBeenCalledWith("", [], [expect.objectContaining({ name: "Export CSV", fileId: "file-Export CSV.jpg" }), expect.objectContaining({ name: "Prices" })]);
    expect(api).not.toHaveBeenCalled();
    expect(composerDrafts.get(JSON.stringify(["picks", "t9"]))?.notice).toBe("Kept on your computer.");
    composerDrafts.delete(JSON.stringify(["picks", "t9"]));
  });
});

describe("refreshing a pick", () => {
  it("keeps its number and name, and takes its new picture and words; says so when it's gone", async () => {
    const refresh = vi.fn();
    vi.stubGlobal("window", Object.assign(window, { wispDesktop: { point: { ...desktop.point, refresh } } }));
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    hold([thing("Prices"), thing("Orders", false)]);
    mount();
    const edit = (change: any) => composerDrafts.set(CHAT, { ...composerDrafts.get(CHAT)!, ...change(composerDrafts.get(CHAT)!) });
    const [before] = picksAt(CHAT);
    expect(canRefresh(before)).toBe(true);
    // not in an agent's computer, and not what has no one place
    expect(canRefresh({ ...before, on: { kind: "computer", computerId: "c" } })).toBe(false);
    expect(canRefresh({ ...before, kind: "app" })).toBe(false);
    refresh.mockResolvedValueOnce({ pick: { text: "42", readBy: "app" }, image: new Uint8Array([9]) });
    await refreshPick(before, edit);
    expect(refresh).toHaveBeenCalledWith(before.id);
    expect(picksAt(CHAT)[0]).toMatchObject({ id: before.id, n: 1, name: "Prices", text: "42", image: new Uint8Array([9]) });
    expect(picksAt(CHAT)[0].around).toBeUndefined();
    expect(revoke).toHaveBeenCalledWith(before.url);
    expect(picksAt(CHAT)[1].name).toBe("Orders");
    // they closed the menu: nothing changes
    refresh.mockResolvedValueOnce(false);
    await refreshPick(picksAt(CHAT)[0], edit);
    expect(composerDrafts.get(CHAT)!.error).toBeNull();
    refresh.mockResolvedValueOnce(null);
    await refreshPick(picksAt(CHAT)[0], edit);
    expect(composerDrafts.get(CHAT)!.error).toBe("Prices isn't where it was. Point at it again.");
    expect(picksAt(CHAT)[0].text).toBe("42");
  });
});

describe("a pick that's still being looked at again", () => {
  let answer!: (now: unknown) => void;
  const looking = () => {
    vi.stubGlobal("window", Object.assign(window, { wispDesktop: { point: { ...desktop.point, refresh: () => new Promise((r) => (answer = r)) } } }));
    hold([thing("Totals"), thing("Orders", false)]);
    mount();
    return refreshPick(picksAt(CHAT)[0], chips(render()).props.edit);
  };

  it("goes out as it was, and the sent message keeps its picture", async () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    let posted!: () => void;
    vi.mocked(api).mockImplementation((method) => (method === "POST" ? new Promise((ok) => (posted = () => ok({} as never))) : Promise.resolve({} as never)));
    const refreshing = looking();
    const { url } = picksAt(CHAT)[0];
    const going = send(render()).props.onClick();
    await settle();
    answer({ pick: { text: "42" }, image: new Uint8Array([9]) });
    await refreshing;
    posted();
    await going;
    expect(revoke).not.toHaveBeenCalledWith(url);
    expect(composerDrafts.get(CHAT)).toMatchObject({ picks: [], error: null });
  });

  it("says nothing about one that was taken out or has gone meanwhile", async () => {
    const refreshing = looking();
    chips(render()).props.edit((d: any) => ({ picks: d.picks.slice(1) }));
    answer(null);
    await refreshing;
    expect(composerDrafts.get(CHAT)).toMatchObject({ error: null });
    expect(picksAt(CHAT).map((p) => p.name)).toEqual(["Orders"]);
  });
});

describe("drafts with picks", () => {
  const stored = () => JSON.parse(store.get("wisp.drafts") ?? "{}")[CHAT];

  it("keep their words in this window: a \"1\" means nothing in another", () => {
    type("Compare");
    expect(stored()).toEqual({ text: "Compare", files: [], replyTo: null });
    // with the first pick the words are only here
    hold([thing("Prices", false), thing("Export CSV", false)]);
    mount();
    type("Compare 1 and 2");
    expect(stored()).toBeUndefined();
    // nor does what another window writes for that chat change them
    store.set("wisp.drafts", JSON.stringify({ [CHAT]: { text: "Hello", files: [], replyTo: null } }));
    expect(syncDraftsFromStorage()).toBe(false);
    expect([textAt(CHAT), picksAt(CHAT).length]).toEqual(["Compare 1 and 2", 2]);
    expect(stored().text).toBe("Hello");
  });

  it("are shared again once nothing is pointed at, after what another window wrote meanwhile", async () => {
    hold([thing("Prices", false)]);
    mount();
    type("What's 1?");
    store.set("wisp.drafts", JSON.stringify({ [CHAT]: { text: "Hello", files: [{ id: "f1", name: "a.txt" }], replyTo: null } }));
    await send(render()).props.onClick();
    expect(picksAt(CHAT)).toEqual([]);
    expect(textAt(CHAT)).toBe("Hello");
    expect(stored()).toMatchObject({ text: "Hello", files: [{ id: "f1" }] });
    // taken out by hand: its words stay
    store.clear();
    syncDraftsFromStorage(true);
    hold([thing("Prices", false)]);
    mount();
    type("Fix 1");
    chips(render()).props.edit((d: any) => ({ text: "Fix Prices", picks: d.picks.slice(1) }));
    expect(stored().text).toBe("Fix Prices");
  });

  it("take the words that couldn't be sent from elsewhere, beside what's pointed at: storage isn't read there", () => {
    // Node has no StorageEvent, which tells this window's other boxes
    vi.stubGlobal("StorageEvent", Event);
    hold([thing("Prices", false)]);
    mount();
    type("What is 1?");
    expect(keepWords("picks", "and why?")).toBe(true);
    expect(textAt(CHAT)).toBe("What is 1? and why?");
    expect(stored()).toBeUndefined();
    // a chat with nothing pointed at has them in storage, as before
    expect(keepWords("other", "hello")).toBe(true);
    expect(JSON.parse(store.get("wisp.drafts")!)[OTHER].text).toBe("hello");
  });

  it("keep such words when the message with what's pointed at was already on its way", async () => {
    vi.stubGlobal("StorageEvent", Event);
    let gone!: () => void;
    vi.mocked(api).mockImplementation((method) => (method === "POST" ? new Promise<never>((ok) => (gone = () => ok({} as never))) : Promise.resolve({} as never)));
    hold([thing("Prices", false)]);
    mount();
    type("What is 1?");
    send(render()).props.onClick();
    await settle();
    keepWords("picks", "and why?");
    expect(textAt(CHAT)).toBe("What is 1? and why?");
    gone();
    await settle();
    expect(composerDrafts.get(CHAT)).toMatchObject({ text: "and why?", picks: [] });
    expect(stored().text).toBe("and why?");
  });

  it("leave their words behind when the window closes, with names for the numbers", () => {
    hold([thing("Prices", false), thing("Export CSV", false)]);
    mount();
    type("Compare 1 and 2");
    leaveDrafts();
    expect(stored().text).toBe("Compare Prices and Export CSV");
    // and no more than once
    leaveDrafts();
    expect(stored().text).toBe("Compare Prices and Export CSV");
  });

  it("go along with Pop out, words and files too, and leave this window", async () => {
    const open = vi.fn(async (_c: string, _r?: string, _h?: any) => true);
    type("What's 1?");
    composerDrafts.set(CHAT, { ...composerDrafts.get(CHAT)!, files: [{ id: "f1", name: "a.txt", size: 3 }] });
    hold([thing("Prices")]);
    mount();
    // an app that doesn't know them would drop them: they stay here
    popOutChat({ open }, "picks", "#/c/picks");
    expect(open).toHaveBeenLastCalledWith("picks", "#/c/picks");
    await settle();
    expect(picksAt(CHAT)).toHaveLength(1);
    popOutChat({ open, busy: () => {} }, "picks", "#/c/picks");
    const { picks } = open.mock.calls.at(-1)![2];
    expect(picks).toMatchObject([{ threadId: null, text: "What's 1?", files: [{ id: "f1" }], picks: [{ pick: { name: "Prices" }, image: new Uint8Array([1, 2, 3]) }] }]);
    await settle();
    expect([textAt(CHAT), picksAt(CHAT), composerDrafts.get(CHAT)!.files]).toEqual(["", [], []]);
    // and the window it opened has all of it, numbered as before
    await runLaunch({ agentId: null, channelId: "picks", route: "#/c/picks", call: false, files: [], handed: picks }, vi.fn());
    mount();
    expect([textAt(CHAT), picksAt(CHAT).map((p) => p.n), composerDrafts.get(CHAT)!.files.map((f) => f.id)]).toEqual(["What's 1?", [1], ["f1"]]);
    handedDrafts("other");
    expect(picksAt(CHAT)).toHaveLength(1);
  });

  it("tell the desktop app which box holds something pointed at, for its keys to add to", () => {
    const holding = vi.fn();
    vi.stubGlobal("window", Object.assign(window, { wispDesktop: { point: { ...desktop.point, holding } } }));
    hold([thing("Prices", false), thing("Export CSV", false)]);
    mount();
    holding.mockClear();
    const tree = render();
    const undo = h.effects.map((run) => { try { return run(); } catch { return undefined; } }).filter((x) => typeof x === "function");
    expect(tree).toBeTruthy();
    expect(holding).toHaveBeenCalledWith({ channelId: "picks", agentId: undefined, next: 3 });
    undo.forEach((off) => off());
    expect(holding).toHaveBeenLastCalledWith(null);
  });

  it("signing out drops them, words and all", () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    hold([thing("Export CSV")]);
    mount();
    type("Fix 1");
    const url = picksAt(CHAT)[0].url;
    store.clear();
    syncDraftsFromStorage(true);
    expect(picksAt(CHAT)).toEqual([]);
    expect(revoke).toHaveBeenCalledWith(url);
  });

  it("an old stored draft without picks has none and still sends", async () => {
    store.set("wisp.drafts", JSON.stringify({ [CHAT]: { text: "old words", files: [], replyTo: null } }));
    syncDraftsFromStorage(true);
    const tree = render();
    expect(box(tree).props.value).toBe("old words");
    expect(chips(tree)).toBeNull();
    await send(tree).props.onClick();
    expect(vi.mocked(api).mock.calls[0][2]).not.toHaveProperty("picks");
    expect(uploadFile).not.toHaveBeenCalled();
    expect(desktop.point.sent).not.toHaveBeenCalled();
  });
});

describe("chips", () => {
  const edit = vi.fn();
  const chipsFor = (things: PickedThing[]) => {
    h.refs = [];
    h.index = 0;
    h.effects = [];
    return PickChips({ picks: things.map((t) => ({ ...t.pick })), edit, onFocusBox: () => {} });
  };

  it("lets a removed chip's picture go, off the server too if it was up", () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    h.refs = [];
    h.index = 0;
    const tree = PickChips({ picks: [{ ...thing("Bin me").pick, url: "blob:x", fileId: "up1" }], edit, onFocusBox: () => {} });
    find(tree, (n) => n.props?.className === "pick-x").props.onClick({ detail: 1 });
    expect(revoke).toHaveBeenCalledWith("blob:x");
    expect(api).toHaveBeenCalledWith("DELETE", "/api/files/up1");
    expect(edit).toHaveBeenCalledOnce();
  });

  it("says a thing has no picture", () => {
    const tree = chipsFor([thing("Blanked", false)]);
    expect(find(tree, (n) => n.props?.className === "pick-none")?.props.children).toBe("No picture");
    expect(find(tree, (n) => n.props?.className === "pick-main").props["aria-label"]).toBe("Preview 1, Blanked, no picture");
  });

  it("but not on each one when only words are sent", async () => {
    const state = vi.fn(async () => ({ privacy: { pictures: "words" } }));
    vi.stubGlobal("window", Object.assign(new EventTarget(), { wispDesktop: { settings: { state } } }));
    // still being asked: nothing said yet
    expect(find(chipsFor([thing("Word", false)]), (n) => n.props?.className === "pick-none")).toBeNull();
    h.setters = [];
    h.effects = [];
    useWordsOnly(true);
    h.effects.forEach((e) => e());
    await settle();
    expect(state).toHaveBeenCalled();
    expect(h.setters[0]).toHaveBeenCalledWith(true);
  });
});

describe("the box and the menu", () => {
  it("attaches a pasted picture, and leaves words to paste as words", async () => {
    const preventDefault = vi.fn();
    const paste = (files: File[], text: string) => box(render()).props.onPaste({ preventDefault, clipboardData: { files, getData: () => text } });
    const picture = new File(["x"], "image.png", { type: "image/png" });
    paste([picture], "4,250");
    expect(preventDefault).not.toHaveBeenCalled();
    paste([], "words");
    expect(uploadFile).not.toHaveBeenCalled();
    paste([picture], "");
    expect(preventDefault).toHaveBeenCalledOnce();
    await settle();
    expect(uploadFile).toHaveBeenCalledWith(picture, "picks");
    expect(composerDrafts.get(CHAT)?.files.map((f) => f.name)).toEqual(["image.png"]);
  });

  it("points from the box that asked: the chat's, a thread's, a new session's", async () => {
    const menu = (props: Partial<Parameters<typeof Composer>[0]> = {}) => find(render(props), (n) => n.type === PlusMenu);
    expect(menu({ threadId: "t1" }).props).toMatchObject({ channelId: "picks", draftKey: THREAD, kind: "thread", picked: 0 });
    for (const props of [{}, { threadId: "t1" }, { onSend: vi.fn() }]) {
      menu(props).props.onPoint();
      await settle();
    }
    expect(desktop.point.start.mock.calls.map(([o]) => o)).toEqual([
      { channelId: "picks", next: 1 },
      { channelId: "picks", threadId: "t1", next: 1 },
      { channelId: "picks", threadId: "new", next: 1 },
    ]);
  });

  it("asks for the next number, offers pointing again only where it works, and says when it can't start", async () => {
    hold([thing("One", false), thing("Two", false)]);
    mount();
    const again = chips(render()).props.onPoint;
    expect(again).toBeTypeOf("function");
    again();
    await settle();
    expect(desktop.point.start).toHaveBeenLastCalledWith({ channelId: "picks", next: 3 });
    const failed = vi.fn();
    desktop.point.start.mockImplementation(async () => Promise.reject(new Error("no overlay")));
    await startPointing({ channelId: "picks", next: 1 }, failed);
    expect(failed).toHaveBeenCalledOnce();
    vi.stubGlobal("window", new EventTarget());
    expect(chips(render()).props.onPoint).toBeUndefined();
  });

  it("types @ for Mention an agent, with a space after words", () => {
    const mention = () => find(render(), (n) => n.type === PlusMenu).props.onMention();
    mention();
    expect(textAt(CHAT)).toBe("@");
    type("hey");
    mention();
    expect(textAt(CHAT)).toBe("hey @");
  });

  it("has a photo picker for the phone's Photos row", () => {
    expect(find(render(), (n) => n.type === "input" && n.props.accept === "image/*")).toBeTruthy();
  });
});

describe("Point and Chat's keys in the menu", () => {
  it("are asked for when the menu opens, and follow a change while it's open", async () => {
    let keys = "⌥Space";
    let changed = () => {};
    const off = vi.fn();
    const settings = { state: vi.fn(async () => ({ shortcuts: { list: [{ name: "point", keys, problem: null }] } })), onChange: vi.fn((fn: () => void) => ((changed = fn), off)) };
    vi.stubGlobal("window", Object.assign(new EventTarget(), { wispDesktop: { settings } }));
    h.setters = [];
    h.effects = [];
    expect(usePointKeys(true)).toBe("");
    const leave = h.effects[0]();
    await settle();
    expect(h.setters[0]).toHaveBeenLastCalledWith("⌥Space");
    keys = "⌃⌥Space";
    changed();
    await settle();
    expect(h.setters[0]).toHaveBeenLastCalledWith("⌃⌥Space");
    leave();
    expect(off).toHaveBeenCalledOnce();
  });
});

describe("the lone message box", () => {
  const lone = { layout: "box" as const, who: "WHO", quiet: true };

  it("has the agent in the +'s place, suggestions inside, and only sends", () => {
    hold([thing("Export CSV", false)]);
    mount(lone);
    const tree = render(lone);
    expect(find(tree, (n) => n.type === PlusMenu)).toBeNull();
    expect(find(tree, (n) => n.props?.className === "composer-plus-slot").props.children).toBe("WHO");
    expect(find(find(tree, (n) => n.props?.["data-tour"] === "input"), (n) => n.type === PickSuggestions)).toBeTruthy();
    expect(chips(tree).props.onPoint).toBeUndefined();
    expect(send(tree).props["aria-label"]).toBe("Send");
  });

  it("tells the screen the numbers whenever the picks change", () => {
    hold([thing("A", false), thing("B", false)]);
    mount(lone);
    expect(desktop.point.marks).not.toHaveBeenCalled();
    const tree = again(lone);
    const [a, b] = picksAt(CHAT);
    expect(desktop.point.marks).toHaveBeenLastCalledWith([{ id: a.id, n: 1 }, { id: b.id, n: 2 }]);
    chips(tree).props.edit(() => ({ picks: [] }));
    again(lone);
    expect(desktop.point.marks).toHaveBeenLastCalledWith([]);
  });

  it("says when it has gone, not when it didn't", async () => {
    const onPosted = vi.fn();
    hold([thing("A", false)]);
    mount({ ...lone, onPosted });
    vi.mocked(api).mockRejectedValueOnce(new Error("offline"));
    await send(render({ ...lone, onPosted })).props.onClick();
    expect(onPosted).not.toHaveBeenCalled();
    await send(render({ ...lone, onPosted })).props.onClick();
    expect(onPosted).toHaveBeenCalledOnce();
  });

  it("takes its words and picks along to another agent's chat, never while they're going", () => {
    hold([thing("A"), thing("B", false)]);
    mount(lone);
    type("Compare 1 and 2", lone);
    composerDrafts.set(CHAT, { ...composerDrafts.get(CHAT)!, sending: true });
    expect(moveDraft("picks", "other")).toBe("Wait for the message to send.");
    expect(picksAt(CHAT)).toHaveLength(2);
    // nor while a file for it is going up: it would arrive in the chat it was started in
    composerDrafts.set(CHAT, { ...composerDrafts.get(CHAT)!, sending: false, pending: [{ key: "k", name: "a.png" }] });
    expect(moveDraft("picks", "other")).toBe("Wait for the file to finish uploading.");
    expect([picksAt(CHAT).length, picksAt(OTHER).length]).toEqual([2, 0]);
    composerDrafts.set(CHAT, { ...composerDrafts.get(CHAT)!, pending: [] });
    expect(moveDraft("picks", "other")).toBeNull();
    expect(textAt(OTHER)).toBe("Compare 1 and 2");
    expect(picksAt(OTHER).map((p) => [p.n, p.name])).toEqual([[1, "A"], [2, "B"]]);
    expect(picksAt(OTHER)[0].url).toBeTruthy();
    expect([textAt(CHAT), picksAt(CHAT)]).toEqual(["", []]);
    expect(store.get("wisp.drafts")).not.toContain("\"picks\"");
  });
});

describe("the lone message box, beside what was pointed at", () => {
  it("starts empty and shares nothing until it's the small chat", async () => {
    vi.stubGlobal("window", Object.assign(window, { wispDesktop: { ...desktop, chatWindow: { compact: true, box: true } } }));
    store.set("wisp.drafts", JSON.stringify({ [CHAT]: { text: "Hello", files: [], replyTo: null } }));
    mount();
    // not the words half typed in the main window
    expect(textAt(CHAT)).toBe("");
    type("why");
    expect(JSON.parse(store.get("wisp.drafts")!)[CHAT].text).toBe("Hello");
    type("");
    shareDrafts();
    expect(textAt(CHAT)).toBe("Hello");
    type("Hello you");
    expect(JSON.parse(store.get("wisp.drafts")!)[CHAT].text).toBe("Hello you");
  });
});
