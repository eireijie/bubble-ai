import { beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect, useState } from "react";
import { APPLE_DEFAULTS, type AppleMacStatus, type AppleView } from "@bubble-ai/core";
import { api, observeEvents } from "../../api.ts";
import { AppleSeg } from "../../components/AppleParts.tsx";
import { RemoveBtn, RemoveConfirm } from "../../components/MarketParts.tsx";
import { Button } from "../../components/ui.tsx";
import { markFeature, setFeatures } from "../../features.ts";
import { ApplePage, MacSheet, appleAgents, macAllows, needsPermission, panesToAsk, permissionState, speakValue } from "./apple.tsx";

const state = vi.hoisted(() => ({ role: "owner", apple: false }));
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useState: vi.fn(), useEffect: vi.fn(), useLayoutEffect: vi.fn() }));
vi.mock("../../api.ts", () => ({ api: vi.fn(), getToken: () => "t", observeEvents: vi.fn() }));
vi.mock("../../theme.ts", () => ({ motionReduced: () => false }));
vi.mock("../../features.ts", () => ({ useFeature: () => state.apple, setFeatures: vi.fn(async () => ({})), markFeature: vi.fn() }));
vi.mock("../../store.ts", () => ({ usePrefs: () => ({ clock: "24h" }), useStore: (select: (s: unknown) => unknown) => select({ me: { role: state.role, features: { apple: state.apple } }, agents: [] }) }));

const allowed: AppleMacStatus = { fullDiskAccess: "allowed", messagesControl: "allowed", contacts: "allowed", calendars: "allowed", reminders: "allowed", messagesSignedIn: true };
const view = (over: Partial<AppleView> = {}): AppleView => ({
  on: state.apple,
  settings: { ...APPLE_DEFAULTS, macNodeId: "mac1", levels: { messages: 2, contacts: 1, calendar: 2, reminders: 2, location: 1 } },
  macs: [{ nodeId: "mac1", name: "MacBook Pro", online: true, status: { ...allowed, reminders: "denied" } }],
  iphones: [{ id: "ph1", name: "iPhone", lastAt: new Date().toISOString() }],
  agents: [
    { id: "a1", name: "Harry", handle: "harry", role: "Business manager" },
    { id: "a2", name: "Nova", handle: "nova", role: null },
  ],
  ...over,
});

let states: any[];
function render(fn: () => any) {
  let index = 0;
  vi.mocked(useState).mockImplementation((initial?: unknown): [any, any] => {
    const current = index++;
    if (!(current in states)) states[current] = initial;
    return [
      states[current],
      (value: any) => {
        states[current] = typeof value === "function" ? value(states[current]) : value;
      },
    ];
  });
  return fn();
}
function findAll(node: any, predicate: (node: any) => boolean, out: any[] = []): any[] {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    node.forEach((n) => findAll(n, predicate, out));
    return out;
  }
  if (predicate(node)) out.push(node);
  findAll([node.props?.children, node.props?.right, node.props?.sub, node.props?.tile], predicate, out);
  return out;
}
const text = (node: any): string => (typeof node === "string" ? node : Array.isArray(node) ? node.map(text).join("") : node?.props ? text(node.props.children) : "");

beforeEach(() => {
  state.role = "owner";
  state.apple = false;
  vi.mocked(api).mockReset();
  vi.mocked(useEffect).mockReset();
  vi.mocked(observeEvents).mockReturnValue(vi.fn());
});

// ApplePage's state, in order: view, error, sheet, speak, more, busy, removing, asked
const page = (v: AppleView | null) => [v, null, null, null, false, false, false, false];

describe("Apple's page in the Marketplace", () => {
  it("loads from the hub (added or not) and refetches when Apple changes", async () => {
    states = [];
    vi.mocked(api).mockResolvedValue(view());
    render(() => ApplePage({}));
    vi.mocked(useEffect).mock.calls[0][0]();
    expect(api).toHaveBeenCalledWith("GET", "/api/apple");
    const listener = vi.mocked(observeEvents).mock.calls[0][0];
    listener({ type: "apple_changed" } as never);
    expect(api).toHaveBeenCalledTimes(2);
  });

  it("before Add: what it is, Through and Agents, and Add for owners, which adds it for every agent", async () => {
    states = page(view());
    const tree = render(() => ApplePage({}));
    expect(tree.props.children[0].props.line).toBe("iMessage and SMS, Contacts, Calendar, Reminders, Location");
    const add = findAll(tree, (n) => n.type === Button && text(n) === "Add");
    expect(add).toHaveLength(1);
    vi.mocked(api).mockResolvedValue(view());
    await add[0].props.onClick();
    expect(api).toHaveBeenCalledWith("POST", "/api/apple/add", {});
    expect(markFeature).toHaveBeenCalledWith("apple", true);
    state.role = "member";
    expect(findAll(render(() => ApplePage({})), (n) => n.type === Button && text(n) === "Add")).toHaveLength(0);
  });

  it("once added, lets owners change each app's level, and flags a missing Mac permission with Fix on the Mac", async () => {
    state.apple = true;
    states = page(view());
    const tree = render(() => ApplePage({}));
    expect(text(tree)).not.toContain("Only owners can change this.");
    const segs = findAll(tree, (n) => n.type === AppleSeg);
    expect(segs.map((s) => s.props.label)).toEqual(["Messages access", "Contacts access", "Calendar access", "Reminders access", "Location access"]);
    expect(segs.every((s) => !s.props.disabled)).toBe(true);
    expect(segs[4].props.options.map((o: any) => o[1])).toEqual(["Off", "When asked", "Asked and places"]);
    expect(text(tree)).toContain("iMessage and SMS · ");
    expect(text(tree)).toContain("Needs permission · ");
    const fix = findAll(tree, (n) => n.type === "button" && text(n) === "Fix on the Mac")[0];
    fix.props.onClick();
    expect(states[2]).toBe("mac1");

    vi.mocked(api).mockResolvedValue(view());
    segs[0].props.onChange(1);
    expect(api).toHaveBeenCalledWith("PUT", "/api/apple/settings", { levels: { messages: 1 } });
  });

  it("shows members the same page, read-only", () => {
    state.apple = true;
    state.role = "member";
    states = page(view());
    const tree = render(() => ApplePage({}));
    expect(text(tree)).toContain("Only owners can change this.");
    expect(findAll(tree, (n) => n.type === AppleSeg).every((s) => s.props.disabled)).toBe(true);
    expect(findAll(tree, (n) => n.type === "button" && text(n) === "Fix on the Mac")).toHaveLength(0);
    expect(findAll(tree, (n) => n.type === "button" && text(n) === "Use")).toHaveLength(0);
    expect(findAll(tree, (n) => n.type === RemoveBtn)).toHaveLength(0);
  });

  it("offers each other Mac to an owner, says All but the agents switched off, and asks before Remove", async () => {
    state.apple = true;
    const two = view({ macs: [...view().macs, { nodeId: "mac2", name: "Mac mini", online: false, status: null }], settings: { ...view().settings, offAgentIds: ["a2"] } });
    states = page(two);
    let tree = render(() => ApplePage({}));
    expect(findAll(tree, (n) => n.type === "button" && text(n) === "Use").map((b) => b.props["aria-label"])).toEqual(["Use Mac mini"]);
    expect(text(tree)).toContain("All but Nova");
    expect(findAll(tree, (n) => n.type === "a" && text(n) === "Nova")[0].props.href).toBe("#/agents/a2/apps");
    findAll(tree, (n) => n.type === RemoveBtn)[0].props.onClick();
    expect(states[6]).toBe(true);
    tree = render(() => ApplePage({}));
    const confirm = findAll(tree, (n) => n.type === RemoveConfirm)[0];
    expect(confirm.props.name).toBe("Apple");
    expect(confirm.props.body).toContain("Your choices come back if you add it again.");
    await confirm.props.onRemove();
    expect(setFeatures).toHaveBeenCalledWith({ apple: false });
  });
});

describe("Apple helpers", () => {
  it("counts a permission as missing only when the app is on and the Mac said no", () => {
    const status = { ...allowed, messagesControl: "not_asked" as const, contacts: "unknown" as const };
    expect(needsPermission("messages", 1, status)).toBe(false);
    expect(needsPermission("messages", 2, status)).toBe(true);
    expect(needsPermission("messages", 0, status)).toBe(false);
    expect(needsPermission("contacts", 1, status)).toBe(false);
    expect(needsPermission("reminders", 1, null)).toBe(false);
  });

  it("says how the Mac stands on each app, and what turning one on must ask for", () => {
    const status = { ...allowed, messagesControl: "not_asked" as const, contacts: "unknown" as const, reminders: "denied" as const };
    expect(permissionState("messages", 1, status)).toBe("allowed");
    expect(permissionState("messages", 2, status)).toBe("needed");
    expect(permissionState("contacts", 1, status)).toBe("unknown");
    expect(permissionState("calendar", 1, null)).toBe("unknown");
    expect(panesToAsk("messages", 2, status)).toEqual(["automation"]);
    expect(panesToAsk("messages", 1, null)).toEqual(["fullDiskAccess"]);
    expect(panesToAsk("calendar", 1, status)).toEqual([]);
    expect(macAllows(null)).toBe("Permissions not checked yet");
    expect(macAllows(allowed)).toBe("All Apple apps allowed");
    expect(macAllows(status)).toBe("Allowed: Full Disk Access, Calendars");
  });

  it("starts with every app off and every agent (new ones too) in", () => {
    expect(Object.values(APPLE_DEFAULTS.levels).every((l) => l === 0)).toBe(true);
    expect(APPLE_DEFAULTS.allAgents).toBe(true);
    expect(APPLE_DEFAULTS.offAgentIds).toEqual([]);
  });

  it("says who has Apple: everyone, everyone but a few, or a hand-picked few from before", () => {
    const agents = view().agents;
    expect(appleAgents(APPLE_DEFAULTS, agents)).toMatchObject({ all: true, listed: [] });
    expect(appleAgents({ ...APPLE_DEFAULTS, offAgentIds: ["a2"] }, agents)).toMatchObject({ all: true, listed: [agents[1]], using: [agents[0]] });
    expect(appleAgents({ ...APPLE_DEFAULTS, allAgents: false, agentIds: ["a1"] }, agents)).toMatchObject({ all: false, listed: [agents[0]] });
  });

  it("sums up each Speak up row", () => {
    // unanswered texts are off until the person turns them on
    expect(speakValue("unanswered", APPLE_DEFAULTS)).toBe("Off");
    const s = { ...APPLE_DEFAULTS, speakUp: { ...APPLE_DEFAULTS.speakUp, unanswered: true }, places: [{ id: "p1", name: "Home", latitude: 0, longitude: 0, radius: 100, arrive: true, leave: true }] };
    expect(speakValue("unanswered", s)).toBe("Anyone in Contacts");
    expect(speakValue("unanswered", { ...s, speakUp: { ...s.speakUp, unansweredFrom: ["Mom", "Sam"] } })).toBe("From 2 people");
    expect(speakValue("calendar", s)).toBe("On");
    expect(speakValue("places", s)).toBe("Home");
    expect(speakValue("reminders", { ...s, speakUp: { ...s.speakUp, reminders: false } })).toBe("Off");
  });
});

describe("Mac permissions sheet", () => {
  it("lists each permission with Open Settings for the ones not allowed, and polls while open", async () => {
    vi.useFakeTimers();
    states = [];
    const mac = view().macs[0];
    const onView = vi.fn();
    const tree = render(() => MacSheet({ mac, onView, onClose: vi.fn() }));
    expect(text(tree)).toContain("To read and search Messages");
    expect(text(tree)).toContain("To send texts you approve");
    expect(text(tree)).toContain("Messages needs this Mac signed in to your Apple Account.");
    const open = findAll(tree, (n) => text(n) === "Open Settings" && typeof n.props?.onClick === "function");
    expect(open).toHaveLength(1);

    vi.mocked(api).mockResolvedValue(view());
    const stop = vi.mocked(useEffect).mock.calls[0][0]() as () => void;
    expect(api).toHaveBeenCalledWith("POST", "/api/apple/mac/refresh");
    vi.advanceTimersByTime(3000);
    expect(api).toHaveBeenCalledTimes(2);
    stop();
    vi.advanceTimersByTime(9000);
    expect(api).toHaveBeenCalledTimes(2);

    await open[0].props.onClick();
    expect(api).toHaveBeenCalledWith("POST", "/api/apple/mac/permission", { pane: "reminders" });
    vi.useRealTimers();
  });
});
