import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent } from "@bubble-ai/core";

vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, useAppearance: () => ({ resolvedMode: "dark" }) }));
vi.mock("../api.ts", async (original) => ({ ...(await original<typeof import("../api.ts")>()), api: vi.fn(() => new Promise(() => {})) }));
vi.mock("../computerMode.ts", () => ({ useComputerMode: () => ({ advanced: false, sharedComputerId: null, loaded: true }) }));
// the panel's bubble is drawn elsewhere
vi.mock("../components/Ghost.tsx", () => ({ Ghost: () => null }));
vi.mock("../store.ts", async (original) => {
  const real = await original<typeof import("../store.ts")>();
  return { ...real, useStore: Object.assign((select: (s: unknown) => unknown) => select(real.useStore.getState()), real.useStore) };
});

import { SettingsDialogContext } from "../components/SettingsDialog.tsx";
import type { DeviceInfo } from "../devices.ts";
import { useStore } from "../store.ts";
import type { AgentTab } from "../router.ts";
import { AgentAppPop, AgentDetail } from "./AgentSettings.tsx";
import { appBlock } from "./AgentThinking.tsx";
import { computerRow } from "./AgentShort.tsx";

const scout = { id: "a1", workspaceId: "ws", name: "Scout", handle: "scout", harness: "claude-code", model: "opus", nodeId: "mac", computerId: null, settings: { effort: "high" }, status: "online", createdAt: "2026-12-01" } as unknown as Agent;
const mac = (more: object = {}) => ({ id: "mac", name: "MacBook Air", mine: true, online: true, agents: [], ownerId: "u1", harnesses: [{ id: "claude-code", version: "2", models: [{ id: "fable", label: "Fable" }, { id: "opus", label: "Opus" }], efforts: ["low", "medium", "high", "xhigh", "max"], accounts: { default: true } }], capabilities: { platform: "darwin", arch: "arm64", screen: { ok: false, detail: "" }, vm: { ok: false, detail: "" }, window: { ok: true, detail: "" }, fullAccess: false, files: true }, ...more }) as unknown as DeviceInfo;
const user = (role: "owner" | "guest") => ({ user: { id: "u1", name: "Maya" }, role, workspace: { id: "ws", name: "Bakery" } }) as never;
const popup = (node: ReactElement) => createElement(SettingsDialogContext.Provider, { value: { close: () => {}, size: "agent" as const } }, node);
const draw = (tab: AgentTab | null, o: { agent?: Agent; nodes?: DeviceInfo[] } = {}) => renderToStaticMarkup(createElement(AgentDetail, { agent: o.agent ?? scout, nodes: o.nodes ?? [mac()], tab }));
const words = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, "|").replace(/&#x27;/g, "'").replace(/\|+/g, "|");
/** The open tab's page, on its own. */
const page = (html: string) => html.split('role="tabpanel"').find((p) => p.includes('class="pt-page"') && !/^[^>]*inert/.test(p)) ?? "";
const icons = (html: string) => [...html.matchAll(/kit-row-icon"><svg[^>]*class="lucide ([^"]+)"/g)].map((m) => m[1]);

beforeEach(() => useStore.setState({ me: user("owner"), agents: [scout], channels: [], computers: [], members: [], approvals: {}, live: {} } as never));

describe("the profile", () => {
  it("says who it is and what you can do with it, over ten tabs with one open", () => {
    const html = draw(null);
    expect(words(html)).toContain("Scout|Claude Code");
    for (const label of ["Close", "Message", "Call", "Computer", "Sessions", "Change Scout's look"]) expect(html, label).toContain(`aria-label="${label.replace("'", "&#x27;")}"`);
    expect(words(html)).toContain("Info|Model|Computer|Permissions|Memory|Apps|Routines|Files|Look|Activity");
    expect(html.match(/role="tab"/g)).toHaveLength(10);
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    // the other nine pages are out of reach, and empty until they're beside the open one
    expect(html.match(/role="tabpanel"[^>]*inert=""[^>]*class="pt-page"><\/div>/g)).toHaveLength(9);
  });

  it("has what it is, how it works with you and who it answers on Info, with no two icons alike", () => {
    const html = page(draw(null));
    const text = words(html);
    for (const w of ["Name", "What it does", "Handle", "Instructions", "SOUL.md", "Tell me", "Who it answers|Only", "Connect another app", "Remove Scout"]) expect(text, w).toContain(w);
    expect(new Set(icons(html)).size).toBe(icons(html).length);
  });

  it("changes the model, effort and speed right on the Model tab, on the app's own levels", () => {
    const html = page(draw("model"));
    expect(html).toMatch(/role="slider"[^>]*aria-label="Effort"[^>]*aria-valuemax="4"[^>]*aria-valuenow="2"[^>]*aria-valuetext="High"/);
    expect(html).toMatch(/role="radiogroup" aria-label="Model"/);
    expect(html).toMatch(/aria-checked="true"[^>]*><span[^>]*><span[^>]*>Opus</);
    expect(words(html)).toContain("Runs on|Claude Code");
    expect(words(html)).toContain("Everything else in Claude Code|Opens Claude Code itself, as Scout");
  });

  it("claims nothing before it knows: no levels for an app that hasn't said, and what's wrong at the top", () => {
    const html = draw("model", { nodes: [mac({ harnesses: [], online: false })] });
    expect(html).not.toContain('role="slider"');
    expect(words(html)).toContain("MacBook Air is offline.");
    expect(words(html)).toContain("See computers");
  });

  it("shows a guest what's set, with nothing to change", () => {
    useStore.setState({ me: user("guest") } as never);
    const html = draw("model");
    expect(words(page(html))).toContain("Model|Opus|Effort|High");
    expect(html).not.toMatch(/role="slider"|role="radio"|role="switch"/);
    expect(words(draw(null))).not.toContain("Remove Scout");
    expect(draw(null)).not.toContain('aria-label="Sessions"');
  });

  it("shows values alone to people who can't change them, and says whose device holds it", () => {
    const theirs = mac({ mine: false, shared: false, ownerId: "u2", ownerName: "Sam" });
    for (const tab of ["settings", "model", "permissions", "look"] as const) {
      const html = draw(tab, { nodes: [theirs] });
      expect(words(html), tab).toContain("Only Sam can change Scout, because it runs on MacBook Air.");
      expect(page(html), tab).not.toMatch(/role="switch"|<select|<input|role="slider"|role="radio"/);
    }
    expect(words(draw("settings", { nodes: [theirs] }))).not.toContain("Remove Scout");
  });
});

describe("a page inside a tab", () => {
  it("has its name and the way back to the tab, which waits under it", () => {
    for (const [tab, title] of [["access", "Who it answers"], ["instructions", "Instructions"], ["harness", "Claude Code"], ["wallpaper", "Chat background"], ["connect", "Connect another app"]] as const) {
      const html = draw(tab);
      expect(html, tab).toMatch(new RegExp(`aria-label="Back"[\\s\\S]*<h1>${title}</h1>`));
      expect(html, tab).toMatch(/<div class="pt" hidden="">/);
      expect(html, tab).not.toContain('class="ap-head"');
    }
    // a tab has no page over it
    expect(draw("model")).toMatch(/<div class="as-body" hidden=""><\/div>/);
  });

  it("gives the app it runs on a pop-up of its own, with nothing else in it", () => {
    const html = popup(createElement(AgentAppPop, { agent: scout, nodes: [mac()] }));
    const text = renderToStaticMarkup(html);
    expect(text).toMatch(/<h1>Claude Code<\/h1>/);
    expect(text).not.toMatch(/role="tab"|aria-label="Back"|ap-head/);
  });

  it("says why instead of a dead row when the app can't be opened", () => {
    const text = words(draw("model", { nodes: [mac({ online: false })] }));
    expect(text).toContain("Everything else in Claude Code|MacBook Air is offline");
    expect(appBlock(scout, mac())).toBeNull();
    expect(appBlock(scout, mac({ mine: false, ownerName: "Sam" }))).toBe("Only Sam can open it, on MacBook Air");
    expect(appBlock({ ...scout, computerId: "vm", settings: { runIn: "computer" } }, mac())).toBe("It runs inside Scout's own computer");
    expect(appBlock({ ...scout, harness: "grok" }, mac())).toBe("Grok has no settings of its own to open");
    expect(appBlock({ ...scout, nodeId: null }, undefined)).toBe("It has no computer to run on yet");
  });
});

it("names its window or computer, and offers to open only what can be opened", () => {
  const c = (more: object) => ({ name: "Desk", kind: "vm", config: {}, online: true, paused: false, status: "ready", ...more }) as never;
  expect(computerRow(scout, c({ kind: "window" }))).toEqual({ label: "Scout's window", value: "Open" });
  expect(computerRow(scout, c({}))).toEqual({ label: "Scout's computer", value: "Open" });
  expect(computerRow(scout, c({ config: { shared: true }, status: "stopped" }))).toEqual({ label: "Shared computer", value: "Off" });
  expect(computerRow(scout, c({ online: false }))).toMatchObject({ value: "Offline" });
  expect(computerRow(scout, undefined, { kind: "shared", name: "Shared computer", nodeId: null, status: "pending", why: "x" })).toEqual({ label: "Shared computer", value: "Not yet" });
  expect(computerRow(scout, undefined, { kind: "none", name: null, nodeId: null, status: "none", why: null })).toEqual({ label: "Computer", value: "None" });
});
