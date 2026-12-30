/** The + menu: what each row does on each platform and bridge, its keys, and whom it's for. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Agent } from "@bubble-ai/core";

vi.mock("../../store.ts", () => ({ useStore: Object.assign(() => undefined, { getState: () => ({}), subscribe: () => () => {} }) }));
vi.mock("../../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
const { PLUS_ITEMS, chatAgent, desktopOf, keysFor, planFor, rowsFor, shortcutOf, teachWhere } = await import("./plusMenu.ts");
const { PlusRows, pointKeysOf } = await import("./PlusMenu.tsx");
type Context = import("./plusMenu.ts").PlusContext;
type Desktop = import("./plusMenu.ts").Desktop;

const fn = async () => true;
const bridge = (platform: string, over: object = {}) => ({ platform, point: { start: fn }, teach: { start: fn }, live: { start: fn }, work: {}, ...over }) as never;
const mac = desktopOf(bridge("darwin"), "")!;
const linux = desktopOf(bridge("linux", { teach: undefined, live: undefined, work: undefined }), "")!;
const windows = desktopOf(bridge("win32", { teach: undefined, live: undefined, work: undefined }), "")!;
const oldMac = desktopOf(bridge("darwin", { point: undefined, teach: undefined, live: undefined, work: undefined }), "")!;
const ownVm = { kind: "vm", usable: true };
const context = (over: Partial<Context> = {}): Context => ({ desktop: mac, phone: false, team: false, guest: false, agent: true, computer: ownVm, full: false, liveWhy: null, ...over });
const rows = (c: Context) => Object.fromEntries(PLUS_ITEMS.map(({ id }) => [id, "off" in planFor(id, c) ? (planFor(id, c) as { off: string }).off : (planFor(id, c) as { step: string }).step]));

describe("the + menu's rows", () => {
  it("are these seven, in this order", () => {
    expect(PLUS_ITEMS.map((i) => i.label)).toEqual(["Attach files", "Point and Chat", "Teach a task", "Share my screen", "Open agent computer", "Start live session", "Connect a device"]);
  });

  it("all work in the Mac app", () => {
    expect(rows(context())).toEqual({ attach: "attach", point: "point", teach: "teach", share: "share", computer: "watch", live: "live", device: "device" });
  });

  it("say what's missing in an older Mac app", () => {
    expect(rows(context({ desktop: oldMac }))).toEqual({ attach: "attach", point: "Update Bubble AI", teach: "teach", share: "Update Bubble AI", computer: "watch", live: "Update Bubble AI", device: "device" });
  });

  it("say which platform isn't there yet", () => {
    expect(rows(context({ desktop: linux, computer: null }))).toMatchObject({ point: "point", teach: "teach", share: "Not on Linux yet", live: "Not on Linux yet", computer: "No computer yet", device: "device" });
    expect(rows(context({ desktop: windows }))).toEqual({ attach: "attach", point: "point", teach: "teach", share: "Not on Windows yet", computer: "watch", live: "Not on Windows yet", device: "device" });
  });

  it("say why the Mac app can't share now, in its words", () => {
    expect(rows(context({ liveWhy: "Turn on Screen Recording" }))).toMatchObject({ share: "Turn on Screen Recording", live: "Turn on Screen Recording", teach: "teach" });
    expect(rows(context({ liveWhy: "" }))).toMatchObject({ share: "Not available here", live: "Not available here" });
  });

  it("in a team chat also mention an agent, after a line", () => {
    expect(rowsFor(context({ team: true }))).toEqual([...PLUS_ITEMS.map((i) => i.id), "line", "mention"]);
    expect(rowsFor(context())).toEqual(PLUS_ITEMS.map((i) => i.id));
    expect(planFor("mention", context({ guest: true, agent: false }))).toEqual({ step: "mention" });
  });

  it("on a phone have Photos, and leave out what a phone can't do", () => {
    const phone = context({ desktop: null, phone: true });
    expect(rowsFor(phone)).toEqual(["photos", "attach", "teach", "computer", "device"]);
    expect(rowsFor(context({ desktop: null, phone: true, team: true }))).toContain("mention");
    expect(planFor("photos", phone)).toEqual({ step: "photos" });
  });

  it("in a browser point is the desktop app's, and sharing the Mac app's", () => {
    expect(rows(context({ desktop: null, computer: null }))).toEqual({ attach: "attach", point: "In the desktop app", teach: "teach", share: "In the Mac app", computer: "No computer yet", live: "In the Mac app", device: "device" });
  });

  it("can always teach, where that's shown first: this Mac, or the agent's own computer (startTeaching says what's in the way)", () => {
    const where = (over: Partial<Context>) => teachWhere(context(over));
    expect(planFor("teach", context({ desktop: windows, computer: null }))).toEqual({ step: "teach" });
    expect(where({})).toBe("mine");
    expect(where({ desktop: oldMac })).toBe("mine");
    expect([where({ desktop: windows }), where({ desktop: linux, computer: null }), where({ desktop: null, phone: true, computer: null })]).toEqual(["computer", "computer", "computer"]);
    // a browser: its own computer when it has one, else the Mac app is what to open
    expect([where({ desktop: null }), where({ desktop: null, computer: null }), where({ desktop: null, computer: { kind: "device", usable: true } })]).toEqual(["computer", "mine", "mine"]);
    // its dialogs are the main window's
    expect(planFor("teach", context({ compact: true }))).toEqual({ off: "In the main window" });
  });

  it("uses today's page for working together where only that is there", () => {
    const work = desktopOf(bridge("darwin", { live: undefined }), "")!;
    expect(planFor("live", context({ desktop: work }))).toEqual({ step: "work-page" });
    expect(planFor("share", context({ desktop: work }))).toEqual({ off: "Update Bubble AI" });
  });

  it("needs one agent for what an agent does", () => {
    expect(rows(context({ agent: false, computer: null }))).toEqual({ attach: "attach", point: "point", teach: "One agent at a time", share: "One agent at a time", computer: "One agent at a time", live: "One agent at a time", device: "device" });
  });

  it("lets guests attach and point, not what the hub refuses them", () => {
    expect(rows(context({ guest: true }))).toEqual({ attach: "attach", point: "point", teach: "Members only", share: "Members only", computer: "Members only", live: "Members only", device: "Members only" });
  });

  it("says when nine are picked already", () => {
    expect(planFor("point", context({ full: true }))).toEqual({ off: "Up to 9" });
  });

  // "One agent at a time" is the brief's own wording; every other reason is four words or fewer
  it("keeps every reason short", () => {
    const all = [context({ desktop: null }), context({ guest: true }), context({ agent: false, computer: null }), context({ desktop: windows, computer: null }), context({ desktop: oldMac, computer: null }), context({ full: true }), context({ desktop: null, phone: true, computer: { kind: "device", usable: true } })];
    for (const c of all) for (const { id } of PLUS_ITEMS) {
      const plan = planFor(id, c);
      if ("off" in plan) expect(plan.off.split(" ").length).toBeLessThanOrEqual(plan.off === "One agent at a time" ? 5 : 4);
    }
  });
});

describe("the + menu's keys", () => {
  it("are spelled for the computer, and not at all in a browser", () => {
    expect(PLUS_ITEMS.map((i) => keysFor(i.id, mac, "⌃⌥Space"))).toEqual(["⌘U", "⌃⌥Space", "⇧⌘T", "⇧⌘S", "⇧⌘C", "⇧⌘L", ""]);
    expect(PLUS_ITEMS.map((i) => keysFor(i.id, linux))).toEqual(["Ctrl+U", "", "Ctrl+Shift+T", "Ctrl+Shift+S", "Ctrl+Shift+C", "Ctrl+Shift+L", ""]);
    expect(PLUS_ITEMS.map((i) => keysFor(i.id, null, "⌥Space"))).toEqual(["", "", "", "", "", "", ""]);
  });

  const settings = (point: object | null) => ({ shortcuts: { list: [{ name: "chat", keys: "⌘J", problem: null }, ...(point ? [{ name: "point", clearable: true, problem: null, ...point }] : [])], recording: null } }) as never;

  it("for Point and Chat are the app's, whatever they are", () => {
    expect(pointKeysOf(settings({ keys: "⌃⌥Space" }), true)).toBe("⌃⌥Space");
    expect(pointKeysOf(settings({ keys: "⇧⌘F5" }), true)).toBe("⇧⌘F5");
    expect(pointKeysOf(settings({ keys: "Ctrl+Alt+Space" }), false)).toBe("Ctrl+Alt+Space");
    expect(pointKeysOf(settings({ keys: "Ctrl++" }), false)).toBe("Ctrl++");
  });

  it("aren't shown for keys that don't work, none set, or an app that doesn't say", () => {
    expect(pointKeysOf(settings({ keys: "⌥Space", problem: "Another app uses these keys" }), true)).toBe("");
    expect(pointKeysOf(settings({ keys: null }), true)).toBe("");
    expect(pointKeysOf(settings(null), true)).toBe("");
    expect(pointKeysOf({} as never, true)).toBe("");
    expect(pointKeysOf(null, true)).toBe("");
  });

  const press = (key: string, over: object = {}) => ({ key, code: `Key${key.toUpperCase()}`, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, repeat: false, ...over });

  it("are read with ⌘ on a Mac and Ctrl elsewhere", () => {
    expect(shortcutOf(press("u", { metaKey: true }), true)).toBe("attach");
    expect(shortcutOf(press("T", { metaKey: true, shiftKey: true }), true)).toBe("teach");
    expect(shortcutOf(press("s", { ctrlKey: true, shiftKey: true }), false)).toBe("share");
    expect(shortcutOf(press("c", { metaKey: true, shiftKey: true }), true)).toBe("computer");
    expect(shortcutOf(press("l", { metaKey: true, shiftKey: true }), true)).toBe("live");
  });

  it("leave everything else alone", () => {
    expect(shortcutOf(press("u"), true)).toBeNull();
    expect(shortcutOf(press("u", { ctrlKey: true }), true)).toBeNull();
    expect(shortcutOf(press("u", { metaKey: true }), false)).toBeNull();
    // plain ⌘C copies, ⌘S saves
    expect(shortcutOf(press("c", { metaKey: true }), true)).toBeNull();
    expect(shortcutOf(press("t", { metaKey: true }), true)).toBeNull();
    // held down, or with Alt (AltGr is Ctrl+Alt)
    expect(shortcutOf(press("u", { metaKey: true, repeat: true }), true)).toBeNull();
    expect(shortcutOf(press("u", { ctrlKey: true, altKey: true }), false)).toBeNull();
    // a keyboard without Latin letters: the key's place
    expect(shortcutOf(press("г", { code: "KeyU", metaKey: true }), true)).toBe("attach");
  });
});

describe("whom the menu is for", () => {
  const agents = ["a", "b"].map((id) => ({ id, name: id }) as unknown as Agent);
  const channel = (over: object) => ({ id: "c", workspaceId: "w", name: "team", kind: "channel", archivedAt: null, settings: {}, ...over }) as never;
  const team = { nodes: [{ agentId: "a", lead: false }, { agentId: "b", lead: true }], edges: [] };

  it("is your chat's agent, a team's lead, else the only agent", () => {
    expect(chatAgent(channel({}), agents, "a")?.id).toBe("a");
    expect(chatAgent(channel({ kind: "dm", name: "dm:u1:b" }), agents)?.id).toBe("b");
    expect(chatAgent(channel({ settings: { team }, agentIds: ["a", "b"] }), agents)?.id).toBe("b");
    expect(chatAgent(channel({ agentIds: ["a"] }), agents)?.id).toBe("a");
  });

  it("is nobody where several share a chat and none leads", () => {
    expect(chatAgent(channel({ agentIds: ["a", "b"] }), agents)).toBeUndefined();
    expect(chatAgent(channel({ agentIds: [] }), agents)).toBeUndefined();
    expect(chatAgent(undefined, agents)).toBeUndefined();
  });
});

describe("the rows drawn", () => {
  const draw = (c: Context) => renderToStaticMarkup(createElement(PlusRows, { context: c, onChoose: () => {} }));

  it("show each row's keys on the right, and a reason where a row can't work, still there", () => {
    const html = draw(context({ desktop: linux, computer: null }));
    expect(html.match(/role="menuitem"/g)).toHaveLength(7);
    expect(html.match(/aria-disabled="true"/g)).toHaveLength(3);
    expect(html).toContain("Not on Linux yet");
    expect(html).toContain("No computer yet");
    expect(html).toContain("Ctrl+U");
    expect(html).not.toContain("Mention an agent");
  });

  it("are eight in a team chat, and five on a phone with Photos", () => {
    const team = draw(context({ team: true }));
    expect(team.match(/role="menuitem"/g)).toHaveLength(8);
    expect(team).toContain('role="separator"');
    expect(team).toContain("Mention an agent");
    const phone = draw(context({ desktop: null, phone: true }));
    expect(phone.match(/role="menuitem"/g)).toHaveLength(5);
    expect(phone).toContain("Photos");
    for (const gone of ["Point and Chat", "Share my screen", "Start live session"]) expect(phone).not.toContain(gone);
  });

  it("show Point and Chat's keys once the app has said them", () => {
    expect(draw(context({ pointKeys: "⌃⌥Space" }))).toContain('<span class="plus-label">Point and Chat</span><span class="plus-keys">⌃⌥Space</span>');
    expect(draw(context())).toContain('<span class="plus-label">Point and Chat</span></button>');
  });

  it("show no keys in a browser", () => {
    const html = draw(context({ desktop: null }));
    expect(html).not.toContain("⌘");
    expect(html).not.toContain("Ctrl+");
  });

  it("know nothing of a desktop app without its bridge", () => {
    expect(desktopOf(undefined, "Mozilla/5.0 (Macintosh)")).toBeNull();
    // older apps don't say which computer they're on
    expect((desktopOf({ point: {} } as never, "Mozilla/5.0 (Windows NT 10.0)") as Desktop).platform).toBe("win32");
  });
});
