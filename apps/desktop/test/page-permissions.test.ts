import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const { pageMay, guardPages } = createRequire(import.meta.url)("../src/page-permissions.cjs");
const HUB = "http://localhost:4747";
const from = (mediaTypes: unknown, requestingUrl = `${HUB}/#/c/1`) => ({ mediaTypes, requestingUrl });

describe("what a page may ask for", () => {
  it("gives the hub's own page the microphone for a call, and nothing with it", () => {
    expect(pageMay("media", from(["audio"]), HUB)).toBe(true);
    expect(pageMay("media", from(["audio", "video"]), HUB)).toBe(false);
    expect(pageMay("media", from(["video"]), HUB)).toBe(false);
  });
  it("never gives it the screen, a tab or the computer's sound, however it asks", () => {
    expect(pageMay("display-capture", {}, HUB)).toBe(false);
    // chromeMediaSource: "desktop" arrives as media with no types
    expect(pageMay("media", from([]), HUB)).toBe(false);
    expect(pageMay("media", {}, HUB)).toBe(false);
    expect(pageMay("media", undefined, HUB)).toBe(false);
  });
  it("gives the recording bar the microphone for voice notes, and no other file of the app", () => {
    const file = (name: string) => new URL(`../src/${name}`, import.meta.url).href;
    expect(pageMay("media", from(["audio"], file("teach-bar.html")), HUB)).toBe(true);
    expect(pageMay("media", from(["audio"], file("teach-bar.html")), null)).toBe(true);
    expect(pageMay("media", from(["audio", "video"], file("teach-bar.html")), HUB)).toBe(false);
    for (const url of [file("setup.html"), "file:///", "file:///tmp/teach-bar.html", "https://elsewhere.example/teach-bar.html"]) expect(pageMay("media", from(["audio"], url), HUB)).toBe(false);
  });
  it("gives other pages no microphone, nor anyone before a server is open", () => {
    expect(pageMay("media", from(["audio"], "https://elsewhere.example/"), HUB)).toBe(false);
    expect(pageMay("media", from(["audio"], "http://localhost:4747.evil.example/"), HUB)).toBe(false);
    expect(pageMay("media", from(["audio"]), null)).toBe(false);
  });
  it("lets a frame open only the app links a page may open anyway", () => {
    for (const externalURL of ["rustdesk://123456789", "anydesk:123456789", "vnc://studio.local", "obsidian://open?path=%2FUsers%2Fsam%2Fnotes", "mailto:sam@example.com"]) expect(pageMay("openExternal", { externalURL } as any, HUB), externalURL).toBe(true);
    for (const externalURL of ["ssh://attacker.example", "shortcuts://run-shortcut?name=Home", "x-apple.systempreferences:com.apple.preference.security", "file:///Applications/Calculator.app", "smb://attacker.example/share", "javascript:alert(1)", " mailto:x", "", undefined]) expect(pageMay("openExternal", { externalURL } as any, HUB), String(externalURL)).toBe(false);
    expect(pageMay("openExternal", undefined, HUB)).toBe(false);
  });
  it("leaves the rest as it was (pasting a sign-in code, notifications)", () => {
    for (const p of ["clipboard-read", "clipboard-sanitized-write", "notifications", "fullscreen"]) expect(pageMay(p, {}, HUB)).toBe(true);
  });
  it("answers the engine with today's server, not the one it started with", () => {
    let handler: any, origin: string | null = null;
    const log = vi.fn();
    guardPages({ setPermissionRequestHandler: (fn: any) => (handler = fn) }, () => origin, log);
    const ask = (d: object) => { const cb = vi.fn(); handler(null, "media", cb, d); return cb.mock.calls[0][0]; };
    expect(ask(from(["audio"]))).toBe(false);
    origin = HUB;
    expect(ask(from(["audio"]))).toBe(true);
    expect(log).toHaveBeenCalledTimes(1);
  });
});
