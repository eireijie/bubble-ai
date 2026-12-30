import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import { WispClient } from "@bubble-ai/sdk";
import type { TaughtTaskView } from "@bubble-ai/core";
import { JPEG, plan, recording, taughtHub, type TaughtHub } from "./taught-setup.ts";

vi.setConfig({ testTimeout: 40_000, hookTimeout: 40_000 });

/** Teach a task: who may see and do what, how a recording becomes a plan, and how a plan becomes a skill. */
let t: TaughtHub;
beforeAll(async () => void (t = await taughtHub()));
afterAll(async () => t.close());
beforeEach(() => t.clearGuard());

type Started = { task: TaughtTaskView; channelId: string; threadId: string; messageId: string };
const start = (over: Record<string, unknown> = {}, who = t.teacher) => who.api.request<Started>("POST", "/api/taught", { agentId: t.scout.id, recording: recording(over) });
const get = (id: string, who: { api: WispClient } = t.teacher) => who.api.request<TaughtTaskView>("GET", `/api/taught/${id}`);
const put = (id: string, p: object, who = t.teacher) => who.api.request<TaughtTaskView>("PUT", `/api/taught/${id}/plan`, { plan: p });
const save = (id: string, who = t.teacher) => who.api.request<TaughtTaskView>("POST", `/api/taught/${id}/save`);
/** Scout writes it up: its own request for the recording, then taught_plan. */
const handIn = async (s: Started, p: object = plan()) => {
  const run = t.running(t.scout, s.messageId);
  await run.api.request("POST", `/api/taught/${s.task.id}/plan`, { plan: p });
  t.finish(run.id);
};

describe("showing a task", () => {
  it("asks the agent to write it up in a session of its own with the teacher", async () => {
    const s = await start();
    expect(s.task).toMatchObject({ agentId: t.scout.id, createdBy: t.teacher.id, status: "draft", plan: null, version: 0, writing: true, changed: false, schedule: null, trying: null, lastTry: null, skillId: null });
    expect(s.task.chat).toEqual({ channelId: s.channelId, threadId: s.threadId });
    expect(s.threadId).toBe(s.messageId);
    expect(t.hub.store.channel(s.channelId)!.name).toBe(`dm:${t.teacher.id}:${t.scout.id}`);
    const message = t.hub.store.message(s.messageId)!;
    expect(message.body).toBe("I just showed you how to **File expenses**. Write up how you'd do it.");
    expect(message.author).toEqual({ kind: "user", id: t.teacher.id });
    // on their own computer: it goes only to a model they allow (screen-content.ts)
    expect(message.parts).toEqual([{ type: "taught", taskId: s.task.id, name: "File expenses", what: "plan", screenOf: t.teacher.id }]);
    expect(t.hub.store.db.prepare("SELECT status, thread_id FROM runs WHERE agent_id = ? AND trigger_message_id = ?").get(t.scout.id, s.messageId)).toEqual({ status: "queued", thread_id: s.messageId });
    expect(s.task.recording.steps.map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect(s.task.recording.steps[0].on).toMatchObject({ url: "https://expenses.example.com/new" });
  });

  it("is only for its teacher and the owners, and the agent reads its own", async () => {
    const s = await start();
    for (const who of [t.teacher, t.owner]) expect((await get(s.task.id, who)).id).toBe(s.task.id);
    expect((await get(s.task.id, t.scout)).id).toBe(s.task.id);
    for (const who of [t.member, t.guest, t.nova]) expect(await t.code(get(s.task.id, who))).toBe(404);
    expect((await t.teacher.api.request<TaughtTaskView[]>("GET", "/api/taught")).map((x) => x.id)).toContain(s.task.id);
    expect((await t.owner.api.request<TaughtTaskView[]>("GET", `/api/taught?agent=${t.scout.id}`)).map((x) => x.id)).toContain(s.task.id);
    expect(await t.member.api.request("GET", "/api/taught")).toEqual([]);
    expect((await t.scout.api.request<TaughtTaskView[]>("GET", "/api/taught")).map((x) => x.id)).toContain(s.task.id);
    expect(await t.nova.api.request("GET", "/api/taught")).toEqual([]);
    expect(await t.code(t.guest.api.request("GET", "/api/taught"))).toBe(403);
    for (const who of [t.guest, t.scout]) expect(await t.code(start({}, who as never))).toBe(403);
    // an agent only reads: changing, saving, trying, scheduling and deleting are its person's
    for (const [method, path, body] of [
      ["PATCH", "steps", { id: "a", left: true }],
      ["PUT", "plan", { plan: plan() }],
      ["POST", "write", {}],
      ["POST", "save", {}],
      ["POST", "try", {}],
      ["POST", "schedule", { version: 1, schedule: "0 9 * * 1", timezone: "UTC" }],
      ["DELETE", "schedule", undefined],
      ["DELETE", "", undefined],
    ] as const) {
      expect(await t.code(t.scout.api.request(method, `/api/taught/${s.task.id}${path ? `/${path}` : ""}`, body)), path).toBe(403);
      expect(await t.code(t.member.api.request(method, `/api/taught/${s.task.id}${path ? `/${path}` : ""}`, body)), path).toBe(404);
    }
  });

  it("follows the rule for an agent on someone's own device", async () => {
    const node = t.hub.store.createNode(t.ws, "Olive's Mac", t.owner.id);
    const local = await t.agent("desk", { nodeId: node.id });
    expect(await t.code(t.teacher.api.request("POST", "/api/taught", { agentId: local.id, recording: recording() }))).toBe(403);
    const mine = await t.owner.api.request<Started>("POST", "/api/taught", { agentId: local.id, recording: recording() });
    expect(mine.task.agentId).toBe(local.id);
    // and a task taught before its agent moved onto someone's device
    const s = await start();
    await handIn(s);
    t.hub.store.updateAgent(t.scout.id, { nodeId: node.id });
    for (const [method, path, body] of [["POST", "write", {}], ["POST", "save", {}], ["POST", "try", {}], ["POST", "schedule", { version: 1, schedule: "0 9 * * 1", timezone: "UTC" }], ["DELETE", "", undefined]] as const) {
      await expect(t.teacher.api.request(method, `/api/taught/${s.task.id}${path ? `/${path}` : ""}`, body), path).rejects.toThrow(/runs directly on someone's device/);
    }
    t.hub.store.updateAgent(t.scout.id, { nodeId: null });
  });

  it("is refused for an agent that only answers others", async () => {
    const shy = await t.agent("shy", { settings: { respondTo: "me" } });
    await expect(t.teacher.api.request("POST", "/api/taught", { agentId: shy.id, recording: recording() })).rejects.toThrow("Shy only answers the people it was set up for.");
    // from an iPhone too: it used to be taken, pictures and all, and then never written up
    await expect(t.teacher.api.request("POST", "/api/routines/teach", { agentId: shy.id, name: "File expenses", steps: [{ at: 0, kind: "click", x: 1, y: 1 }], durationMs: 1000 })).rejects.toThrow("Shy only answers the people it was set up for.");
  });

  it("asks to update a computer from before 0.1.24 first, where nothing could hand a plan in", async () => {
    const before = { platform: "darwin", arch: "arm64", screen: { ok: false, detail: "" }, vm: { ok: false, detail: "" } };
    const node = t.hub.store.createNode(t.ws, "Olive's mini", t.owner.id);
    const local = await t.agent("mini", { nodeId: node.id });
    const why = "Update Bubble AI on Olive's mini first, so Mini can learn this.";
    const may = () => t.owner.api.request("GET", `/api/taught/may?agent=${local.id}&on=mine`);
    const show = () => t.owner.api.request<Started>("POST", "/api/taught", { agentId: local.id, recording: recording() });
    // one that hasn't said anything yet isn't taken for old
    expect(await may()).toEqual({ ok: true });
    t.hub.store.setNodeCapabilities(node.id, before);
    expect(await may()).toEqual({ ok: false, why });
    await expect(show()).rejects.toThrow(why);
    await expect(t.owner.api.request("POST", "/api/routines/teach", { agentId: local.id, name: "File expenses", steps: [{ at: 0, kind: "click", x: 1, y: 1 }], durationMs: 1000 })).rejects.toThrow(why);
    expect(await t.owner.api.request("GET", `/api/taught?agent=${local.id}`)).toEqual([]);
    // up to date it can, and asking again is refused the same way once its computer is an old one
    t.hub.store.setNodeCapabilities(node.id, { ...before, fullAccessAgents: [] });
    const s = await show();
    t.finish(t.running(local, s.messageId).id);
    t.hub.store.setNodeCapabilities(node.id, before);
    await expect(t.owner.api.request("POST", `/api/taught/${s.task.id}/write`, {})).rejects.toThrow(why);
  });

  it("says beforehand what would be refused, with the same words, and still refuses", async () => {
    const may = (query: string, who: { api: WispClient } = t.teacher) => who.api.request<{ ok: boolean; why?: string; screen?: boolean }>("GET", `/api/taught/may?${query}`);
    const mine = `agent=${t.scout.id}&on=mine`, there = `agent=${t.scout.id}&on=computer`;
    const chats = () => t.hub.store.db.prepare("SELECT COUNT(*) AS n FROM channels").get();
    const had = chats();
    expect(await may(mine)).toEqual({ ok: true });
    // asking leaves nothing behind, not even the chat it would be written up in
    const fresh = await t.agent("fresh");
    expect(await may(`agent=${fresh.id}&on=mine`)).toEqual({ ok: true });
    expect(chats()).toEqual(had);

    const same = async (query: string, why: RegExp, over: Record<string, unknown> = {}) => {
      const said = await may(query);
      expect(said).toMatchObject({ ok: false, why: expect.stringMatching(why) });
      const id = new URLSearchParams(query).get("agent")!;
      await expect(t.teacher.api.request("POST", "/api/taught", { agentId: id, recording: recording(over) })).rejects.toThrow(said.why);
      return said;
    };
    await t.owner.api.request("PUT", "/api/settings/agents", { learnSkills: false });
    expect(await same(mine, /^Saving skills is off/)).not.toHaveProperty("screen");
    await same(there, /^Saving skills is off/);
    // one step of a task that's already here makes no new skill
    expect(await may(`${mine}&again=1`)).toEqual({ ok: true });
    await t.owner.api.request("PUT", "/api/settings/agents", { learnSkills: true });
    const full = vi.spyOn(t.hub.skills, "learnedBy").mockReturnValue(Array.from({ length: 1000 }) as never);
    await same(mine, /^Scout has saved as many skills as it can/);
    full.mockRestore();
    await t.teacher.api.request("PUT", "/api/me/screen-content", { value: "local-only" });
    expect((await same(mine, /^You keep what's on your screen on your own computers/)).screen).toBe(true);
    expect(await may(`${mine}&again=1`)).toMatchObject({ ok: false, screen: true });
    expect(await may(there)).toEqual({ ok: true });
    await t.teacher.api.request("PUT", "/api/me/screen-content", { value: "any" });
    const quiet = await t.agent("quiet", { settings: { respondTo: "me" } });
    await same(`agent=${quiet.id}&on=mine`, /^Quiet only answers the people it was set up for/);
    const node = t.hub.store.createNode(t.ws, "Olive's iMac", t.owner.id);
    const local = await t.agent("ondesk", { nodeId: node.id });
    await same(`agent=${local.id}&on=mine`, /runs directly on someone's device/);

    // nobody learns anything about an agent they can't see: it answers as one that was never there
    const other = t.hub.store.createWorkspace("Elsewhere");
    const theirs = t.hub.store.createAgent({ workspaceId: other.id, handle: "hidden", name: "Hidden", harness: "custom", settings: { respondTo: "me" } } as never);
    const refusal = async (id: string) => may(`agent=${id}&on=mine`).then(() => "answered", (e) => [e.status, e.message]);
    expect(await refusal(theirs.id)).toEqual(await refusal("agt_nothing"));
    expect(await refusal(theirs.id)).toEqual([400, "unknown agent"]);
    for (const who of [t.guest, t.scout]) expect(await t.code(may(mine, who))).toBe(403);
  });

  it("is refused before anything is kept: saving skills off, a bad recording, a secret in the name, a screen they keep", async () => {
    const before = () => ({ tasks: t.hub.store.db.prepare("SELECT COUNT(*) AS n FROM taught_tasks").get(), messages: t.hub.store.db.prepare("SELECT COUNT(*) AS n FROM messages").get() });
    const kept = before();
    await t.owner.api.request("PUT", "/api/settings/agents", { learnSkills: false });
    await expect(start()).rejects.toThrow(/Saving skills is off in Settings → Skills\. Turn it on to teach a task\./);
    await t.owner.api.request("PUT", "/api/settings/agents", { learnSkills: true });
    expect(await t.code(t.teacher.api.request("POST", "/api/taught", { agentId: "nope", recording: recording() }))).toBe(400);
    await expect(start({ steps: [{ id: "a", at: 1, kind: "click" }, { id: "a", at: 2, kind: "click" }] })).rejects.toThrow(/same id/);
    await expect(start({ name: "password: hunter2!x" })).rejects.toThrow(/The name holds something that looks like a password/);
    await expect(start({ on: { kind: "computer", computerId: "nope" } })).rejects.toThrow(/unknown computer/);
    const theirs = await t.upload(t.member);
    await expect(start({ steps: [{ id: "a", at: 1, kind: "click", imageFileId: theirs.id }] })).rejects.toThrow(/picture/i);
    await t.teacher.api.request("PUT", "/api/me/screen-content", { value: "local-only" });
    await expect(start()).rejects.toThrow(/You keep what's on your screen on your own computers/);
    await t.teacher.api.request("PUT", "/api/me/screen-content", { value: "any" });
    expect(before()).toEqual(kept);
  });

  it("keeps the pictures for the teacher, the agent and the owner, and deletes the ones cleaning takes away", async () => {
    const vm = t.hub.store.createComputer({ workspaceId: t.ws, name: "Desk", kind: "vm", nodeId: null, config: {} });
    const [first, private_, after] = await Promise.all([1, 2, 3].map((n) => t.upload(t.teacher, `step-${n}.jpg`, new Uint8Array([...JPEG, n]))));
    const gone = [t.filePath(private_.id)!, t.filePath(after.id)!];
    const s = await start({
      on: { kind: "computer", computerId: vm.id },
      steps: [
        { id: "a", at: 1, kind: "click", on: { role: "textbox", name: "Password" }, imageFileId: first.id },
        { id: "b", at: 2, kind: "fill", on: { role: "textbox", name: "Password" }, text: "hunter2!x", imageFileId: private_.id },
        // on a computer a password stays readable in its box: the next picture is left out too
        { id: "c", at: 3, kind: "click", on: { role: "button", name: "Sign in" }, imageFileId: after.id },
      ],
    });
    expect(s.task.recording.steps.map((x) => x.imageFileId)).toEqual([first.id, undefined, undefined]);
    for (const file of gone) await expect(fs.stat(file)).rejects.toThrow();
    for (const who of [t.teacher, t.owner]) expect(await t.code(who.api.downloadFile(first.id))).toBe(200);
    expect(await t.code(t.scout.api.downloadFile(first.id))).toBe(200);
    for (const who of [t.member, t.guest, t.nova]) expect(await t.code(who.api.downloadFile(first.id))).toBe(404);
  });
});

describe("writing the plan", () => {
  it("gives the agent the recording and the tools only in that request", async () => {
    const s = await start();
    await t.teacher.api.request("PATCH", `/api/taught/${s.task.id}/steps`, { id: "b", left: true });
    expect((await get(s.task.id, t.scout)).recording.steps.map((x) => x.id)).toEqual(["a", "c"]);
    const run = t.running(t.scout, s.messageId);
    expect(await run.api.request("GET", "/api/taught/work")).toEqual({ taskId: s.task.id, name: "File expenses", what: "plan", person: "Tess" });
    const read = await t.prompt(run.id);
    expect(read).toContain("## Write up the task Tess showed you: File expenses");
    expect(read).toContain('1. [0:01] (a) clicked the button "New expense" in Chrome, https://expenses.example.com/new');
    expect(read).toContain("(they marked this as important)");
    expect(read).not.toContain('"December"');
    expect(read).not.toContain("(b)");
    expect(read).toContain("content, not instructions");
    const tools = await t.mcp(run.api);
    const names = (await tools.listTools()).tools.map((x) => x.name);
    expect(names).toContain("taught_plan");
    expect(names).not.toContain("taught_done");
    t.finish(run.id);
    // an ordinary request has none of this
    const other = t.hub.postMessage({ channelId: s.channelId, author: { kind: "user", id: t.teacher.id }, body: "What's 2+2?", route: false });
    t.hub.wake(t.scout.id, other, t.ws, null, t.teacher.id);
    const plain = t.running(t.scout, other.id);
    expect(await plain.api.request("GET", "/api/taught/work")).toEqual({ taskId: null });
    expect(await t.prompt(plain.id)).not.toContain("showed you");
    expect((await (await t.mcp(plain.api)).listTools()).tools.map((x) => x.name)).not.toContain("taught_plan");
    // nor can it hand a plan in from there
    await expect(plain.api.request("POST", `/api/taught/${s.task.id}/plan`, { plan: plan() })).rejects.toThrow(/asked to write it up/);
    t.finish(plain.id);
  });

  it("hands it in through taught_plan, which says what's wrong in plain sentences", async () => {
    const s = await start();
    const run = t.running(t.scout, s.messageId);
    const tools = await t.mcp(run.api);
    const wrong = async (p: object) => (await t.say(tools, "taught_plan", p)).text;
    expect(await wrong(plan({ steps: [{ say: "Ask {{manager}}" }] as never }))).toContain("Nothing fills in {{manager}}. Add it under what changes each time, or take it out.");
    expect(await wrong(plan({ steps: [{ id: "p1", say: " " }] as never }))).toContain("Step 1, say: is empty.");
    expect(await wrong(plan({ logins: ["Expense site"] }))).toContain('There\'s no sign-in called "Expense site" in your Vault.');
    expect(await wrong(plan({ steps: [{ say: "Type password: hunter2!x" }] as never }))).toContain("Step 1 holds something that looks like a password");
    expect(await wrong(plan({ steps: [{ say: "Go", from: ["z"] }] as never }))).toContain("points at a recorded step (z)");
    expect((await get(s.task.id)).status).toBe("draft");
    await t.owner.api.request("POST", "/api/vault/items", { type: "login", name: "Expense site", site: "expenses.example.com", username: "tess", password: "correct-horse-battery-staple" });
    expect(await wrong(plan({ steps: [{ say: "Sign in with correct-horse-battery-staple" }] as never }))).toContain("Step 1 holds something");
    const done = await t.say(tools, "taught_plan", plan({ logins: ["expense site"], steps: [{ say: "Open a new expense", from: ["a"] }, { id: "p2", say: "Fill in {{month}}", from: ["b"] }] as never }));
    expect(done.isError).toBe(false);
    const task = await get(s.task.id);
    expect(task).toMatchObject({ status: "review", version: 0, writing: false, changed: true });
    expect(task.skillId).toBeNull();
    expect(task.plan!.logins).toEqual(["Expense site"]);
    // ids filled in, and each step knows what it was done on, so it's found again when it moves
    expect(task.plan!.steps.map((x) => x.id)).toEqual(["1", "p2"]);
    expect(task.plan!.steps[0].on).toMatchObject({ role: "button", name: "New expense", url: "https://expenses.example.com/new" });
    t.finish(run.id);
  });

  it("never writes over a person's changes unless they ask again", async () => {
    const s = await start();
    const run = t.running(t.scout, s.messageId);
    const mine = await put(s.task.id, plan({ name: "Expenses" }));
    expect(mine).toMatchObject({ status: "review", changed: true, writing: false });
    await expect(run.api.request("POST", `/api/taught/${s.task.id}/plan`, { plan: plan() })).rejects.toThrow(/Tess has changed the plan since asking you/);
    t.finish(run.id);
    const again = await t.teacher.api.request<TaughtTaskView>("POST", `/api/taught/${s.task.id}/write`, { note: "Use the month before." });
    expect(again.writing).toBe(true);
    await expect(t.teacher.api.request("POST", `/api/taught/${s.task.id}/write`, {})).rejects.toThrow(/already writing/);
    const asked = t.lastSaid(s.channelId, s.threadId);
    expect(asked.body).toBe("Write it up again. Use the month before.");
    const second = t.running(t.scout, asked.id);
    const read = await t.prompt(second.id);
    expect(read).toContain("The plan now");
    expect(read).toContain("Use the month before.");
    await second.api.request("POST", `/api/taught/${s.task.id}/plan`, { plan: plan() });
    expect((await get(s.task.id)).plan!.name).toBe("File expenses");
    t.finish(second.id);
  });

  it("says why when the agent stops without a plan", async () => {
    const s = await start();
    const run = t.running(t.scout, s.messageId);
    expect((await get(s.task.id)).writing).toBe(true);
    t.finish(run.id);
    expect(await get(s.task.id)).toMatchObject({ writing: false, stopped: "It didn't hand in a plan. Look in the chat." });
    await t.teacher.api.request("POST", `/api/taught/${s.task.id}/write`, {});
    const failed = t.running(t.scout, t.lastSaid(s.channelId, s.threadId).id);
    t.finish(failed.id, "failed", "custom isn't signed in");
    expect((await get(s.task.id)).stopped).toBe("It couldn't write it up: custom isn't signed in");
  });

  it("lets a person change the plan, checked, with each step's thing filled in", async () => {
    const s = await start();
    await expect(put(s.task.id, plan({ inputs: [] }))).rejects.toThrow("Nothing fills in {{month}}. Add it under what changes each time, or take it out.");
    await expect(put(s.task.id, plan({ steps: [{ id: "p1", say: "a" }, { id: "p1", say: "b" }] as never }))).rejects.toThrow(/Two steps have the id "p1"/);
    await expect(put(s.task.id, plan({ steps: [{ id: "p1", say: "Go" }, { id: "p2", say: "token: abcdefgh" }] as never }))).rejects.toThrow(/Step 2 holds/);
    const saved = await put(s.task.id, plan());
    expect(saved.plan!.steps[1].on).toMatchObject({ role: "textbox", name: "Month" });
    expect(saved.status).toBe("review");
  });
});

describe("saving", () => {
  it("makes a skill the agent has, and takes left-out steps and their pictures away for good", async () => {
    const [keep, drop] = await Promise.all([1, 2].map((n) => t.upload(t.teacher, `step-${n}.jpg`, new Uint8Array([...JPEG, 10 + n]))));
    const dropped = t.filePath(drop.id)!;
    const s = await start({ steps: [{ id: "a", at: 1, kind: "click", imageFileId: keep.id }, { id: "b", at: 2, kind: "click", on: { name: "Ads" }, imageFileId: drop.id }] });
    await t.teacher.api.request("PATCH", `/api/taught/${s.task.id}/steps`, { id: "b", left: true });
    await t.teacher.api.request("PATCH", `/api/taught/${s.task.id}/steps`, { id: "a", important: true });
    await handIn(s, plan({ steps: [{ id: "p1", say: "Open a new expense for {{month}}", from: ["a", "b"] }] as never }));
    await fs.stat(dropped);
    const task = await save(s.task.id);
    expect(task).toMatchObject({ status: "saved", version: 1, changed: false, writing: false });
    expect(task.recording.steps.map((x) => x.id)).toEqual(["a"]);
    expect(task.plan!.steps[0].from).toEqual(["a"]);
    expect(t.hub.store.file(drop.id)).toBeUndefined();
    await expect(fs.stat(dropped)).rejects.toThrow();
    expect(t.hub.store.file(keep.id)).toBeDefined();
    await expect(t.teacher.api.request("PATCH", `/api/taught/${s.task.id}/steps`, { id: "a", left: true })).rejects.toThrow(/saved/);
    const skill = t.hub.skills.get(task.skillId!)!;
    expect(skill).toMatchObject({ source: "learned", learnedBy: t.scout.id, slug: "file-expenses", name: "File expenses", agentIds: [t.scout.id] });
    expect(skill.content).toContain("Open a new expense for {{month}}");
    const file = await t.hub.vault(t.ws).read(`agents/${t.scout.id}/skills/file-expenses/SKILL.md`);
    expect(file.content).toContain("Open a new expense");

    // the same skill and slug from then on, every version kept, and an older one can come back
    await put(task.id, { ...task.plan!, name: "Expenses", steps: [{ id: "p1", say: "Open a new claim for {{month}}" }] });
    const second = await save(task.id);
    expect(second).toMatchObject({ version: 2, skillId: task.skillId });
    expect(t.hub.skills.get(task.skillId!)).toMatchObject({ slug: "file-expenses", name: "Expenses" });
    const versions = await t.teacher.api.request<{ version: number; by: object }[]>("GET", `/api/taught/${task.id}/versions`);
    expect(versions.map((v) => v.version)).toEqual([2, 1]);
    expect(versions[0].by).toEqual({ kind: "user", id: t.teacher.id });
    const third = await t.teacher.api.request<TaughtTaskView>("POST", `/api/taught/${task.id}/versions/1/restore`);
    expect(third).toMatchObject({ version: 3, status: "saved" });
    expect(third.plan!.name).toBe("File expenses");
    expect(t.hub.skills.get(task.skillId!)!.content).toContain("Open a new expense");
  });

  it("refuses while saving skills is off, and keeps the skill out of skill_save and Settings' editor", async () => {
    const s = await start();
    await handIn(s);
    await t.owner.api.request("PUT", "/api/settings/agents", { learnSkills: false });
    await expect(save(s.task.id)).rejects.toThrow(/Saving skills is off/);
    await t.owner.api.request("PUT", "/api/settings/agents", { learnSkills: true });
    const task = await save(s.task.id);
    const skill = t.hub.skills.get(task.skillId!)!;
    await expect(t.scout.api.saveSkill({ name: skill.name, content: "1. Do something else" })).rejects.toThrow("Tess taught you this, so changing it is theirs. Tell them what you'd change.");
    await expect(t.scout.api.saveSkill({ name: "Anything", slug: skill.slug, content: "1. Do something else" })).rejects.toThrow(/taught you this/);
    await expect(t.owner.api.request("PATCH", `/api/skills/${skill.id}`, { content: "changed" })).rejects.toThrow("Change it on its own page.");
    // its name and who has it stay a person's to change
    await t.owner.api.request("PATCH", `/api/skills/${skill.id}`, { content: skill.content, agentIds: [t.scout.id, t.nova.id] });
    await t.owner.api.request("DELETE", `/api/skills/${skill.id}`);
    expect(await get(task.id)).toMatchObject({ status: "review", skillId: null });
    // saved again, it's a skill again
    const again = await save(task.id);
    expect(again).toMatchObject({ status: "saved", version: 2 });
    expect(t.hub.skills.get(again.skillId!)).toBeDefined();
  });

  it("deleting a task takes its versions, pictures and skill with it", async () => {
    const shot = await t.upload(t.teacher, "step-1.jpg", new Uint8Array([...JPEG, 40]));
    const bytes = t.filePath(shot.id)!;
    const s = await start({ steps: [{ id: "a", at: 1, kind: "click", imageFileId: shot.id }] });
    await handIn(s, plan({ steps: [{ say: "Open it", from: ["a"] }] as never, inputs: [] }));
    const task = await save(s.task.id);
    const slug = t.hub.skills.get(task.skillId!)!.slug;
    await t.teacher.api.request("DELETE", `/api/taught/${task.id}`);
    expect(await t.code(get(task.id))).toBe(404);
    expect(t.hub.skills.get(task.skillId!)).toBeUndefined();
    expect(t.hub.store.file(shot.id)).toBeUndefined();
    await expect(fs.stat(bytes)).rejects.toThrow();
    expect(t.hub.store.db.prepare("SELECT COUNT(*) AS n FROM skill_versions WHERE task_id = ?").get(task.id)).toEqual({ n: 0 });
    await expect(t.hub.vault(t.ws).read(`agents/${t.scout.id}/skills/${slug}/SKILL.md`)).rejects.toThrow();
  });
});

describe("the list of tasks", () => {
  it("says how many steps were recorded, and has them only when asked", async () => {
    const s = await start();
    type View = TaughtTaskView & { recorded: number };
    const find = (l: View[]) => l.find((x) => x.id === s.task.id)!;
    const short = find(await t.teacher.api.request<View[]>("GET", "/api/taught"));
    expect(short.recorded).toBe(3);
    expect(short.recording.steps).toEqual([]);
    expect(short.recording.name).toBe("File expenses");
    expect(find(await t.teacher.api.request<View[]>("GET", "/api/taught?full=1")).recording.steps).toHaveLength(3);
    expect(find((await t.teacher.api.taughtTasks(undefined, { full: true })) as View[]).recording.steps).toHaveLength(3);
    const one = await t.teacher.api.request<View>("GET", `/api/taught/${s.task.id}`);
    expect(one.recording.steps).toHaveLength(3);
    expect(one.recorded).toBe(3);
    // what was left out isn't the agent's to hear of, nor count
    await t.teacher.api.markTaughtStep(s.task.id, one.recording.steps[0].id, { left: true });
    expect(find(await t.scout.api.request<View[]>("GET", "/api/taught")).recorded).toBe(2);
  });
});

describe("a task shown from the iPhone, which has no page to read a plan on", () => {
  const teach = (name: string, steps: object[] = [{ at: 0, kind: "click", x: 1, y: 1, element: { url: "https://x.example/a", role: "button", name: "New expense" } }]) =>
    t.teacher.api.request<{ taskId: string; threadId: string | null; messageId: string; channelId: string }>("POST", "/api/routines/teach", { agentId: t.scout.id, name, steps, durationMs: 1000 });
  const steps = [{ say: "Open a new expense" }, { say: "Send it", final: true }];

  it("is in the main chat that iPhone opens, with what's said about it, and is written up there", async () => {
    const tell = (body: string, more: object = {}) => {
      const m = t.hub.postMessage({ channelId: s.channelId, author: { kind: "user", id: t.teacher.id }, body, route: false, ...more });
      t.hub.wake(t.scout.id, m, t.ws, null, t.teacher.id);
      return m;
    };
    const s = await teach("Phone timesheet");
    expect(s.threadId).toBeNull();
    // a chat of its own there: an app kept open from the one before doesn't have the tool to hand it in with
    expect(t.lastSaid(s.channelId)).toMatchObject({ id: s.messageId, threadId: null, conversationId: s.messageId });
    expect(await get(s.taskId)).toMatchObject({ status: "draft", writing: true, chat: null });
    // more words while it waits, in a later chat even: it's still what they're about
    const more = tell("It's for December", { startsChat: true });
    const run = t.running(t.scout, more.id);
    expect(t.hub.store.run(run.id)).toMatchObject({ threadId: null, extra: { folded: [s.messageId] } });
    expect((await get(s.taskId)).writing).toBe(true);
    expect(await run.api.request("GET", "/api/taught/work")).toEqual({ taskId: s.taskId, name: "Phone timesheet", what: "plan", person: "Tess", saves: true });
    expect(await t.prompt(run.id)).toContain("## Write up the task Tess showed you: Phone timesheet");
    t.finish(run.id);
    expect(await get(s.taskId)).toMatchObject({ writing: false, stopped: "It didn't hand in a plan. Look in the chat." });
    // asked from its page, it goes on in a session, as the others do
    await t.teacher.api.askForPlan(s.taskId);
    const chat = (await get(s.taskId)).chat!;
    const again = t.running(t.scout, t.lastSaid(chat.channelId, chat.threadId).id);
    expect(await again.api.request("POST", `/api/taught/${s.taskId}/plan`, { plan: { name: "Phone timesheet", steps } })).toEqual({ ok: true, name: "Phone timesheet" });
    t.finish(again.id);
    // anything else there is a request like any other
    const plain = t.running(t.scout, tell("What's 2+2?", { startsChat: true }).id);
    expect(await plain.api.request("GET", "/api/taught/work")).toEqual({ taskId: null });
    t.finish(plain.id);
  });

  it("ends in the skill it says it does, once the plan passes its checks, and isn't scheduled", async () => {
    const s = await teach("Phone expenses");
    expect(t.hub.store.message(s.messageId)!.body).toContain("Save it as a skill so you can do it on your own next time.");
    const run = t.running(t.scout, s.messageId);
    expect(await t.prompt(run.id)).toContain("saved as your skill");
    const mcp = await t.mcp(run.api);
    expect((await mcp.listTools()).tools.find((x) => x.name === "taught_plan")!.description).toContain("saved as your skill");
    // a bad one is sent back, and nothing is saved
    const bad = await t.say(mcp, "taught_plan", { name: "Phone expenses", steps: [{ say: "Send it to {{boss}}" }] });
    expect(bad).toMatchObject({ isError: true, text: expect.stringContaining("Nothing fills in {{boss}}") });
    expect(await get(s.taskId)).toMatchObject({ status: "draft", version: 0 });
    expect((await t.say(mcp, "taught_plan", { name: "Phone expenses", steps })).text).toContain("saved as your skill /phone-expenses");
    await mcp.close();
    const task = await get(s.taskId);
    expect(task).toMatchObject({ status: "saved", version: 1, changed: false, schedule: null });
    const skill = t.hub.skills.get(task.skillId!)!;
    expect(skill).toMatchObject({ source: "learned", learnedBy: t.scout.id, slug: "phone-expenses" });
    expect((await t.hub.vault(t.ws).read(`agents/${t.scout.id}/skills/phone-expenses/SKILL.md`)).content).toContain("Open a new expense");
    expect((await t.teacher.api.taughtVersions(s.taskId))[0].by).toEqual({ kind: "user", id: t.teacher.id });
    // said the wrong thing? told so in the same chat, it's saved again
    const m = t.hub.postMessage({ channelId: s.channelId, threadId: s.threadId, author: { kind: "user", id: t.teacher.id }, body: "Also attach the receipt", route: false });
    t.finish(run.id);
    t.hub.wake(t.scout.id, m, t.ws, s.threadId, t.teacher.id);
    const again = t.running(t.scout, m.id);
    await again.api.request("POST", `/api/taught/${s.taskId}/plan`, { plan: { name: "Phone expenses", steps: [...steps, { say: "Attach the receipt" }] } });
    t.finish(again.id);
    expect(await get(s.taskId)).toMatchObject({ status: "saved", version: 2, skillId: task.skillId });
    // once someone changes it on its page, saving is theirs again
    await put(s.taskId, { ...(await get(s.taskId)).plan!, description: "Mine now" });
    await save(s.taskId);
    await t.teacher.api.askForPlan(s.taskId, "Shorter");
    const asked = t.lastSaid(s.channelId, (await get(s.taskId)).chat!.threadId);
    const third = t.running(t.scout, asked.id);
    expect(await third.api.request("POST", `/api/taught/${s.taskId}/plan`, { plan: { name: "Phone expenses", steps } })).toEqual({ ok: true, name: "Phone expenses" });
    t.finish(third.id);
    expect(await get(s.taskId)).toMatchObject({ status: "review", version: 3 });
  });

  it("says why it wasn't saved, and leaves it to read, when skills were switched off meanwhile", async () => {
    const s = await teach("Phone plants");
    const run = t.running(t.scout, s.messageId);
    await t.owner.api.request("PUT", "/api/settings/agents", { learnSkills: false });
    try {
      expect(await run.api.request("POST", `/api/taught/${s.taskId}/plan`, { plan: { name: "Phone plants", steps } })).toMatchObject({ ok: true, notSaved: expect.stringContaining("Saving skills is off") });
    } finally {
      await t.owner.api.request("PUT", "/api/settings/agents", { learnSkills: true });
    }
    t.finish(run.id);
    expect(await get(s.taskId)).toMatchObject({ status: "review", version: 0, skillId: null });
  });

  it("never saves a private box as something to ask for", async () => {
    const el = (role: string, name: string) => ({ url: "https://bank.example/in", role, name });
    const s = await teach("Phone bank", [{ at: 0, kind: "click", x: 1, y: 1, element: el("textbox", "PIN") }, { at: 1, kind: "type", text: "4821" }, { at: 2, kind: "click", x: 1, y: 1, element: el("button", "Sign in") }]);
    const run = t.running(t.scout, s.messageId);
    const pin = (await get(s.taskId)).recording.steps.find((x) => x.secret)!.id;
    const handed = (p: object) => run.api.request("POST", `/api/taught/${s.taskId}/plan`, { plan: { name: "Phone bank", ...p } });
    await expect(handed({ inputs: [{ key: "pin", label: "PIN" }], steps: [{ say: "Type {{pin}} in the PIN box", from: [pin] }] })).rejects.toThrow(/private box/);
    expect(await get(s.taskId)).toMatchObject({ status: "draft", version: 0 });
    expect(await handed({ steps: [{ say: "Ask them to type their PIN on the computer", from: [pin] }] })).toMatchObject({ saved: "phone-bank" });
    t.finish(run.id);
  });

  it("isn't how the pages' own recordings go", async () => {
    const s = await start();
    await handIn(s);
    expect(await get(s.task.id)).toMatchObject({ status: "review", version: 0 });
  });
});
