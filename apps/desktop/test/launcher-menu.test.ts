import { createRequire } from "node:module";
import { inflateSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { MAX_AGENTS, dotPng, dotIcons, launcherTemplate, settingsKeys } = require("../src/launcher-menu.cjs");
const { cleanFiles, cleanName, MAX_FILES } = require("../src/attachments.cjs");

const on = () => ({ pointAndChat: vi.fn(), voiceChat: vi.fn(), endVoiceChat: vi.fn(), openAgent: vi.fn(), mute: vi.fn(), chat: vi.fn(), closeChat: vi.fn(), pickAgent: vi.fn(), toggleBubble: vi.fn(), openApp: vi.fn(), openSettings: vi.fn(), quit: vi.fn() });
const labels = (items: any[]) => items.map((i) => (i.type === "separator" ? "—" : i.label));

describe("the launcher menu", () => {
  it("uses each platform's keys for Settings", () => {
    expect(settingsKeys("darwin")).toBe("Cmd+,");
    expect(settingsKeys("win32")).toBe("Ctrl+,");
  });

  it("lists the actions, the agents with their dots, and the bubble toggle", () => {
    const handlers = on();
    const icon = vi.fn((c) => `dot:${c}`);
    const items = launcherTemplate({ platform: "darwin", agents: [{ id: "a", name: "Ada", color: "#ff0000" }, { id: "b", name: "Bo" }], bubble: { available: true, shown: false }, pointAndChatKeys: "Alt+Space", icon, on: handlers });
    expect(labels(items)).toEqual(["Point and Chat…", "Start Voice Chat", "—", "Ada", "Bo", "—", "Show Bubble on Desktop", "Open Bubble AI", "Settings…", "Quit Bubble AI"]);
    expect(items[0]).toMatchObject({ accelerator: "Alt+Space", registerAccelerator: false });
    expect(items.find((i: any) => i.label === "Settings…")).toMatchObject({ accelerator: "Cmd+,", registerAccelerator: false });
    expect(items[3].icon).toBe("dot:#ff0000");
    for (const i of items) i.click?.();
    expect(handlers.openAgent.mock.calls).toEqual([["a"], ["b"]]);
    expect(handlers.toggleBubble).toHaveBeenCalledWith(true);
    for (const k of ["pointAndChat", "voiceChat", "openApp", "openSettings", "quit"] as const) expect(handlers[k]).toHaveBeenCalledOnce();
  });

  it("leaves out agents when there are none, greys the bubble out, and can't start a voice chat with nobody", () => {
    const items = launcherTemplate({ platform: "linux", agents: [], bubble: { available: false, shown: false }, on: on() });
    expect(labels(items)).toEqual(["Point and Chat…", "Start Voice Chat", "—", "Show Bubble on Desktop", "Open Bubble AI", "Settings…", "Quit Bubble AI"]);
    expect(items[1].enabled).toBe(false);
    expect(items.find((i: any) => i.id === "bubble").enabled).toBe(false);
    expect(items.find((i: any) => i.label === "Settings…").accelerator).toBe("Ctrl+,");
  });

  it("ends the voice chat that's on from the same row", () => {
    const handlers = on();
    const items = launcherTemplate({ platform: "darwin", agents: [], bubble: { available: true, shown: true }, calling: true, on: handlers });
    expect(labels(items).slice(1, 3)).toEqual(["Mute", "End Voice Chat"]);
    expect(items[2].enabled).not.toBe(false);
    items[2].click();
    expect(handlers.endVoiceChat).toHaveBeenCalledOnce();
    items[1].click();
    expect(handlers.mute).toHaveBeenCalledOnce();
    expect(labels(launcherTemplate({ platform: "darwin", agents: [], bubble: { available: true, shown: true }, calling: true, muted: true, on: on() }))[1]).toBe("Unmute");
    expect(handlers.voiceChat).not.toHaveBeenCalled();
  });

  it("offers the bubble's agent's computer right after the voice chat, only when there is one", () => {
    const handlers = { ...on(), watchComputer: vi.fn() };
    const menu = (watch: { name: string } | null) => launcherTemplate({ platform: "darwin", agents: [{ id: "a", name: "Ada" }], bubble: { available: true, shown: true }, watch, on: handlers });
    expect(labels(menu({ name: "Ada" }))).toEqual(["Point and Chat…", "Start Voice Chat", "Watch Ada’s Computer", "—", "Ada", "—", "Hide Bubble on Desktop", "Open Bubble AI", "Settings…", "Quit Bubble AI"]);
    menu({ name: "Ada" })[2].click();
    expect(handlers.watchComputer).toHaveBeenCalledOnce();
    expect(menu(null).some((i: any) => i.id === "watch-computer")).toBe(false);
  });

  describe("over the bubble", () => {
    const agents = [{ id: "a", name: "Ada" }, { id: "b", name: "Bo" }];
    const menu = (over: any, more: any = {}) => {
      const handlers = on();
      return { handlers, items: launcherTemplate({ platform: "darwin", agents, bubble: { available: true, shown: true }, over: { agentId: "a", ...over }, on: handlers, ...more }) as any[] };
    };
    const row = (items: any[], id: string) => items.find((i) => i.id === id);

    it("ticks whose bubble it is, and picking another makes it theirs without opening a chat", () => {
      const { handlers, items } = menu({});
      expect(labels(items)).toEqual(["Point and Chat…", "Start Voice Chat", "Open Chat", "—", "Ada", "Bo", "—", "Hide Bubble on Desktop", "Open Bubble AI", "Settings…", "Quit Bubble AI"]);
      expect([row(items, "agent:a"), row(items, "agent:b")].map((i) => [i.type, i.checked, i.enabled])).toEqual([["checkbox", true, true], ["checkbox", false, true]]);
      row(items, "agent:a").click();
      expect(handlers.pickAgent).not.toHaveBeenCalled();
      row(items, "agent:b").click();
      expect(handlers.pickAgent.mock.calls).toEqual([["b"]]);
      expect(handlers.openAgent).not.toHaveBeenCalled();
    });

    it("always lists whose bubble it is, however many agents there are", () => {
      const many = Array.from({ length: MAX_AGENTS + 5 }, (_, i) => ({ id: `n${i}`, name: `Agent ${i}` }));
      const rows = (agentId: string) => menu({ agentId }, { agents: many }).items.filter((i) => i.id?.startsWith("agent:"));
      const last = `n${MAX_AGENTS + 3}`;
      expect(rows(last)).toHaveLength(MAX_AGENTS);
      expect(rows(last).filter((i) => i.checked).map((i) => i.id)).toEqual([`agent:${last}`]);
      expect(rows("n2").map((i) => i.id)).toEqual(many.slice(0, MAX_AGENTS).map((a) => `agent:${a.id}`));
    });

    it("opens its chat, or closes the one that's open", () => {
      const shut = menu({ chatKeys: "Alt+Shift+Space" });
      expect(row(shut.items, "chat")).toMatchObject({ label: "Open Chat", accelerator: "Alt+Shift+Space", registerAccelerator: false });
      row(shut.items, "chat").click();
      expect(shut.handlers.chat).toHaveBeenCalledOnce();
      const open = menu({ chatOpen: true });
      expect(row(open.items, "chat").label).toBe("Close Chat");
      row(open.items, "chat").click();
      expect(open.handlers.closeChat).toHaveBeenCalledOnce();
      expect(open.handlers.chat).not.toHaveBeenCalled();
    });

    it("stays with whoever is on the call until it ends", () => {
      const { items } = menu({}, { calling: true });
      expect(["agent:a", "agent:b"].map((id) => row(items, id).enabled)).toEqual([false, false]);
    });

    it("lists nobody to change to when there's only one, and offers no chat with nobody", () => {
      expect(menu({}, { agents: agents.slice(0, 1) }).items.some((i) => i.id === "agent:a")).toBe(false);
      expect(menu({ agentId: null }, { agents: [] }).items.some((i) => i.id === "chat")).toBe(false);
    });
  });

  it("names the app as it is, so a beta says which one it is", () => {
    const items = launcherTemplate({ platform: "darwin", name: "Bubble Beta", agents: [], bubble: { available: true, shown: true }, on: on() });
    expect(labels(items)).toContain("Open Bubble Beta");
    expect(labels(items)).toContain("Quit Bubble Beta");
  });

  it("shows Point and Chat without keys when they couldn't be had, and caps the agent list", () => {
    const agents = Array.from({ length: 30 }, (_, i) => ({ id: `a${i}`, name: `Agent ${i}` }));
    const items = launcherTemplate({ platform: "win32", agents, bubble: { available: true, shown: true }, pointAndChatKeys: null, on: on() });
    expect(items[0].accelerator).toBeUndefined();
    expect(items.filter((i: any) => i.id?.startsWith("agent:"))).toHaveLength(MAX_AGENTS);
    expect(labels(items)).toContain("Hide Bubble on Desktop");
  });
});

describe("an agent's coloured dot", () => {
  it("is a real PNG of a filled circle in the agent's colour, transparent at the corners", () => {
    const png: Buffer = dotPng("#ff8800", 16);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(png.readUInt32BE(16)).toBe(16);
    const idat = png.indexOf("IDAT");
    const rows = inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)));
    const px = (x: number, y: number) => rows.subarray(y * 65 + 1 + x * 4, y * 65 + 5 + x * 4);
    expect([...px(8, 8)]).toEqual([255, 136, 0, 255]);
    expect(px(0, 0)[3]).toBe(0);
  });

  it("falls back to grey for a colour that isn't one, and makes each colour once", () => {
    expect(dotPng("javascript:alert(1)", 8)).toEqual(dotPng(undefined, 8));
    const nativeImage = { createFromBuffer: vi.fn(() => ({})) };
    const icon = dotIcons(nativeImage);
    icon("#ABCDEF");
    icon("#abcdef");
    icon(undefined);
    expect(nativeImage.createFromBuffer).toHaveBeenCalledTimes(2);
    expect(nativeImage.createFromBuffer).toHaveBeenCalledWith(expect.any(Buffer), { scaleFactor: 2 });
  });
});

describe("files handed to a chat from outside the page", () => {
  it("keeps only names, a sane type and the bytes", () => {
    expect(cleanName("C:\\Users\\me\\x.png")).toBe("x.png");
    expect(cleanName("a\u0000b")).toBe("ab");
    expect(cleanName("")).toBe("file");
    expect(cleanFiles([{ name: "x.png", type: "image/png", bytes: new Uint8Array([1, 2]).buffer }])).toEqual([{ name: "x.png", type: "image/png", data: Buffer.from([1, 2]) }]);
    expect(cleanFiles([{ name: "x", type: "text/html; evil", bytes: new Uint8Array([1]) }])![0].type).toBe("application/octet-stream");
  });

  it("refuses anything that isn't files, empty files, and too many", () => {
    expect(cleanFiles("x")).toBeNull();
    expect(cleanFiles([])).toBeNull();
    expect(cleanFiles([{ name: "x", bytes: "text" }])).toBeNull();
    expect(cleanFiles([{ name: "x", bytes: new Uint8Array() }])).toBeNull();
    expect(cleanFiles(Array.from({ length: MAX_FILES + 1 }, () => ({ name: "x", bytes: new Uint8Array([1]) })))).toBeNull();
  });
});
