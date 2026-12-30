import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { scheduleReview, type Approval, type Routine, type TaughtTaskView } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { makeRoom } from "./room.ts";
import { plan, recording, taughtHub, type Helper, type TaughtHub } from "./taught-setup.ts";

vi.setConfig({ testTimeout: 40_000, hookTimeout: 40_000 });

/** A schedule runs only a version a person looked over, however the schedule was made. */
let t: TaughtHub;
beforeAll(async () => void (t = await taughtHub()));
afterAll(async () => t.close());
beforeEach(() => t.clearGuard());

const MONDAY = "0 9 * * 1";
/** a Monday at 9:00 UTC, one minute per test so each tick is new */
let minute = 0;
const monday = () => new Date(Date.UTC(2026, 9, 12, 9, 0, 0) + 7 * 24 * 3_600_000 * minute++);

let n = 0;
/** An agent of its own for each test, with a task it was shown by Tess; `saved`: saved as a skill. */
const task = async (o: { saved?: boolean; plan?: object } = {}) => {
  const agent = await t.agent(`bot${++n}`);
  const s = await t.teacher.api.request<{ task: TaughtTaskView; messageId: string; channelId: string }>("POST", "/api/taught", { agentId: agent.id, recording: recording() });
  const run = t.running(agent, s.messageId);
  await run.api.request("POST", `/api/taught/${s.task.id}/plan`, { plan: o.plan ?? plan() });
  t.finish(run.id);
  if (o.saved !== false) await t.teacher.api.request("POST", `/api/taught/${s.task.id}/save`);
  return { id: s.task.id, agent, dm: s.channelId };
};
const get = (id: string) => t.teacher.api.request<TaughtTaskView>("GET", `/api/taught/${id}`);
/** Tess asks the agent for something: its calls on that request. */
const asked = async (agent: Helper, dm: string) => {
  const m = t.hub.postMessage({ channelId: dm, author: { kind: "user", id: t.teacher.id }, body: "Do that every Monday", route: false });
  t.hub.wake(agent.id, m, t.ws, null, t.teacher.id);
  return t.running(agent, m.id);
};
const routineSave = async (agent: Helper, dm: string, body: object) => {
  const run = await asked(agent, dm);
  const r = await run.api.request<Routine & { waiting?: string }>("POST", "/api/routines/save", body);
  t.finish(run.id);
  return r;
};
const cards = (routineId: string) => t.hub.store.approvals(t.ws).filter((a) => a.taught?.routineId === routineId);
const pending = (routineId: string) => cards(routineId).filter((a) => a.status === "pending");
const decide = (who: { api: WispClient }, a: Approval, approve = true) => who.api.request("POST", `/api/approvals/${a.id}/decide`, { approve });
/** What the agent reads when the schedule next runs this routine; null when it doesn't run. */
const tick = async (routineId: string) => {
  const before = t.hub.store.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE parts_json LIKE ?").get(`%"routineId":"${routineId}"%`) as { n: number };
  await t.hub.routines.tick(monday());
  const rows = t.hub.store.db.prepare("SELECT id FROM messages WHERE parts_json LIKE ? AND author_id = 'system' ORDER BY rowid DESC").all(`%"type":"routine","routineId":"${routineId}"%`) as { id: string }[];
  const after = t.hub.store.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE parts_json LIKE ?").get(`%"routineId":"${routineId}"%`) as { n: number };
  if (after.n === before.n) return null;
  const run = t.hub.store.db.prepare("SELECT id FROM runs WHERE trigger_message_id = ?").get(rows[0].id) as { id: string };
  const read = await t.prompt(run.id);
  t.finish(run.id);
  return read;
};

describe("a schedule an agent saves", () => {
  it("is off with a card from the agent until whoever showed it says yes", async () => {
    const { id, agent, dm } = await task();
    const run = await asked(agent, dm);
    const tools = await t.mcp(run.api);
    const answer = await t.say(tools, "routine_save", { name: "Monday expenses", steps: "Follow the skill /file-expenses-2.", schedule: MONDAY, timezone: "UTC" });
    expect(answer.text).not.toContain("off until");
    t.finish(run.id);
    // that skill isn't this agent's: an ordinary routine, as before
    const skill = t.hub.skills.get((await get(id)).skillId!)!;
    const again = await asked(agent, dm);
    const said = await t.say(await t.mcp(again.api), "routine_save", { name: "Monday expenses", steps: `Follow the skill /${skill.slug}.`, schedule: MONDAY, timezone: "UTC" });
    t.finish(again.id);
    expect(said.text).toContain("It's off until Tess says yes on the card in your chat.");
    const r = t.hub.store.routines(t.ws, agent.id).find((x) => x.taughtId === id)!;
    expect(r).toMatchObject({ enabled: false, taughtVersion: null, createdBy: { kind: "user", id: t.teacher.id } });
    const [card] = pending(r.id);
    expect(card).toMatchObject({ agentId: agent.id, channelId: dm, summary: 'Do "File expenses" every Monday at 9am?', taught: { taskId: id, routineId: r.id, version: 1 } });
    expect(card.details).toContain("Changes: Send the report");
    expect(card.details).toContain("Asks you: Before: Send the report");
    expect(card.details).toContain("When: Every Monday at 9am (UTC)");
    expect(t.hub.store.approvalCard(card)!.body).toBe(card.summary);
    expect((await get(id)).schedule).toEqual({ routineId: r.id, enabled: false, schedule: MONDAY, timezone: "UTC", version: null, inputs: {} });
    expect(await tick(r.id)).toBeNull();
    await expect(t.teacher.api.request("PATCH", `/api/routines/${r.id}`, { enabled: true })).rejects.toThrow("Look it over first: open File expenses and turn on its schedule there.");
    expect(await t.code(decide(t.member, card))).toBe(404);
    // an owner may answer for them
    await decide(t.owner, card);
    expect(t.hub.store.routine(r.id)).toMatchObject({ enabled: true, taughtVersion: 1 });
    const read = await tick(r.id);
    expect(read).toContain("## Routine to run now: Monday expenses");
    expect(read).toContain("as they looked it over (version 1)");
    expect(read).toContain('This time: Month ({{month}}) = "last month".');
    expect((await get(id)).reviewed).toMatchObject({ version: 1 });
    // the agent changing what it does switches it off and asks again
    const changed = await routineSave(agent, dm, { routineId: r.id, steps: `Follow the skill /${skill.slug}, then email me.` });
    expect(changed).toMatchObject({ enabled: false, taughtVersion: null });
    expect(pending(r.id)).toHaveLength(1);
    const same = await routineSave(agent, dm, { routineId: r.id, steps: `Follow the skill /${skill.slug}, then email me.` });
    expect(same.enabled).toBe(false);
    expect(pending(r.id)).toHaveLength(1);
    // and a new time asks again too, replacing the old card
    const first = pending(r.id)[0];
    await routineSave(agent, dm, { routineId: r.id, steps: `Follow the skill /${skill.slug}, then email me.`, schedule: "0 10 * * 2" });
    expect(t.hub.store.approval(first.id)!.status).toBe("denied");
    expect(pending(r.id)[0].summary).toBe('Do "File expenses" every Tuesday at 10am?');
    // a no leaves it off
    await decide(t.teacher, pending(r.id)[0], false);
    expect(t.hub.store.routine(r.id)!.enabled).toBe(false);
  });

  it("can't get a yes before the task is saved", async () => {
    const { id, agent, dm } = await task({ saved: false });
    const r = await routineSave(agent, dm, { name: "Expenses", steps: 'Do it with the skill "File expenses".', schedule: MONDAY });
    expect(r.enabled).toBe(false);
    const [card] = pending(r.id);
    expect(card.details).toContain("Read it over and save it before saying yes.");
    await expect(decide(t.teacher, card)).rejects.toThrow("Read it over and save it first.");
    expect(t.hub.store.approval(card.id)!.status).toBe("pending");
    await t.teacher.api.request("POST", `/api/taught/${id}/save`);
    await decide(t.teacher, card);
    expect(t.hub.store.routine(r.id)).toMatchObject({ enabled: true, taughtVersion: 1 });
  });

  it("is caught even when its steps are written into a routine's note", async () => {
    const { id, agent } = await task();
    const r = await t.owner.api.request<Routine>("POST", "/api/routines", { agentId: agent.id, name: "Tidy", steps: "1. Tidy the desk", schedule: MONDAY, timezone: "UTC" });
    await t.hub.vault(t.ws).write(r.notePath, "# Tidy\n\nFollow the skill /file-expenses.\n".replace("file-expenses", t.hub.skills.get((await get(id)).skillId!)!.slug), { name: "Scout", email: "s@x" }, "edit");
    expect(await tick(r.id)).toBeNull();
    expect(t.hub.store.routine(r.id)).toMatchObject({ enabled: false, taughtId: id });
    expect(pending(r.id)).toHaveLength(1);
  });
});

describe("a schedule from the task's page", () => {
  const schedule = (id: string, body: object) => t.teacher.api.request<TaughtTaskView>("POST", `/api/taught/${id}/schedule`, { version: 1, schedule: MONDAY, timezone: "UTC", ...body });

  it("is the person's own yes to the latest saved version", async () => {
    const { id } = await task({ saved: false });
    await expect(schedule(id, {})).rejects.toThrow("Read it over and save it first.");
    await t.teacher.api.request("POST", `/api/taught/${id}/save`);
    await expect(schedule(id, { version: 2 })).rejects.toThrow("It changed since you looked. Look it over again.");
    const view = await get(id);
    await t.teacher.api.request("PUT", `/api/taught/${id}/plan`, { plan: { ...view.plan!, result: "a file" } });
    await expect(schedule(id, {})).rejects.toThrow("Save your changes first, then look it over.");
    await t.teacher.api.request("PUT", `/api/taught/${id}/plan`, { plan: { ...view.plan!, inputs: [{ key: "month", label: "Month" }] } });
    await t.teacher.api.request("POST", `/api/taught/${id}/save`);
    await expect(schedule(id, { version: 2 })).rejects.toThrow("Say what to use for Month each time.");
    const scheduled = await schedule(id, { version: 2, inputs: { month: "March" } });
    expect(scheduled.schedule).toMatchObject({ enabled: true, version: 2, inputs: { month: "March" } });
    expect(scheduled.reviewed).toMatchObject({ version: 2 });
    const read = await tick(scheduled.schedule!.routineId);
    expect(read).toContain('This time: Month ({{month}}) = "March".');
    const off = await t.teacher.api.request<TaughtTaskView>("DELETE", `/api/taught/${id}/schedule`);
    expect(off.schedule).toBeNull();
    expect(t.hub.store.routine(scheduled.schedule!.routineId)).toBeUndefined();
  });

  it("keeps running the version that was looked over until someone looks again", async () => {
    const { id } = await task();
    const scheduled = await schedule(id, {});
    const view = await get(id);
    await t.teacher.api.request("PUT", `/api/taught/${id}/plan`, { plan: { ...view.plan!, steps: [{ id: "p1", say: "Open the new claims page" }] } });
    await t.teacher.api.request("POST", `/api/taught/${id}/save`);
    expect((await get(id)).schedule).toMatchObject({ enabled: true, version: 1 });
    let read = await tick(scheduled.schedule!.routineId);
    expect(read).toContain("Send the report");
    expect(read).not.toContain("Open the new claims page");
    await schedule(id, { version: 2 });
    read = await tick(scheduled.schedule!.routineId);
    expect(read).toContain("Open the new claims page");
  });

  it("leaves alone one that runs in a chat they can't open, and doesn't tell them of it", async () => {
    const { id, agent } = await task();
    const board = makeRoom(t.hub, { workspaceId: t.ws, userId: t.owner.id }, { name: `board-${agent.handle}`, private: true, members: [{ kind: "user", id: t.member.id }, { kind: "agent", id: agent.id }] }).data.id;
    const steps = `Follow /${t.hub.skills.get((await get(id)).skillId!)!.slug}`;
    const theirs = await t.member.api.request<Routine>("POST", "/api/routines", { agentId: agent.id, name: "Board numbers", steps, schedule: "0 7 * * 5", timezone: "UTC", channelId: board });
    await decide(t.owner, pending(theirs.id)[0]);
    const before = t.hub.store.routine(theirs.id)!;
    expect(before).toMatchObject({ enabled: true, channelId: board, createdBy: { kind: "user", id: t.member.id } });

    // Tess showed the task, but isn't in that team
    expect((await get(id)).schedule).toBeNull();
    expect(JSON.stringify(await t.teacher.api.request("GET", "/api/taught"))).not.toContain(theirs.id);
    await t.teacher.api.request("DELETE", `/api/taught/${id}/schedule`);
    expect(t.hub.store.routine(theirs.id)).toEqual(before);
    // she gets one of her own, in her chat with the agent, and turns only that off
    const own = (await schedule(id, {})).schedule!;
    expect(own).toMatchObject({ enabled: true, schedule: MONDAY });
    expect(own.routineId).not.toBe(theirs.id);
    expect(t.hub.store.routine(own.routineId)).toMatchObject({ channelId: null, createdBy: { kind: "user", id: t.teacher.id } });
    expect((await t.teacher.api.request<TaughtTaskView>("DELETE", `/api/taught/${id}/schedule`)).schedule).toBeNull();
    expect(t.hub.store.routine(own.routineId)).toBeUndefined();
    expect(t.hub.store.routine(theirs.id)).toEqual(before);

    // the owner sees and changes it as before, and so does she once she's in the team
    const changed = await t.owner.api.request<TaughtTaskView>("POST", `/api/taught/${id}/schedule`, { version: 1, schedule: "0 8 * * 5", timezone: "UTC" });
    expect(changed.schedule).toMatchObject({ routineId: theirs.id, schedule: "0 8 * * 5" });
    t.hub.store.addChannelMember(board, { kind: "user", id: t.teacher.id });
    expect((await get(id)).schedule).toMatchObject({ routineId: theirs.id });
    await t.teacher.api.request("DELETE", `/api/taught/${id}/schedule`);
    expect(t.hub.store.routine(theirs.id)).toBeUndefined();
  });

  it("can't be made for a task that runs on your own computer, however it's asked", async () => {
    const words = "This one works on your own computer with you, so it can't run by itself.";
    const { id, agent, dm } = await task({ plan: plan({ runs: "mine" }) });
    const slug = t.hub.skills.get((await get(id)).skillId!)!.slug;
    await expect(schedule(id, {})).rejects.toThrow(words);
    await expect(t.teacher.api.request("POST", "/api/routines", { agentId: agent.id, name: "M", steps: `Follow /${slug}`, schedule: MONDAY })).rejects.toThrow(words);
    await expect(routineSave(agent, dm, { name: "M", steps: `Follow /${slug}`, schedule: MONDAY })).rejects.toThrow(words);
    const r = await t.teacher.api.request<Routine>("POST", "/api/routines", { agentId: agent.id, name: "M", steps: `Follow /${slug}` });
    await expect(t.teacher.api.request("PATCH", `/api/routines/${r.id}`, { schedule: MONDAY })).rejects.toThrow(words);
  });
});

describe("routines people make for a task", () => {
  it("run when the latest version has been looked over, and ask otherwise", async () => {
    const { id, agent } = await task();
    const slug = t.hub.skills.get((await get(id)).skillId!)!.slug;
    const make = () => t.teacher.api.request<Routine>("POST", "/api/routines", { agentId: agent.id, name: "Mondays", steps: `Follow /${slug}`, schedule: MONDAY, timezone: "UTC" });
    const first = await make();
    expect(first).toMatchObject({ enabled: false, taughtId: id, taughtVersion: null });
    expect(pending(first.id)).toHaveLength(1);
    await decide(t.teacher, pending(first.id)[0]);
    const second = await make();
    expect(second).toMatchObject({ enabled: true, taughtVersion: 1 });
    expect(pending(second.id)).toHaveLength(0);
    // the time of a looked-over one is theirs to change
    expect(await t.teacher.api.request("PATCH", `/api/routines/${second.id}`, { schedule: "0 8 * * 1" })).toMatchObject({ enabled: true, taughtVersion: 1 });
    await t.teacher.api.request("DELETE", `/api/routines/${second.id}`);
  });

  it("Run now uses what was looked over, else the last save for a person and nothing for the agent", async () => {
    const { id, agent, dm } = await task({ saved: false });
    const r = await t.teacher.api.request<Routine>("POST", "/api/routines", { agentId: agent.id, name: "Now", steps: 'Use skill "File expenses"' });
    expect(r.taughtId).toBe(id);
    await expect(t.teacher.api.request("POST", `/api/routines/${r.id}/run`)).rejects.toThrow("Read it over and save it first.");
    await t.teacher.api.request("POST", `/api/taught/${id}/save`);
    const run = await asked(agent, dm);
    await expect(run.api.runRoutine(r.id)).rejects.toThrow("Tess hasn't looked this over yet, so only a person can run it.");
    t.finish(run.id);
    const ran = await t.teacher.api.request<{ messageId: string }>("POST", `/api/routines/${r.id}/run`);
    const go = t.running(agent, ran.messageId);
    expect(await t.prompt(go.id)).toContain("as they last saved it (version 1)");
    t.finish(go.id);
  });
});

describe("what's looked over before it runs on its own", () => {
  it("says what it opens, changes and asks in a few words", () => {
    const review = scheduleReview(
      { name: "X", description: "", says: [], result: "", inputs: [{ key: "month", label: "Month", kind: "text" }], needs: ["Square"], logins: ["Books"], runs: "own", steps: [{ id: "1", say: "Open {{month}}", on: { app: "Chrome", url: "https://www.books.example.com/x" }, otherwise: "skip", from: [] }, { id: "2", say: "Pay", final: true, otherwise: "ask", from: [] }] },
      "0 9 1 * *",
      "America/New_York",
    );
    expect(review).toEqual({ opens: ["Square", "Chrome", "books.example.com", "The Books sign-in"], changes: ["Pay"], when: "On the 1st of every month at 9am (New York time)", asks: ["Before: Pay"], faster: [], atEnd: "" });
  });
  it("says what's done round the screen and at the end, which the agent follows too", async () => {
    const agent = await t.agent(`review${Date.now() % 1e6}`);
    const plan = { name: "Send it", description: "", says: [], inputs: [{ key: "who", label: "Who", kind: "text" as const, usual: "Priya" }], needs: [], logins: [], runs: "own" as const, result: "Post the total in #sales for {{who}}", steps: [{ id: "1", say: "Email the report", instead: "Use Gmail to send it to {{who}}", otherwise: "ask" as const, from: [] }] };
    expect(scheduleReview(plan, "0 9 1 * *", "UTC")).toMatchObject({ faster: ["Step 1: Use Gmail to send it to Priya"], atEnd: "Post the total in #sales for Priya" });
    // and on the card that asks for a yes in the chat
    const { task } = await t.teacher.api.startTaught(agent.id, { name: "Send it", on: { kind: "mine" }, durationMs: 1, steps: [{ id: "a", at: 1, kind: "click" }] });
    await t.teacher.api.changeTaught(task.id, plan);
    await t.teacher.api.saveTaught(task.id);
    const { details } = (t.hub.taught.schedules as unknown as { card(task: unknown, routine: unknown, plan: unknown): { details: string } }).card(t.hub.taught.rows.get(task.id)!, { schedule: "0 9 1 * *", timezone: "UTC" }, plan);
    expect(details).toContain("Faster ways: Step 1: Use Gmail to send it to Priya");
    expect(details).toContain("At the end: Post the total in #sales for Priya");
  });
});

describe("the list of routines", () => {
  it("doesn't say what fills in someone's task, not even to who may see the task", async () => {
    const k = await task({ plan: plan({ inputs: [{ key: "month", label: "Client", kind: "text" }] as never }) });
    await t.teacher.api.scheduleTaught(k.id, { version: 1, schedule: MONDAY, timezone: "UTC", inputs: { month: "Harbour Holdings" } });
    const routine = t.hub.store.routines(t.ws, k.agent.id).find((x) => x.taughtId === k.id)!;
    // it runs in Tess's own chat with the agent: only she, the workspace's owner and the agent are told of it
    const sees = async (who: { api: WispClient }) => (await who.api.request<Routine[]>("GET", "/api/routines")).some((r) => r.taughtId === k.id);
    expect(await Promise.all([t.teacher, t.owner, k.agent, t.member, t.guest].map(sees))).toEqual([true, true, true, false, false]);
    // in a chat everyone is in, all of them see it
    const all = t.hub.store.createChannel(t.ws, "clients");
    for (const who of [t.owner, t.teacher, t.member, t.guest]) t.hub.store.addChannelMember(all.id, { kind: "user", id: who.id });
    t.hub.store.updateRoutine(routine.id, { channelId: all.id });
    for (const who of [t.owner, t.teacher, t.member, t.guest, k.agent]) {
      const list = await who.api.request<Routine[]>("GET", "/api/routines");
      expect(JSON.stringify(list)).not.toContain("Harbour Holdings");
      expect(list.some((r) => r.taughtId === k.id)).toBe(true);
    }
    const r = t.hub.store.routines(t.ws, k.agent.id).find((x) => x.taughtId === k.id)!;
    expect(JSON.stringify(await t.member.api.request("PATCH", `/api/routines/${r.id}`, { name: "Mondays" }))).not.toContain("Harbour Holdings");
    // its page has them, and so does the agent when it runs
    expect((await get(k.id)).schedule!.inputs).toEqual({ month: "Harbour Holdings" });
    expect(await tick(r.id)).toContain("Harbour Holdings");
  });
});
