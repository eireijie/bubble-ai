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
import { AgentDetail } from "./AgentSettings.tsx";
import { appBlock } from "./AgentThinking.tsx";
import { computerRow } from "./AgentShort.tsx";

const scout = { id: "a1", workspaceId: "ws", name: "Scout", handle: "scout", harness: "claude-code", model: "opus", nodeId: "mac", computerId: null, settings: { effort: "high" }, status: "online", createdAt: "2026-12-01" } as unknown as Agent;
const mac = (more: object = {}) => ({ id: "mac", name: "MacBook Air", mine: true, online: true, agents: [], ownerId: "u1", harnesses: [{ id: "claude-code", version: "2", models: [{ id: "fable", label: "Fable" }, { id: "opus", label: "Opus" }], efforts: ["low", "medium", "high", "xhigh", "max"], accounts: { default: true } }], capabilities: { platform: "darwin", arch: "arm64", screen: { ok: false, detail: "" }, vm: { ok: false, detail: "" }, window: { ok: true, detail: "" }, fullAccess: false, files: true }, ...more }) as unknown as DeviceInfo;
const user = (role: "owner" | "guest") => ({ user: { id: "u1", name: "Maya" }, role, workspace: { id: "ws", name: "Bakery" } }) as never;
const popup = (node: ReactElement) => createElement(SettingsDialogContext.Provider, { value: { close: () => {}, size: "agent" as const } }, node);
const draw = (tab: AgentTab | null, o: { agent?: Agent; nodes?: DeviceInfo[]; desktop?: boolean } = {}) => {
  const node = createElement(AgentDetail, { agent: o.agent ?? scout, nodes: o.nodes ?? [mac()], tab });
  return renderToStaticMarkup(o.desktop === false ? node : popup(node));
};
const words = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, "|").replace(/&#x27;/g, "'").replace(/\|+/g, "|");
const icons = (html: string) => [...html.matchAll(/kit-row-icon"><svg[^>]*class="lucide ([^"]+)"/g)].map((m) => m[1]);

beforeEach(() => useStore.setState({ me: user("owner"), agents: [scout], channels: [], computers: [], members: [], approvals: {}, live: {} } as never));

describe("the profile", () => {
  it("says who it is, what it thinks with, where it works and what it knows, with no two icons alike", () => {
    const html = draw(null);
    const text = words(html);
    for (const w of ["Scout", "Claude Code", "Message", "Edit", "Thinking", "Model|Opus", "Effort", "Permissions", "Where it works", "Runs on|MacBook Air", "Watching", "What it knows", "Memory", "Apps and skills", "Routines", "All settings"]) expect(text, w).toContain(w);
    expect(new Set(icons(html)).size).toBe(icons(html).length);
    expect(icons(html).length).toBeGreaterThan(8);
    // the effort changes right there, on the app's own levels
    expect(html).toMatch(/role="radiogroup" aria-label="Effort"/);
    expect(text).toContain("Low|Medium|High|Extra|Max");
    expect(html).toMatch(/aria-checked="true"[^>]*>High</);
    // notifications moved into its settings
    expect(text).not.toMatch(/Notify|Notifications/);
  });

  it("claims nothing before it knows: no levels and no counts for an app that hasn't said", () => {
    const text = words(draw(null, { nodes: [mac({ harnesses: [], online: false })] }));
    expect(text).not.toContain("Effort");
    expect(text).not.toMatch(/\b0\b/);
    expect(text).toContain("MacBook Air is offline.");
    expect(text).toContain("See computers");
  });

  it("opens the effort levels when there are more than fit", () => {
    const many = mac({ harnesses: [{ id: "claude-code", version: "2", models: [{ id: "opus", label: "Opus" }], efforts: ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"] }] });
    const html = draw(null, { nodes: [many] });
    expect(html).not.toMatch(/aria-label="Effort"/);
    expect(words(html)).toContain("Effort|High");
  });

  it("shows a guest what's set, with nothing to change", () => {
    useStore.setState({ me: user("guest") } as never);
    const html = draw(null);
    expect(words(html)).not.toContain("|Edit|");
    expect(html).not.toMatch(/aria-label="Effort"/);
    expect(words(html)).toContain("Effort|High");
  });
});

describe("its settings", () => {
  it("has its places down the left, the app it runs on at the bottom, and the open one marked", () => {
    const html = draw("model");
    expect(words(html)).toContain("Personality|Thinking|Permissions|Knowledge|Computers|Notifications|Claude Code");
    expect(html).toMatch(/aria-current="page"[^>]*><svg[^>]*lucide-sparkles/);
    expect(html).toContain('aria-label="More for Scout"');
  });

  it("opens All settings on the first place on desktops, and on the list of places on phones", () => {
    expect(draw("more")).toMatch(/<h1>Personality<\/h1>/);
    const phone = draw("more", { desktop: false });
    expect(phone).toContain("as-nav");
    expect(phone).toMatch(/<div class="as-main" hidden="">/);
    // a place on a phone is its own page, without the list
    expect(draw("model", { desktop: false })).not.toContain("as-nav");
    expect(draw("model", { desktop: false })).toContain('aria-label="Back"');
  });

  it("shows the model in one row that opens them all, and a way into the app itself", () => {
    const html = draw("model");
    expect(html).toContain('aria-haspopup="menu" aria-expanded="false" aria-label="Model, Opus"');
    expect(words(html)).toContain("Everything else in Claude Code|Opens Claude Code itself, as Scout|Open its settings");
  });

  it("says why instead of a dead button when the app can't be opened", () => {
    const text = words(draw("model", { nodes: [mac({ online: false })] }));
    expect(text).toContain("Everything else in Claude Code|MacBook Air is offline");
    expect(text).not.toContain("Open its settings");
    expect(appBlock(scout, mac())).toBeNull();
    expect(appBlock(scout, mac({ mine: false, ownerName: "Sam" }))).toBe("Only Sam can open it, on MacBook Air");
    expect(appBlock({ ...scout, computerId: "vm", settings: { runIn: "computer" } }, mac())).toBe("It runs inside Scout's own computer");
    expect(appBlock({ ...scout, harness: "grok" }, mac())).toBe("Grok has no settings of its own to open");
    expect(appBlock({ ...scout, nodeId: null }, undefined)).toBe("It has no computer to run on yet");
  });

  it("shows values alone to people who can't change them, and says whose device holds it", () => {
    const theirs = mac({ mine: false, shared: false, ownerId: "u2", ownerName: "Sam" });
    for (const tab of ["settings", "model", "permissions"] as const) {
      const html = draw(tab, { nodes: [theirs] });
      expect(words(html), tab).toContain("Only Sam can change Scout, because it runs on MacBook Air.");
      const page = html.slice(html.indexOf('class="as-main"'));
      expect(page, tab).not.toMatch(/role="switch"|<select|<input|aria-pressed|role="radio"/);
    }
    // nothing to remove or connect either
    expect(words(draw("settings", { nodes: [theirs] }))).not.toContain("Remove Scout");
  });

  it("goes back from a page to the place it's in", () => {
    expect(draw("access")).toMatch(/aria-label="Back"[\s\S]*<h1>Who it answers<\/h1>/);
    expect(draw("harness")).toMatch(/<h1>Claude Code<\/h1>/);
    expect(draw("runs")).toMatch(/<h1>Recent work<\/h1>/);
    // off the "…": no place is marked
    expect(draw("runs")).not.toContain('aria-current="page"');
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
