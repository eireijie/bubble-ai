import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaughtTaskView, TaughtTryStarted } from "@bubble-ai/core";
import { plan, recording, taughtHub, type TaughtHub } from "./taught-setup.ts";

vi.setConfig({ testTimeout: 40_000, hookTimeout: 40_000 });

/** Trying a task before trusting it: what the agent gets, how it reports, and what counts as tried. */
let t: TaughtHub;
beforeAll(async () => void (t = await taughtHub()));
afterAll(async () => t.close());
beforeEach(() => t.clearGuard());

const get = (id: string) => t.teacher.api.request<TaughtTaskView>("GET", `/api/taught/${id}`);
const put = (id: string, p: object) => t.teacher.api.request<TaughtTaskView>("PUT", `/api/taught/${id}/plan`, { plan: p });
const save = (id: string) => t.teacher.api.request<TaughtTaskView>("POST", `/api/taught/${id}/save`);
const tryIt = (id: string, body: object = {}) => t.teacher.api.request<TaughtTryStarted>("POST", `/api/taught/${id}/try`, body);
/** A task with a plan, ready to try. */
const ready = async (p: object = plan()) => {
  const s = await t.teacher.api.request<{ task: TaughtTaskView; messageId: string; channelId: string }>("POST", "/api/taught", { agentId: t.scout.id, recording: recording() });
  const run = t.running(t.scout, s.messageId);
  await run.api.request("POST", `/api/taught/${s.task.id}/plan`, { plan: p });
  t.finish(run.id);
  return s.task.id;
};
const report = (ok: boolean, ids = ["p1", "p2", "p3"]) => ({ ok, steps: ids.map((id) => ({ id, ok, ...(ok ? {} : { why: "the button wasn't there" }) })) });

describe("a try on the agent's computer", () => {
  it("is asked in a session of its own, with the plan, and reported step by step", async () => {
    const id = await ready();
    const started = await tryIt(id, { inputs: { month: "March" } });
    expect(started).toMatchObject({ status: "running", threadId: started.messageId });
    expect(t.hub.store.message(started.messageId!)).toMatchObject({ body: "Try **File expenses**.", parts: [{ type: "taught", taskId: id, name: "File expenses", what: "try", tryId: started.tryId }] });
    expect((await get(id)).trying).toMatchObject({ id: started.tryId, step: null, status: "running" });
    const run = t.running(t.scout, started.messageId!);
    expect(await run.api.request("GET", "/api/taught/work")).toMatchObject({ taskId: id, what: "try", tryId: started.tryId });
    const read = await t.prompt(run.id);
    expect(read).toContain("## Try it now: File expenses");
    expect(read).toContain('This time: Month ({{month}}) = "March".');
    expect(read).toContain("1 = p1, 2 = p2, 3 = p3");
    expect(read).toContain("This can't be undone: say what it will do and get a yes first.");
    const tools = await t.mcp(run.api);
    expect((await tools.listTools()).tools.map((x) => x.name)).toContain("taught_done");
    expect((await t.say(tools, "taught_done", { ok: true, steps: [{ id: "zz", ok: true }] })).text).toContain('There\'s no step "zz" in that plan.');
    expect((await t.say(tools, "taught_done", report(true))).isError).toBe(false);
    t.finish(run.id);
    const task = await get(id);
    expect(task.trying).toBeNull();
    expect(task.lastTry).toMatchObject({ id: started.tryId, status: "worked", step: null });
    expect(task.tried).toMatchObject({ version: 0, ok: true, steps: [{ id: "p1", ok: true }, { id: "p2", ok: true }, { id: "p3", ok: true }] });
    await expect(run.api.request("POST", `/api/taught/${id}/tries/${started.tryId}/done`, report(true))).rejects.toThrow(/already over/);
  });

  it("asks for what it can't fill in, and takes only the choices", async () => {
    const id = await ready(plan({ inputs: [{ key: "month", label: "Month", usual: "last month" }, { key: "site", label: "Site", kind: "choice", choices: ["Maple Street", "Harbour"] }] as never, steps: [{ id: "p1", say: "File {{month}} for {{site}}" }] as never }));
    await expect(tryIt(id)).rejects.toThrow("Say what to use for Site.");
    await expect(tryIt(id, { inputs: { site: "Elm Road" } })).rejects.toThrow("Site has to be one of Maple Street, Harbour.");
    await expect(tryIt(id, { inputs: { site: "Harbour", day: "x" } })).rejects.toThrow(/Nothing called \{\{day\}\}/);
    await expect(tryIt(id, { step: "p9" })).rejects.toThrow(/no step like that/);
    await tryIt(id, { inputs: { site: "Harbour" }, step: "p1" });
  });

  it("is one at a time, and a try that stops without a report has failed", async () => {
    const id = await ready();
    const first = await tryIt(id);
    await expect(tryIt(id)).rejects.toThrow("It's already being tried.");
    const run = t.running(t.scout, first.messageId!);
    await expect(tryIt(id)).rejects.toThrow(/already being tried/);
    t.finish(run.id);
    expect(await get(id)).toMatchObject({ trying: null, lastTry: { status: "failed", note: "It stopped before saying how it went." }, tried: { ok: false } });
    await tryIt(id);
  });

  it("goes on over a yes asked on the way, which ends one request and starts another", async () => {
    const id = await ready();
    const started = await tryIt(id);
    const run = t.running(t.scout, started.messageId!);
    const approval = await run.api.request<{ id: string }>("POST", "/api/approvals", { summary: "Send the report to Sam?" });
    t.finish(run.id);
    expect((await get(id)).trying).toMatchObject({ status: "running" });
    await expect(tryIt(id)).rejects.toThrow(/already being tried/);
    await t.teacher.api.request("POST", `/api/approvals/${approval.id}/decide`, { approve: true });
    const card = t.hub.store.approvalCard({ id: approval.id, channelId: t.hub.store.approval(approval.id)!.channelId })!;
    const after = t.running(t.scout, card.id);
    expect(await after.api.request("GET", "/api/taught/work")).toMatchObject({ taskId: id, what: "try", tryId: started.tryId });
    const carried = await t.prompt(after.id);
    expect(carried).toContain("## Carry on trying: File expenses");
    expect(carried).not.toContain("## Try it now");
    await after.api.request("POST", `/api/taught/${id}/tries/${started.tryId}/done`, report(true));
    t.finish(after.id);
    expect(await get(id)).toMatchObject({ lastTry: { status: "worked" } });
  });

  it("goes on while they're asked to type something at its computer, and carries on when they hand it back", async () => {
    const id = await ready();
    const started = await tryIt(id);
    const run = t.running(t.scout, started.messageId!);
    expect(await t.prompt(run.id)).toMatch(/ask them with computer_ask_human to type it into that box/);
    const vm = t.hub.store.createComputer({ workspaceId: t.ws, name: "Desk", kind: "vm", nodeId: null, config: {} });
    const ask = (threadId: string | null) => t.hub.store.updateComputer(vm.id, { help: { agentId: t.scout.id, request: "Type the till PIN into its box", channelId: started.channelId, threadId, at: new Date().toISOString() } });
    ask(started.threadId!);
    // waiting for them isn't having failed
    await expect(run.api.request("POST", `/api/taught/${id}/tries/${started.tryId}/done`, { ok: false, steps: [] })).rejects.toThrow(/haven't handed it back yet/);
    t.finish(run.id);
    expect((await get(id)).trying).toMatchObject({ status: "running" });
    // something it asked for in another chat isn't this try waiting
    ask(null);
    expect((await get(id)).trying).toBeNull();
    ask(started.threadId!);
    // handed back: she says so in the same session, and the agent carries on
    t.hub.store.updateComputer(vm.id, { help: null });
    const back = await t.teacher.api.request<{ id: string }>("POST", `/api/channels/${started.channelId}/messages`, { body: "Done, it's in the box.", threadId: started.threadId });
    const after = t.running(t.scout, back.id);
    expect(await after.api.request("GET", "/api/taught/work")).toMatchObject({ taskId: id, what: "try", tryId: started.tryId });
    await after.api.request("POST", `/api/taught/${id}/tries/${started.tryId}/done`, report(true));
    t.finish(after.id);
    expect(await get(id)).toMatchObject({ trying: null, lastTry: { status: "worked" } });
  });

  it("counts for the plan that was tried: the version it's saved as, and not a plan changed since", async () => {
    const id = await ready();
    const started = await tryIt(id);
    const run = t.running(t.scout, started.messageId!);
    await run.api.request("POST", `/api/taught/${id}/tries/${started.tryId}/done`, report(true));
    t.finish(run.id);
    expect((await get(id)).tried).toMatchObject({ version: 0, ok: true });
    expect(await save(id)).toMatchObject({ version: 1, tried: { version: 1, ok: true } });
    const task = await get(id);
    // changed and not saved: what was tried isn't what's on the page
    expect((await put(id, { ...task.plan!, steps: task.plan!.steps.map((s) => (s.id === "p3" ? { ...s, say: "Send it to Sam" } : s)) })).tried).toBeUndefined();
    // saved as a new version: the try was of an earlier one
    expect(await save(id)).toMatchObject({ version: 2, tried: { version: 1, ok: true } });
    // one step tried again: the newest result for each step wins
    const one = await tryIt(id, { step: "p3" });
    const again = t.running(t.scout, one.messageId!);
    await again.api.request("POST", `/api/taught/${id}/tries/${one.tryId}/done`, report(false, ["p3"]));
    t.finish(again.id);
    expect(await get(id)).toMatchObject({ lastTry: { step: "p3", status: "failed" }, tried: { version: 2, ok: false, steps: [{ id: "p3", ok: false, why: "the button wasn't there" }] } });
  });
});

describe("after a try stopped", () => {
  const later = (threadId: string, body: string) => {
    const channelId = t.hub.store.message(threadId)!.channelId;
    const m = t.hub.postMessage({ channelId, threadId, author: { kind: "user", id: t.teacher.id }, body, route: false });
    t.hub.wake(t.scout.id, m, t.ws, threadId, t.teacher.id);
    return t.running(t.scout, m.id);
  };

  it("a message in its session carries it on without starting over, and a day later not at all", async () => {
    const id = await ready();
    const started = await tryIt(id);
    const run = t.running(t.scout, started.messageId!);
    t.finish(run.id);
    const next = later(started.threadId!, "Use the Harbour one.");
    expect(await t.prompt(next.id)).toContain("## Carry on trying: File expenses");
    expect((await get(id)).trying).toMatchObject({ id: started.tryId });
    t.finish(next.id);
    t.hub.store.db.prepare("UPDATE runs SET finished_at = ? WHERE id IN (?, ?)").run(new Date(Date.now() - 2 * 86_400_000).toISOString(), run.id, next.id);
    const days = later(started.threadId!, "thanks");
    expect(await t.prompt(days.id)).not.toContain("trying");
    expect(await days.api.request("GET", "/api/taught/work")).toEqual({ taskId: null });
    t.finish(days.id);
    expect((await get(id)).trying).toBeNull();
  });
});

describe("a try on your own computer", () => {
  const onMac = () => ready(plan({ runs: "mine" }));

  it("starts when you send its sentence yourself, in the chat where you're sharing", async () => {
    const id = await onMac();
    await expect(tryIt(id)).rejects.toThrow(/Open the chat where you're sharing your Mac/);
    const dm = t.hub.store.dmChannel(t.ws, t.teacher.id, t.scout.id).id;
    const other = t.hub.store.dmChannel(t.ws, t.member.id, t.scout.id).id;
    await expect(tryIt(id, { channelId: other })).rejects.toThrow(/isn't here/);
    const started = await tryIt(id, { channelId: dm });
    expect(started).toEqual({ tryId: started.tryId, status: "waiting", channelId: dm, say: 'Try "File expenses" with me now.' });
    expect(t.hub.store.messages(dm, { limit: 50 }).some((m) => m.body === started.say)).toBe(false);
    expect((await get(id)).trying).toMatchObject({ status: "waiting" });
    // a second ask replaces one that was never sent
    const again = await tryIt(id, { channelId: dm, step: "p2" });
    expect(again.say).toBe('Try step 2 of "File expenses" with me now.');
    const sent = await t.teacher.api.send(dm, again.say!);
    // and something else written right after is answered in the same go
    await t.teacher.api.send(dm, "thanks");
    const folded = t.hub.store.db.prepare("SELECT id FROM runs WHERE agent_id = ? AND channel_id = ? AND status = 'queued' ORDER BY created_at DESC LIMIT 1").get(t.scout.id, dm) as { id: string };
    t.hub.store.setRunStatus(folded.id, "running");
    const run = { id: folded.id, api: t.scout.api };
    const read = await t.prompt(run.id);
    expect(read).toContain("## Try it now: File expenses");
    expect(read).toContain("only step 2");
    expect((await get(id)).trying).toMatchObject({ id: again.tryId, status: "running", step: "p2" });
    const mine = t.hub.store.db.prepare("SELECT message_id, run_id FROM taught_tries WHERE id = ?").get(again.tryId);
    expect(mine).toEqual({ message_id: sent.id, run_id: folded.id });
    t.finish(folded.id);
    expect(await get(id)).toMatchObject({ trying: null, lastTry: { status: "failed", note: "It stopped before saying how it went." } });
  });

  it("is reported like any other, and someone else's words or a stale sentence don't start it", async () => {
    const id = await onMac();
    const dm = t.hub.store.dmChannel(t.ws, t.teacher.id, t.scout.id).id;
    const started = await tryIt(id, { channelId: dm });
    // the owner saying it isn't the teacher asking
    await t.owner.api.send(dm, started.say!);
    expect((await get(id)).trying).toMatchObject({ status: "waiting" });
    t.hub.store.db.prepare("UPDATE taught_tries SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 2 * 3_600_000).toISOString(), started.tryId);
    await t.teacher.api.send(dm, started.say!);
    expect(await get(id)).toMatchObject({ trying: null, lastTry: null });
    const fresh = await tryIt(id, { channelId: dm });
    const sent = await t.teacher.api.send(dm, fresh.say!);
    const run = t.running(t.scout, sent.id);
    expect(await run.api.request("GET", "/api/taught/work")).toMatchObject({ what: "try", tryId: fresh.tryId });
    await run.api.request("POST", `/api/taught/${id}/tries/${fresh.tryId}/done`, report(true));
    t.finish(run.id);
    expect(await get(id)).toMatchObject({ lastTry: { status: "worked" }, tried: { ok: true } });
  });
});

describe("a recording of your own screen", () => {
  it("goes only to a model you allow, checked again when it's sent, and its pictures open only to one", async () => {
    const shot = await t.upload(t.teacher, "step-1.jpg", new Uint8Array([0xff, 0xd8, 0xff, 0xd9, 7]));
    const s = await t.teacher.api.request<{ task: TaughtTaskView; messageId: string; channelId: string; threadId: string }>("POST", "/api/taught", { agentId: t.nova.id, recording: recording({ steps: [{ id: "a", at: 1, kind: "click", on: { name: "Secret project" }, imageFileId: shot.id }] }) });
    const run = t.running(t.nova, s.messageId);
    const parts = await t.hub.buildRunParts(t.nova.id, s.channelId, s.messageId, s.messageId, t.hub.store.run(run.id)!);
    // asked again as the request goes to the device, which also marks the app's session as having seen it
    expect(parts.screenOf).toEqual([t.teacher.id]);
    expect(parts.prompt).toContain("Secret project");
    expect(await t.code(run.api.downloadFile(shot.id))).toBe(200);
    // they keep it to their own computers now, and this model isn't on one
    await t.teacher.api.request("PUT", "/api/me/screen-content", { value: "local-only" });
    expect(await t.prompt(run.id)).not.toContain("Secret project");
    expect(await t.code(run.api.downloadFile(shot.id))).toBe(403);
    expect((await run.api.request<TaughtTaskView>("GET", `/api/taught/${s.task.id}`)).recording.steps).toEqual([]);
    t.finish(run.id);
    await expect(t.teacher.api.request("POST", `/api/taught/${s.task.id}/write`, {})).rejects.toThrow(/You keep what's on your screen on your own computers/);
    await t.teacher.api.request("PUT", "/api/me/screen-content", { value: "any" });
  });
});
