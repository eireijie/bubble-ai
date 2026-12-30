/** The way back through Simple setup's AI page, with the real react-dom over a page that's just enough for it (testDom.ts). */
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, ModelConnection } from "@bubble-ai/core";
import { fakePage, type PageElement } from "../testDom.ts";
import type { DeviceInfo } from "../../devices.ts";

const h = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("../../api.ts", () => ({ api: h.api, fileUrl: vi.fn(), uploadFile: vi.fn(), getToken: () => "token", observeEvents: () => () => {}, ApiError: class extends Error {} }));
vi.mock("../../theme.ts", () => ({ useIsDark: () => false, motionReduced: () => true, useMotionReduced: () => true, subscribeAppearance: () => () => {} }));
vi.mock("../../components/TerminalPane.tsx", () => ({ TerminalPane: () => null }));

const { body, document } = fakePage();
const { createRoot } = await import("react-dom/client");
const { useStore } = await import("../../store.ts");
const { AIStep } = await import("./AIStep.tsx");

const juno = { id: "a1", name: "Juno", handle: "juno", nodeId: "pc", harness: "codex", settings: {} } as unknown as Agent;
const claude = { id: "c1", provider: "anthropic", kind: "key", label: "Claude", mine: true, lastError: null, harnesses: ["claude-code", "opencode"] } as unknown as ModelConnection;
const support = [
  { harness: "claude-code", provider: "anthropic", kind: "key" },
  { harness: "opencode", provider: "anthropic", kind: "key" },
];

/** A request held until the test answers it. */
type Held = { path: string; done: (v: unknown) => void; fail: (e: Error) => void };
let held: Held[] = [];
let calls: string[] = [];
let connections: ModelConnection[] = [];
let holds: RegExp = /$^/;
let n = 0;
/** a computer of its own for each test: an install still running belongs to a computer */
let pc: DeviceInfo;

function answer(method: string, path: string): unknown {
  if (path === "/api/model-connections") return { connections };
  if (path === "/api/model-providers") return { support };
  if (path.startsWith("/api/model-connections/") && path.includes("/models")) return { models: [] };
  if (path.endsWith("/harness")) return { signedIn: true };
  if (path.endsWith("/greet")) return { status: "sent" };
  return method === "GET" ? [] : {};
}

let at: PageElement;
let root: ReturnType<typeof createRoot>;
const onDone = vi.fn();
const onBack = vi.fn();
const onBusy = vi.fn();

beforeEach(() => {
  held = [];
  calls = [];
  connections = [];
  holds = /$^/;
  pc = { id: `pc${++n}`, name: "Desk PC", mine: true, online: true, agents: [], harnesses: [] };
  h.api.mockImplementation((method: string, path: string) => {
    calls.push(`${method} ${path}`);
    if (holds.test(`${method} ${path}`)) return new Promise((done, fail) => held.push({ path, done, fail }));
    return Promise.resolve(answer(method, path));
  });
  useStore.setState({ agents: [juno], computers: [], channels: [{ id: "ch1", kind: "dm", name: "u1:a1" }] as never, refreshAgents: async () => {}, refreshComputers: async () => {}, refreshChannels: async () => {} } as never);
  at = document.createElement("div");
  body.appendChild(at);
  root = createRoot(at as never);
});
afterEach(async () => {
  await act(async () => root.unmount());
  body.removeChild(at);
  onDone.mockReset();
  onBack.mockReset();
  onBusy.mockReset();
});

const show = () => act(async () => root.render(<AIStep agentId="a1" device={pc} simple onDone={onDone} onBack={onBack} onBusy={onBusy} />));
const buttons = () => at.querySelectorAll("button");
const button = (text: string) => buttons().find((b) => b.textContent.startsWith(text)) as PageElement | undefined;
const press = async (text: string) => {
  const b = button(text);
  if (!b) throw new Error(`no "${text}" on: ${at.textContent}`);
  await act(async () => void (b as any).fire("click"));
};
const title = () => at.querySelector("h1")?.textContent;
const installs = () => calls.filter((c) => c.endsWith("/install"));
const settle = async (held: Held | undefined, v: unknown = {}) => act(async () => held!.done(v));

describe("Simple setup: a way back on every part of the AI page", () => {
  it("Choose a model has Back above it, with or without an app on the computer", async () => {
    await show();
    expect(title()).toBe("Choose a model");
    expect(buttons()[0].textContent).toBe("Back");
    await press("Back");
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("while an app installs: Harnesses leaves, and coming back joins the same install", async () => {
    connections = [claude];
    holds = /\/install$/;
    await show();
    await press("Claude");
    await press("OpenCode");
    expect(title()).toBe("Set up OpenCode");
    expect(at.textContent).toContain("Takes about a minute");
    await press("Harnesses");
    expect(title()).toBe("Choose a harness");
    expect(button("OpenCode")!.textContent).toContain("Installing");
    expect(onBusy).toHaveBeenLastCalledWith(false);
    await press("OpenCode");
    expect(at.textContent).toContain("Takes about a minute");
    expect(installs()).toHaveLength(1);
  });

  it("an install finishing or failing after the person left changes nothing on the page they're on", async () => {
    connections = [claude];
    holds = /\/install$/;
    await show();
    await press("Claude");
    await press("OpenCode");
    await press("Harnesses");
    await press("Claude Code");
    expect(installs()).toHaveLength(2);
    await act(async () => held[0].fail(new Error("npm broke")));
    expect(title()).toBe("Set up Claude Code");
    expect(at.textContent).not.toContain("npm broke");
    expect(at.textContent).toContain("Takes about a minute");
  });

  it("a failed install says why, with Try again and the way back", async () => {
    connections = [claude];
    holds = /\/install$/;
    await show();
    await press("Claude");
    await press("OpenCode");
    await act(async () => held[0].fail(new Error("npm broke")));
    expect(at.textContent).toContain("npm broke");
    expect(button("Harnesses")).toBeTruthy();
    expect(onBusy).toHaveBeenLastCalledWith(false);
  });

  it("while its first answer is awaited: Harnesses leaves, and the late answer doesn't jump forward", async () => {
    connections = [claude];
    pc.harnesses = [{ id: "opencode", version: null }];
    holds = /\/greet$/;
    await show();
    await press("Claude");
    await press("OpenCode");
    expect(at.textContent).toContain("Its first answer");
    await press("Harnesses");
    expect(title()).toBe("Choose a harness");
    expect(onBusy).toHaveBeenLastCalledWith(false);
    await settle(held[0], { status: "sent" });
    expect(onDone).not.toHaveBeenCalled();
    expect(title()).toBe("Choose a harness");
    // the same app again: a new run, and its answer counts
    await press("OpenCode");
    await settle(held[1], { status: "sent" });
    expect(onDone).toHaveBeenCalledWith("ch1");
  });

  it("left while its models are loading: nothing runs behind the person", async () => {
    connections = [claude];
    pc.harnesses = [{ id: "opencode", version: null }];
    holds = /\/models\?/;
    await show();
    await press("Claude");
    await press("OpenCode");
    await press("Harnesses");
    await settle(held[0], { models: [] });
    expect(calls.filter((c) => c.startsWith("PATCH") || c.endsWith("/greet"))).toEqual([]);
    expect(onDone).not.toHaveBeenCalled();
  });

  it("Back while Set up later is under way: it doesn't jump to the chat", async () => {
    holds = /\/greet$/;
    await show();
    await press("Set up later");
    await press("Back");
    await settle(held[0]);
    expect(onBack).toHaveBeenCalledOnce();
    expect(onDone).not.toHaveBeenCalled();
    expect(onBusy).toHaveBeenLastCalledWith(false);
  });
});
