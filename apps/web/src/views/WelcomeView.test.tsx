import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Agent, ModelConnection } from "@bubble-ai/core";
import { api } from "../api.ts";
import { askableOn, finishedSteps, firstRunAgent, makeFirstAgent, NO_NODE, welcomeScreen } from "./WelcomeView.tsx";
import { AgentStep, JOBS, nextLook, saveNamedAgent, shapeOf, suggestedName } from "./onboarding/AgentStep.tsx";
import { AIStep, checkAI, foundOn } from "./onboarding/AIStep.tsx";
import { AdvancedSetup } from "./onboarding/AdvancedSetup.tsx";
import { helloMessage, picksMessage, YoursStep, yoursInstructions } from "./onboarding/BubbleSetup.tsx";
import { AppleAppsStep, DeviceStep, deviceCan } from "./onboarding/DeviceSteps.tsx";
import { MAC_ACCESS_PAGES } from "./onboarding/MacAccess.tsx";
import { AwayStep, awayStepWanted, awayTicks } from "./onboarding/AwayStep.tsx";
import { CanStep, WhereStep } from "./onboarding/AdvancedSteps.tsx";
import { lookOf, pointAgentAt } from "./onboarding/firstAgent.ts";
import { TRACK } from "../components/SetupShell.tsx";
import { devicesLine, serverAddress, stepsFinished } from "../onboarding.ts";
import { loadAnswers } from "../onboardingV3.ts";
import { useStore } from "../store.ts";
import type { AccessInfo } from "../access.ts";
import type { DeviceInfo } from "../devices.ts";

vi.mock("../api.ts", () => ({ api: vi.fn() }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
// a static render reads a store's first state: read the current one, so a test can put an agent in it
vi.mock("../store.ts", async (original) => {
  const real = await original<typeof import("../store.ts")>();
  return { ...real, useStore: Object.assign((select: (s: unknown) => unknown) => select(real.useStore.getState()), real.useStore) };
});
const mem = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
beforeEach(() => mem.clear());
afterEach(() => vi.mocked(api).mockReset());
const device: DeviceInfo = { id: "mac", name: "My Mac", mine: true, online: true, agents: [], harnesses: [{ id: "codex", version: null }] };
const juno = { id: "a1", name: "Juno", handle: "juno", createdAt: "2026-11-01T00:00:00Z", settings: { role: "Keep my days on track", appearance: lookOf("#a98bf5", "classic"), createdBy: "u1" } } as unknown as Agent;

describe("the first run is three screens", () => {
  it("you, your agent, its AI", () => {
    expect([...TRACK]).toEqual(["You", "Your agent", "Its AI"]);
  });
  it("opens on Your agent, and on Its AI only once the agent exists", () => {
    expect(welcomeScreen(null, { intro: true, hasAgent: false })).toBe("agent");
    expect(welcomeScreen(null, { hasAgent: false })).toBe("agent");
    // even when Its AI was asked for: never without an agent
    expect(welcomeScreen("ai", { hasAgent: false })).toBe("agent");
    expect(welcomeScreen("ai", { intro: true, hasAgent: true })).toBe("ai");
    // coming back to finish setup with the agent made lands on its AI; "See the welcome again" starts at the agent
    expect(welcomeScreen(null, { hasAgent: true })).toBe("ai");
    expect(welcomeScreen(null, { intro: true, hasAgent: true })).toBe("agent");
    expect(welcomeScreen("agent", { hasAgent: true })).toBe("agent");
  });
  it("is about the agent it made, or the person's oldest one from another browser, never someone else's", () => {
    const mine = { ...juno, id: "a2", createdAt: "2026-11-02T00:00:00Z" };
    const theirs = { ...juno, id: "a3", createdAt: "2026-10-01T00:00:00Z", settings: { createdBy: "u2" } } as unknown as Agent;
    expect(firstRunAgent("a2", [juno, mine], "u1")?.id).toBe("a2");
    expect(firstRunAgent(null, [theirs, mine, juno], "u1")?.id).toBe("a1");
    expect(firstRunAgent(null, [theirs], "u1")).toBeUndefined();
    // one it made that was since removed is made again, not swapped for another
    expect(firstRunAgent("gone", [juno], "u1")).toBeUndefined();
  });
  it("marks the agent step done only when there is an agent", () => {
    expect(finishedSteps(false)).toEqual([]);
    // away from home is its own page now: never ticked off without being shown
    expect(finishedSteps(true)).toEqual(["address", "agent", "devices"]);
    expect(stepsFinished(false)).toEqual(["devices"]);
    expect(stepsFinished(true)).toEqual(["agent", "devices"]);
    expect(devicesLine(null)).not.toMatch(/Say hi/);
    expect(devicesLine("Juno")).toBe("Say hi to Juno from your phone too.");
  });
  it("Your agent: a blank name with a suggestion, six shapes, six colours, one button", () => {
    const look = lookOf("#a59bff", "classic");
    const html = renderToStaticMarkup(createElement(AgentStep, { workspaceId: "w1", person: "Sam Rivera", device, look, onLook: () => {}, onContinue: () => {} }));
    expect(html).toContain('placeholder="Juno"');
    expect(html).toContain("Name your agent");
    expect((html.match(/class="bub bub-small/g) ?? []).length).toBe(6);
    expect(html).toContain('data-ob-slot="176"');
    expect((html.match(/class="ob-swatch"/g) ?? []).length).toBe(6);
    expect(html).toContain("Continue");
    expect(html).not.toMatch(/Advanced|Simple/);
  });
  it("This computer: one page, its name to edit, what it allows, Allow and Not now", () => {
    const html = renderToStaticMarkup(createElement(DeviceStep, { name: "Juno", device: "Sam's MacBook", code: true, onAnswer: () => {} }));
    expect(html).toContain("Let Juno use this computer?");
    expect(html).toContain('value="Sam&#x27;s MacBook"');
    for (const t of ["Read and use your files", "Run code", "Allow", "Not now"]) expect(html).toContain(t);
    expect((html.match(/class="dv-tile/g) ?? []).length).toBe(1);
    expect(html).not.toMatch(/Add this device|Shared desktop|No screen/);
    // only what's true: nobody watches or controls this screen; working in your apps is done together, from the Mac app
    expect(html).not.toMatch(/See your screen|Do tasks for you/);
    expect(deviceCan({ apps: true, code: true }).map((d) => d.text)).toEqual(["Work in your apps with you", "Read and use your files", "Run code"]);
    expect(deviceCan({ apps: false, code: false }).map((d) => d.text)).toEqual(["Read and use your files"]);
  });
  it("macOS access: a page each, in order: your apps, microphone, notifications", () => {
    expect(MAC_ACCESS_PAGES.map((p) => p.id)).toEqual(["accessibility", "microphone", "notifications"]);
    expect(MAC_ACCESS_PAGES.map((p) => p.title("Juno"))).toEqual(["Work with Juno in your apps", "Turn on your microphone", "Get notified"]);
  });
  it("Apple apps on a Mac: Messages, Calendar, Reminders, Contacts, all picked", () => {
    const html = renderToStaticMarkup(createElement(AppleAppsStep, { name: "Juno", device: "Sam's MacBook", onDone: () => {} }));
    for (const t of ["Messages", "Calendar", "Reminders", "Contacts", "Add for Juno", "Skip"]) expect(html).toContain(t);
    expect((html.match(/aria-checked="true"/g) ?? []).length).toBe(4);
  });
  it("Simple: which AI first (owner, 2026-12-08: the model and the app are two choices), then which app runs it", () => {
    useStore.setState({ agents: [juno] });
    const html = renderToStaticMarkup(createElement(AIStep, { agentId: "a1", device, simple: true, onDone: () => {} }));
    expect(html).toContain("Choose a model");
    for (const ai of ["Claude", "ChatGPT", "Gemini", "Grok", "Mistral", "OpenRouter"]) expect(html).toContain(`>${ai}<`);
    expect(html.indexOf(">Claude<")).toBeLessThan(html.indexOf(">Gemini<"));
    // the apps come on the next page
    expect(html).not.toContain(">Claude Code<");
    expect(html).toContain("Set up later");
    useStore.setState({ agents: [] });
  });
  it("Advanced starts at the apps (each signs in on its own Connect page)", () => {
    useStore.setState({ agents: [juno] });
    const html = renderToStaticMarkup(createElement(AIStep, { agentId: "a1", device, onDone: () => {} }));
    expect(html).toContain("Choose a harness");
    expect(html).not.toContain("Choose a model");
    expect(html).toContain(">Claude Code<");
    useStore.setState({ agents: [] });
  });
  it("Advanced Connect: sign in with its maker's account, an API key or another AI; who it's signed in as", () => {
    useStore.setState({ agents: [juno] });
    const support = [
      { harness: "codex", provider: "openai", kind: "oauth" },
      { harness: "codex", provider: "openai", kind: "key" },
      { harness: "codex", provider: "custom", kind: "key" },
    ] as Parameters<typeof AdvancedSetup>[0]["support"];
    const chatgpt = { id: "c1", provider: "openai", kind: "oauth", label: "ChatGPT", account: "sam@example.com", plan: "Plus", mine: true, lastError: null, harnesses: ["codex"] } as unknown as ModelConnection;
    const html = renderToStaticMarkup(createElement(AdvancedSetup, { agentId: "a1", harness: "codex", device, connections: [chatgpt], support, reload: () => {}, onBack: () => {}, onDone: () => {} }));
    for (const t of [">Codex<", "Sign in with", ">ChatGPT<", ">API key<", ">Other<", "Signed in as", "sam@example.com · Plus", "Use another ChatGPT account", ">Continue<"]) expect(html).toContain(t);
    useStore.setState({ agents: [] });
  });
  it("Advanced Connect opens on what the agent already uses (its Ollama, not ChatGPT)", () => {
    const ollama = { id: "c2", provider: "custom", kind: "key", label: "Ollama", account: null, plan: null, mine: true, lastError: null, harnesses: ["codex"] } as unknown as ModelConnection;
    useStore.setState({ agents: [{ ...juno, harness: "codex", settings: { ...juno.settings, connectionId: "c2" } } as Agent] });
    const support = [
      { harness: "codex", provider: "openai", kind: "oauth" },
      { harness: "codex", provider: "custom", kind: "key" },
    ] as Parameters<typeof AdvancedSetup>[0]["support"];
    const html = renderToStaticMarkup(createElement(AdvancedSetup, { agentId: "a1", harness: "codex", device, connections: [ollama], support, reload: () => {}, onBack: () => {}, onDone: () => {} }));
    expect(html).toMatch(/aria-checked="true"[^>]*>Other</);
    expect(html).toContain(">Ollama<");
    useStore.setState({ agents: [] });
  });
  it("suggests a name that isn't the person's own or taken, and jobs to pick from", () => {
    expect(suggestedName("Sam")).toBe("Juno");
    expect(suggestedName("Juno Park")).toBe("Atlas");
    expect(suggestedName("Sam", ["juno", "Atlas"])).toBe("Pip");
    expect(JOBS).toContain("Help with my code");
    expect(JOBS.every((j) => j.length <= 60 && !j.endsWith("."))).toBe(true);
  });
  it("a click on the ghost always gives another colour and shape", () => {
    const look = lookOf("#a98bf5", "classic");
    for (const r of [0, 0.5, 0.999]) {
      const next = nextLook(look, () => r);
      expect(next.color).not.toBe(look.color);
      expect(next.shape).not.toBe(look.shape);
    }
  });
});

describe("the agent exists from Your agent on", () => {
  const shape = shapeOf(" Juno ", "Keep my days on track", lookOf("#3cc0a6", "round"), "Sam Rivera");
  it("is made when Your agent is continued, holding its hello until its AI is chosen", async () => {
    vi.mocked(api).mockResolvedValueOnce({ id: "a1" });
    const id = await saveNamedAgent({ workspaceId: "w1", existing: undefined, shape, harness: "claude-code", device, agents: [{ id: "x", handle: "juno" }] });
    expect(id).toBe("a1");
    expect(api).toHaveBeenCalledExactlyOnceWith(
      "POST",
      "/api/agents",
      expect.objectContaining({ name: "Juno", handle: "juno-2", harness: "claude-code", nodeId: "mac", useDefaults: true, greet: "later", settings: { appearance: shape.appearance, role: "Keep my days on track" } }),
    );
    expect(vi.mocked(api).mock.calls[0][2]).toMatchObject({ instructions: expect.stringContaining("You are Juno, Sam's agent in Bubble AI.") });
    // remembered, so Its AI and a reload are about this agent
    expect(loadAnswers("w1").agentId).toBe("a1");
  });
  it("is made with no computer connected yet, and installs nothing", async () => {
    vi.mocked(api).mockResolvedValueOnce({ id: "a1" });
    await saveNamedAgent({ workspaceId: "w1", existing: undefined, shape, harness: "claude-code", device: undefined, agents: [] });
    expect(api).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api).mock.calls[0][2]).not.toHaveProperty("nodeId");
  });
  it("doesn't move on, or remember an agent, when the hub won't make one", async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error("handle taken"));
    await expect(saveNamedAgent({ workspaceId: "w1", existing: undefined, shape, harness: "claude-code", device, agents: [] })).rejects.toThrow("handle taken");
    expect(loadAnswers("w1").agentId).toBeUndefined();
  });
  it("going back and changing the name or look updates the agent that was made", async () => {
    vi.mocked(api).mockResolvedValue({});
    const next = shapeOf("Atlas", "Help with my code", lookOf("#f2a04a", "tall"), "Sam");
    expect(await saveNamedAgent({ workspaceId: "w1", existing: juno, shape: next, harness: "claude-code", device, agents: [juno, { id: "x", handle: "atlas" }] })).toBe("a1");
    expect(api).toHaveBeenCalledExactlyOnceWith("PATCH", "/api/agents/a1", expect.objectContaining({ name: "Atlas", handle: "atlas-2", settings: { appearance: next.appearance, role: "Help with my code" } }));
  });
  it("changes nothing when nothing was changed", async () => {
    const same = shapeOf("Juno", "Keep my days on track", lookOf("#a98bf5", "classic"), "Sam");
    expect(await saveNamedAgent({ workspaceId: "w1", existing: juno, shape: same, harness: "claude-code", device, agents: [juno] })).toBe("a1");
    expect(api).not.toHaveBeenCalled();
  });
  it("Its AI points that same agent at what was chosen, installing a harness the device doesn't have", async () => {
    vi.mocked(api).mockResolvedValue({});
    await pointAgentAt({ id: "a1", name: "Juno", nodeId: "mac" }, device, "codex", "mc_1", []);
    expect(api).toHaveBeenCalledExactlyOnceWith("PATCH", "/api/agents/a1", { harness: "codex", settings: { connectionId: "mc_1" } });
    vi.mocked(api).mockClear();
    await pointAgentAt({ id: "a1", name: "Juno", nodeId: null }, device, "kimi", null, []);
    expect(api).toHaveBeenNthCalledWith(1, "POST", "/api/nodes/mac/install", { harness: "kimi" });
    expect(api).toHaveBeenLastCalledWith("PATCH", "/api/agents/a1", { harness: "kimi", nodeId: "mac", settings: { connectionId: null } });
  });
  it("gives it a computer of its own for an AI that only runs inside one", async () => {
    vi.mocked(api).mockResolvedValueOnce({ id: "vm1" }).mockResolvedValueOnce({});
    const vmOnly = { ...device, harnesses: [], capabilities: { vm: { ok: true } } } as unknown as DeviceInfo;
    await pointAgentAt({ id: "a1", name: "Juno", nodeId: "mac" }, vmOnly, "hermes", "mc_1", []);
    expect(api).toHaveBeenNthCalledWith(1, "POST", "/api/computers", expect.objectContaining({ kind: "vm", nodeId: "mac" }));
    expect(api).toHaveBeenLastCalledWith("PATCH", "/api/agents/a1", { harness: "hermes", nodeId: "mac", computerId: "vm1", settings: { runIn: "computer", connectionId: "mc_1" } });
  });
});

describe("a failed sign-in does not finish", () => {
  const io = (answers: (method: string, path: string) => unknown) => ({ api: vi.fn(async (m: string, p: string) => answers(m, p)) as never, wait: async () => {}, now: () => 0 });
  const o = { agentId: "a1", harness: "claude-code", connectionId: "mc_1", deviceName: "My Mac" };
  it("says the AI isn't signed in, in one line, and is not ready", async () => {
    const r = await checkAI(o, () => true, () => {}, io(() => ({ signedIn: false })));
    expect(r).toEqual({ ok: false, problem: "Claude Code isn't signed in on My Mac yet." });
  });
  it("is not ready when its first real run can't sign in, and asks to sign in again", async () => {
    const r = await checkAI(o, () => true, () => {}, io((m) => (m === "GET" ? { signedIn: true } : { status: "signin" })));
    expect(r).toEqual({ ok: false, problem: "Claude Code needs signing in again.", resign: "claude-code" });
  });
  it("is not ready when it never starts", async () => {
    let t = 0;
    const r = await checkAI(o, () => true, () => {}, { api: vi.fn(async () => ({ signedIn: null })) as never, wait: async () => void (t += 60_000), now: () => t });
    expect(r).toEqual({ ok: false, problem: "Claude Code took too long to start." });
  });
  it("is ready only once its hello has been said", async () => {
    const stages: string[] = [];
    let greets = 0;
    const r = await checkAI(o, () => true, (s) => stages.push(s), io((m) => (m === "GET" ? { signedIn: true } : { status: ++greets < 3 ? "writing" : "sent" })));
    expect(r).toEqual({ ok: true });
    expect(stages).toEqual(["signin", "hello"]);
    expect(greets).toBe(3);
  });
  it("isn't ready when Bubble AI had to say hello for it: says why, and only the first ask tries again", async () => {
    const asked: unknown[] = [];
    let greets = 0;
    const api = vi.fn(async (m: string, _p: string, body?: unknown) => (m === "GET" ? { signedIn: true } : (asked.push(body), ++greets < 2 ? { status: "writing" } : { status: "already", verified: false, problem: "Codex can't use gpt-9 with this account. Choose another model." })));
    const r = await checkAI(o, () => true, () => {}, { api: api as never, wait: async () => {}, now: () => 0 });
    expect(r).toEqual({ ok: false, problem: "Codex can't use gpt-9 with this account. Choose another model." });
    expect(asked).toEqual([{ retry: true }, { retry: false }]);
  });
  it("introduces the person once, even when they do it themselves", () => {
    expect(helloMessage("Juno", "Maya Fields", "I'm Maya. I run a bakery.")).toBe("Hi Juno. I'm Maya. I run a bakery.");
    expect(helloMessage("Juno", "Maya Fields", "my name’s maya and I bake")).toBe("Hi Juno. my name’s maya and I bake");
    expect(helloMessage("Juno", "Maya Fields", "I run a bakery.")).toBe("Hi Juno, I'm Maya. I run a bakery.");
    expect(helloMessage("Juno", "May", "I'm Maya's sister")).toBe("Hi Juno, I'm May. I'm Maya's sister");
    expect(helloMessage("Juno", "Zoë (QA)", "I'm Zoë, hi")).toBe("Hi Juno. I'm Zoë, hi");
  });
  it("says nothing once nobody is waiting", async () => {
    expect(await checkAI(o, () => false, () => {}, io(() => ({ signedIn: true })))).toBeNull();
  });
});

describe("what's already signed in", () => {
  const conn = (over: Partial<ModelConnection>) => ({ id: "mc1", provider: "anthropic", kind: "oauth", harnesses: ["claude-code"], mine: true, lastError: null, ...over }) as ModelConnection;
  it("prefers a connection Bubble AI keeps, then a harness signed in on the computer", () => {
    expect(foundOn(device, [conn({})])).toEqual({ harness: "claude-code", connectionId: "mc1" });
    const signedIn = { ...device, harnesses: [{ id: "codex", version: null, accounts: { default: true } }] } as DeviceInfo;
    expect(foundOn(signedIn, [])).toEqual({ harness: "codex", connectionId: null, share: true });
    expect(foundOn(device, [])).toBeNull();
    expect(foundOn(undefined, [])).toBeNull();
  });
  it("finds each AI's own sign-in, so ChatGPT uses Codex's even when Claude Code is signed in too", () => {
    const both = { ...device, harnesses: [{ id: "claude-code", version: null, accounts: { default: true } }, { id: "codex", version: null, accounts: { default: true } }] } as DeviceInfo;
    expect(foundOn(both, [])).toEqual({ harness: "claude-code", connectionId: null });
    expect(foundOn(both, [], "codex")).toEqual({ harness: "codex", connectionId: null, share: true });
    expect(foundOn(both, [conn({})], "codex")).toEqual({ harness: "codex", connectionId: null, share: true });
    expect(foundOn(device, [], "codex")).toBeNull();
  });
  it("offers to ask Claude Code or Codex only on your own computer, where they're installed, connected ones first", () => {
    const mac = { ...device, harnesses: [{ id: "claude-code", version: null }, { id: "codex", version: null }, { id: "hermes", version: null }] } as DeviceInfo;
    expect(askableOn(mac, [{ harness: "codex", connectionId: "mc2" }])).toEqual([
      { harness: "codex", nodeId: "mac", device: "My Mac" },
      { harness: "claude-code", nodeId: "mac", device: "My Mac" },
    ]);
    expect(askableOn({ ...mac, harnesses: [{ id: "hermes", version: null }] } as DeviceInfo, [])).toEqual([]);
    expect(askableOn({ ...mac, mine: false }, [{ harness: "claude-code", connectionId: "mc1" }])).toEqual([]);
  });
});

describe("server address", () => {
  const home = { origin: "http://localhost:4747", protocol: "http:", hostname: "localhost" };
  const info = (over: Partial<AccessInfo>) => ({ publicUrl: null, lan: ["http://192.168.1.20:4747"], tailscale: { funnel: false }, ...over }) as AccessInfo;
  it("is the Tailscale address once it's on, and says who can reach it", () => {
    const a = serverAddress(info({ publicUrl: "https://mac.example.ts.net" }), home);
    expect(a?.url).toBe("https://mac.example.ts.net");
    expect(a?.note).toContain("Any device on your Tailscale");
  });
  it("is the home address when staying at home, and says so", () => {
    const a = serverAddress(info({}), home);
    expect(a?.url).toBe("http://192.168.1.20:4747");
    expect(a?.note).toContain("home network");
  });
  it("is the page's own address on a cloud server", () => {
    expect(serverAddress(null, { origin: "https://wisp.example.com", protocol: "https:", hostname: "wisp.example.com" })?.url).toBe("https://wisp.example.com");
  });
});

describe("making an agent on a device", () => {
  it("keeps an installed harness on the device with its existing sign-in and a free handle", async () => {
    vi.mocked(api).mockResolvedValueOnce({ id: "agent" });
    await makeFirstAgent(device, "codex", "Atlas", [{ handle: "atlas" } as Agent], []);
    expect(api).toHaveBeenCalledExactlyOnceWith(
      "POST",
      "/api/agents",
      expect.objectContaining({ handle: "atlas-2", nodeId: "mac", useDefaults: true, settings: {} }),
    );
  });
  it("saves the look you gave your agent", async () => {
    vi.mocked(api).mockResolvedValueOnce({ id: "agent" });
    const appearance = { shape: "tall", color: "#e771ff", color2: "#ffd87c", eyes: "dots", cheeks: false, motion: "float" } as const;
    await makeFirstAgent(device, "codex", "Atlas", [], [], appearance);
    expect(api).toHaveBeenCalledExactlyOnceWith("POST", "/api/agents", expect.objectContaining({ settings: { appearance } }));
  });
  it("lets Bubble AI place an installed harness (the shared computer), without moving its sign-in", async () => {
    vi.mocked(api).mockResolvedValueOnce({ id: "agent" });
    const ready = { ...device, capabilities: { vm: { ok: true } } } as DeviceInfo;
    await makeFirstAgent(ready, "codex", "Atlas", [], []);
    expect(api).toHaveBeenCalledExactlyOnceWith("POST", "/api/agents", expect.objectContaining({ nodeId: "mac", useDefaults: true }));
  });
  it("puts the agent on the model connection Bubble AI keeps, so its first message needs no other sign-in", async () => {
    vi.mocked(api).mockResolvedValueOnce({ id: "agent" });
    await makeFirstAgent(device, "codex", "Atlas", [], [], undefined, "mc_1");
    expect(api).toHaveBeenCalledExactlyOnceWith("POST", "/api/agents", expect.objectContaining({ useDefaults: true, settings: { connectionId: "mc_1" } }));
  });
  it("gives an agent in its own computer the connection too", async () => {
    vi.mocked(api).mockResolvedValueOnce({ id: "vm1" }).mockResolvedValueOnce({ id: "agent" });
    const vmOnly = { ...device, harnesses: [], capabilities: { vm: { ok: true } } } as unknown as DeviceInfo;
    await makeFirstAgent(vmOnly, "hermes", "Atlas", [], [], undefined, "mc_1");
    expect(api).toHaveBeenLastCalledWith("POST", "/api/agents", expect.objectContaining({ computerId: "vm1", settings: { runIn: "computer", connectionId: "mc_1" } }));
  });
  it("installs a missing npm harness before creating its agent", async () => {
    vi.mocked(api).mockResolvedValue({});
    await makeFirstAgent(device, "kimi", "Atlas", [], []);
    expect(api).toHaveBeenNthCalledWith(1, "POST", "/api/nodes/mac/install", { harness: "kimi" });
    expect(api).toHaveBeenNthCalledWith(3, "POST", "/api/agents", expect.objectContaining({ harness: "kimi" }));
  });
  it("uses the harness inside a prepared computer without an unsupported device install", async () => {
    vi.mocked(api).mockResolvedValueOnce({ id: "vm" }).mockResolvedValueOnce({ id: "agent" });
    const ready = { ...device, capabilities: { vm: { ok: true } } } as DeviceInfo;
    await makeFirstAgent(ready, "hermes", "Atlas", [], []);
    expect(api).toHaveBeenNthCalledWith(1, "POST", "/api/computers", expect.objectContaining({ kind: "vm" }));
    expect(api).toHaveBeenNthCalledWith(2, "POST", "/api/agents", expect.objectContaining({ computerId: "vm", settings: { runIn: "computer" } }));
  });
  it("doesn't create a half-configured agent after installation fails", async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error("Install failed"));
    await expect(makeFirstAgent(device, "kimi", "Atlas", [], [])).rejects.toThrow("Install failed");
    expect(api).toHaveBeenCalledTimes(1);
  });
  it("recognises the device's missing Node.js message, and nothing else", () => {
    expect(NO_NODE.test("Node.js isn't installed on this computer, and Kimi is installed with it. Install Node.js from https://nodejs.org, then try again.")).toBe(true);
    expect(NO_NODE.test("npm can't write its global folder on Mac (permission denied). Install it there yourself: npm install -g kimi")).toBe(false);
    expect(NO_NODE.test("npm install -g kimi failed:\nnetwork")).toBe(false);
  });
  it("installs again on retry once Node.js is there", async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error("Node.js isn't installed on this computer, and Kimi is installed with it."));
    await expect(makeFirstAgent(device, "kimi", "Atlas", [], [])).rejects.toThrow("Node.js");
    vi.mocked(api).mockReset().mockResolvedValue({});
    await makeFirstAgent(device, "kimi", "Atlas", [], []);
    expect(api).toHaveBeenNthCalledWith(1, "POST", "/api/nodes/mac/install", { harness: "kimi" });
  });
});

describe("Introduce yourself: your first message", () => {
  it("is hello, then what you wrote, in your own words", () => {
    expect(helloMessage("Juno", "Sam Lee", "  I'm a nurse in Austin. ")).toBe("Hi Juno, I'm Sam. I'm a nurse in Austin.");
    expect(helloMessage("Juno", "", "")).toBe("Hi Juno.");
    expect(helloMessage("Juno", "Sam", "", true)).toBe("Hi Juno, I'm Sam. I also brought in what my other AI knows about me; it's in your memory.");
  });
  it("is the agent's one question and your answer box, nothing else", () => {
    const html = renderToStaticMarkup(createElement(YoursStep, { name: "Juno", about: "", onAbout: () => {}, onNext: () => {} }));
    expect(html).toContain("Introduce yourself to Juno");
    expect(html).toContain("who you are, what you do, and what you want to get done");
    expect(html).toContain("Not sure what to say?");
    expect(html).toContain("Send to Juno");
    for (const gone of ["I’d like help with", "Talk to me", "Check in", "Make it yours"]) expect(html).not.toContain(gone);
  });
});

describe("Use Bubble AI away from home", () => {
  const info = (state: AccessInfo["tailscale"]["state"], extra: Partial<AccessInfo> = {}, serving = false): AccessInfo =>
    ({ publicUrl: null, lan: [], download: "https://tailscale.com/download/mac", hubPlatform: "darwin", tailscale: { state, dnsName: "sam-mac.tail3e1.ts.net.", serving, funnel: false }, ...extra }) as AccessInfo;
  const home = { protocol: "http:", hostname: "127.0.0.1" };
  it("shows for the owner of a hub at home with no away address, and never for a cloud server", () => {
    expect(awayStepWanted({ owner: true, info: info("missing"), failed: false, loc: home })).toBe(true);
    expect(awayStepWanted({ owner: true, info: null, failed: false, loc: { protocol: "http:", hostname: "192.168.1.20" } })).toBe(true);
    expect(awayStepWanted({ owner: false, info: info("missing"), failed: false, loc: home })).toBe(false);
    // an older hub with no reach API
    expect(awayStepWanted({ owner: true, info: null, failed: true, loc: home })).toBe(false);
    // already on
    expect(awayStepWanted({ owner: true, info: info("running", { publicUrl: "https://sam-mac.tail3e1.ts.net" }, true), failed: false, loc: home })).toBe(false);
    // a cloud server opened at its public IP or a domain already has an address
    expect(awayStepWanted({ owner: true, info: info("missing"), failed: false, loc: { protocol: "http:", hostname: "203.0.113.9" } })).toBe(false);
    expect(awayStepWanted({ owner: true, info: info("missing"), failed: false, loc: { protocol: "https:", hostname: "bubble.example.com" } })).toBe(false);
  });
  it("ticks each part as Tailscale reports it", () => {
    expect(awayTicks(info("missing"))).toEqual({ installed: false, signedIn: false, on: false });
    expect(awayTicks(info("needs-login"))).toEqual({ installed: true, signedIn: false, on: false });
    expect(awayTicks(info("running"))).toEqual({ installed: true, signedIn: true, on: false });
    expect(awayTicks(info("running", { publicUrl: "https://sam-mac.tail3e1.ts.net" }, true))).toEqual({ installed: true, signedIn: true, on: true });
  });
  it("is one button for the next step, what Tailscale is, other ways in, and Not now", () => {
    const html = renderToStaticMarkup(createElement(AwayStep, { onDone: () => {} }));
    for (const t of ["Your phone", "Use it away from home", "Reach your agents from your phone, anywhere, with Tailscale.", "Looking for Tailscale", "What&#x27;s Tailscale?", "Use something else", "Not now"]) expect(html).toContain(t);
  });
  it("in Advanced, lists every way at once with no back link", () => {
    const html = renderToStaticMarkup(createElement(AwayStep, { onDone: () => {}, advanced: true }));
    for (const t of ["Use it away from home", "How your phone reaches your agents.", "Tailscale", "Cloudflare Tunnel", "I already have an address", "Not now"]) expect(html).toContain(t);
    expect(html).not.toContain("Other ways in");
    expect(html).not.toContain(">Tailscale</button>");
  });
});

describe("Introduce yourself: what the agent hears", () => {
  it("puts the picks and the about-you text in plain words", () => {
    expect(picksMessage(["days", "people"], "I'm a student and I work weekends.")).toBe("I'd like help keeping my days on track and remembering the people I care about. About me: I'm a student and I work weekends.");
    expect(picksMessage(["business"], "  ")).toBe("I'd like help running my business.");
    expect(picksMessage([], "")).toBe("I'm not sure yet what I'd like help with.");
  });
  it("puts the about-you text, the talk style and the check-ins in its instructions", () => {
    const s = yoursInstructions("Tony", "Yug Patel", ["days"], "short", "needed", "I love hiking");
    expect(s).toContain("keeping my days on track");
    expect(s).toContain('About Yug, in their words: "About me: I love hiking."');
    expect(s).toContain("Keep messages short");
    expect(s).toContain("Only message Yug when something matters.");
  });
});

describe("Advanced's own pages", () => {
  it("asks where it works, offering this computer only when there is one", () => {
    const html = renderToStaticMarkup(createElement(WhereStep, { name: "Juno", where: "shared", onWhere: () => {}, device: "Sam's Mac", onNext: () => {} }));
    for (const t of ["Where should Juno work?", "Shared desktop", "Sam&#x27;s Mac", "No screen"]) expect(html).toContain(t);
    expect(renderToStaticMarkup(createElement(WhereStep, { name: "Juno", where: "shared", onWhere: () => {}, device: null, onNext: () => {} }))).not.toContain("Only while it");
  });
  it("shows what each level does alone, and what asking looks like; Full Access warns in red", () => {
    const edit = renderToStaticMarkup(createElement(CanStep, { name: "Juno", access: "edit", onAccess: () => {}, onNext: () => {} }));
    expect(edit).toContain("Writes and edits files in its own folder");
    expect(edit).toContain("brew install ffmpeg");
    const full = renderToStaticMarkup(createElement(CanStep, { name: "Juno", access: "full", onAccess: () => {}, onNext: () => {} }));
    expect(full).toContain("Only where the computer allows full access");
    expect(full).not.toContain("When it asks");
    expect(full).toContain("Full Access");
    expect(full).toContain('role="alert"');
    expect(full).toContain("Continue with Full Access");
    expect(edit).not.toContain('role="alert"');
  });
});
