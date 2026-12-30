import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { HarnessAdapter, RunInput } from "@bubble-ai/adapters";
import { WispClient } from "@bubble-ai/sdk";
import { NodeDaemon } from "../../node/src/daemon.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";
import { SETUP_REPLIES, dropRepeatedEnd, greetNewAgent, greetingPrompt, greetingText, recordSetupStep, setupNotePath } from "../src/greeting.ts";

let dir: string;
let close: () => Promise<void>;
let daemon: NodeDaemon;
let owner: WispClient;
let hub: Hub;
let url: string;
let nodeId: string;
let me: string;
const calls: RunInput[] = [];
/** what the fake harness does with a message; throwing makes the run fail */
let onReply: (agent: WispClient, input: RunInput) => Promise<string> = async () => "Got it. Next question?";

const fake: HarnessAdapter = {
  id: "claude-code",
  label: "Fake",
  binary: "true",
  async run(input, onEvent) {
    calls.push(input);
    onEvent({ type: "session", id: `sess-${calls.length}` });
    const agent = new WispClient({ url: input.mcp!.env.BUBBLE_URL, token: input.mcp!.env.BUBBLE_TOKEN });
    return { finalText: await onReply(agent, input), sessionId: `sess-${calls.length}` };
  },
};

const waitFor = async <T>(fn: () => Promise<T | undefined> | T | undefined, ms = 15_000): Promise<T> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out");
};

const idle = () => waitFor(() => !hub.store.db.prepare("SELECT 1 FROM runs WHERE status IN ('queued','running')").get() || undefined);
const dmOf = (agentId: string) => hub.store.dmChannel(hub.store.agent(agentId)!.workspaceId, me, agentId);
const said = (agentId: string) => hub.store.messages(dmOf(agentId).id).filter((m) => m.body);
const setupOf = (agentId: string) => hub.store.agent(agentId)!.settings.setup!;
const make = async (handle: string, extra: Record<string, unknown> = {}) => (await owner.request<{ id: string }>("POST", "/api/agents", { handle, name: handle[0].toUpperCase() + handle.slice(1), harness: "claude-code", nodeId, ...extra })).id;
/** Send a reply and wait for the agent's run on it, never mistaking the last run for this one. */
const answer = async (agentId: string, text: string) => {
  const before = calls.length;
  await owner.send(dmOf(agentId).id, text);
  await waitFor(() => calls.length > before || undefined);
  await idle();
  return calls.at(-1)!.prompt;
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-greeting-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  hub.push.send = async () => {};
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  const { node, token } = await owner.request("POST", "/api/nodes", { name: "box" });
  nodeId = node.id;
  me = (hub.store.db.prepare("SELECT id FROM users").get() as { id: string }).id;
  hub.store.setPrefs(me, { experience: "advanced" });
  daemon = new NodeDaemon({ hub: url, token, name: "box", dir: path.join(dir, "node") }, () => {}, { "claude-code": fake });
  daemon.start();
  await waitFor(async () => (await owner.request<{ id: string; online: boolean }[]>("GET", "/api/nodes")).find((n) => n.online));
});

afterAll(async () => {
  daemon?.stop();
  await close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe("a new agent speaks first", () => {
  it("says what it was made to do in its own words, not spliced into a template", () => {
    const agent = { name: "Pip", harness: "codex" };
    expect(greetingText(agent, null, "says pong")).toMatch(/^Hey, I'm Pip! I'm here to say pong\. What should I start on\?/);
    expect(greetingText(agent, null, "Engineer")).toMatch(/^Hey, I'm Pip! I'm your engineer\./);
    expect(greetingText(agent, null, "")).toMatch(/^Hey, I'm Pip! What would you like me to do\?/);
  });

  it("says hello in its own name in the DM without running the model", async () => {
    const before = calls.length;
    const id = await make("ada");
    const msgs = said(id);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].author).toEqual({ kind: "agent", id });
    expect(msgs[0].body).toMatch(/^Hey, I'm Ada! What would you like me to do\?/);
    expect(calls.length).toBe(before);
    const chats = await owner.request<{ id: string }[]>("GET", "/api/channels");
    expect(chats.some((c) => c.id === dmOf(id).id)).toBe(true);
    // what the person says at setup stays between them and the agent: only where its first chat is goes out
    await owner.send(dmOf(id).id, "Plan my week, my partner is Alex");
    await idle();
    const listed = (await owner.agents()).find((a) => a.id === id)!;
    expect(listed.settings.setup).toMatchObject({ channelId: dmOf(id).id, replies: [], steps: {} });
    expect(listed.settings.setup?.greetingId).toBe(msgs[0].id);
    expect(JSON.stringify(listed)).not.toContain("Alex");
  });

  it("never says hello twice", async () => {
    const id = await make("bo");
    expect(greetNewAgent(hub, hub.store.agent(id)!, me)).toBeNull();
    expect(said(id)).toHaveLength(1);
  });

  it("lets the agent lead: narrow the goal, take a role, list accounts, then wrap up with what it learned kept", async () => {
    const id = await make("cy");
    onReply = async (agent, input) => {
      const msg = input.prompt.slice(input.prompt.lastIndexOf("New message from"));
      if (msg.includes("\nAds")) return "Managing ads, social media posts, or both?";
      if (msg.includes("\nBoth")) {
        await agent.setupStep({ step: "goal", summary: "Manage ads and social posts" });
        return "I can be your business manager. Sound good?";
      }
      if (msg.includes("\nYes")) {
        await agent.setupStep({ step: "role", role: "Business manager" });
        return "Which accounts do you have: Google, Meta, Instagram?";
      }
      if (msg.includes("\nGoogle Ads and Instagram")) {
        await agent.setupStep({ step: "accounts", accounts: ["Google Ads", "Instagram"] });
        await agent.setupStep({ step: "signins", summary: "no computer yet" });
        await agent.setupStep({ step: "checkins", summary: "skipped" });
        await agent.setupStep({ step: "boundaries", summary: "Never post without asking" });
        await agent.setupStep({ step: "style", summary: "Short", done: true });
        return "Thanks. I can draft this week's posts now.";
      }
      return "ok";
    };
    let prompt = await answer(id, "Ads");
    expect(prompt).toContain("## Getting to know Me");
    expect(prompt).toContain("Still to do, in this order:");
    expect(prompt).toContain("narrow it");
    expect(prompt).toContain("Offer the role that fits");
    // no computer: it says so and offers to get one, instead of trying to open sites
    expect(prompt).toContain("You don't have a computer");
    expect(prompt).toContain("Agents → you → Computer");
    // watches only after a yes
    expect(prompt).toContain("Only after they say yes to watching, in the reply to that yes, list the accounts in setup_step watch");
    expect(said(id).at(-1)!.body).toBe("Managing ads, social media posts, or both?");

    await answer(id, "Both");
    expect(setupOf(id).steps.goal).toBe("Manage ads and social posts");
    prompt = await answer(id, "Yes");
    expect(prompt).toContain("- What they want: Manage ads and social posts");
    expect(hub.store.agent(id)!.settings.role).toBe("Business manager");

    // its new role reaches it once, with the next message, and stays in the chat from there
    prompt = await answer(id, "Google Ads and Instagram");
    expect(prompt).toContain("You are the workspace's Business manager.");
    const s = setupOf(id);
    expect(s).toMatchObject({ done: true, accounts: ["Google Ads", "Instagram"], replies: ["Ads", "Both", "Yes", "Google Ads and Instagram"] });
    expect(said(id).at(-1)!.body).toBe("Thanks. I can draft this week's posts now.");

    const note = await waitFor(async () => {
      const n = await hub.vault(hub.store.agent(id)!.workspaceId).read(setupNotePath(id)).catch(() => null);
      return n?.content.includes("Never post") ? n.content : undefined;
    });
    expect(note).toContain("- **My role:** Business manager");
    expect(note).toContain("- **Accounts:** Google Ads, Instagram");
    expect(note).toContain("- Google Ads and Instagram");

    // after setup: no more steps, but what came out of it stays with the agent
    onReply = async () => "On it.";
    prompt = await answer(id, "Ok go");
    expect(prompt).not.toContain("## Getting to know");
    expect(prompt).toContain("## What Me told you when you met");
    expect(prompt).toContain("- Ask first: Never post without asking");
    expect(prompt).not.toContain("You are the workspace's Business manager.");
    // and the tool says so if it's called again
    const { token } = await owner.request<{ token: string }>("POST", `/api/agents/${id}/token`);
    await expect(new WispClient({ url, token }).setupStep({ step: "style", summary: "x" })).rejects.toThrow(/already over/);
  });

  it("checks sign-ins in its computer's browser, asking first and using only the password manager", async () => {
    const id = await make("dee");
    const comp = hub.store.createComputer({ workspaceId: hub.store.agent(id)!.workspaceId, name: "Dee's desk", kind: "vm", nodeId, config: { cpus: 2, memoryGb: 4 }, status: "ready" });
    hub.store.updateAgent(id, { computerId: comp.id });
    // the computer isn't real, so look at the prompt the reply would get instead of running it
    const msg = hub.postMessage({ channelId: dmOf(id).id, author: { kind: "user", id: me }, body: "Help with my store", route: false });
    const prompt = await hub.buildPrompt(id, dmOf(id).id, null, msg.id);
    hub.store.updateAgent(id, { computerId: null });
    expect(prompt).toContain("open each account's site in your computer's browser");
    expect(prompt).toContain("ask first; change nothing until they say yes");
    expect(prompt).toContain("Sign in only with login_fill");
    expect(prompt).toContain("say they can in Passwords");
    expect(prompt).toContain("Never ask for a password in chat");
    expect(prompt).not.toContain("You don't have a computer");
  });

  it("starts watches for the accounts only in its reply to the person's yes", async () => {
    const id = await make("wren");
    const ws = hub.store.agent(id)!.workspaceId;
    const ads = { service: "browser" as const, label: "Google Ads", url: "https://ads.google.com", lookFor: "campaigns paused or over budget" };
    // not answering anyone (a background check, a stray call): refused
    const { token } = await owner.request<{ token: string }>("POST", `/api/agents/${id}/token`);
    await expect(new WispClient({ url, token }).setupStep({ watch: [ads] })).rejects.toThrow(/reply to their yes/);
    // answering another agent's message: refused too
    const bot = hub.postMessage({ channelId: dmOf(id).id, author: { kind: "agent", id }, body: "Want me to keep an eye on Google Ads?", route: false });
    expect(await recordSetupStep(hub, hub.store.agent(id)!, { watch: [ads] }, bot)).toEqual({ error: expect.stringMatching(/ask them first/) });
    expect(hub.watches.list(ws, { agentId: id })).toEqual([]);

    // a site Bubble AI can't read itself needs a computer: Bubble AI says why instead of pretending
    const yes = hub.postMessage({ channelId: dmOf(id).id, author: { kind: "user", id: me }, body: "Yes, watch them", route: false });
    let r = await recordSetupStep(hub, hub.store.agent(id)!, { watch: [ads] }, yes);
    expect(r).toMatchObject({ watched: [{ label: "Google Ads", watching: false, why: expect.stringMatching(/has no computer of its own to look at it in a browser/) }] });

    // with one, the yes starts the watch, once
    hub.watches.stop();
    const comp = hub.store.createComputer({ workspaceId: ws, name: "Kit's desk", kind: "vm", nodeId, config: { cpus: 2, memoryGb: 4 }, status: "ready" });
    hub.store.updateAgent(id, { computerId: comp.id });
    r = await recordSetupStep(hub, hub.store.agent(id)!, { step: "checkins", summary: "Mornings", watch: [ads] }, yes);
    expect(r).toMatchObject({ watched: [{ label: "Google Ads", watching: true }] });
    await recordSetupStep(hub, hub.store.agent(id)!, { watch: [ads] }, yes);
    const all = hub.watches.list(ws, { agentId: id });
    hub.store.updateAgent(id, { computerId: null });
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ service: "browser", userId: me, agentIds: [id], config: { url: "https://ads.google.com", lookFor: "campaigns paused or over budget" } });
    expect(setupOf(id).steps.checkins).toBe("Mornings; Watching Google Ads");
    for (const w of all) hub.watches.remove(w.id);
  });

  it("does the first task without forcing a setup questionnaire", async () => {
    const id = await make("tess");
    onReply = async () => "Here's your packing list.";
    const prompt = await answer(id, "make me a packing list as a file");
    expect(prompt).toContain("do that task first and record it as the goal");
    expect(prompt).toContain("Do not append an onboarding questionnaire");
    expect(prompt).toContain("at most three replies");
  });

  it("doesn't offer a role to an agent made for one", async () => {
    const id = await make("eli", { settings: { role: "Researcher" } });
    expect(setupOf(id).steps.role).toBe("Researcher");
    onReply = async () => "Which topics?";
    const prompt = await answer(id, "Competitors in the POS market");
    expect(prompt).toContain("as their Researcher");
    expect(prompt).not.toContain("Offer the role that fits");
  });

  it("doesn't carry on with the scripted questions when the model fails; Try again then works and clears the failure", async () => {
    const id = await make("fin");
    onReply = async () => {
      throw new Error("model overloaded");
    };
    await answer(id, "Plan my week");
    const dm = dmOf(id).id;
    const failure = () => hub.store.messages(dm).filter((m) => m.parts.some((p) => p.type === "run_failed"));
    await waitFor(() => (failure().length ? true : undefined));
    // no "Which accounts…" from Bubble AI on the agent's behalf, and the step isn't marked answered
    expect(said(id).map((m) => m.body)).not.toContain("Which accounts should I work with? For example Google, Meta or Instagram.");
    expect(setupOf(id).steps.goal).toBeUndefined();
    // Try again works: the old failure line and its button go away
    onReply = async () => "Got it.";
    const run = hub.store.messages(dm).flatMap((m) => m.parts).find((p) => p.type === "run_failed");
    const before = calls.length;
    await owner.request("POST", `/api/runs/${(run as { runId: string }).runId}/retry`);
    await waitFor(() => calls.length > before || undefined);
    await idle();
    await waitFor(() => (failure().length === 0 ? true : undefined));
    expect(said(id).at(-1)!.body).toBe("Got it.");
  });

  it("ends after a fixed number of the person's messages even if the agent never finishes it", async () => {
    const id = await make("gil");
    const s = setupOf(id);
    hub.store.updateAgent(id, { settings: { setup: { ...s, replies: Array.from({ length: SETUP_REPLIES }, (_, i) => `reply ${i}`) } } });
    onReply = async () => "ok";
    const prompt = await answer(id, "one more");
    expect(setupOf(id).done).toBe(true);
    expect(prompt).not.toContain("## Getting to know");
    expect(prompt).toContain('- "one more"');
  });

  it("keeps the setup in one chat across a quiet break", async () => {
    const id = await make("ike");
    const hello = said(id)[0];
    // the hello was three hours ago: long enough that a reply would normally start a fresh chat
    const earlier = new Date(Date.now() - 3 * 3600_000).toISOString();
    hub.store.db.prepare("UPDATE messages SET created_at = ? WHERE id = ?").run(earlier, hello.id);
    onReply = async () => "Got it. Which accounts?";
    const prompt = await answer(id, "Book my travel");
    const [, mine, reply] = said(id);
    expect(mine.conversationId).toBe(hello.conversationId);
    expect(reply.conversationId).toBe(hello.conversationId);
    expect(prompt).not.toContain("after a quiet break");
    expect(prompt).toContain("Hey, I'm Ike!");
    expect(prompt).toContain("## Getting to know Me");
  });

  it("asks for a sign-in first when Bubble AI knows the harness isn't signed in, with no error", async () => {
    const catalog = hub.store.nodeCatalog(nodeId);
    hub.store.db.prepare("UPDATE nodes SET catalog_json = ? WHERE id = ?").run(JSON.stringify([...catalog.filter((h) => h.harness !== "claude-code"), { ...(catalog.find((h) => h.harness === "claude-code") ?? { harness: "claude-code", models: [] }), accounts: { default: false } }]), nodeId);
    const id = await make("hal");
    const [hello] = said(id);
    expect(hello.body).toMatch(/^Hey, I'm Hal!/);
    expect(hello.body).toContain("needs to be signed in on box");
    expect(hello.body).toContain("Press Sign in in this chat");
    expect(hello.parts).toEqual([]);
    // the agent itself says so too, before anyone writes, so apps don't show it as ready
    const agents = await owner.request<{ id: string; signIn: unknown }[]>("GET", "/api/agents");
    expect(agents.find((a) => a.id === id)?.signIn).toEqual({ harness: "claude-code", where: "box", nodeId, computerId: null, account: "default" });
  });

  it("knows an agent in its own computer can't answer when its harness isn't signed in in there, whatever the device says", async () => {
    const id = await make("vic", { harness: "codex" });
    const ws = hub.store.agent(id)!.workspaceId;
    const comp = hub.store.createComputer({ workspaceId: ws, name: "Vic's computer", kind: "vm", nodeId, config: { cpus: 2, memoryGb: 4 }, status: "ready" });
    hub.store.updateAgent(id, { computerId: comp.id, settings: { runIn: "computer" } });
    // not listed yet: nobody can tell, so nothing is claimed
    expect(hub.signInNeeded(hub.store.agent(id)!)).toBeNull();
    hub.store.setComputerCatalog(nodeId, comp.id, [{ harness: "codex", version: "1", models: [], accounts: { default: false } } as never]);
    expect(hub.signInNeeded(hub.store.agent(id)!)).toEqual({ harness: "codex", where: "Vic's computer", nodeId, computerId: comp.id, account: "default" });
    // a model connection brings its own sign-in
    expect(hub.signInNeeded({ ...hub.store.agent(id)!, settings: { ...hub.store.agent(id)!.settings, connectionId: "mc_1" } })).toBeNull();
    hub.store.setComputerCatalog(nodeId, comp.id, [{ harness: "codex", version: "1", models: [], accounts: { default: true } } as never]);
    expect(hub.signInNeeded(hub.store.agent(id)!)).toBeNull();
    hub.store.updateAgent(id, { computerId: null });
  });

  it("greets whoever its maker works for when an agent makes one", async () => {
    const lead = await make("ian");
    const mate = await make("jo");
    const node = (agentId: string, isLead = false, x = 0) => ({ agentId, lead: isLead, x, y: 0 });
    await owner.request("POST", "/api/channels", { name: "crew", settings: { team: { nodes: [node(lead, true), node(mate, false, 240)], edges: [{ from: lead, to: mate }] } } });
    await owner.request("PUT", "/api/settings/agents", { leadsCreateAgents: true });
    const { token } = await owner.request<{ token: string }>("POST", `/api/agents/${lead}/token`);
    const made = await new WispClient({ url, token }).request<{ id: string }>("POST", "/api/agents/spawn", { name: "Scout", role: "Researcher" });
    const [hello] = said(made.id);
    expect(hello.body).toMatch(/^Hey, I'm Scout!/);
    expect(setupOf(made.id).steps.role).toBe("Researcher");
  });

  it("leaves agents another app runs to speak for themselves", async () => {
    const id = await make("ivy", { harness: "grok", nodeId: null });
    expect(said(id)).toEqual([]);
  });

  it("writes its own hello as one offer when it has notes, and keeps the plain hello without them", async () => {
    const id = await make("quill");
    const plain = await greetingPrompt(hub, id, me);
    expect(plain).toMatch(/one question about what to start on, asked once/);
    expect(plain).not.toMatch(/under 70 words/);
    await hub.vault(hub.store.agent(id)!.workspaceId).write(`agents/${id}/memories/notes.md`, "Sam is getting shop-web ready for the spring sale on March 3.", { name: "t", email: "t@t" }, "t");
    const known = await greetingPrompt(hub, id, me);
    expect(known).toMatch(/shop-web/);
    expect(known).toMatch(/never a list/);
    expect(known).toMatch(/yes\/no question/);
    expect(known).toMatch(/under 70 words/);
  });

  it("keeps a hello's repeated last sentence once", () => {
    expect(dropRepeatedEnd("Hi, I'm Juno. What should we start on?What should we start on?")).toBe("Hi, I'm Juno. What should we start on?");
    expect(dropRepeatedEnd("Want me to start? \nWant me to start?")).toBe("Want me to start?");
    expect(dropRepeatedEnd("Hi. Want me to start with today's?")).toBe("Hi. Want me to start with today's?");
  });
});

describe("a hello while the plan is used up", () => {
  it("is Bubble AI's plain one, without a run that would only fail", async () => {
    const make = async (handle: string) => {
      const id = (await owner.request<{ id: string }>("POST", "/api/agents", { handle, name: handle, harness: "claude-code", nodeId, greet: "later" })).id;
      await waitFor(async () => (await owner.agents()).find((a) => a.id === id && a.status === "online"));
      return hub.store.agent(id)!;
    };
    // signed in here, whatever earlier tests left behind: only the limit is in question
    const signIn = hub.signInNeeded.bind(hub);
    hub.signInNeeded = () => null;
    try {
      const limited = await make("limited");
      hub.limits.runFailed(limited, null, `Claude AI usage limit reached|${Math.floor(Date.now() / 1000) + 2 * 3600}`, me);
      const n = calls.length;
      const r = await owner.request<{ status: string }>("POST", `/api/agents/${limited.id}/greet`, {});
      expect(r.status).toBe("sent");
      await new Promise((x) => setTimeout(x, 200));
      expect(calls.length).toBe(n);
      expect(hub.store.messages(hub.store.dmChannel(limited.workspaceId, me, limited.id).id).some((m) => m.author.kind === "agent" && m.body)).toBe(true);
      // with the plan back, the next new agent writes its own
      hub.limits.runWorked(limited, null);
      const free = await make("unlimited");
      expect((await owner.request<{ status: string }>("POST", `/api/agents/${free.id}/greet`, {})).status).toBe("writing");
      await waitFor(() => calls.length > n || undefined);
    } finally {
      hub.signInNeeded = signIn;
    }
  });
});


describe("verified first conversation", () => {
  it("explores without inference or changing the configured model, device or account", async () => {
    const id = await make("explore-only", { greet: "later" });
    const before = hub.store.agent(id)!;
    const n = calls.length;
    expect(await owner.request("POST", `/api/agents/${id}/greet`, {offline:true})).toMatchObject({status:"sent",verified:false});
    await idle();
    expect(calls.length).toBe(n);
    expect(said(id)[0].body).toContain("Bubble’s welcome message");
    const after = hub.store.agent(id)!;
    expect([after.harness,after.model,after.nodeId,after.settings.connectionId]).toEqual([before.harness,before.model,before.nodeId,before.settings.connectionId]);
  });

  it("distinguishes a fallback welcome from a real reply, and retries without deleting chats", async () => {
    onReply = async () => { throw new Error("Synthetic inference failure"); };
    const id = await make("readiness-retry", { greet: "later" });
    const signIn = vi.spyOn(hub, "signInNeeded").mockReturnValue(null);
    await owner.request("POST", `/api/agents/${id}/greet`, {});
    await idle();
    // and says why, for whoever is setting it up
    expect(await owner.request("POST", `/api/agents/${id}/greet`, {})).toMatchObject({ status: "already", verified: false, problem: "Synthetic inference failure" });
    expect(said(id)).toHaveLength(1);
    onReply = async () => "Hello from a real test harness run";
    expect(await owner.request("POST", `/api/agents/${id}/greet`, { retry: true })).toMatchObject({ status: "writing", verified: false });
    await idle();
    const real = await owner.request<Record<string, unknown>>("POST", `/api/agents/${id}/greet`, {});
    expect(real).toMatchObject({ status: "already", verified: true });
    expect(real.problem).toBeUndefined();
    // one hello, its own: the stand-in made way
    expect(said(id).map((m) => m.body)).toEqual(["Hello from a real test harness run"]);
    hub.store.updateAgent(id, { model: "a-different-model" });
    expect(await owner.request("POST", `/api/agents/${id}/greet`, {})).toMatchObject({ verified: false });
    // once they've talked, trying again takes nothing away
    onReply = async () => { throw new Error("Synthetic inference failure"); };
    const talked = await make("readiness-talked", { greet: "later" });
    await owner.request("POST", `/api/agents/${talked}/greet`, {});
    await idle();
    onReply = async () => "Sure";
    await answer(talked, "Hi there");
    const before = said(talked).map((m) => m.body);
    await owner.request("POST", `/api/agents/${talked}/greet`, { retry: true });
    await idle();
    expect(said(talked).map((m) => m.body).slice(0, before.length)).toEqual(before);
    signIn.mockRestore();
  });
  it("keeps a Simple introduction to at most three replies", async () => {
    hub.store.setPrefs(me, { experience: "simple" });
    try {
      const id = await make("short-intro");
      onReply = async () => "Understood";
      for (const text of ["Help me plan", "Keep it short", "Ask before sending"]) await answer(id, text);
      expect(setupOf(id).done).toBe(true);
      expect(setupOf(id).replies).toHaveLength(3);
    } finally { hub.store.setPrefs(me, { experience: "advanced" }); }
  });
});
