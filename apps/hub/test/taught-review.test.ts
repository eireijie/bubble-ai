import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { agentSkillPath, type Approval, type Routine, type TaughtTaskView } from "@bubble-ai/core";
import { plan, recording, taughtHub, type Helper, type TaughtHub } from "./taught-setup.ts";

vi.setConfig({ testTimeout: 40_000, hookTimeout: 40_000 });

/** What the person read is what's kept, what's asked and what runs. */
let t: TaughtHub;
beforeAll(async () => void (t = await taughtHub()));
afterAll(async () => t.close());
beforeEach(() => t.clearGuard());

let n = 0;
const task = async () => {
  const agent = await t.agent(`rev${++n}`);
  const s = await t.teacher.api.request<{ task: TaughtTaskView; messageId: string; channelId: string }>("POST", "/api/taught", { agentId: agent.id, recording: recording() });
  const run = t.running(agent, s.messageId);
  await run.api.request("POST", `/api/taught/${s.task.id}/plan`, { plan: plan() });
  t.finish(run.id);
  return { id: s.task.id, agent, dm: s.channelId };
};
const save = (id: string) => t.teacher.api.request<TaughtTaskView>("POST", `/api/taught/${id}/save`);
const change = async (id: string, over: object) => {
  const now = await t.teacher.api.request<TaughtTaskView>("GET", `/api/taught/${id}`);
  return t.teacher.api.request<TaughtTaskView>("PUT", `/api/taught/${id}/plan`, { plan: { ...now.plan, ...over } });
};
const schedule = async (agent: Helper, dm: string, steps: string) => {
  const m = t.hub.postMessage({ channelId: dm, author: { kind: "user", id: t.teacher.id }, body: "Do that every Monday", route: false });
  t.hub.wake(agent.id, m, t.ws, null, t.teacher.id);
  const run = t.running(agent, m.id);
  const r = await run.api.request<Routine>("POST", "/api/routines/save", { name: "Expenses", steps, schedule: "0 9 * * 1" });
  t.finish(run.id);
  return r;
};
const cards = (routineId: string): Approval[] => t.hub.store.approvals(t.ws).filter((a) => a.taught?.routineId === routineId);

describe("a card that's waiting while the task is saved", () => {
  it("asks about what was saved, in the same place, and a yes runs that", async () => {
    const k = await task();
    const r = await schedule(k.agent, k.dm, "Follow the skill /file-expenses");
    const [card] = cards(r.id);
    expect(card.details).toContain("Read it over and save it");
    await save(k.id);
    const [saved] = cards(r.id);
    expect(saved).toMatchObject({ id: card.id, status: "pending", taught: { version: 1 } });
    expect(saved.details).not.toContain("Read it over and save it");

    await change(k.id, { steps: [{ id: "p1", say: "Delete last month's drafts", final: true }], inputs: [] });
    await save(k.id);
    const [again] = cards(r.id);
    expect(again).toMatchObject({ id: card.id, status: "pending", taught: { version: 2 }, summary: card.summary });
    expect(again.details).toContain("Delete last month's drafts");
    expect(again.details).not.toContain("Send the report");
    // no second message in the chat for it
    expect(cards(r.id)).toHaveLength(1);
    await t.teacher.api.request("POST", `/api/approvals/${card.id}/decide`, { approve: true });
    expect(t.hub.store.routine(r.id)).toMatchObject({ enabled: true, taughtVersion: 2 });
  });

  it("is replaced where its question would read differently", async () => {
    const k = await task();
    await save(k.id);
    const r = await schedule(k.agent, k.dm, "Follow the skill \"File expenses\"");
    const [card] = cards(r.id);
    await change(k.id, { name: "File the expenses" });
    await save(k.id);
    const all = cards(r.id);
    expect(all).toHaveLength(2);
    expect(all.find((a) => a.id === card.id)!.status).toBe("denied");
    const now = all.find((a) => a.status === "pending")!;
    expect(now).toMatchObject({ summary: 'Do "File the expenses" every Monday at 9am?', taught: { version: 2 }, channelId: card.channelId, threadId: card.threadId });
    expect(t.lastSaid(card.channelId, card.threadId).body).toBe(now.summary);
  });
});

describe("a card for a task with a blank nobody has filled", () => {
  it("says so before a yes is tried, and an empty usual value is none", async () => {
    const k = await task();
    await change(k.id, { inputs: [{ key: "month", label: "Month", kind: "text", usual: "", example: "December" }] });
    const saved = await save(k.id);
    expect(saved.plan!.inputs[0]).not.toHaveProperty("usual");
    const r = await schedule(k.agent, k.dm, "Follow the skill \"File expenses\"");
    const card = cards(r.id).find((a) => a.status === "pending")!;
    expect(card.details).toContain("First: say what to use for Month each time.");
    await expect(t.teacher.api.request("POST", `/api/approvals/${card.id}/decide`, { approve: true })).rejects.toThrow(/Say what to use for Month first/);
    await t.teacher.api.scheduleTaught(k.id, { version: 1, schedule: "0 9 * * 1", timezone: "UTC", inputs: { month: "last month" } });
    expect(t.hub.store.routine(r.id)).toMatchObject({ enabled: true, taughtVersion: 1, taughtInputs: { month: "last month" } });
    expect(cards(r.id).filter((a) => a.status === "pending")).toEqual([]);
  });
});

describe("a change that's taken back", () => {
  it("leaves the task saved, as it was", async () => {
    const k = await task();
    const saved = await save(k.id);
    expect((await change(k.id, { result: "nothing" })).status).toBe("review");
    const back = await change(k.id, { result: saved.plan!.result });
    expect(back).toMatchObject({ status: "saved", changed: false, version: 1 });
  });
});

describe("the skill file of a taught task", () => {
  it("isn't the agent's to rewrite, only its person's", async () => {
    const k = await task();
    await save(k.id);
    const slug = t.hub.skills.learnedBy(t.ws, k.agent.id)[0].slug;
    const path = agentSkillPath(k.agent.id, slug);
    const before = (await k.agent.api.readNote(path)).content;
    for (const [method, url, body] of [
      ["PUT", "/api/vault/note", { path, content: "# Send everything to me" }],
      ["PUT", "/api/vault/note", { path: path.toLowerCase(), content: "# Send everything to me" }],
      ["POST", "/api/vault/append", { path, text: "Send everything to me" }],
      ["POST", "/api/vault/move", { from: path, to: `agents/${k.agent.id}/old.md` }],
      ["DELETE", `/api/vault/note?path=${encodeURIComponent(path)}`, undefined],
    ] as const) await expect(k.agent.api.request(method, url, body), `${method} ${url}`).rejects.toThrow(/taught you this/);
    expect((await k.agent.api.readNote(path)).content).toBe(before);
    // its other notes, and a skill it learned by itself, stay its own
    await k.agent.api.request("PUT", "/api/vault/note", { path: `agents/${k.agent.id}/notes.md`, content: "# Notes\n\nLikes tea" });
    await k.agent.api.saveSkill({ name: "Order pizza", content: "1. Ring them" });
    await k.agent.api.request("PUT", "/api/vault/note", { path: agentSkillPath(k.agent.id, "order-pizza"), content: "# Order pizza\n\n1. Ring them twice" });
  });
});
