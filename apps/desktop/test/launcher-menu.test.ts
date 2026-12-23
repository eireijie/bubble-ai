import { createRequire } from "node:module";
import { inflateSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { MAX_AGENTS, dotPng, dotIcons, launcherTemplate, registerShortcut, pointAndChatKeys, settingsKeys } = require("../src/launcher-menu.cjs");
const { cleanFiles, cleanName, MAX_FILES } = require("../src/attachments.cjs");

const on = () => ({ pointAndChat: vi.fn(), voiceChat: vi.fn(), openAgent: vi.fn(), toggleBubble: vi.fn(), openApp: vi.fn(), openSettings: vi.fn(), quit: vi.fn() });
const labels = (items: any[]) => items.map((i) => (i.type === "separator" ? "—" : i.label));

describe("the launcher menu", () => {
  it("uses each platform's keys", () => {
    expect(pointAndChatKeys("darwin")).toBe("Option+Space");
    expect(pointAndChatKeys("win32")).toBe("Alt+Space");
    expect(pointAndChatKeys("linux")).toBe("Alt+Space");
    expect(settingsKeys("darwin")).toBe("Cmd+,");
    expect(settingsKeys("win32")).toBe("Ctrl+,");
  });

  it("lists the actions, the agents with their dots, and the bubble toggle", () => {
    const handlers = on();
    const icon = vi.fn((c) => `dot:${c}`);
    const items = launcherTemplate({ platform: "darwin", agents: [{ id: "a", name: "Ada", color: "#ff0000" }, { id: "b", name: "Bo" }], bubble: { available: true, shown: false }, icon, on: handlers });
    expect(labels(items)).toEqual(["Point and Chat…", "Start Voice Chat", "—", "Ada", "Bo", "—", "Show Bubble on Desktop", "Open Bubble", "Settings…", "Quit"]);
    expect(items[0]).toMatchObject({ accelerator: "Option+Space", registerAccelerator: false });
    expect(items.find((i: any) => i.label === "Settings…")).toMatchObject({ accelerator: "Cmd+,", registerAccelerator: false });
    expect(items[3].icon).toBe("dot:#ff0000");
    for (const i of items) i.click?.();
    expect(handlers.openAgent.mock.calls).toEqual([["a"], ["b"]]);
    expect(handlers.toggleBubble).toHaveBeenCalledWith(true);
    for (const k of ["pointAndChat", "voiceChat", "openApp", "openSettings", "quit"] as const) expect(handlers[k]).toHaveBeenCalledOnce();
  });

  it("leaves out agents and the bubble when there are none, and can't start a voice chat with nobody", () => {
    const items = launcherTemplate({ platform: "linux", agents: [], bubble: { available: false, shown: true }, on: on() });
    expect(labels(items)).toEqual(["Point and Chat…", "Start Voice Chat", "—", "Open Bubble", "Settings…", "Quit"]);
    expect(items[1].enabled).toBe(false);
    expect(items.find((i: any) => i.label === "Settings…").accelerator).toBe("Ctrl+,");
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

describe("the global shortcut", () => {
  it("answers with the keys it took, or null (logged) when another app holds them", () => {
    const gs = { register: vi.fn(() => true), unregister: vi.fn(), isRegistered: vi.fn(() => false) };
    const fn = () => {};
    expect(registerShortcut(gs, "Alt+Space", fn)).toBe("Alt+Space");
    expect(gs.register).toHaveBeenCalledWith("Alt+Space", fn);
    const log = vi.fn();
    expect(registerShortcut({ ...gs, register: vi.fn(() => false) }, "Alt+Space", fn, log)).toBeNull();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("in use"));
    expect(registerShortcut({ ...gs, register: () => { throw new Error("bad keys"); } }, "Alt+Space", fn, log)).toBeNull();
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
