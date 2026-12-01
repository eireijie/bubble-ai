/**
 * Agents talking to each other: who a message wakes, a task's result going straight back to whoever
 * handed it out (once, in the chat it was handed out from), agents running a stepped team, and team
 * threads seeing each other's answers.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { addressedMentions, asksAgent, asksSomething } from "@bubble-ai/core";
import { buildHub } from "../src/app.ts";
import { echoes, type Hub } from "../src/hub.ts";

let dir: string;
let base: string;
let hub: Hub;
let close: () => Promise<void>;
let owner: string;
let ownerId: string;
let nodeId: string;
const agents: Record<string, any> = {};
const tokens: Record<string, string> = {};

async function api<T = any>(method: string, url: string, body?: unknown, token = owner, headers: Record<string, string> = {}): Promise<{ status: number; data: T }> {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-agents-talk-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = (await api("POST", "/api/setup", { email: "me@example.com", name: "Alex", password: "password123", features: "everything", workspaceName: "Lab" }, "")).data;
  owner = setup.token;
  ownerId = setup.user.id;
  // a device that's never online: runs wait in the queue, where the tests look at them
  nodeId = (await api("POST", "/api/nodes", { name: "box" })).data.node.id;
  for (const h of ["larry", "luna", "kai", "ana", "ben", "scout", "quill"]) {
    agents[h] = (await api("POST", "/api/agents", { handle: h, name: h[0].toUpperCase() + h.slice(1), harness: "custom", nodeId, greet: "later" })).data;
    tokens[h] = (await api("POST", `/api/agents/${agents[h].id}/token`)).data.token;
  }
}, 900_000);

afterAll(async () => {
  await close?.();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const db = () => hub.store.db;
/** A point in the runs table: runs made after it are the ones an action started. */
const mark = () => String((db().prepare("SELECT COALESCE(MAX(rowid), 0) AS n FROM runs").get() as { n: number }).n);
/** Runs started since `since` (handle, channel, thread, trigger). */
const runsSince = (since: string) =>
  (db().prepare("SELECT agent_id AS a, channel_id AS c, thread_id AS t, trigger_message_id AS m, id FROM runs WHERE rowid > ? AND kind IS NULL ORDER BY rowid").all(Number(since)) as { a: string; c: string; t: string | null; m: string; id: string }[]).map((r) => ({
    who: hub.store.agent(r.a)?.handle,
    channelId: r.c,
    threadId: r.t,
    trigger: r.m,
    id: r.id,
  }));
/** Clear the queue between tests, so a waiting run doesn't stand in for a new one. */
const clearRuns = () => db().prepare("UPDATE runs SET status = 'done' WHERE status IN ('queued','running')").run();
/** The agent is working on this run now (its device calls come with the run's id). */
function working(handle: string, channelId: string, threadId: string | null = null, trigger = "x") {
  const runId = hub.store.createRun({ agentId: agents[handle].id, channelId, threadId, triggerMessageId: trigger, hop: 0, requestedBy: ownerId });
  hub.store.setRunStatus(runId, "running");
  return { runId, headers: { "x-wisp-run": runId }, done: () => hub.store.setRunStatus(runId, "done") };
}
const team = (name: string, lead: string, rest: string[]) =>
  api("POST", "/api/channels", {
    name,
    settings: { team: { nodes: [{ agentId: agents[lead].id, lead: true, x: 0, y: 0 }, ...rest.map((h) => ({ agentId: agents[h].id, lead: false, x: 0, y: 0 }))], edges: rest.map((h) => ({ from: agents[lead].id, to: agents[h].id })) } },
  }).then((r) => r.data as { id: string; name: string });
const dm = (handle: string) => hub.store.dmChannel(hub.store.agent(agents[handle].id)!.workspaceId, ownerId, agents[handle].id).id;

describe("who a message is addressed to", () => {
  it("reads the agents a message opens with", () => {
    expect(addressedMentions("@kai what's the plan? (@ana and @ben are here too)")).toEqual(["kai"]);
    expect(addressedMentions("  @ana @ben, can you both look?")).toEqual(["ana", "ben"]);
    expect(addressedMentions("@ana and @ben: draft it")).toEqual(["ana", "ben"]);
    expect(addressedMentions("It's gone to @luna for fact-checking.")).toEqual([]);
    expect(addressedMentions("me@example.com")).toEqual([]);
  });

  it("tells asking from telling", () => {
    expect(asksSomething("@luna what number did you give Alex?")).toBe(true);
    expect(asksSomething("@luna please review the draft")).toBe(true);
    expect(asksSomething("@quill Check the dates in paragraph 2.")).toBe(true);
    expect(asksSomething("@scout Thanks!")).toBe(false);
    expect(asksSomething("@scout Understood. Marked it done with verdict approved again.")).toBe(false);
    expect(asksSomething("@hermy I haven't given Alex a number yet.")).toBe(false);
    // to the agent named: at the start of a sentence, or called by name ("@sol, …")
    expect(asksAgent("I'm @atlas; @sol, can you send it?", "sol")).toBe(true);
    expect(asksAgent("Draft is in. @quill please fix paragraph 2.", "quill")).toBe(true);
    expect(asksAgent("It's gone to @luna for fact-checking.", "luna")).toBe(false);
    expect(asksAgent("Thanks, @luna.", "luna")).toBe(false);
    expect(asksAgent("Thanks @luna, great work.", "luna")).toBe(false);
    expect(asksAgent("@luna Understood.", "luna")).toBe(false);
  });

  it("wakes only the agent a person's message is for, not the ones named in passing", async () => {
    clearRuns();
    const ch = await team("launch", "kai", ["ana", "ben"]);
    const since = mark();
    await api("POST", `/api/channels/${ch.id}/messages`, { body: "@kai what's the plan for the launch next week? (@ana and @ben are here too)" });
    expect(runsSince(since).map((r) => r.who)).toEqual(["kai"]);
    const again = mark();
    await api("POST", `/api/channels/${ch.id}/messages`, { body: "Can @ana draft the tagline?" });
    expect(runsSince(again).map((r) => r.who)).toEqual(["ana"]);
  });

  it("lets an agent wake another only by asking it something directly", async () => {
    clearRuns();
    const ch = await team("talk", "larry", ["luna", "scout"]);
    const root = (await api("POST", `/api/channels/${ch.id}/messages`, { body: "@larry hello" })).data;
    const say = async (body: string) => {
      clearRuns();
      const since = mark();
      await api("POST", `/api/channels/${ch.id}/messages`, { body, threadId: root.id }, tokens.larry);
      return runsSince(since).map((r) => r.who);
    };
    expect(await say("It's gone to @luna for fact-checking.")).toEqual([]);
    expect(await say("Thanks, @luna.")).toEqual([]);
    expect(await say("@luna Understood.")).toEqual([]);
    expect(await say("@luna and @scout, the draft is in.")).toEqual([]);
    expect(await say("@luna what number did you give Alex?")).toEqual(["luna"]);
  });
});

describe("a task's result goes back to whoever handed it out", () => {
  it("comes back to the delegator in the chat it handed the work out from, once, whoever the result mentions", async () => {
    clearRuns();
    const larryDm = dm("larry");
    const ask = (await api("POST", `/api/channels/${larryDm}/messages`, { body: "Ask Luna to write mergeRanges, then review it." })).data;
    clearRuns();
    const larry = working("larry", larryDm, null, ask.id);
    const task = (await api("POST", "/api/tasks", { to: "@luna", title: "Write mergeRanges", brief: "With tests." }, tokens.larry, larry.headers)).data;
    larry.done();
    clearRuns();
    const since = mark();
    const result = "Implemented mergeRanges with 13 passing tests. @quill and @scout may want it too.";
    expect((await api("PATCH", `/api/tasks/${task.id}`, { status: "done", result }, tokens.luna)).status).toBe(200);
    const runs = runsSince(since);
    expect(runs.map((r) => r.who)).toEqual(["larry"]);
    // in Larry's own DM, at the top, where the person asked
    expect(runs[0]).toMatchObject({ channelId: larryDm, threadId: null });
    const trigger = hub.store.message(runs[0].trigger)!;
    expect(trigger.channelId).toBe(larryDm);
    expect(trigger.parts).toContainEqual({ type: "task", taskId: task.id });
    const prompt = await hub.buildPrompt(agents.larry.id, larryDm, null, trigger.id);
    expect(prompt).toContain(result);
    expect(prompt).toMatch(/Carry on with what you were asked here/);
    // the record in the task's thread says it once
    const said = () => hub.store.messages(task.channelId, { threadId: task.threadId }).filter((m) => m.body.includes("is done"));
    expect(said()).toHaveLength(1);
    // marking it done again posts nothing and wakes nobody
    clearRuns();
    const later = mark();
    const repeat = await api("PATCH", `/api/tasks/${task.id}`, { status: "done", result }, tokens.luna);
    expect(repeat.data.note).toMatch(/already done/);
    expect(said()).toHaveLength(1);
    expect(runsSince(later)).toEqual([]);
  });

  it("brings a reply-only result back too, when the agent never called task_update", async () => {
    clearRuns();
    const larryDm = dm("larry");
    const larry = working("larry", larryDm);
    const task = (await api("POST", "/api/tasks", { to: "@luna", title: "Count the files", brief: "In your folder." }, tokens.larry, larry.headers)).data;
    larry.done();
    clearRuns();
    const run = db().prepare("SELECT id FROM runs WHERE trigger_message_id = ? AND agent_id = ?").get(task.threadId, agents.luna.id) as { id: string } | undefined;
    const lunaRun = run?.id ?? hub.store.createRun({ agentId: agents.luna.id, channelId: task.channelId, threadId: task.threadId, triggerMessageId: task.threadId, hop: 1, requestedBy: ownerId });
    hub.store.setRunStatus(lunaRun, "running");
    const since = mark();
    (hub as any).finishRun(hub.store.agent(agents.luna.id)!.workspaceId, hub.store.run(lunaRun)!, { finalText: "There are 3 files. @scout made two of them." });
    expect(hub.store.task(task.id)!.status).toBe("done");
    const runs = runsSince(since);
    expect(runs.map((r) => r.who)).toEqual(["larry"]);
    expect(runs[0].channelId).toBe(larryDm);
  });

  it("drops a final reply that only says the reported result again in other words", () => {
    expect(echoes("Implemented and marked the task done. All 13 tests pass for mergeRanges.", ["Implemented mergeRanges in mergeRanges.js with 13 passing tests; marked the task done. All tests pass."])).toBe(true);
    expect(echoes("One more thing to check tomorrow.", ["The answer is 42."])).toBe(false);
  });
});

describe("agents in team threads", () => {
  it("posts an agent's chat_send in the thread it's working in, and doesn't repeat it as the final reply", async () => {
    clearRuns();
    const ch = await team("mixed", "larry", ["luna", "ben"]);
    const first = (await api("POST", `/api/channels/${ch.id}/messages`, { body: "@larry pick a number between 100 and 999 and say it." })).data;
    const larryAnswer = hub.postMessage({ channelId: ch.id, threadId: first.id, author: { kind: "agent", id: agents.larry.id }, body: "487", route: false });
    const second = (await api("POST", `/api/channels/${ch.id}/messages`, { body: "@ben what number did Larry say? Add 1." })).data;
    clearRuns();
    const ben = working("ben", ch.id, second.id, second.id);
    // sees Larry's answer from the other thread
    const prompt = await hub.buildPrompt(agents.ben.id, ch.id, second.id, second.id);
    expect(prompt).toContain("Lately in #mixed");
    expect(prompt).toContain(`@larry: ${larryAnswer.body}`);
    // a message without a thread goes in Ben's thread
    const sent = (await api("POST", `/api/channels/${ch.id}/messages`, { body: "Larry said 487, so the answer is 488." }, tokens.ben, ben.headers)).data;
    expect(sent.threadId).toBe(second.id);
    const top = (await api("POST", `/api/channels/${ch.id}/messages`, { body: "A note for everyone.", topLevel: true }, tokens.ben, ben.headers)).data;
    expect(top.threadId).toBeNull();
    (hub as any).finishRun(hub.store.agent(agents.ben.id)!.workspaceId, hub.store.run(ben.runId)!, { finalText: "Larry said 487, so the answer is 488." });
    const benSaid = hub.store.messages(ch.id, { threadId: second.id }).filter((m) => m.author.id === agents.ben.id);
    expect(benSaid.map((m) => m.body)).toEqual(["Larry said 487, so the answer is 488."]);
  });

  it("shows the answers sitting in threads when an agent reads the chat", async () => {
    const ch = await team("readers", "larry", ["luna"]);
    const q = (await api("POST", `/api/channels/${ch.id}/messages`, { body: "@luna add 1 to 487" })).data;
    hub.postMessage({ channelId: ch.id, threadId: q.id, author: { kind: "agent", id: agents.luna.id }, body: "488", route: false });
    const read = (await api("GET", `/api/channels/${ch.id}/messages?latest=1`, undefined, tokens.larry)).data;
    expect(read.replyCounts[q.id]).toBeGreaterThan(0);
    expect(read.latestReplies[q.id].body).toBe("488");
  });
});

describe("agents running a stepped team", () => {
  const steps = {
    roles: [
      { name: "Researcher", description: "Finds facts.", agent: "scout" },
      { name: "Writer", description: "Writes the post.", agent: "quill" },
    ],
    steps: [
      { role: "Researcher", action: "Find 5 facts" },
      { role: "Writer", action: "Write the post" },
    ],
  };

  it("takes a team_run (and a task_delegate to the team) through the steps, and brings the result back where it was asked", async () => {
    clearRuns();
    const ch = await team("webb-desk", "scout", ["quill"]);
    expect((await api("PUT", `/api/channels/${ch.id}/team-steps`, steps)).status).toBe(200);
    const larryDm = dm("larry");
    const larry = working("larry", larryDm);
    const started = await api("POST", "/api/teams/run", { team: "#webb-desk", request: "A 150-word post about the James Webb telescope." }, tokens.larry, larry.headers);
    expect(started.status).toBe(200);
    larry.done();
    const flows = (await api("GET", `/api/channels/${ch.id}/flows`)).data as any[];
    expect(flows).toHaveLength(1);
    expect(flows[0].request).toContain("James Webb");
    // step 1 went to the researcher as a step task, not a plain task for the lead
    const step1 = hub.store.task(flows[0].lanes[Object.keys(flows[0].lanes).find((k) => flows[0].lanes[k].taskId)!].taskId)!;
    expect(step1.toAgentId).toBe(agents.scout.id);
    await api("PATCH", `/api/tasks/${step1.id}`, { status: "done", result: "1. Launched Dec 25, 2021. Handing to @quill." }, tokens.scout);
    const after = (await api("GET", `/api/channels/${ch.id}/flows`)).data[0];
    const step2Id = Object.values(after.lanes as Record<string, { taskId: string | null; status: string }>).find((l) => l.status === "running")!.taskId!;
    clearRuns();
    const step2 = hub.store.task(step2Id)!;
    const quill = working("quill", step2.channelId!, step2.threadId, step2.threadId!);
    const since = mark();
    await api("PATCH", `/api/tasks/${step2Id}`, { status: "done", result: "Webb launched on Dec 25, 2021 …" }, tokens.quill, quill.headers);
    // what a step's agent says after reporting is narration: it isn't posted
    (hub as any).finishRun(hub.store.agent(agents.quill.id)!.workspaceId, hub.store.run(quill.runId)!, { finalText: "I made the fix and sent the post on to the next step for review." });
    expect(hub.store.messages(step2.channelId!, { threadId: step2.threadId }).filter((m) => m.author.id === agents.quill.id && m.body.includes("sent the post on"))).toEqual([]);
    expect((await api("GET", `/api/channels/${ch.id}/flows`)).data[0].status).toBe("done");
    // Larry hears it in his DM, with the post
    const runs = runsSince(since);
    expect(runs.map((r) => r.who)).toEqual(["larry"]);
    expect(runs[0].channelId).toBe(larryDm);
    const prompt = await hub.buildPrompt(agents.larry.id, larryDm, null, runs[0].trigger);
    expect(prompt).toContain("Webb launched on Dec 25, 2021");
    expect(hub.store.task(started.data.taskId)!.status).toBe("done");

    // task_delegate to the team runs the steps too
    clearRuns();
    const again = working("larry", larryDm);
    const viaTask = await api("POST", "/api/tasks", { to: "#webb-desk", title: "Another post", brief: "About Hubble." }, tokens.larry, again.headers);
    again.done();
    expect(viaTask.status).toBe(200);
    expect((await api("GET", `/api/channels/${ch.id}/flows`)).data).toHaveLength(2);
  });
});
