import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { WispClient } from "@bubble-ai/sdk";
import { agentMayCopy } from "../src/file-access.ts";
import { dropFiles } from "../src/picks.ts";
import { recording, taughtHub, type Helper, type TaughtHub } from "./taught-setup.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

/**
 * A file is for the people in the chats it's in: what an agent sends one person isn't everyone's to
 * list and open, and what it shares with a public chat is there for everyone in it.
 */
let t: TaughtHub;
let launch: string;
let dm: string;
beforeAll(async () => {
  t = await taughtHub();
  launch = t.hub.store.createChannel(t.ws, "launch", "channel", "").id;
  for (const a of [t.scout, t.nova]) t.hub.store.addChannelMember(launch, { kind: "agent", id: a.id });
  dm = t.hub.store.dmChannel(t.ws, t.teacher.id, t.scout.id).id;
});
afterAll(async () => t.close());
beforeEach(() => t.clearGuard());

const bytes = () => new TextEncoder().encode(`file ${Math.random()}`);
const send = (api: WispClient, name = "report.md", headers: Record<string, string> = {}) =>
  api.request<{ id: string }>("POST", "/api/files", bytes(), { "content-type": "application/octet-stream", "x-filename": name, "x-mime-type": "text/plain", ...headers });
/** Someone asks `who` for something in `channelId`: its calls while it answers. */
const asked = (who: Helper, channelId: string, by: string, body = "Send me the report") => {
  const m = t.hub.postMessage({ channelId, author: { kind: "user", id: by }, body, route: false });
  t.hub.wake(who.id, m, t.ws, null, by);
  return { ...t.running(who, m.id), messageId: m.id };
};
const opens = (api: WispClient, id: string) => t.code(api.downloadFile(id));
const lists = async (api: WispClient, id: string, channel = "") => (await api.request<{ id: string }[]>("GET", `/api/files${channel ? `?channel=${channel}` : ""}`)).some((f) => f.id === id);
const copies = (api: WispClient, id: string) => t.code(api.request("POST", "/api/drive/import", { fileId: id, path: `me/${id}.md` }));
const sees = async (who: { api: WispClient }[], id: string, yes: boolean) => {
  for (const [n, p] of who.entries()) {
    expect(await opens(p.api, id), `open ${n}`).toBe(yes ? 200 : 404);
    expect(await lists(p.api, id), `list ${n}`).toBe(yes);
  }
};

describe("a file an agent sends while it answers", () => {
  it("in a direct chat is for that person, the agent and the owners", async () => {
    const run = asked(t.scout, dm, t.teacher.id);
    const f = await send(run.api);
    await sees([t.teacher, t.scout, t.owner], f.id, true);
    await sees([t.member, t.guest, t.nova], f.id, false);
    expect(await lists(t.teacher.api, f.id, dm)).toBe(true);
    t.finish(run.id);
    await sees([t.member, t.guest, t.nova], f.id, false);
  });

  it("in a public chat is there for everyone in it, guests included", async () => {
    const run = asked(t.scout, launch, t.teacher.id);
    const f = await send(run.api);
    await sees([t.teacher, t.member, t.guest, t.owner, t.scout, t.nova], f.id, true);
    expect(await lists(t.guest.api, f.id, launch)).toBe(true);
    t.finish(run.id);
  });

  it("isn't for whoever made the agent when it's sent to somebody else, asked for or not", async () => {
    const made = await t.agent("courier");
    t.hub.store.updateAgent(made.id, { settings: { ...t.hub.store.agent(made.id)!.settings, createdBy: t.teacher.id } });
    const theirs = t.hub.store.dmChannel(t.ws, t.member.id, made.id).id;
    const f = await send(made.api);
    await sees([t.teacher, t.owner, made], f.id, true); // nobody has it yet: it's its maker's too
    await made.api.send(theirs, "For you", { fileIds: [f.id] });
    await sees([t.member, t.owner, made], f.id, true);
    await sees([t.teacher, t.guest, t.nova], f.id, false);
  });

  it("then shares on purpose with a public chat opens there too, until that message is taken back", async () => {
    const run = asked(t.scout, dm, t.teacher.id);
    const f = await send(run.api);
    await sees([t.member, t.guest], f.id, false);
    const m = await run.api.send(launch, "Here's the report", { fileIds: [f.id] });
    await sees([t.teacher, t.member, t.guest, t.nova], f.id, true);
    expect(await lists(t.guest.api, f.id, launch)).toBe(true);
    await t.owner.api.request("DELETE", `/api/messages/${m.id}`);
    await sees([t.member, t.guest, t.nova], f.id, false);
    await sees([t.teacher, t.scout], f.id, true);
    t.finish(run.id);
  });

  it("with no request to go by is the agent's person's, until it posts it somewhere", async () => {
    const mine = await t.agent("solo", {});
    t.hub.store.updateAgent(mine.id, { settings: { createdBy: t.teacher.id } });
    const f = await send(mine.api);
    await sees([mine, t.teacher, t.owner], f.id, true);
    await sees([t.member, t.guest, t.nova], f.id, false);
    t.hub.store.addChannelMember(launch, { kind: "agent", id: mine.id });
    await mine.api.send(launch, "For everyone", { fileIds: [f.id] });
    await sees([t.member, t.guest], f.id, true);
  });

  it("can be handed to another agent with a task, wherever that's asked", async () => {
    const run = asked(t.scout, dm, t.teacher.id);
    const f = await send(run.api);
    expect(await opens(t.nova.api, f.id)).toBe(404);
    await run.api.request("POST", "/api/tasks", { to: "@nova", title: "Check this", brief: "Read the file", fileIds: [f.id] });
    expect(await opens(t.nova.api, f.id)).toBe(200);
    expect(await opens(t.member.api, f.id)).toBe(404);
    t.finish(run.id);
  });
});

describe("work handed to another agent", () => {
  /** Scout, asked by Tess, hands something to Nova; Nova works on it in Tess's chat with Nova. */
  const handOut = async () => {
    t.hub.store.db.prepare("UPDATE tasks SET status = 'done', updated_at = created_at").run();
    const run = asked(t.scout, dm, t.teacher.id);
    const task = await run.api.request<{ id: string; channelId: string; threadId: string }>("POST", "/api/tasks", { to: "@nova", title: "Write the report", brief: "One page" });
    t.finish(run.id);
    const doing = t.running(t.nova, task.threadId);
    return { task, doing };
  };
  it("brings its files back: whoever handed it out opens what was made for it", async () => {
    const { task, doing } = await handOut();
    const f = await send(doing.api, "report.pdf");
    expect(t.hub.store.file(f.id)!.channelId).toBe(task.channelId);
    expect(t.hub.store.isMember(task.channelId, { kind: "agent", id: t.scout.id })).toBe(false);
    expect(await opens(t.scout.api, f.id)).toBe(200);
    expect(await lists(t.scout.api, f.id)).toBe(true);
    await doing.api.request("PATCH", `/api/tasks/${task.id}`, { status: "done", result: `The report is ${f.id}` });
    t.finish(doing.id);
    expect(await opens(t.scout.api, f.id)).toBe(200);
    // and passes it on to a chat it was asked in
    const back = asked(t.scout, launch, t.teacher.id);
    await back.api.send(launch, "Here it is", { fileIds: [f.id] });
    expect(await opens(t.guest.api, f.id)).toBe(200);
    t.finish(back.id);
    // what the other agent sends that person afterwards, for something else, isn't part of it
    await new Promise((r) => setTimeout(r, 5));
    const later = asked(t.nova, task.channelId, t.teacher.id, "Something private");
    const own = await send(later.api, "private.pdf");
    t.finish(later.id);
    expect(await opens(t.scout.api, own.id)).toBe(404);
    // nor anyone else's to open
    expect(await opens(t.member.api, own.id)).toBe(404);
  });

  it("brings back what comes with the reply, also when it's saved after the task was marked done", async () => {
    const { task, doing } = await handOut();
    const end = (runId: string, finalText: string) => (t.hub as any).finishRun(t.ws, t.hub.store.run(runId)!, { finalText });
    const later = () => new Promise((r) => setTimeout(r, 5));
    const f = await send(doing.api, "report.pdf");
    await doing.api.request("PATCH", `/api/tasks/${task.id}`, { status: "done", result: "Finished." });
    await later();
    // (its person asks for something else there meanwhile, which waits)
    const ask = t.hub.postMessage({ channelId: task.channelId, threadId: task.threadId, author: { kind: "user", id: t.teacher.id }, body: "And my payslip?", route: false });
    t.hub.wake(t.nova.id, ask, t.ws, task.threadId, t.teacher.id);
    end(doing.id, "One page about how the spring went, with the numbers in a table at the end.");
    const reply = t.lastSaid(task.channelId, task.threadId);
    expect([reply.parts.some((p) => p.type === "file" && p.fileId === f.id), reply.createdAt > t.hub.store.task(task.id)!.updatedAt]).toEqual([true, true]);
    await sees([t.scout, t.nova, t.teacher, t.owner], f.id, true);
    await sees([t.member, t.guest], f.id, false);
    // what it's asked there next isn't part of the task, nor is what it says there after that
    await later();
    const next = t.running(t.nova, ask.id);
    const own = await send(next.api, "payslip.pdf");
    end(next.id, "Here is the payslip you were after, straight from the folder.");
    expect(t.lastSaid(task.channelId, task.threadId).parts).toContainEqual({ type: "file", fileId: own.id, name: "payslip.pdf" });
    await sees([t.scout, t.member], own.id, false);
    expect(await opens(t.scout.api, f.id)).toBe(200);
  });

  it("brings back what its doer sent on from someone further down, and nothing else the doer passes around", async () => {
    const kimi = await t.agent("kimi");
    const { task, doing } = await handOut();
    const piece = await doing.api.request<{ id: string; channelId: string; threadId: string }>("POST", "/api/tasks", { to: "@kimi", title: "Make the charts", brief: "Three" });
    const drawing = t.running(kimi, piece.threadId);
    const f = await send(drawing.api, "charts.pdf");
    const other = await send(drawing.api, "notes.pdf");
    const late = await send(drawing.api, "sources.pdf");
    // not by itself: only once Nova sends it on in the task's thread, where whatever it says while on it goes
    expect(await opens(t.scout.api, f.id)).toBe(404);
    await doing.api.send(task.channelId, "The charts", { fileIds: [f.id] });
    expect(await opens(t.scout.api, f.id)).toBe(200);
    expect(await lists(t.scout.api, f.id)).toBe(true);
    expect(await opens(t.scout.api, other.id)).toBe(404);
    await doing.api.request("PATCH", `/api/tasks/${task.id}`, { status: "done", result: `The charts are ${f.id}` });
    // (also right after it said it's done, while it's still at it)
    await new Promise((r) => setTimeout(r, 5));
    await doing.api.send(task.channelId, "And where they're from", { threadId: task.threadId, fileIds: [late.id] });
    expect(await opens(t.scout.api, late.id)).toBe(200);
    for (const id of [drawing.id, doing.id]) t.finish(id);
    expect([await opens(t.scout.api, f.id), await opens(t.scout.api, late.id)]).toEqual([200, 200]);
    // what it says there once the task is done isn't part of it
    await new Promise((r) => setTimeout(r, 5));
    t.hub.postMessage({ channelId: task.channelId, threadId: task.threadId, author: { kind: "agent", id: t.nova.id }, body: "And this", parts: [{ type: "file", fileId: other.id, name: "notes.pdf" }], route: false });
    expect(await opens(t.scout.api, other.id)).toBe(404);
    expect(await opens(t.member.api, f.id)).toBe(404);
  });

  it("says which files it couldn't send, instead of dropping them quietly", async () => {
    const theirs = asked(t.nova, t.hub.store.dmChannel(t.ws, t.member.id, t.nova.id).id, t.member.id);
    const f = await send(theirs.api, "secret.pdf");
    t.finish(theirs.id);
    const run = asked(t.scout, dm, t.teacher.id);
    const own = await send(run.api, "mine.pdf");
    const why = `There's no file ${f.id} you can send.`;
    for (const fileIds of [[own.id, f.id], [f.id]]) await expect(run.api.send(launch, "Both", { fileIds })).rejects.toThrow(why);
    const mcp = await t.mcp(run.api);
    expect((await t.say(mcp, "chat_send", { channel: "launch", message: "The report", file_ids: [f.id, own.id] })).text).toContain(why);
    expect((await t.say(mcp, "message_person", { text: "The report", file_ids: [f.id] })).text).toContain(why);
    expect((await t.say(mcp, "chat_send", { channel: "launch", message: "Mine", file_ids: [own.id] })).text).toContain("Posted");
    await mcp.close();
    t.finish(run.id);
  });
});

describe("a picture of someone's own screen that an agent sent on", () => {
  const send_ = (f: { id: string }) => t.hub.postMessage({ channelId: launch, author: { kind: "agent", id: t.scout.id }, body: "Here", parts: [{ type: "file", fileId: f.id, name: "x.jpg" }], route: false, onBehalfOf: t.teacher.id });
  const keep = (value: string) => t.teacher.api.request("PUT", "/api/me/screen-content", { value });
  it("stays kept from other models once the message it came with is deleted", async () => {
    const f = await t.upload(t.teacher, "invoice.jpg", undefined, {});
    const rect = { x: 0, y: 0, width: 1, height: 1 };
    const m = t.hub.postMessage({ channelId: dm, author: { kind: "user", id: t.teacher.id }, body: "Send this to launch", parts: [{ type: "file", fileId: f.id, name: "invoice.jpg" }, { type: "screen", picks: [{ id: "p1", n: 1, name: "Invoice", kind: "element", on: { kind: "mine" }, rect, part: rect, sure: 1, at: new Date().toISOString(), fileId: f.id }] }], route: false, typed: true });
    send_(f);
    await keep("local-only");
    try {
      expect(await opens(t.nova.api, f.id)).toBe(403);
      await t.teacher.api.request("DELETE", `/api/messages/${m.id}`);
      expect(t.hub.store.file(f.id)).toBeDefined();
      expect(await opens(t.nova.api, f.id)).toBe(403);
      expect(await lists(t.nova.api, f.id)).toBe(false);
      expect(await opens(t.guest.api, f.id)).toBe(200);
    } finally {
      await keep("any");
    }
    expect(await opens(t.nova.api, f.id)).toBe(200);
  });

  it("and once the task it was taken for is", async () => {
    const f = await t.upload(t.teacher);
    const r = recording();
    const made = await t.teacher.api.request<{ task: { id: string } }>("POST", "/api/taught", { agentId: t.scout.id, recording: { ...r, steps: r.steps.map((s, i) => (i ? s : { ...s, imageFileId: f.id })) } });
    send_(f);
    await keep("local-only");
    try {
      await t.teacher.api.request("DELETE", `/api/taught/${made.task.id}`);
      expect(t.hub.store.file(f.id)).toBeDefined();
      expect(await opens(t.nova.api, f.id)).toBe(403);
      expect(await lists(t.nova.api, f.id)).toBe(false);
    } finally {
      await keep("any");
    }
  });
});

describe("a long history", () => {
  it("is read once for a whole list of files, not once for each, nor for each request an agent had", async () => {
    const { db } = t.hub.store;
    const elsewhere = t.hub.store.dmChannel(t.ws, t.member.id, t.scout.id).id;
    const lots = JSON.stringify([{ type: "tool_call", name: "read", input: {}, output: "x".repeat(2000) }]);
    const msg = db.prepare("INSERT INTO messages (id, channel_id, author_kind, author_id, body, parts_json, hop, created_at, conversation_id) VALUES (?, ?, 'agent', ?, 'done', ?, 0, ?, 'c')");
    const run = db.prepare("INSERT INTO runs (id, agent_id, channel_id, trigger_message_id, hop, status, created_at) VALUES (?, ?, ?, ?, 0, 'done', ?)");
    const file = db.prepare("INSERT INTO files (id, workspace_id, sha256, name, mime, size, uploader_kind, uploader_id, channel_id, created_at) VALUES (?, ?, ?, 'step-1.jpg', 'image/jpeg', 1, 'user', ?, ?, ?)");
    const at = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString();
    db.transaction(() => {
      for (let i = 0; i < 3000; i++) msg.run(`long${i}`, elsewhere, t.scout.id, lots, at(i));
      // Nova isn't in that chat, but was woken in it often
      for (let i = 0; i < 1000; i++) run.run(`longrun${i}`, t.nova.id, elsewhere, `long${i}`, at(i));
      for (let i = 0; i < 300; i++) file.run(`file_long${i}`, t.ws, `long${i}`, t.member.id, elsewhere, at(i));
    })();
    const took = async (fn: () => unknown) => {
      const from = performance.now();
      await fn();
      return performance.now() - from;
    };
    expect(await took(async () => expect(await opens(t.nova.api, "file_long7")).toBe(404))).toBeLessThan(2000);
    expect(await took(async () => expect(await lists(t.nova.api, "file_long7")).toBe(false))).toBeLessThan(2000);
    // and one it was really handed there is still found
    db.prepare("UPDATE messages SET parts_json = ?, thread_id = 'long4' WHERE id = 'long5'").run(JSON.stringify([{ type: "file", fileId: "file_long5", name: "step-1.jpg" }]));
    db.prepare("INSERT INTO tasks (id, workspace_id, title, brief, from_kind, from_id, to_agent_id, channel_id, thread_id, status, created_at, updated_at) VALUES ('longtask', ?, 'x', '', 'agent', ?, ?, ?, 'long4', 'open', ?, ?)").run(t.ws, t.nova.id, t.scout.id, elsewhere, at(0), at(0));
    expect(agentMayCopy(t.hub, t.hub.store.agent(t.nova.id)!, t.hub.store.file("file_long5")!)).toBe(true);
    expect(await lists(t.nova.api, "file_long5")).toBe(true);
    const reads: string[] = [];
    const prepare = db.prepare.bind(db);
    const spy = vi.spyOn(db, "prepare").mockImplementation(((sql: string) => (/FROM messages/.test(sql) && reads.push(sql), prepare(sql))) as never);
    dropFiles(t.hub.store, "", Array.from({ length: 300 }, (_, i) => `file_long${i}`));
    spy.mockRestore();
    expect(reads).toHaveLength(1);
    expect((db.prepare("SELECT id FROM files WHERE id LIKE 'file_long%'").all() as { id: string }[]).map((f) => f.id)).toEqual(["file_long5"]);
  });
});

describe("knowing a file's id", () => {
  it("isn't a way in: posting it, or copying it into Files, takes being able to open it", async () => {
    const run = asked(t.scout, dm, t.teacher.id);
    const f = await send(run.api);
    t.finish(run.id);
    await t.member.api.send(launch, "look", { fileIds: [f.id] }).catch(() => {});
    await sees([t.member, t.guest], f.id, false);
    // nor through an agent's hands
    const other = asked(t.nova, launch, t.member.id);
    await other.api.send(launch, "look", { fileIds: [f.id] }).catch(() => {});
    t.finish(other.id);
    await sees([t.member, t.guest], f.id, false);
    expect(await copies(t.member.api, f.id)).not.toBe(200);
  });

  it("doesn't say its name either, in a task handed over or when an agent writes to someone", async () => {
    const run = asked(t.scout, dm, t.teacher.id);
    const f = await send(run.api, "pay-slip.pdf");
    t.finish(run.id);
    const other = asked(t.nova, launch, t.member.id);
    const own = await send(other.api, "prices.pdf");
    for (const [api, url, body] of [[t.member.api, "/api/tasks", { to: "@nova", title: "From a person", brief: "Look" }], [other.api, "/api/tasks", { to: "@scout", title: "From an agent", brief: "Look" }], [other.api, "/api/message-person", { text: "Here it is" }]] as const) {
      const why = await api.request("POST", url, { ...body, fileIds: [f.id] }).then(() => "sent", (e: Error) => e.message);
      expect(why).toContain(f.id);
      expect(why).not.toContain("pay-slip");
    }
    await other.api.request("POST", "/api/tasks", { to: "@scout", title: "From an agent", brief: "Look", fileIds: [own.id] });
    await other.api.request("POST", "/api/message-person", { text: "Here it is", fileIds: [own.id] });
    t.finish(other.id);
    const said = t.hub.store.db.prepare("SELECT parts_json FROM messages WHERE created_at >= (SELECT created_at FROM messages WHERE id = ?) AND author_id <> ?").all(other.messageId, t.scout.id) as { parts_json: string }[];
    expect(said.filter((m) => m.parts_json.includes("prices.pdf")).length).toBeGreaterThanOrEqual(2);
    expect(said.filter((m) => m.parts_json.includes("pay-slip.pdf"))).toEqual([]);
  });
});

describe("files in no chat", () => {
  it("are their uploader's and the owners', except a picture everyone is shown", async () => {
    const f = await send(t.member.api, "loose.txt");
    await sees([t.member, t.owner], f.id, true);
    await sees([t.teacher, t.guest, t.scout], f.id, false);
    const face = await t.upload(t.member, "me.jpg", undefined, {});
    expect(await opens(t.guest.api, face.id)).toBe(404);
    await t.member.api.request("PATCH", "/api/me", { photo: `/api/files/${face.id}` });
    for (const p of [t.guest, t.teacher, t.scout]) expect(await opens(p.api, face.id)).toBe(200);
  });

  it("and other people's newer files never push a shared one out of the list", async () => {
    const old = await send(t.owner.api, "old.txt", { "x-channel-id": launch });
    const insert = t.hub.store.db.prepare("INSERT INTO files (id, workspace_id, sha256, name, mime, size, uploader_kind, uploader_id, channel_id, created_at) SELECT 'x' || ?, workspace_id, sha256, name, mime, size, uploader_kind, uploader_id, ?, '2099-01-01T00:00:00.000Z' FROM files WHERE id = ?");
    t.hub.store.db.transaction(() => { for (let i = 0; i < 450; i++) insert.run(i, dm, old.id); })();
    expect(await lists(t.guest.api, old.id)).toBe(true);
    t.hub.store.db.prepare("DELETE FROM files WHERE id LIKE 'x%'").run();
  });
});

describe("deleting a private chat", () => {
  it("doesn't hand what an agent sent there to whoever made that agent", async () => {
    const room = t.hub.store.createChannel(t.ws, "hiring", "channel", "").id;
    t.hub.store.updateChannel(room, { private: true });
    const made = await t.agent("recruiter");
    t.hub.store.updateAgent(made.id, { settings: { createdBy: t.teacher.id } });
    for (const m of [{ kind: "user" as const, id: t.member.id }, { kind: "agent" as const, id: made.id }]) t.hub.store.addChannelMember(room, m);
    const run = asked(made, room, t.member.id);
    const only = await send(run.api, "salaries.md");
    const both = await send(run.api, "job.md");
    const shared = await run.api.send(launch, "The job", { fileIds: [both.id] });
    t.finish(run.id);
    await sees([t.member, t.owner], only.id, true);
    await sees([t.teacher, t.guest], only.id, false);

    await t.owner.api.request("DELETE", `/api/channels/${room}`);
    await sees([t.teacher, t.member, t.guest], only.id, false);
    await sees([made, t.owner], only.id, true);
    // and one that was shared somewhere else stays there
    await sees([t.teacher, t.member, t.guest], both.id, true);
    // until it's taken back there, and is in no chat any more
    await t.owner.api.request("DELETE", `/api/messages/${shared.id}`);
    await sees([t.teacher, t.member, t.guest], both.id, false);
    await sees([made, t.owner], both.id, true);
  });

  it("nor does taking back the message it came in, though what an agent took back in a public one is its maker's", async () => {
    const made = await t.agent("envoy");
    t.hub.store.updateAgent(made.id, { settings: { ...t.hub.store.agent(made.id)!.settings, createdBy: t.teacher.id } });
    t.hub.store.addChannelMember(launch, { kind: "agent", id: made.id });
    const theirs = t.hub.store.dmChannel(t.ws, t.member.id, made.id).id;
    const [offer, poster] = [await send(made.api, "offer.md"), await send(made.api, "poster.md")];
    const said = [await made.api.send(theirs, "For you alone", { fileIds: [offer.id] }), await made.api.send(launch, "For all", { fileIds: [poster.id] })];
    await sees([t.teacher], offer.id, false);
    for (const m of said) await t.owner.api.request("DELETE", `/api/messages/${m.id}`);
    await sees([t.teacher, t.member, t.guest], offer.id, false);
    await sees([made, t.owner], offer.id, true);
    await sees([made, t.owner, t.teacher], poster.id, true);
    await sees([t.member, t.guest], poster.id, false);
  });
});

describe("deleting an agent", () => {
  it("deletes the pictures taken to teach it, and nothing else", async () => {
    const gone = await t.agent("leaving");
    const picture = await t.upload(t.teacher, "step-1.jpg", new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]));
    const where = t.filePath(picture.id)!;
    await t.teacher.api.request("POST", "/api/taught", { agentId: gone.id, recording: { name: "Water plants", on: { kind: "mine" }, durationMs: 10, steps: [{ id: "a", at: 0, kind: "click", on: { name: "Water" }, imageFileId: picture.id }] } });
    const chat = t.hub.store.dmChannel(t.ws, t.teacher.id, gone.id).id;
    const kept = await send(t.teacher.api, "kept.txt", { "x-channel-id": chat });
    const fs = await import("node:fs");
    expect(fs.existsSync(where)).toBe(true);
    await t.owner.api.request("DELETE", `/api/agents/${gone.id}`);
    expect(t.hub.store.file(picture.id)).toBeUndefined();
    expect(fs.existsSync(where)).toBe(false);
    expect(await opens(t.teacher.api, kept.id)).toBe(200);
  });
});
