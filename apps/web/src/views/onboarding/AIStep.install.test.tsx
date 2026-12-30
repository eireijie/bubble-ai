/** Simple setup installs a missing AI app by itself: the real react-dom over a page that's just enough for it (testDom.ts). */
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, ModelConnection } from "@bubble-ai/core";
import { fakePage, type PageElement } from "../testDom.ts";
import type { DeviceInfo } from "../../devices.ts";

const h = vi.hoisted(() => ({ api: vi.fn(), manual: new Set<string>() }));
vi.mock("../../api.ts", () => ({ api: h.api, fileUrl: vi.fn(), uploadFile: vi.fn(), getToken: () => "token", observeEvents: () => () => {}, ApiError: class extends Error {} }));
vi.mock("../../theme.ts", () => ({ useIsDark: () => false, motionReduced: () => true, useMotionReduced: () => true, subscribeAppearance: () => () => {} }));
vi.mock("../../components/TerminalPane.tsx", () => ({ TerminalPane: () => null }));
// every app has an installer today: `manual` stands in for one that doesn't
vi.mock("@bubble-ai/core", async (original) => {
  const core = await original<typeof import("@bubble-ai/core")>();
  return { ...core, oneTapInstall: (id: string) => !h.manual.has(id) && core.oneTapInstall(id) };
});

const { body, document } = fakePage();
const mem = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
const { createRoot } = await import("react-dom/client");
const { useStore } = await import("../../store.ts");
const { AIStep } = await import("./AIStep.tsx");

const juno = { id: "a1", name: "Juno", handle: "juno", harness: "codex", settings: {} } as unknown as Agent;
const conn = (provider: string, harnesses: string[], kind = "key", id = `c-${provider}`) => ({ id, provider, kind, label: provider === "custom" ? id : provider, mine: true, lastError: null, harnesses }) as unknown as ModelConnection;
const claude = conn("anthropic", ["claude-code", "opencode"]);
const support = [
  { harness: "claude-code", provider: "anthropic", kind: "key" },
  { harness: "claude-code", provider: "anthropic", kind: "oauth" },
  { harness: "opencode", provider: "anthropic", kind: "key" },
  { harness: "codex", provider: "openai", kind: "oauth" },
  { harness: "codex", provider: "openai", kind: "key" },
  { harness: "codex", provider: "custom", kind: "key" },
  { harness: "opencode", provider: "google", kind: "key" },
];

type Held = { path: string; done: (v: unknown) => void; fail: (e: Error) => void };
let held: Held[] = [];
let calls: string[] = [];
let connections: ModelConnection[] = [];
let models: { id: string; label: string }[] = [];
let holds: RegExp = /$^/;
let n = 0;
let pc: DeviceInfo;

function answer(method: string, path: string): unknown {
  if (path === "/api/model-connections") return { connections };
  if (path === "/api/model-providers") return { support };
  if (path.startsWith("/api/model-connections/") && path.includes("/models")) return { models };
  if (path === "/api/model-connections/login") return { id: "l1", status: "running", output: "" };
  if (path.endsWith("/harness")) return { signedIn: true };
  if (path.endsWith("/greet")) return { status: "sent" };
  return method === "GET" ? [] : {};
}

let at: PageElement;
let root: ReturnType<typeof createRoot> | null = null;
const onDone = vi.fn();

beforeEach(() => {
  held = [];
  calls = [];
  connections = [];
  models = [];
  holds = /$^/;
  mem.clear();
  h.manual.clear();
  pc = { id: `pc${++n}`, name: "Desk PC", mine: true, online: true, agents: [], harnesses: [] };
  h.api.mockImplementation((method: string, path: string) => {
    calls.push(`${method} ${path}`);
    if (holds.test(`${method} ${path}`)) return new Promise((done, fail) => held.push({ path, done, fail }));
    return Promise.resolve(answer(method, path));
  });
  useStore.setState({ me: { workspace: { id: "w1" } }, agents: [juno], computers: [], channels: [{ id: "ch1", kind: "dm", name: "u1:a1" }] as never, refreshAgents: async () => {}, refreshComputers: async () => {}, refreshChannels: async () => {} } as never);
});
const unmount = async () => {
  if (!root) return;
  await act(async () => root!.unmount());
  body.removeChild(at);
  root = null;
};
afterEach(async () => {
  await unmount();
  onDone.mockReset();
});

const show = (simple = true) =>
  act(async () => {
    if (!root) {
      at = document.createElement("div");
      body.appendChild(at);
      root = createRoot(at as never);
    }
    root.render(<AIStep agentId="a1" device={pc} simple={simple} onDone={onDone} onBack={() => {}} />);
  });
const button = (text: string) => at.querySelectorAll("button").find((b) => b.textContent.startsWith(text)) as PageElement | undefined;
const press = async (text: string) => {
  const b = button(text);
  if (!b) throw new Error(`no "${text}" on: ${at.textContent}`);
  await act(async () => void (b as any).fire("click"));
};
const title = () => at.querySelector("h1")?.textContent;
const installs = () => calls.filter((c) => c.endsWith("/install"));
const installed = () => calls.filter((c) => c.endsWith("/install")).length;

describe("Simple setup installs the AI app that's missing", () => {
  it("no app, AI connected: straight to its Set up page, installing on that computer, then on to ready", async () => {
    connections = [claude];
    models = [{ id: "claude-x", label: "Claude X" }];
    holds = /\/install$/;
    await show();
    await press("Claude");
    expect(title()).toBe("Set up Claude Code");
    expect(at.textContent).toContain("Install on Desk PC");
    expect(at.textContent).toContain("Takes about a minute");
    expect(installs()).toEqual([`POST /api/nodes/${pc.id}/install`]);
    await act(async () => held[0].done({}));
    expect(title()).toBe("Claude Code is ready");
  });

  it("one that fits is installed: Choose a harness, as before", async () => {
    connections = [claude];
    pc.harnesses = [{ id: "opencode", version: null }];
    await show();
    await press("Claude");
    expect(title()).toBe("Choose a harness");
    expect(installed()).toBe(0);
  });

  it("only one that doesn't fit is installed: the one that does gets installed", async () => {
    connections = [claude];
    pc.harnesses = [{ id: "codex", version: null }];
    holds = /\/install$/;
    await show();
    await press("Claude");
    expect(title()).toBe("Set up Claude Code");
    expect(installed()).toBe(1);
  });

  it("the best one can't be installed by Bubble AI: the next that can; none: Choose a harness", async () => {
    connections = [claude];
    h.manual.add("claude-code");
    holds = /\/install$/;
    await show();
    await press("Claude");
    expect(title()).toBe("Set up OpenCode");
    await unmount();
    h.manual.add("opencode");
    mem.clear();
    pc = { ...pc, id: `pc${++n}` };
    await show();
    await press("Claude");
    expect(title()).toBe("Choose a harness");
    expect(installed()).toBe(1);
  });

  it("back to Choose a harness, to the models and in again, or after a reload: it isn't started again", async () => {
    connections = [claude];
    holds = /\/install$/;
    await show();
    await press("Claude");
    await press("Harnesses");
    expect(title()).toBe("Choose a harness");
    await show(); // a re-render
    expect(title()).toBe("Choose a harness");
    await press("Claude"); // the "‹ Claude" link, to the models
    await press("Claude");
    expect(title()).toBe("Choose a harness");
    expect(installed()).toBe(1);
    await unmount(); // a reload, or leaving and coming back
    await show();
    await press("Claude");
    expect(title()).toBe("Choose a harness");
    expect(installed()).toBe(1);
  });

  it("a failed install says why, with Try again and the way back", async () => {
    connections = [claude];
    holds = /\/install$/;
    await show();
    await press("Claude");
    await act(async () => held[0].fail(new Error("npm broke")));
    expect(at.textContent).toContain("npm broke");
    expect(button("Harnesses")).toBeTruthy();
    await press("Try again");
    expect(installed()).toBe(2);
  });

  it("no computer, somebody else's computer, or Advanced: nothing is installed by itself", async () => {
    connections = [claude];
    pc = { ...pc, mine: false, ownerName: "Riley" };
    await show();
    await press("Claude");
    expect(title()).toBe("Choose a harness");
    await unmount();
    pc = undefined as never;
    await show();
    await press("Claude");
    expect(title()).toBe("Choose a harness");
    await unmount();
    pc = { id: `pc${++n}`, name: "Desk PC", mine: true, online: true, agents: [], harnesses: [] };
    await show(false);
    expect(title()).toBe("Choose a harness");
    expect(installed()).toBe(0);
  });

  it("Set up later installs nothing", async () => {
    connections = [claude];
    await show();
    await press("Set up later");
    expect(installed()).toBe(0);
  });

  it("Other AI with several: nothing until one is chosen, then the app that runs it", async () => {
    connections = [conn("custom", ["codex"], "key", "Ollama"), conn("custom", ["codex"], "key", "DeepSeek")];
    holds = /\/install$/;
    await show();
    await press("Other AI");
    expect(installed()).toBe(0);
    await press("DeepSeek");
    expect(title()).toBe("Set up Codex");
    expect(installed()).toBe(1);
  });

  it("a sign-in already on the computer is used as before", async () => {
    pc.harnesses = [{ id: "codex", version: null, accounts: { default: true } }];
    await show();
    await press("ChatGPT");
    expect(title()).toBe("Choose a harness");
    expect(installed()).toBe(0);
  });

  it("not connected yet, and signing in needs the app: it's installed first, then signs in there", async () => {
    holds = /\/install$/;
    await show();
    await press("ChatGPT");
    expect(title()).toBe("Set up Codex");
    expect(calls).not.toContain("POST /api/model-connections/login");
    await act(async () => held[0].done({}));
    expect(calls).toContain("POST /api/model-connections/login");
    // its back link still leads to the apps that can run this AI
    await press("Harnesses");
    expect(title()).toBe("Choose a harness");
    expect(button("Codex")!.textContent).toContain("Installed");
  });

  it("installed for an AI not connected yet: it asks for that one, not another the app happens to run", async () => {
    connections = [conn("custom", ["codex"], "key", "Ollama")];
    holds = /\/install$/;
    await show();
    await press("ChatGPT");
    await act(async () => held[0].done({}));
    expect(button("Use it")).toBeUndefined();
    expect(calls).toContain("POST /api/model-connections/login");
  });

  it("not connected, an AI that takes only a key: its Connect page first, as before", async () => {
    await show();
    await press("Gemini");
    expect(title()).toBe("Connect Gemini");
    expect(installed()).toBe(0);
  });
});
