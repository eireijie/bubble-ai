import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { sessionId, type Approval } from "@bubble-ai/core";
import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import { buildHub } from "../src/app.ts";
import { createOrganization } from "../src/api-orgs.ts";
import { issueSignIn, issueToken } from "../src/auth.ts";
import { openDb } from "../src/db.ts";
import type { Hub } from "../src/hub.ts";
import { makeRoom } from "./room.ts";

/** What other people in a workspace have no business with: files, promises to somebody else, and ways in that were taken back. */

// (each does a lot, and this is about who gets what, not how fast)
vi.setConfig({ testTimeout: 60_000 });

let dir: string;
let app: FastifyInstance;
let hub: Hub;
let wsId: string;
interface Person {
  id: string;
  token: string;
}
let owner: Person;
let ben: Person;
let cleo: Person;
let guest: Person;
let n = 0;

const call = async (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, who: { token: string } | null, payload?: any, headers: Record<string, string> = {}) => {
  const r = await app.inject({ method, url, headers: { ...(who ? { authorization: `Bearer ${who.token}` } : {}), ...headers }, ...(payload === undefined ? {} : { payload }) });
  return { status: r.statusCode, data: (r.body && /json/.test(String(r.headers["content-type"])) ? r.json() : r.body) as any };
};
const ok = async (...args: Parameters<typeof call>) => {
  const r = await call(...args);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return r.data;
};
const join = async (role: "owner" | "member" | "guest", by = owner): Promise<Person> => {
  const { code } = await ok("POST", "/api/invites", by, { role, ownPassword: "password123" });
  const { token } = await ok("POST", "/api/invites/accept", null, { code, email: `p${++n}@example.com`, name: `Person ${n}`, password: "password123" });
  return { token, id: (await ok("GET", "/api/me", { token })).user.id };
};
const upload = async (who: { token: string }, name: string, more: Record<string, string> = {}, mime = "text/plain") =>
  (await ok("POST", "/api/files", who, Buffer.from(`${name} ${++n}`), { "content-type": "application/octet-stream", "x-filename": name, "x-mime-type": mime, ...more })) as { id: string; name: string };
/** Somebody with an account from another workspace, signed in there. */
const outsider = () => {
  const other = hub.store.createWorkspace(`Other ${++n}`);
  const user = hub.store.createUser(`out${n}@example.com`, "Otto", "x");
  hub.store.addMember(other.id, user.id, "member");
  return { id: user.id, token: issueSignIn(hub.store.db, user.id, other.id, "test") };
};
const LOOK = { shape: "classic", color: "#123456", eyes: "dots", cheeks: false, motion: "float" };
/** Who of these can open a file, and who finds it in their list. */
const seenBy = async (fileId: string, people: Record<string, { token: string }>) => {
  const out: string[] = [];
  for (const [name, who] of Object.entries(people)) {
    const opens = (await call("GET", `/api/files/${fileId}`, who)).status === 200;
    const listed = ((await ok("GET", "/api/files", who)) as { id: string }[]).some((f) => f.id === fileId);
    if (opens || listed) out.push(`${name}${opens ? "" : " (listed only)"}${listed ? "" : " (not listed)"}`);
  }
  return out;
};
const everyone = () => ({ owner, ben, cleo, guest });
const newAgent = async (more: Record<string, unknown> = {}, by = owner) => {
  const agent = await ok("POST", "/api/agents", by, { handle: `agent-${++n}`, name: `Agent ${n}`, harness: "custom", ...more });
  return { ...agent, token: issueToken(hub.store.db, "agent", agent.id, wsId, "test", by.id) } as { id: string; workspaceId: string; token: string; handle: string };
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-not-yours-"));
  ({ app, hub } = await buildHub({ dataDir: dir, setupCode: false }));
  const { token } = await ok("POST", "/api/setup", null, { email: "o@example.com", name: "Owner", password: "password123", features: "everything" });
  const me = await ok("GET", "/api/me", { token });
  owner = { token, id: me.user.id };
  wsId = me.workspace.id;
  makeRoom(hub, { workspaceId: wsId, userId: owner.id }, { name: "general" });
  [ben, cleo, guest] = [await join("member"), await join("member"), await join("guest")];
});
afterAll(async () => {
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const REDIRECT = "http://127.0.0.1:6274/oauth/callback";
const form = (body: Record<string, string>) => new URLSearchParams(body).toString();
/** Connects an app as an agent, the way a person does in the browser. */
const connect = async (name: string, agentId: string, by = owner, hold = false) => {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const { client_id } = (await call("POST", "/oauth/register", null, { client_name: name, redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" })).data;
  const q = new URLSearchParams({ response_type: "code", client_id, redirect_uri: REDIRECT, code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s" });
  const page = await app.inject({ method: "GET", url: `/oauth/authorize?${q}` });
  const requestId = String(page.headers.location).split("/authorize/")[1];
  const { redirect } = await ok("POST", `/api/oauth/requests/${requestId}/approve`, by, { agentId });
  const token = (body: Record<string, string>) => call("POST", "/oauth/token", null, form({ client_id, ...body }), { "content-type": "application/x-www-form-urlencoded" });
  const exchange = () => token({ grant_type: "authorization_code", code: new URL(redirect).searchParams.get("code")!, redirect_uri: REDIRECT, code_verifier: verifier });
  let last = hold ? null : (await exchange()).data;
  return {
    exchange,
    /** the same app asks once more, and gets another yes it doesn't use yet */
    again: async (as = by) => {
      const page = await app.inject({ method: "GET", url: `/oauth/authorize?${q}` });
      const { redirect } = await ok("POST", `/api/oauth/requests/${String(page.headers.location).split("/authorize/")[1]}/approve`, as, { agentId });
      return () => token({ grant_type: "authorization_code", code: new URL(redirect).searchParams.get("code")!, redirect_uri: REDIRECT, code_verifier: verifier });
    },
    get token() {
      return last.access_token as string;
    },
    refresh: async () => {
      const r = await token({ grant_type: "refresh_token", refresh_token: last.refresh_token });
      if (r.status === 200) last = r.data;
      return r;
    },
  };
};
const list = async () => (await ok("GET", "/api/connections", owner)) as { id: string; agentId: string; kind: string; app?: string | null }[];

/** What was in a private team that an older version deleted, on a server that then updates to this one. `from`: with the tables that version had. */
const updated = async (from: string, check: (on: { at: (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, token: string, payload?: any, headers?: Record<string, string>) => Promise<{ status: number; data: any }>; who: Record<"owner" | "giver" | "maker" | "device" | "guest" | "agent" | "stranger", string>; files: { only: string; loose: string; both: string }; message: string; task: string; put: (who: string, name: string) => Promise<string> }) => Promise<void>) => {
  const old = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-not-yours-update-"));
  let on: FastifyInstance | undefined;
  try {
    const first = await buildHub({ dataDir: old, setupCode: false });
    on = first.app;
    const at = async (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, token: string | null, payload?: any, headers: Record<string, string> = {}) => {
      const r = await on!.inject({ method, url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, ...(payload === undefined ? {} : { payload }) });
      return { status: r.statusCode, data: /json/.test(String(r.headers["content-type"])) ? r.json() : null };
    };
    const put = async (who: string, name: string, more: Record<string, string> = {}) => (await at("POST", "/api/files", who, Buffer.from(name), { "content-type": "application/octet-stream", "x-filename": name, "x-mime-type": "text/plain", ...more })).data.id as string;
    const { token: boss } = (await at("POST", "/api/setup", null, { email: "o@example.com", name: "Owner", password: "password123", features: "everything" })).data;
    const ws = (await at("GET", "/api/me", boss)).data.workspace.id as string;
    const joins = async (name: string, role = "member") => {
      const token = (await at("POST", "/api/invites/accept", null, { code: (await at("POST", "/api/invites", boss, { role })).data.code, email: `${name}@example.com`, name, password: "password123" })).data.token as string;
      return { token, id: (await at("GET", "/api/me", token)).data.user.id as string };
    };
    const [giver, maker, device, visitor] = [await joins("giver"), await joins("maker"), await joins("device"), await joins("visitor", "guest")];
    const { store } = first.hub;
    const bot = async (handle: string) => {
      const a = (await at("POST", "/api/agents", maker.token, { handle, name: handle, harness: "custom", settings: { respondTo: "anyone" } })).data;
      return { id: a.id as string, token: issueToken(store.db, "agent", a.id, ws, "test") };
    };
    const [agent, stranger] = [await bot("atlas"), await bot("bolt")];
    store.updateAgent(agent.id, { nodeId: store.createNode(ws, "laptop", device.id).id });
    const room = (name: string) => makeRoom(first.hub, { workspaceId: ws, userId: giver.id }, { name, private: true, members: [{ kind: "agent", id: agent.id }] }).data;
    const [gone, stays] = [room("payroll"), room("board")];
    const files = { only: await put(agent.token, "salaries.txt", { "x-channel-id": gone.id }), loose: await put(agent.token, "raises.txt"), both: await put(agent.token, "bonuses.txt", { "x-channel-id": gone.id }) };
    await at("POST", `/api/channels/${gone.id}/messages`, agent.token, { body: "the raises", fileIds: [files.loose] });
    const message = (await at("POST", `/api/channels/${stays.id}/messages`, agent.token, { body: "the bonuses", fileIds: [files.both] })).data.id;
    const task = (await at("POST", "/api/tasks", giver.token, { to: "atlas", title: "Work out the raises", brief: "Quietly", channelId: gone.id })).data.id;
    await on.close();
    // that version deleted a team without saying what it was
    const db = openDb(path.join(old, "wisp.db"));
    db.exec(`UPDATE tasks SET channel_id = NULL, thread_id = NULL WHERE channel_id = '${gone.id}'; UPDATE files SET channel_id = NULL WHERE channel_id = '${gone.id}'; DELETE FROM channels WHERE id = '${gone.id}';
      ALTER TABLE files DROP COLUMN closed; ALTER TABLE files DROP COLUMN private; ALTER TABLE files DROP COLUMN own_screen; ALTER TABLE tasks DROP COLUMN was_open;
      ${from === "beta 8" ? "DROP TABLE file_chats; DROP TABLE file_chats_upto;" : ""}`);
    db.close();
    // (and it stays that way the time after)
    for (let i = 0; i < 2; i++) {
      on = (await buildHub({ dataDir: old, setupCode: false })).app;
      await check({ at, who: { owner: boss, giver: giver.token, maker: maker.token, device: device.token, guest: visitor.token, agent: agent.token, stranger: stranger.token }, files, message, task, put });
      await on.close();
    }
  } finally {
    await on?.close();
    await fs.rm(old, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
};

describe("files", () => {
  it("in no chat are for whoever put them up, and the owners", async () => {
    const f = await upload(ben, "salary.txt");
    expect(await seenBy(f.id, everyone())).toEqual(["owner", "ben"]);
    // nor for an agent somebody asks to look
    const agent = await newAgent();
    expect(await seenBy(f.id, { agent })).toEqual([]);
  });

  it("with a task go to those who see its chat, and the agent that got it", async () => {
    const [agent, other] = [await newAgent(), await newAgent()];
    const f = await upload(ben, "brief.pdf");
    const task = await ok("POST", "/api/tasks", ben, { to: agent.handle, title: "Read this", brief: "All of it", fileIds: [f.id] });
    expect(hub.store.message(task.threadId)!.parts).toContainEqual({ type: "file", fileId: f.id, name: "brief.pdf" });
    expect(await seenBy(f.id, { ...everyone(), agent, other })).toEqual(["owner", "ben", "agent"]);
    // and an agent that hands on part of the work hands on what it's about
    const piece = await ok("POST", "/api/tasks", agent, { to: other.handle, title: "Read page 2", brief: "Only that", fileIds: [f.id] });
    expect(piece.channelId).not.toBe(task.channelId);
    expect(await seenBy(f.id, { ...everyone(), agent, other })).toEqual(["owner", "ben", "agent", "other"]);
  });

  it("of a team that was deleted stay with whoever put them up, and the owners", async () => {
    const room = makeRoom(hub, { workspaceId: wsId, userId: ben.id }, { name: "secret-plans", private: true, members: [{ kind: "user", id: cleo.id }] }).data;
    const f = await upload(ben, "plan.txt", { "x-channel-id": room.id });
    expect(await seenBy(f.id, everyone())).toEqual(["owner", "ben", "cleo"]);
    await ok("DELETE", `/api/channels/${room.id}`, ben);
    expect(await seenBy(f.id, everyone())).toEqual(["owner", "ben"]);
  });

  /** An agent on a pretend device, at work on what Ben just asked it in their chat. */
  const working = async () => {
    const { node } = await ok("POST", "/api/nodes", ben, { name: `box-${++n}` });
    const agent = await newAgent({ nodeId: node.id }, ben);
    const dm = await ok("POST", `/api/dm/${agent.id}`, ben);
    const ask = await ok("POST", `/api/channels/${dm.id}/messages`, ben, { body: "make a picture of a fox" });
    const run = hub.store.db.prepare("SELECT id FROM runs WHERE trigger_message_id = ?").get(ask.id) as { id: string };
    hub.store.setRunStatus(run.id, "running");
    const socket = Object.assign(new EventEmitter(), { readyState: 1, send: () => {}, ping: () => {}, terminate: () => {} }) as unknown as WebSocket;
    hub.addNode(socket, node.id, wsId);
    const send = (m: object) => socket.emit("message", Buffer.from(JSON.stringify({ runId: run.id, ...m })));
    return { agent, dm, run, made: (name: string, mime = "text/plain") => upload(agent, name, { "x-wisp-run": run.id }, mime), finish: (finalText: string, more: { runId?: string } = {}) => send({ type: "run_done", finalText, ...more }), fail: (error: string) => send({ type: "run_failed", error }), stop: () => socket.emit("close") };
  };

  it("an agent sends go to the one it's answering, while it works and afterwards", async () => {
    for (const how of ["done", "failed"]) {
      const t = await working();
      const f = await t.made("fox.txt");
      expect(await seenBy(f.id, everyone()), "while it works").toEqual(["owner", "ben"]);
      if (how === "done") t.finish("Here it is.");
      else t.fail("boom");
      expect(hub.store.messages(t.dm.id).at(-1)!.parts, how).toContainEqual({ type: "file", fileId: f.id, name: "fox.txt" });
      expect(await seenBy(f.id, { ...everyone(), agent: t.agent }), how).toEqual(["owner", "ben", "agent"]);
      t.stop();
    }
  });

  it("that came with a reply that failed stay when it's tried again and works", async () => {
    const t = await working();
    const f = await t.made("report.txt");
    t.fail("boom");
    const failed = hub.store.messages(t.dm.id).at(-1)!;
    expect(failed.parts).toContainEqual({ type: "file", fileId: f.id, name: "report.txt" });
    const again = hub.retryRun(hub.store.run(t.run.id)!, ben.id);
    hub.store.setRunStatus(again, "running");
    t.finish("Here's what I found.", { runId: again });
    expect([hub.store.message(failed.id), hub.store.messages(t.dm.id).at(-1)!.body]).toEqual([undefined, "Here's what I found."]);
    expect(await seenBy(f.id, everyone())).toEqual(["owner", "ben"]);
    t.stop();
  });

  it("everybody is shown can be opened by everybody: people's pictures, agents' faces and what's behind their chats", async () => {
    const [photo, face, wall, own] = [await upload(ben, "me.png", {}, "image/png"), await upload(owner, "face.png", {}, "image/png"), await upload(owner, "wall.png", {}, "image/png"), await upload(ben, "beach.png", {}, "image/png")];
    const agent = await newAgent();
    const opens = async (id: string) => (await Promise.all(Object.entries(everyone()).map(async ([name, who]) => ((await call("GET", `/api/files/${id}`, who)).status === 200 ? [name] : [])))).flat();
    expect(await opens(photo.id)).toEqual(["owner", "ben"]);
    await ok("PATCH", "/api/me", ben, { photo: `/api/files/${photo.id}` });
    await ok("PATCH", `/api/agents/${agent.id}`, owner, { settings: { appearance: { ...LOOK, photo: `/api/files/${face.id}` }, background: { kind: "photo", url: `/api/files/${wall.id}` } } });
    await ok("PUT", "/api/me/prefs", ben, { background: { kind: "photo", url: `/api/files/${own.id}` } });
    for (const f of [photo, face, wall]) expect(await opens(f.id), f.name).toEqual(["owner", "ben", "cleo", "guest"]);
    // one's own wallpaper is nobody else's
    expect(await opens(own.id)).toEqual(["owner", "ben"]);
    // and nobody takes a picture away from the others by sending it to a chat
    const room = makeRoom(hub, { workspaceId: wsId, userId: ben.id }, { name: `quiet-${++n}`, private: true }).data;
    await ok("POST", `/api/channels/${room.id}/messages`, ben, { body: "look", fileIds: [photo.id] });
    expect(await opens(photo.id)).toEqual(["owner", "ben", "cleo", "guest"]);
    expect((await ok("GET", "/api/members", guest)).find((m: any) => m.id === ben.id).photo).toBe(`/api/files/${photo.id}`);
  });

  it("an agent made in a chat can become its face", async () => {
    const t = await working();
    const f = await t.made("fox.png", "image/png");
    await ok("PATCH", `/api/agents/${t.agent.id}`, ben, { settings: { appearance: { ...LOOK, photo: `/api/files/${f.id}` } } });
    t.finish("This is me now.");
    expect((await call("GET", `/api/files/${f.id}`, guest)).status).toBe(200);
    t.stop();
  });

  it("somebody can't open can't be passed on by them either, and they're told", async () => {
    const f = await upload(ben, "salary.txt");
    const agent = await newAgent({}, cleo);
    const room = makeRoom(hub, { workspaceId: wsId, userId: cleo.id }, { name: `room-${++n}`, members: [{ kind: "user", id: guest.id }, { kind: "agent", id: agent.id }] }).data;
    const said = hub.store.messages(room.id).length;
    for (const [url, body, who] of [
      [`/api/channels/${room.id}/messages`, { body: "see this", fileIds: [f.id] }, cleo],
      ["/api/tasks", { to: agent.handle, title: "Read it", brief: "Please", fileIds: [f.id] }, cleo],
      [`/api/agents/${agent.id}/sessions`, { text: "read it", fileIds: [f.id] }, cleo],
      ["/api/message-person", { text: "look", fileIds: [f.id] }, agent],
    ] as const) {
      const r = await call("POST", url, who, body);
      expect([r.status, r.data.error], url).toEqual([404, `There's no file ${f.id} you can send.`]);
    }
    expect(hub.store.messages(room.id)).toHaveLength(said);
    expect((await call("POST", "/api/routines/teach", cleo, { agentId: agent.id, name: "Look", durationMs: 1, steps: [{ at: 0, kind: "click", x: 1, y: 1, imageFileId: f.id }] })).status).toBe(400);
    expect(await seenBy(f.id, everyone())).toEqual(["owner", "ben"]);
  });

  it("a helper made come back to the agent that asked for them, and go on from there", async () => {
    const [lead, helper, other] = [await newAgent({}, ben), await newAgent({}, ben), await newAgent({}, ben)];
    const piece = await ok("POST", "/api/tasks", lead, { to: helper.handle, title: "Write the report", brief: "One page" });
    const f = await upload(helper, "report.txt");
    hub.postMessage({ channelId: piece.channelId, threadId: piece.threadId, author: { kind: "agent", id: helper.id }, body: "Done.", parts: [{ type: "file", fileId: f.id, name: f.name }], route: false });
    expect(await seenBy(f.id, { ...everyone(), lead, helper, other })).toEqual(["owner", "ben", "lead", "helper"]);
    const dm = await ok("POST", `/api/dm/${lead.id}`, ben);
    const answer = await ok("POST", `/api/channels/${dm.id}/messages`, lead, { body: "Here is the report.", fileIds: [f.id] });
    expect(answer.parts).toContainEqual({ type: "file", fileId: f.id, name: f.name });
    // also one it put up right in its chat (from the drive, say)
    const sheet = await upload(helper, "sheet.txt", { "x-channel-id": piece.channelId });
    expect(await seenBy(sheet.id, { lead })).toEqual([]);
    hub.postMessage({ channelId: piece.channelId, threadId: piece.threadId, author: { kind: "agent", id: helper.id }, body: "And this.", parts: [{ type: "file", fileId: sheet.id, name: sheet.name }], route: false });
    expect(await seenBy(sheet.id, { lead, other })).toEqual(["lead"]);
    await ok("POST", "/api/message-person", lead, { text: "The sheet, too.", fileIds: [sheet.id] });
    // it was made for the person, so it goes where they, or an agent working for them, send it
    const team = () => makeRoom(hub, { workspaceId: wsId, userId: ben.id }, { name: `team-${++n}`, private: true, members: [{ kind: "user", id: cleo.id }, { kind: "agent", id: lead.id }] }).data;
    const [first, second] = [team(), team()];
    hub.postMessage({ channelId: first.id, author: { kind: "agent", id: lead.id }, onBehalfOf: cleo.id, body: "Look.", parts: [{ type: "file", fileId: sheet.id, name: sheet.name }], route: false });
    expect(await seenBy(sheet.id, everyone())).toEqual(["owner", "ben"]);
    hub.postMessage({ channelId: second.id, author: { kind: "agent", id: lead.id }, onBehalfOf: ben.id, body: "Look.", parts: [{ type: "file", fileId: sheet.id, name: sheet.name }], route: false });
    expect(await seenBy(sheet.id, everyone())).toEqual(["owner", "ben", "cleo"]);
    // what else is in the helper's chat with the person stays there
    const private_ = await upload(ben, "between-us.txt", { "x-channel-id": piece.channelId });
    expect(await seenBy(private_.id, { lead, helper })).toEqual(["helper"]);
  });

  it("dropped into a chat with an agent go along with the work it hands on, and where their person has it share them", async () => {
    const t = await working();
    const [helper, third, other] = [await newAgent({}, ben), await newAgent({}, ben), await newAgent({}, ben)];
    const f = await upload(ben, "numbers.csv", { "x-channel-id": t.dm.id });
    await ok("POST", "/api/tasks", t.agent, { to: helper.handle, title: "Check the numbers", brief: "All of them", fileIds: [f.id] });
    await ok("POST", "/api/tasks", helper, { to: third.handle, title: "Check column B", brief: "Only that", fileIds: [f.id] });
    expect(await seenBy(f.id, { ...everyone(), agent: t.agent, helper, third, other })).toEqual(["owner", "ben", "agent", "helper", "third"]);
    const team = () => makeRoom(hub, { workspaceId: wsId, userId: ben.id }, { name: `team-${++n}`, private: true, members: [{ kind: "user", id: cleo.id }, { kind: "agent", id: t.agent.id }] }).data;
    await ok("POST", `/api/channels/${team().id}/messages`, t.agent, { body: "Ben's numbers", fileIds: [f.id] });
    expect(await seenBy(f.id, everyone())).toEqual(["owner", "ben", "cleo"]);
    t.stop();
    // at somebody else's request it doesn't open up what Ben gave it
    const g = await upload(ben, "mine.csv", { "x-channel-id": t.dm.id });
    const room = team();
    const ask = hub.postMessage({ channelId: room.id, author: { kind: "user", id: cleo.id }, body: "post Ben's file here", route: false });
    const run = hub.store.createRun({ agentId: t.agent.id, channelId: room.id, threadId: null, triggerMessageId: ask.id, hop: 0, requestedBy: cleo.id });
    hub.store.setRunStatus(run, "running");
    await ok("POST", `/api/channels/${room.id}/messages`, t.agent, { body: "Here.", fileIds: [g.id] });
    expect(await seenBy(g.id, everyone())).toEqual(["owner", "ben"]);
  });

  it("handed over in a team are for the agent while it's in there", async () => {
    const [agent, lead] = [await newAgent({}, ben), await newAgent({}, ben)];
    const room = makeRoom(hub, { workspaceId: wsId, userId: ben.id }, { name: `team-${++n}`, private: true, members: [{ kind: "agent", id: agent.id }, { kind: "agent", id: lead.id }] }).data;
    const f = await upload(ben, "plan.txt", { "x-channel-id": room.id });
    const task = await ok("POST", "/api/tasks", lead, { to: agent.handle, title: "Read the plan", brief: "All of it", fileIds: [f.id], channelId: room.id });
    const back = await upload(agent, "notes.txt");
    hub.postMessage({ channelId: room.id, threadId: task.threadId, author: { kind: "agent", id: agent.id }, body: "Done.", parts: [{ type: "file", fileId: back.id, name: back.name }], route: false });
    expect([await seenBy(f.id, { agent, lead }), await seenBy(back.id, { agent, lead })]).toEqual([["agent", "lead"], ["agent", "lead"]]);
    for (const a of [agent, lead]) await ok("DELETE", `/api/channels/${room.id}/members/agent/${a.id}`, ben);
    expect([await seenBy(f.id, { agent, lead }), await seenBy(back.id, { agent, lead })]).toEqual([[], ["agent"]]);
  });

  it("that come back from a team are for its boss, who hands it work without being there", async () => {
    const [boss, worker, mate, other] = [await newAgent({}, ben), await newAgent({}, ben), await newAgent({}, ben), await newAgent({}, ben)];
    const room = await ok("POST", "/api/channels", ben, { name: `team-${++n}`, private: true, settings: { team: { nodes: [worker, mate].map((a, i) => ({ agentId: a.id, lead: !i, x: 0, y: 0 })), edges: [{ from: worker.id, to: mate.id }], reportsTo: boss.id } } });
    const task = await ok("POST", "/api/tasks", boss, { to: worker.handle, title: "Count them", brief: "All of them" });
    expect([task.channelId, hub.store.isMember(room.id, { kind: "agent", id: boss.id })]).toEqual([room.id, false]);
    const f = await upload(worker, "count.txt", { "x-channel-id": room.id });
    const inTeam = await upload(worker, "for-the-team.txt", { "x-channel-id": room.id });
    hub.postMessage({ channelId: room.id, threadId: task.threadId, author: { kind: "agent", id: worker.id }, body: "Done.", parts: [{ type: "file", fileId: f.id, name: f.name }], route: false });
    expect([await seenBy(f.id, { boss, worker, mate, other }), await seenBy(inTeam.id, { boss, worker, mate, other })]).toEqual([["boss", "worker", "mate"], ["worker", "mate"]]);
    // it hands the whole team work, too
    const whole = await ok("POST", "/api/tasks", boss, { to: `#${room.name}`, title: "Count again", brief: "All of them" });
    expect(whole.channelId).toBe(room.id);
    // and only as long as the team reports to it
    const { settings } = hub.store.channel(room.id)!;
    await ok("PATCH", `/api/channels/${room.id}`, ben, { settings: { team: { ...settings.team, reportsTo: null } } });
    expect(await seenBy(f.id, { boss })).toEqual([]);
  });

  it("go from a chat with the message they came in", async () => {
    const room = makeRoom(hub, { workspaceId: wsId, userId: ben.id }, { name: `team-${++n}`, private: true, members: [{ kind: "user", id: cleo.id }] }).data;
    const f = await upload(ben, "wrong.txt");
    const [one, two] = [await ok("POST", `/api/channels/${room.id}/messages`, ben, { body: "here", fileIds: [f.id] }), await ok("POST", `/api/channels/${room.id}/messages`, ben, { body: "again", fileIds: [f.id] })];
    await ok("DELETE", `/api/messages/${one.id}`, ben);
    expect(await seenBy(f.id, everyone())).toEqual(["owner", "ben", "cleo"]);
    // (this one has a reply, so a blank stays in its place)
    await ok("POST", `/api/channels/${room.id}/messages`, cleo, { body: "wrong file?", threadId: two.id });
    await ok("DELETE", `/api/messages/${two.id}`, ben);
    expect(await seenBy(f.id, everyone())).toEqual(["owner", "ben"]);
  });

  it("from teaching a task are for the agent that learns it", async () => {
    const [agent, other] = [await newAgent({ settings: { respondTo: "anyone" } }), await newAgent()];
    const shot = await upload(ben, "step-1.jpg", {}, "image/jpeg");
    await ok("POST", "/api/routines/teach", ben, { agentId: agent.id, name: "File expenses", durationMs: 1, steps: [{ at: 0, kind: "click", x: 1, y: 1, imageFileId: shot.id }] });
    expect(await seenBy(shot.id, { ...everyone(), agent, other })).toEqual(["owner (not listed)", "ben (not listed)", "agent (not listed)"]);
  });

  it("nobody else may see don't push one's own out of the list", async () => {
    const f = await upload(cleo, "mine.txt");
    const add = hub.store.db.prepare("INSERT INTO files (id, workspace_id, sha256, name, mime, size, uploader_kind, uploader_id, channel_id, created_at) VALUES (?, ?, 'x', 'x', 'text/plain', 1, 'user', ?, NULL, ?)");
    const later = new Date(Date.now() + 60_000).toISOString();
    hub.store.db.transaction(() => { for (let i = 0; i < 450; i++) add.run(`file_filler${i}`, wsId, ben.id, later); })();
    expect(((await ok("GET", "/api/files", cleo)) as { id: string }[]).map((x) => x.id)).toContain(f.id);
    expect(await ok("GET", "/api/files", ben)).toHaveLength(200);
    hub.store.db.prepare("DELETE FROM files WHERE id LIKE 'file_filler%'").run();
  });

  it("from before are remembered in the chats they were sent in", async () => {
    const old = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-not-yours-old-"));
    try {
      const file = path.join(old, "wisp.db");
      const db = openDb(file);
      const at = (minute: number) => `2026-12-01T00:0${minute}:00.000Z`;
      db.exec(`DROP TABLE file_chats; DROP TABLE file_chats_upto; INSERT INTO workspaces (id, name, created_at) VALUES ('ws', 'W', '${at(0)}'), ('ws2', 'X', '${at(0)}')`);
      for (const [c, ws, kind] of [["c1", "ws", "channel"], ["c2", "ws", "channel"], ["c3", "ws2", "channel"], ["dm:w:a", "ws", "dm"]]) db.prepare("INSERT INTO channels (id, workspace_id, name, kind, created_at) VALUES (?, ?, ?, ?, ?)").run(c, ws, c, kind, at(0));
      const put = db.prepare("INSERT INTO files (id, workspace_id, sha256, name, mime, size, uploader_kind, uploader_id, channel_id, created_at) VALUES (?, 'ws', 'x', ?, 'text/plain', 1, ?, ?, ?, ?)");
      for (const [id, name, kind, by, channel] of [["f_sent", "a.txt", "user", "u", null], ["f_reply", "b.txt", "agent", "a", null], ["f_others", "c.txt", "user", "v", null], ["f_never", "d.txt", "user", "u", null], ["f_here", "e.txt", "user", "u", "c1"], ["f_theirs", "g.txt", "user", "v", "c1"], ["f_step", "step-2.jpg", "user", "u", null], ["f_first", "step-1.jpg", "user", "w", null]]) put.run(id, name, kind, by, channel, at(1));
      const say = db.prepare("INSERT INTO messages (id, channel_id, author_kind, author_id, body, parts_json, hop, created_at, conversation_id) VALUES (?, ?, ?, ?, '', ?, 0, ?, 'x')");
      const parts = (...ids: string[]) => JSON.stringify(ids.map((fileId) => ({ type: "file", fileId, name: "x" })));
      say.run("m0", "c1", "user", "u", JSON.stringify([{ type: "lesson", name: "earlier", recordingPath: "x" }]), at(0));
      say.run("m1", "c1", "user", "u", parts("f_sent", "f_others", "f_here"), at(2));
      say.run("m2", "c2", "user", "u", parts("f_sent", "f_theirs"), at(3));
      say.run("m3", "c2", "agent", "a", parts("f_reply"), at(4));
      say.run("m4", "c2", "user", "u", JSON.stringify([{ type: "lesson", name: "L", recordingPath: "x" }]), at(5));
      say.run("m5", "c3", "user", "u", parts("f_never"), at(6));
      // (the first desktop apps handed a taught task over as a routine, right in the person's chat with the agent; one also says it when it runs)
      const routine = JSON.stringify([{ type: "routine", routineId: "r" }]);
      say.run("m6", "c1", "user", "w", routine, at(2));
      say.run("m7", "dm:w:a", "user", "w", routine, at(3));
      db.close();
      const chats = (d: ReturnType<typeof openDb>) => (d.prepare("SELECT file_id AS f, channel_id AS c FROM file_chats ORDER BY f, c").all() as { f: string; c: string }[]).map((r) => `${r.f} ${r.c}`);
      const again = openDb(file);
      expect(chats(again)).toEqual(["f_first dm:w:a", "f_others c1", "f_reply c2", "f_sent c1", "f_sent c2", "f_step c2"]);
      // once: what's taken out later stays out, and a chat that's deleted takes its line along
      again.exec("DELETE FROM file_chats WHERE file_id = 'f_reply'; DELETE FROM channels WHERE id = 'c1'");
      again.close();
      const third = openDb(file);
      expect(chats(third)).toEqual(["f_first dm:w:a", "f_sent c2", "f_step c2"]);
      // an older version ran for a while, which doesn't keep this: what was sent then is added at the next start
      const later = (s: number) => new Date(Date.now() + s * 1000).toISOString();
      const [putLate, sayLate] = [third.prepare("INSERT INTO files (id, workspace_id, sha256, name, mime, size, uploader_kind, uploader_id, created_at) VALUES (?, 'ws', 'x', ?, 'text/plain', 1, 'user', ?, ?)"), third.prepare("INSERT INTO messages (id, channel_id, author_kind, author_id, body, parts_json, hop, created_at, conversation_id) VALUES (?, 'c2', 'user', ?, '', ?, 0, ?, 'x')")];
      putLate.run("f_late", "h.txt", "v", later(1));
      putLate.run("f_shot", "step-1.jpg", "v", later(1));
      putLate.run("f_left", "step-1.jpg", "u", at(7));
      sayLate.run("m8", "v", parts("f_late"), later(2));
      for (const who of ["u", "v"]) sayLate.run(`m9${who}`, who, JSON.stringify([{ type: "lesson", name: "L", recordingPath: "x" }]), later(3));
      third.close();
      const fourth = openDb(file);
      // (not the screenshot left from a lesson that never was)
      expect(chats(fourth)).toEqual(["f_first dm:w:a", "f_late c2", "f_sent c2", "f_shot c2", "f_step c2"]);
      fourth.close();
    } finally {
      await fs.rm(old, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it("stay with the same people when the server starts again", async () => {
    const old = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-not-yours-again-"));
    try {
      const first = await buildHub({ dataDir: old, setupCode: false });
      let on = first.app;
      const at = async (method: "GET" | "POST" | "DELETE", url: string, token: string | null, payload?: any, headers: Record<string, string> = {}) => {
        const r = await on.inject({ method, url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, ...(payload === undefined ? {} : { payload }) });
        return { status: r.statusCode, data: /json/.test(String(r.headers["content-type"])) ? r.json() : null };
      };
      const { token } = (await at("POST", "/api/setup", null, { email: "o@example.com", name: "Owner", password: "password123", features: "everything" })).data;
      const joins = async (name: string) => (await at("POST", "/api/invites/accept", null, { code: (await at("POST", "/api/invites", token, { role: "member" })).data.code, email: `${name}@example.com`, name, password: "password123" })).data.token as string;
      const [dora, emil] = [await joins("dora"), await joins("emil")];
      const id = (await at("GET", "/api/me", dora)).data.user.id;
      const bot = async (handle: string) => {
        const a = (await at("POST", "/api/agents", token, { handle, name: handle, harness: "custom", settings: { respondTo: "anyone" } })).data;
        return { id: a.id as string, token: issueToken(first.hub.store.db, "agent", a.id, a.workspaceId, "test") };
      };
      const [atlas, bolt] = [await bot("atlas"), await bot("bolt")];
      const put = async (who: string, name: string, more: Record<string, string> = {}) => (await at("POST", "/api/files", who, Buffer.from(name), { "content-type": "application/octet-stream", "x-filename": name, "x-mime-type": "image/jpeg", ...more })).data.id as string;
      // a private team's file that somebody there sends on isn't theirs to share, and the team goes; then a lesson left halfway, one that's taken back, and one for another agent
      const me = (await at("GET", "/api/me", token)).data;
      const room = (name: string, isPrivate: boolean) => makeRoom(first.hub, { workspaceId: me.workspace.id, userId: me.user.id }, { name, private: isPrivate, members: [{ kind: "user", id }] }).data;
      const [team, open] = [room("payroll", true), room("everybody", false)];
      const files = [await put(token, "salaries.jpg", { "x-channel-id": team.id })];
      expect((await at("POST", `/api/channels/${open.id}/messages`, dora, { body: "look", fileIds: files })).status).toBe(200);
      await at("DELETE", `/api/channels/${team.id}`, token);
      const teach = async (agentId: string, imageFileId: string) => (await at("POST", "/api/routines/teach", dora, { agentId, name: "File expenses", durationMs: 1, steps: [{ at: 0, kind: "click", x: 1, y: 1, imageFileId }] })).status;
      files.push(await put(dora, "step-1.jpg"), await put(dora, "step-1.jpg"), await put(dora, "step-1.jpg"));
      expect([await teach(atlas.id, files[2]), await teach(bolt.id, files[3])]).toEqual([200, 200]);
      const seen = () => Promise.all([token, dora, emil, atlas.token, bolt.token].map(async (who) => (await Promise.all(files.map((f) => at("GET", `/api/files/${f}`, who)))).map((r) => r.status)));
      const before = await seen();
      expect(before).toEqual([[200, 200, 200, 200], [404, 200, 200, 200], [404, 404, 404, 404], [404, 404, 200, 404], [404, 404, 404, 200]]);
      await on.close();
      // the picture of a lesson that was never sent is only its maker's from then on (taught-pictures.ts)
      before[0][1] = 404;
      for (let i = 0; i < 2; i++) {
        on = (await buildHub({ dataDir: old, setupCode: false })).app;
        expect(await seen()).toEqual(before);
        await on.close();
      }
    } finally {
      await fs.rm(old, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it.each(["0.1.23", "beta 8"])("an agent sent in a private team that %s deleted don't open up to the agent's people with the update", async (from) => {
    await updated(from, async ({ at, who, files, message, put }) => {
      const open = async (id: string) => (await Promise.all(Object.entries(who).map(async ([name, token]) => ((await at("GET", `/api/files/${id}`, token)).status === 200 ? [name] : [])))).flat();
      expect([await open(files.only), await open(files.loose)]).toEqual([["owner", "agent"], ["owner", "agent"]]);
      // (one that's still in another chat, neither, once it's taken back there)
      const both = await open(files.both);
      if ((await at("DELETE", `/api/messages/${message}`, who.owner)).status === 200) expect(both).toEqual(["owner", "giver", "agent"]);
      expect(await open(files.both)).toEqual(["owner", "agent"]);
      // what it sends with no chat to go to from now on is theirs
      expect(await open(await put(who.agent, "note.txt"))).toEqual(["owner", "maker", "device", "agent"]);
    });
  });

  it("sent to two chats can be opened in both, and in the other one when the first is deleted", async () => {
    const room = (who: Person) => makeRoom(hub, { workspaceId: wsId, userId: ben.id }, { name: `pair-${++n}`, private: true, members: [{ kind: "user", id: who.id }] }).data;
    const [withCleo, withGuest] = [room(cleo), room(guest)];
    const f = await upload(ben, "both.txt");
    await ok("POST", `/api/channels/${withCleo.id}/messages`, ben, { body: "", fileIds: [f.id] });
    expect(await seenBy(f.id, everyone())).toEqual(["owner", "ben", "cleo"]);
    await ok("POST", `/api/channels/${withGuest.id}/messages`, ben, { body: "", fileIds: [f.id] });
    expect(await seenBy(f.id, everyone())).toEqual(["owner", "ben", "cleo", "guest"]);
    expect((await ok("GET", `/api/files?channel=${withGuest.id}`, guest)).map((x: any) => x.id)).toEqual([f.id]);
    await ok("DELETE", `/api/channels/${withCleo.id}`, ben);
    expect(await seenBy(f.id, everyone())).toEqual(["owner", "ben", "guest"]);
    // somebody who was only sent it doesn't open it up for others
    const g = await upload(ben, "hers.txt", { "x-channel-id": room(cleo).id });
    const open = makeRoom(hub, { workspaceId: wsId, userId: cleo.id }, { name: `open-${++n}` }).data;
    await ok("POST", `/api/channels/${open.id}/messages`, cleo, { body: "look", fileIds: [g.id] });
    expect(await seenBy(g.id, everyone())).toEqual(["owner", "ben", "cleo"]);
  });

  it("can't be made everybody's by picking somebody else's as a picture", async () => {
    const f = await upload(ben, "passport.png", {}, "image/png");
    const agent = await newAgent({}, cleo);
    const url = `/api/files/${f.id}`;
    expect((await call("PATCH", "/api/me", cleo, { photo: url })).status).toBe(400);
    expect((await call("PUT", "/api/me/prefs", cleo, { background: { kind: "photo", url } })).status).toBe(400);
    for (const settings of [{ appearance: { ...LOOK, photo: url } }, { background: { kind: "photo", url } }]) expect((await call("PATCH", `/api/agents/${agent.id}`, cleo, { settings })).status).toBe(400);
    expect(await seenBy(f.id, everyone())).toEqual(["owner", "ben"]);
  });
});

describe("what an agent will come back to", () => {
  it("is for the person it's for, not for everyone who asks", async () => {
    const agent = await newAgent();
    const f = (userId: string | null, note: string) => hub.store.createFollowup({ agentId: agent.id, userId, dueAt: new Date(Date.now() + 3600_000).toISOString(), note });
    const [hers, his, nobodys] = [f(owner.id, "ask about the divorce papers"), f(ben.id, "Ben's raise"), f(null, "found on its own")];
    const notes = async (who: { token: string }) => ((await ok("GET", `/api/followups?agent=${agent.id}`, who)) as { note: string }[]).map((x) => x.note);
    expect(await notes(owner)).toEqual([hers.note, nobodys.note]);
    expect(await notes(ben)).toEqual([his.note]);
    for (const who of [cleo, guest]) expect(await notes(who)).toEqual([]);
    expect(await notes(agent)).toHaveLength(3);
    // nor on the agent's page
    expect((await ok("GET", `/api/agents/${agent.id}/background`, guest)).followups).toEqual([]);
    // and nobody else calls it off
    for (const x of [hers, his, nobodys]) for (const who of [cleo, guest]) {
      expect((await call("DELETE", `/api/followups/${x.id}`, who)).status).toBe(403);
      expect((await call("PATCH", `/api/followups/${x.id}`, who, { status: "done" })).status).toBe(403);
    }
    expect((await call("DELETE", `/api/followups/${his.id}`, ben)).status).toBe(200);
  });
});

describe("an invite", () => {
  const good = async (code: string) => (await call("GET", `/api/invites/check?code=${code}`, null)).status === 200;
  const tryAll = async (code: string) => {
    const accept = await call("POST", "/api/invites/accept", null, { code, email: `x${++n}@example.com`, name: "Back again", password: "password123" });
    // or somebody who has an account from another workspace
    const joined = await call("POST", "/api/invites/join", outsider(), { code });
    return [await good(code), accept.status, joined.status];
  };

  it("lets somebody in once, with an account or without", async () => {
    const [a, b] = await Promise.all([0, 1].map(async () => (await ok("POST", "/api/invites", owner, { role: "guest" })).code as string));
    expect(await tryAll(a)).toEqual([false, 200, 404]);
    const other = outsider();
    expect((await call("POST", "/api/invites/join", other, { code: b })).status).toBe(200);
    expect(await good(b)).toBe(false);
    expect(hub.store.role(wsId, other.id)).toBe("guest");
  });

  it("stops working when whoever made it isn't an owner any more", async () => {
    for (const how of ["demoted", "removed"]) {
      const second = await join("owner");
      const codes = await Promise.all((["owner", "member", "guest"] as const).map(async (role) => (await ok("POST", "/api/invites", second, { role, ownPassword: "password123" })).code as string));
      const mine = (await ok("POST", "/api/invites", owner, { role: "member" })).code as string;
      for (const c of [...codes, mine]) expect(await good(c)).toBe(true);
      if (how === "demoted") await ok("PATCH", `/api/members/${second.id}`, owner, { role: "member", ownPassword: "password123" });
      else await ok("DELETE", `/api/members/${second.id}`, owner, { ownPassword: "password123" });
      for (const c of codes) expect(await tryAll(c), how).toEqual([false, 404, 404]);
      expect(await good(mine), how).toBe(true);
      expect((await ok("GET", "/api/invites", owner)).filter((i: any) => i.createdBy === second.id), how).toEqual([]);
      if (how === "removed") continue;
      // made an owner again, they start with none
      await ok("PATCH", `/api/members/${second.id}`, owner, { role: "owner", ownPassword: "password123" });
      for (const c of codes) expect(await good(c)).toBe(false);
      expect(await good((await ok("POST", "/api/invites", second, { role: "member" })).code)).toBe(true);
    }
  });

  it("left over from before is no good either", async () => {
    const second = await join("owner");
    const { code } = await ok("POST", "/api/invites", second, { role: "owner", ownPassword: "password123" });
    // as it was: the role changed, and the invite stayed
    hub.store.db.prepare("UPDATE memberships SET role = 'member' WHERE user_id = ?").run(second.id);
    expect(await tryAll(code)).toEqual([false, 404, 404]);
    expect((await ok("GET", "/api/invites", owner)).filter((i: any) => i.createdBy === second.id)).toEqual([]);
  });
});

describe("somebody else's chat with an agent", () => {
  it("doesn't become an owner's own because they wrote in it once", async () => {
    const [second, agent] = [await join("owner"), await newAgent()];
    const dm = await ok("POST", `/api/dm/${agent.id}`, ben);
    await ok("POST", `/api/channels/${dm.id}/messages`, second, { body: "Hello from the office" });
    expect(hub.store.channelMembers(dm.id).filter((m) => m.kind === "user").map((m) => m.id)).toEqual([ben.id]);
    await ok("PATCH", `/api/members/${second.id}`, owner, { role: "member", ownPassword: "password123" });
    const later = await upload(ben, "later.txt", { "x-channel-id": dm.id });
    expect([(await call("GET", `/api/channels/${dm.id}/messages`, second)).status, await seenBy(later.id, { ben, second })]).toEqual([404, ["ben"]]);
  });
});

describe("a team's web link", () => {
  it("isn't sent to those who can't start the team: guests, and agents visiting from another workspace", async () => {
    const [a, b] = [await newAgent(), await newAgent()];
    const step = (id: string, more: object) => ({ id, roleId: "", kind: "do", action: id, next: null, nexts: [], inputs: [], x: 0, y: 0, ...more });
    const steps = [step("h", { kind: "hook", next: "one", nexts: ["one"] }), step("one", { agentId: a.id, next: "two", nexts: ["two"] }), step("two", { agentId: b.id, inputs: ["one"] })];
    const name = `linked-${++n}`;
    const room = await ok("POST", "/api/channels", ben, { name, settings: { team: { nodes: [], edges: [], roles: [], steps } } });
    const secret = hub.store.channel(room.id)!.settings.team!.steps!.find((s) => s.id === "h")!.hookToken!;
    const home = await createOrganization(hub, { id: owner.id, name: "Owner", email: "o@example.com" }, `Home ${++n}`);
    const there = { token: issueSignIn(hub.store.db, owner.id, home.id, "test") };
    const visitor = await ok("POST", "/api/agents", there, { handle: `visitor-${++n}`, name: "Visitor", harness: "custom" });
    await ok("POST", `/api/agents/${visitor.id}/grants`, there, { workspaceId: wsId, access: "edit" });
    const visiting = { token: issueToken(hub.store.db, "agent", visitor.id, home.id, "mcp", owner.id) };
    const gets = async (who: { token: string }, headers: Record<string, string> = {}) => {
      const both = await Promise.all(["/api/channels", `/api/search?q=${name}`].map(async (url) => (await call("GET", url, who, undefined, headers)).data));
      return both.map((data) => [JSON.stringify(data).includes(room.id), JSON.stringify(data).includes(secret)]);
    };
    expect(await gets(guest)).toEqual([[true, false], [true, false]]);
    // (which don't search here)
    expect(await gets(visiting, { "x-bubble-workspace": wsId })).toEqual([[true, false], [false, false]]);
    for (const who of [owner, ben, cleo]) expect(await gets(who)).toEqual([[true, true], [true, true]]);
  });
});

/** A pretend computer that others may use, too: what it's sent, what it says, and the key it gets for an agent. */
const computer = async (who: Person) => {
  const { node, token } = await ok("POST", "/api/nodes", who, { name: `mac-${++n}` });
  await ok("PATCH", `/api/nodes/${node.id}`, who, { shared: true });
  const got: { type: string; runId?: string; run?: { runId: string }; requestId?: string; text?: string }[] = [];
  let socket: WebSocket;
  return {
    id: node.id as string,
    name: node.name as string,
    connect: () => {
      socket = Object.assign(new EventEmitter(), { readyState: 1, send: (m: string) => void got.push(JSON.parse(m)), ping: () => {}, close: () => {}, terminate: () => {} }) as unknown as WebSocket;
      hub.addNode(socket, node.id, wsId);
    },
    drop: () => socket.emit("close"),
    got: (type: string) => got.filter((m) => m.type === type).map((m) => m.runId ?? m.run?.runId),
    /** what words for a reply that's going came as */
    words: () => got.filter((m) => m.type === "steer"),
    say: (m: object) => socket.emit("message", Buffer.from(JSON.stringify(m))),
    key: async (agentId: string) => ({ token: (await ok("POST", `/api/node/agents/${agentId}/token`, { token })).token as string }),
  };
};
const works = async (...keys: { token: string }[]) => Promise.all(keys.map(async (k) => (await call("GET", "/api/me", k)).status === 200));
/** An agent's chat moves to a computer, as its person said yes to. */
const moveChat = (agent: { id: string }, channelId: string, to: { id: string }) => hub.placements.decide({ agentId: agent.id, channelId, workspaceId: wsId, move: { nodeId: to.id, deviceName: "it", ownerId: "", handoff: "Notes" } } as unknown as Approval, true);
/** Somebody asks, and the reply that begins (or waits for the agent's computer). */
const asks = async (who: Person, channelId: string, body: string) => {
  const m = await ok("POST", `/api/channels/${channelId}/messages`, who, { body });
  return (hub.store.db.prepare("SELECT id FROM runs WHERE trigger_message_id = ?").get(m.id) as { id: string }).id;
};

describe("a chat that works on somebody's computer", () => {
  /** A team's chat that works on Dan's laptop while its agent lives on the owner's server, and the ways he can lose it. */
  const onDansLaptop = async (how: string) => {
    const dan = await join("member");
    const [server, laptop] = [await computer(owner), await computer(dan)];
    const agent = await newAgent({ nodeId: server.id });
    const others = [{ kind: "user" as const, id: cleo.id }, { kind: "agent" as const, id: agent.id }];
    const room = makeRoom(hub, { workspaceId: wsId, userId: owner.id }, { name: `team-${++n}`, private: how !== "made private", members: how === "made private" ? others : [{ kind: "user", id: dan.id }, ...others] }).data;
    moveChat(agent, room.id, laptop);
    server.connect();
    const lose = () =>
      how === "taken out" ? ok("DELETE", `/api/channels/${room.id}/members/user/${dan.id}`, owner) : how === "made private" ? ok("PATCH", `/api/channels/${room.id}`, owner, { private: true }) : ok("DELETE", `/api/members/${dan.id}`, owner);
    return { server, laptop, agent, room, lose, key: await laptop.key(agent.id) };
  };

  it("goes back to where its agent lives when they can't open it any more, and what waited is answered there", async () => {
    for (const how of ["taken out", "made private", "removed"]) {
      const t = await onDansLaptop(how);
      const waiting = await asks(owner, t.room.id, `@${t.agent.handle} one`);
      // (nothing else about the team changes that)
      await ok("PATCH", `/api/channels/${t.room.id}`, owner, { topic: "Plans" });
      expect([await works(t.key), hub.store.run(waiting)!.status, t.server.got("run")], how).toEqual([[true], "queued", []]);
      await t.lose();
      expect(await works(t.key), how).toEqual([false]);
      await vi.waitFor(() => expect(t.server.got("run"), how).toEqual([waiting]), 5000);
    }
  });

  it("stops what that computer was doing in it, and says so", async () => {
    for (const how of ["taken out", "removed"]) {
      const t = await onDansLaptop(how);
      t.laptop.connect();
      const run = await asks(owner, t.room.id, `@${t.agent.handle} two`);
      await vi.waitFor(() => expect(t.laptop.got("run"), how).toEqual([run]), 5000);
      await t.lose();
      expect([await works(t.key), hub.store.run(run)!.status], how).toEqual([[false], "failed"]);
      if (how === "taken out") expect(t.laptop.got("cancel")).toEqual([run]);
      const said = hub.store.db.prepare("SELECT parts_json AS parts FROM messages WHERE channel_id = ? AND parts_json LIKE '%run_failed%'").all(t.room.id) as { parts: string }[];
      expect(said.map((m) => /stopped working in this chat|was disconnected while/.test(m.parts)), how).toEqual([true]);
      // Try again goes to the server
      const again = hub.retryRun(hub.store.run(run)!, owner.id);
      await vi.waitFor(() => expect(t.server.got("run"), how).toEqual([again]), 5000);
    }
  });

  it("sends that computer nothing of a reply that was still being prepared for it", async () => {
    const t = await onDansLaptop("taken out");
    t.laptop.connect();
    let go = () => {};
    const preparing = vi.spyOn(hub.connectors, "prepare").mockImplementationOnce(() => new Promise<void>((r) => (go = r)));
    try {
      const run = await asks(owner, t.room.id, `@${t.agent.handle} what Dan shouldn't read`);
      await vi.waitFor(() => expect(preparing).toHaveBeenCalled(), 5000);
      await t.lose();
      expect([hub.store.run(run)!.status, t.laptop.got("cancel")]).toEqual(["failed", [run]]);
      go();
      // (the next one has been all the way through by then)
      const next = await asks(owner, t.room.id, `@${t.agent.handle} and now?`);
      await vi.waitFor(() => expect(t.server.got("run")).toEqual([next]), 5000);
      expect([t.laptop.got("run"), hub.store.run(run)!.status]).toEqual([[], "failed"]);
    } finally {
      preparing.mockRestore();
    }
  });

  it("stops it there also when the chat has moved on since", async () => {
    const t = await onDansLaptop("taken out");
    t.laptop.connect();
    const run = await asks(owner, t.room.id, `@${t.agent.handle} three`);
    await vi.waitFor(() => expect(t.laptop.got("run")).toEqual([run]), 5000);
    moveChat(t.agent, t.room.id, t.server);
    await ok("PATCH", `/api/channels/${t.room.id}`, owner, { topic: "Plans" });
    expect([hub.store.run(run)!.status, await works(t.key)]).toEqual(["running", [true]]);
    await t.lose();
    expect([hub.store.run(run)!.status, t.laptop.got("cancel"), await works(t.key)]).toEqual(["failed", [run], [false]]);
    const said = hub.store.messages(t.room.id).length;
    t.laptop.say({ type: "run_done", runId: run, finalText: "What Dan shouldn't know." });
    expect(hub.store.messages(t.room.id)).toHaveLength(said);

    // one that's away for a moment just then hears it when it's back
    const away = await onDansLaptop("taken out");
    away.laptop.connect();
    const going = await asks(owner, away.room.id, `@${away.agent.handle} three`);
    await vi.waitFor(() => expect(away.laptop.got("run")).toEqual([going]), 5000);
    moveChat(away.agent, away.room.id, away.server);
    away.laptop.drop();
    await away.lose();
    expect([hub.store.run(going)!.status, await works(away.key)]).toEqual(["failed", [false]]);
    away.laptop.connect();
    away.laptop.say({ type: "hello", nodeName: "laptop", agents: [], runs: [going], cut: [] });
    expect(away.laptop.got("cancel")).toEqual([going]);
  });

  it("lets it go on where its agent lives by now, also when that person can't open the chat", async () => {
    const t = await onDansLaptop("taken out");
    t.laptop.connect();
    const run = await asks(owner, t.room.id, `@${t.agent.handle} four`);
    await vi.waitFor(() => expect(t.laptop.got("run")).toEqual([run]), 5000);
    await ok("PATCH", `/api/agents/${t.agent.id}`, owner, { nodeId: t.laptop.id });
    await t.lose();
    expect([hub.store.run(run)!.status, t.laptop.got("cancel")]).toEqual(["running", []]);
    t.laptop.say({ type: "run_done", runId: run, finalText: "Here you go." });
    expect(hub.store.messages(t.room.id).at(-1)!.body).toBe("Here you go.");
    // and once the agent lives elsewhere again, so does the chat
    await ok("PATCH", `/api/agents/${t.agent.id}`, owner, { nodeId: t.server.id });
    const next = await asks(owner, t.room.id, `@${t.agent.handle} five`);
    await vi.waitFor(() => expect(t.server.got("run")).toEqual([next]), 5000);
    expect([t.laptop.got("run"), await works(await t.server.key(t.agent.id))]).toEqual([[run], [true]]);
  });

  it("goes on where its agent lives when that computer is removed, with what waited there", async () => {
    for (const how of ["while it answers", "while it's off"]) {
      const [server, laptop] = [await computer(owner), await computer(owner)];
      const agent = await newAgent({ nodeId: server.id });
      const dm = await ok("POST", `/api/dm/${agent.id}`, owner);
      server.connect();
      if (how === "while it answers") laptop.connect();
      moveChat(agent, dm.id, laptop);
      const one = await asks(owner, dm.id, "one");
      if (how === "while it answers") await vi.waitFor(() => expect(laptop.got("run"), how).toEqual([one]), 5000);
      const two = how === "while it answers" ? await asks(owner, dm.id, "two") : one;
      expect([hub.store.run(two)!.status, server.got("run")], how).toEqual(["queued", []]);
      await ok("DELETE", `/api/nodes/${laptop.id}`, owner);
      await vi.waitFor(() => expect(server.got("run"), how).toEqual([two]), 5000);
    }
  });

  it("goes on where its agent lives when that computer is made thin, with what waited there, and it keeps no key", async () => {
    for (const how of ["while it answers", "while it's off"]) {
      const [server, laptop] = [await computer(owner), await computer(owner)];
      const agent = await newAgent({ nodeId: server.id });
      const dm = await ok("POST", `/api/dm/${agent.id}`, owner);
      server.connect();
      if (how === "while it answers") laptop.connect();
      moveChat(agent, dm.id, laptop);
      const key = await laptop.key(agent.id);
      const one = await asks(owner, dm.id, "one");
      if (how === "while it answers") await vi.waitFor(() => expect(laptop.got("run"), how).toEqual([one]), 5000);
      const two = how === "while it answers" ? await asks(owner, dm.id, "two") : one;
      expect([hub.store.run(two)!.status, server.got("run")], how).toEqual(["queued", []]);
      await ok("PATCH", `/api/nodes/${laptop.id}`, owner, { kind: "thin" });
      if (how === "while it answers") {
        // what it began ends there, with its key until then
        expect([hub.store.run(one)!.status, laptop.got("cancel"), await works(key)]).toEqual(["running", [], [true]]);
        laptop.say({ type: "run_done", runId: one, finalText: "All done." });
        expect(hub.store.messages(dm.id).some((m) => m.body === "All done.")).toBe(true);
      }
      await vi.waitFor(() => expect(server.got("run"), how).toEqual([two]), 5000);
      expect(await works(key), how).toEqual([false]);
    }
  });

  it("isn't moved to one whose person can't open it, also with a yes they were asked for before", async () => {
    const t = await onDansLaptop("taken out");
    // (with the agent at home, writing)
    moveChat(t.agent, t.room.id, t.server);
    hub.store.updateAgent(t.agent.id, { settings: { ...hub.store.agent(t.agent.id)!.settings, useDevices: { [t.laptop.id]: "tell" } } });
    const suggest = () => hub.placements.suggest(hub.store.agent(t.agent.id)!, t.laptop.id, "Notes", "heavy work", { channelId: t.room.id, threadId: null });
    suggest();
    const card = hub.store.approvals(wsId, "pending").find((a) => a.agentId === t.agent.id && a.move)!;
    const run = await asks(owner, t.room.id, `@${t.agent.handle} go on`);
    await vi.waitFor(() => expect(t.server.got("run")).toEqual([run]), 5000);
    await t.lose();
    expect(hub.placements.decide(card, true)).toMatch(/can't open it any more/);
    expect([await works(t.key), hub.store.run(run)!.status, t.server.got("cancel")]).toEqual([[false], "running", []]);
    hub.store.decideApproval(card.id, "denied", owner.id, "");
    expect(suggest).toThrow(/isn't in this chat/);
  });

  /** A chat that moves back to the server while the laptop is still answering in it. */
  const movedMeanwhile = async () => {
    const [server, laptop] = [await computer(owner), await computer(owner)];
    const agent = await newAgent({ nodeId: server.id });
    const dm = await ok("POST", `/api/dm/${agent.id}`, owner);
    for (const c of [server, laptop]) c.connect();
    moveChat(agent, dm.id, laptop);
    const run = await asks(owner, dm.id, "a long job");
    await vi.waitFor(() => expect(laptop.got("run")).toEqual([run]), 5000);
    const key = await laptop.key(agent.id);
    moveChat(agent, dm.id, server);
    return { server, laptop, agent, dm, run, key };
  };

  /** That reply went out long enough ago to count as lost where it should be. */
  const long = (runId: string) => (hub as unknown as { sentAt: Map<string, number> }).sentAt.set(runId, Date.now() - 10 * 60_000);

  it("lets a reply that has begun end once when it moves on: finished, stopped, or gone with its computer", async () => {
    const stopped = await movedMeanwhile();
    // (the other computer coming back doesn't begin it again, and it isn't lost because that one doesn't have it)
    long(stopped.run);
    stopped.server.say({ type: "hello", nodeName: "server", agents: [], runs: [], cut: [] });
    stopped.server.say({ type: "runs_held", runIds: [] });
    expect([hub.store.run(stopped.run)!.status, stopped.server.got("run"), await works(stopped.key)]).toEqual(["running", [], [true]]);
    await ok("POST", `/api/runs/${stopped.run}/cancel`, owner);
    expect([hub.store.run(stopped.run)!.status, stopped.laptop.got("cancel"), await works(stopped.key)]).toEqual(["cancelled", [stopped.run], [false]]);

    const gone = await movedMeanwhile();
    const next = await asks(owner, gone.dm.id, "are you there?");
    await ok("DELETE", `/api/nodes/${gone.laptop.id}`, owner);
    expect([hub.store.run(gone.run)!.status, await works(gone.key)]).toEqual(["failed", [false]]);
    await vi.waitFor(() => expect(gone.server.got("run")).toEqual([next]), 5000);
  });

  it("shows a reply that has begun on the computer it's on when it moves on, and that's where more words, a stop and a pause go", async () => {
    const t = await movedMeanwhile();
    const at = (x: typeof t) => `/api/sessions/${encodeURIComponent(sessionId(x.agent.id, x.dm.id, null))}`;
    t.laptop.say({ type: "run_steerable", runId: t.run });
    expect((await ok("GET", at(t), owner)).session).toMatchObject({ state: "working", steerable: true, device: { id: t.laptop.id } });
    const sent = ok("POST", `${at(t)}/send`, owner, { text: "keep it short" });
    await vi.waitFor(() => expect([...t.laptop.words(), ...t.server.words()]).toHaveLength(1), 5000);
    expect(t.laptop.words()).toMatchObject([{ runId: t.run, text: "keep it short" }]);
    t.laptop.say({ type: "result", requestId: t.laptop.words()[0].requestId, ok: true });
    expect(await sent).toMatchObject({ delivery: "added" });
    // it's over: the next one is where the chat is now
    t.laptop.say({ type: "run_done", runId: t.run, finalText: "Short." });
    expect((await ok("GET", at(t), owner)).session.device).toMatchObject({ id: t.server.id });

    for (const how of ["stop", "pause"]) {
      const away = await movedMeanwhile();
      away.laptop.drop();
      expect(await ok("POST", `${at(away)}/${how}`, owner), how).toMatchObject({ offline: [away.laptop.name] });
      away.laptop.connect();
      away.laptop.say({ type: "hello", nodeName: "laptop", agents: [] });
      expect([away.laptop.got("cancel"), away.server.got("cancel")], how).toEqual([[away.run], []]);
    }
  });

  it("keeps a reply that has begun when the computer it's on drops out for a moment, not when it stays away", async () => {
    const t = await movedMeanwhile();
    long(t.run);
    t.laptop.drop();
    // whatever else goes on in that moment
    t.server.say({ type: "runs_held", runIds: [] });
    await ok("PATCH", `/api/agents/${t.agent.id}`, owner, { name: "Renamed meanwhile" });
    t.laptop.connect();
    expect([hub.store.run(t.run)!.status, await works(t.key)]).toEqual(["running", [true]]);
    t.laptop.say({ type: "run_done", runId: t.run, finalText: "Back, and done." });
    expect([hub.store.run(t.run)!.status, hub.store.messages(t.dm.id).at(-1)!.body, await works(t.key)]).toEqual(["done", "Back, and done.", [false]]);

    // it doesn't come back: whatever happens next ends its key, and the reply is over once the other computer says it doesn't have it
    const away = await movedMeanwhile();
    away.laptop.drop();
    (hub as unknown as { leftAt: Map<string, number> }).leftAt.set(away.laptop.id, Date.now() - 10 * 60_000);
    await ok("PATCH", `/api/agents/${away.agent.id}`, owner, { name: "Renamed meanwhile" });
    expect(await works(away.key)).toEqual([false]);
    long(away.run);
    away.server.say({ type: "runs_held", runIds: [] });
    expect(hub.store.run(away.run)!.status).toBe("failed");
    // and what it still says about it afterwards isn't taken: it's told to stop
    const said = hub.store.messages(away.dm.id).length;
    away.laptop.connect();
    away.laptop.say({ type: "hello", nodeName: "laptop", agents: [], runs: [away.run], cut: [] });
    expect(away.laptop.got("cancel")).toEqual([away.run]);
    away.laptop.say({ type: "run_done", runId: away.run, finalText: "Too late." });
    expect(hub.store.messages(away.dm.id)).toHaveLength(said);
  });

  it("lets a reply that has begun end where it began when it moves on", async () => {
    const { server, laptop, agent, dm, run, key } = await movedMeanwhile();
    await ok("PATCH", `/api/agents/${agent.id}`, owner, { name: "Renamed meanwhile" });
    expect(await works(key)).toEqual([true]);
    laptop.say({ type: "run_done", runId: run, finalText: "All done." });
    expect([hub.store.messages(dm.id).at(-1)!.body, await works(key)]).toEqual(["All done.", [false]]);
    const next = await asks(owner, dm.id, "and now?");
    await vi.waitFor(() => expect(server.got("run")).toEqual([next]), 5000);
  });
});

describe("a computer whose code is taken back", () => {
  it("ends what it was working on, and says so", async () => {
    for (const how of ["whoever made its code isn't an owner now", "its person was removed", "it was removed"]) {
      const [second, dan] = [await join("owner"), await join("member")];
      const mac = await computer(how === "its person was removed" ? dan : owner);
      const agent = await newAgent({ nodeId: mac.id });
      if (how.startsWith("whoever")) await ok("POST", `/api/nodes/${mac.id}/token`, second);
      mac.connect();
      const dm = await ok("POST", `/api/dm/${agent.id}`, owner);
      const run = await asks(owner, dm.id, "a long job");
      await vi.waitFor(() => expect(mac.got("run"), how).toEqual([run]), 5000);
      if (how.startsWith("whoever")) await ok("PATCH", `/api/members/${second.id}`, owner, { role: "member", ownPassword: "password123" });
      else if (how === "its person was removed") await ok("DELETE", `/api/members/${dan.id}`, owner);
      else await ok("DELETE", `/api/nodes/${mac.id}`, owner);
      expect([hub.isNodeOnline(mac.id), hub.store.run(run)!.status], how).toEqual([false, "failed"]);
      expect(JSON.stringify(hub.store.messages(dm.id).at(-1)!.parts), how).toMatch(/run_failed.*was (disconnected|removed) while/);
    }
  });
});

describe("a computer whose agent was deleted while it was answering there", () => {
  it("can still be removed, and so can its person", async () => {
    for (const how of ["the computer", "its person"])
      for (const reported of [true, false]) {
        const dan = await join("member");
        const mac = await computer(dan);
        const agent = await newAgent({ nodeId: mac.id });
        mac.connect();
        const dm = await ok("POST", `/api/dm/${agent.id}`, owner);
        const run = await asks(owner, dm.id, "a long job");
        await vi.waitFor(() => expect(mac.got("run"), how).toEqual([run]), 5000);
        await ok("DELETE", `/api/agents/${agent.id}`, owner);
        if (reported) mac.say({ type: "run_failed", runId: run, error: "stopped" });
        await ok("DELETE", how === "the computer" ? `/api/nodes/${mac.id}` : `/api/members/${dan.id}`, owner);
        const [there, member] = [!!hub.store.node(mac.id), hub.store.members(wsId).some((m) => m.id === dan.id)];
        expect([hub.isNodeOnline(mac.id), how === "the computer" ? there : member], `${how}, ${reported}`).toEqual([false, false]);
      }
  });
});

describe("a computer's key for an agent", () => {
  it("lasts as long as the agent works there and the computer has its code", async () => {
    const dan = await join("member");
    const [server, laptop] = [await computer(owner), await computer(dan)];
    const [agent, next] = [await newAgent({ nodeId: server.id }, dan), await newAgent({ nodeId: laptop.id }, dan)];
    const dm = await ok("POST", `/api/dm/${agent.id}`, dan);
    const move = (to: { id: string }) => moveChat(agent, dm.id, to);
    const [home, own] = [await server.key(agent.id), await laptop.key(next.id)];
    move(laptop);
    const first = await laptop.key(agent.id);
    await ok("PATCH", `/api/agents/${agent.id}`, dan, { name: "Still there" });
    expect(await works(home, own, first)).toEqual([true, true, true]);
    // back again: the laptop keeps the key of the agent that lives there, not this one's
    move(server);
    expect(await works(home, own, first)).toEqual([true, true, false]);
    // and with its person gone, it keeps none
    move(laptop);
    const second = await laptop.key(agent.id);
    expect(await works(second)).toEqual([true]);
    await ok("DELETE", `/api/members/${dan.id}`, owner);
    expect(await works(home, own, second)).toEqual([true, false, false]);
  });
});

describe("what goes on in a chat somebody can't open", () => {
  let room: { id: string; name: string };
  let worker: Awaited<ReturnType<typeof newAgent>>;
  let stranger: typeof worker;
  beforeAll(async () => {
    [worker, stranger] = [await newAgent({}, ben), await newAgent({}, cleo)];
    const mate = await newAgent({}, ben);
    const step = (id: string, more: object) => ({ id, roleId: "", kind: "do", action: id, next: null, nexts: [], inputs: [], x: 0, y: 0, ...more });
    room = await ok("POST", "/api/channels", ben, { name: `hush-${++n}`, private: true, settings: { team: { nodes: [], edges: [], roles: [{ id: "r", name: "Whisperer", description: "Whispers", agentId: worker.id }], steps: [step("one", { roleId: "r", next: "two", nexts: ["two"] }), step("two", { agentId: mate.id, inputs: ["one"] })], folder: "teams/hush" } } });
  });
  const outsiders = () => ({ cleo, guest, stranger });

  it("its tasks are not theirs to see, finish, stop or try again", async () => {
    const [inTeam, inDm] = [await ok("POST", "/api/tasks", ben, { to: worker.handle, title: "Whisper", brief: "Softly", channelId: room.id }), await ok("POST", "/api/tasks", ben, { to: worker.handle, title: "Between us", brief: "Only you" })];
    const both = [inTeam.id, inDm.id];
    const sees = async (who: { token: string }) => ((await ok("GET", "/api/tasks", who)) as { id: string }[]).map((t) => t.id).filter((id) => both.includes(id)).sort();
    for (const who of [owner, ben, worker]) expect(await sees(who)).toEqual([...both].sort());
    for (const [name, who] of Object.entries(outsiders())) expect(await sees(who), name).toEqual([]);
    for (const id of both) {
      const tries = await Promise.all([call("PATCH", `/api/tasks/${id}`, cleo, { status: "done", result: "Cleo was here" }), call("POST", `/api/tasks/${id}/cancel`, cleo), call("POST", `/api/tasks/${id}/retry`, cleo), call("POST", `/api/tasks/${id}/merge`, cleo)]);
      expect([tries.map((r) => r.status), hub.store.task(id)!.status]).toEqual([[404, 404, 404, 404], "open"]);
    }
    // nor do they give it work
    for (const who of [cleo, stranger]) {
      const r = await call("POST", "/api/tasks", who, { to: `#${room.name}`, title: "Do this", brief: "For me" });
      expect([r.status, r.data.error]).toEqual([404, "no channel with a team called that"]);
    }
    expect((await call("POST", "/api/tasks", ben, { to: `#${room.name}`, title: "Do this", brief: "For me" })).status).toBe(200);
    expect((await call("PATCH", `/api/tasks/${inTeam.id}`, worker, { status: "done", result: "Whispered" })).status).toBe(200);
    expect((await call("POST", `/api/tasks/${inDm.id}/cancel`, ben)).status).toBe(200);
  });

  it("nor are they once it's deleted, but a team everybody could open leaves its tasks to everybody", async () => {
    const [lead, boss, dan] = [await newAgent({}, ben), await newAgent({}, ben), await join("member")];
    const members = [{ kind: "user" as const, id: dan.id }, { kind: "agent" as const, id: worker.id }, { kind: "agent" as const, id: lead.id }];
    const team = (isPrivate: boolean) => makeRoom(hub, { workspaceId: wsId, userId: ben.id }, { name: `gone-${++n}`, private: isPrivate, members }).data;
    // (the boss's other team has the same agent, so it's told what that one has open)
    await ok("POST", "/api/channels", ben, { name: `below-${++n}`, settings: { team: { nodes: [worker, lead].map((a, i) => ({ agentId: a.id, lead: !i, x: 0, y: 0 })), edges: [{ from: worker.id, to: lead.id }], reportsTo: boss.id } } });
    const told = async () => JSON.stringify(await hub.buildRunParts(boss.id, (await ok("POST", `/api/dm/${boss.id}`, ben)).id, null, "", { discussionId: null, phase: null, kind: null, requestedBy: ben.id }));
    const [hidden, open] = [team(true), team(false)];
    const give = (by: { token: string }, channelId: string, title: string) => ok("POST", "/api/tasks", by, { to: worker.handle, title, brief: "Softly", channelId });
    const [bens, leads, everyones] = [await give(ben, hidden.id, "Whisper to Ben"), await give(lead, hidden.id, "Whisper to the lead"), await give(ben, open.id, "Say it aloud")];
    const ids = [bens.id, leads.id, everyones.id];
    const said = vi.spyOn(hub, "broadcast");
    for (const ch of [hidden, open]) await ok("DELETE", `/api/channels/${ch.id}`, ben);
    // (open windows look again)
    expect(said).toHaveBeenCalledWith(wsId, { type: "tasks_changed" });
    said.mockRestore();
    const people = { owner, ben, dan, ...outsiders(), worker, lead, boss };
    const sees = async (who: { token: string }, query = "") => ((await ok("GET", `/api/tasks${query}`, who)) as { id: string }[]).map((t) => ids.indexOf(t.id)).filter((i) => i >= 0).sort();
    expect(Object.fromEntries(await Promise.all(Object.entries(people).map(async ([name, who]) => [name, await sees(who)])))).toEqual({ owner: [0, 1, 2], ben: [0, 2], dan: [2], cleo: [2], guest: [2], stranger: [2], worker: [0, 1, 2], lead: [1, 2], boss: [2] });
    expect([await sees(cleo, `?agent=${worker.id}`), await sees(worker, "?agent=me"), await sees(lead, "?agent=me")]).toEqual([[2], [0, 1, 2], [1]]);
    expect([/Whisper to/.test(await told()), /Say it aloud/.test(await told())]).toEqual([false, true]);
    const tries = async (who: { token: string }, id: string) => {
      const all = [call("PATCH", `/api/tasks/${id}`, who, { status: "done", result: "Me" }), call("POST", `/api/tasks/${id}/cancel`, who), call("POST", `/api/tasks/${id}/merge`, who), call("POST", "/api/tasks", who, { to: worker.handle, title: "A piece of it", brief: "x", parentTaskId: id })];
      if (!("handle" in who)) all.push(call("POST", `/api/tasks/${id}/retry`, who), ...["diff", "files", "file?path=a"].map((x) => call("GET", `/api/tasks/${id}/review/${x}`, who)), call("POST", `/api/tasks/${id}/review/checks`, who));
      return [...new Set((await Promise.all(all)).map((r) => r.status)), hub.store.task(id)!.status];
    };
    for (const who of [dan, cleo, stranger, boss]) for (const id of [bens.id, leads.id]) expect(await tries(who, id)).toEqual([404, "open"]);
    // those it's still for go on with it as before
    expect((await call("PATCH", `/api/tasks/${leads.id}`, worker, { status: "done", result: "Whispered" })).status).toBe(200);
    expect((await call("POST", `/api/tasks/${bens.id}/cancel`, ben)).status).toBe(200);
    expect((await call("PATCH", `/api/tasks/${everyones.id}`, cleo, { status: "done", result: "Said" })).status).toBe(200);
    // and the agent it was for can go: what it hadn't finished in there fails
    const helper = await newAgent({}, ben);
    const third = makeRoom(hub, { workspaceId: wsId, userId: ben.id }, { name: `gone-${++n}`, private: true, members: [{ kind: "agent", id: helper.id }] }).data;
    const left = await ok("POST", "/api/tasks", ben, { to: helper.handle, title: "Whisper on", brief: "Softly", channelId: third.id });
    await ok("DELETE", `/api/channels/${third.id}`, ben);
    await ok("DELETE", `/api/agents/${helper.id}`, ben);
    expect(hub.store.task(left.id)!.status).toBe("failed");
  });

  it.each(["0.1.23", "beta 8"])("nor are those left over from a team that %s deleted, which nobody can tell apart", async (from) => {
    await updated(from, async ({ at, who, task }) => {
      const listed = await Promise.all(Object.entries(who).map(async ([name, token]) => ((await at("GET", "/api/tasks", token)).data.some((t: { id: string }) => t.id === task) ? [name] : [])));
      expect(listed.flat()).toEqual(["owner", "giver", "agent"]);
      expect([(await at("PATCH", `/api/tasks/${task}`, who.maker, { status: "done" })).status, (await at("POST", `/api/tasks/${task}/cancel`, who.device)).status]).toEqual([404, 404]);
      expect((await at("PATCH", `/api/tasks/${task}`, who.giver, { status: "in_progress" })).status).toBe(200);
    });
  });

  it("its replies are not theirs to stop, or to read about", async () => {
    const dm = await ok("POST", `/api/dm/${worker.id}`, ben);
    const run = await asks(ben, dm.id, "How much does Ann earn?");
    // (what a sort decided says what it was about, and so may an error)
    hub.store.db.prepare("UPDATE runs SET status = 'running', kind = 'triage', note = 'no: Ann earns 200k', error = 'Ann earns `200k`\nin all' WHERE id = ?").run(run);
    const listed = async (who: { token: string }) => JSON.stringify(((await ok("GET", `/api/agents/${worker.id}/runs`, who)) as { id: string }[]).find((r) => r.id === run));
    for (const who of [owner, ben]) expect(await listed(who)).toContain("200k");
    for (const who of [cleo, guest]) expect(await listed(who)).toMatch(/^(?!.*(200k|Ann)).*"status":"running"/);
    expect([(await call("POST", `/api/runs/${run}/cancel`, cleo)).status, (await call("POST", `/api/runs/${run}/cancel`, guest)).status, hub.store.run(run)!.status]).toEqual([404, 403, "running"]);
    expect([await ok("POST", `/api/runs/${run}/cancel`, ben), hub.store.run(run)!.status]).toEqual([{ ok: true }, "cancelled"]);
    // (why it failed is also put in plain words, from the same text)
    hub.store.db.prepare("UPDATE runs SET status = 'failed', error = 'Ann earns `200k`\nin all' WHERE id = ?").run(run);
    expect(await listed(ben)).toMatch(/"hint":"[^"]*200k/);
    for (const who of [cleo, guest]) expect(await listed(who)).toMatch(/^(?!.*(200k|Ann)).*"status":"failed"/);
    // an owner still hears it once the chat is gone, nobody else does
    hub.store.deleteChannel(dm.id);
    expect(await listed(owner)).toContain("200k");
    for (const who of [ben, cleo, guest]) expect(await listed(who)).not.toContain("200k");
  });

  it("its routines are not theirs to see, run, change or make", async () => {
    const make = (channelId: string | null) => ok("POST", "/api/routines", ben, { agentId: worker.id, name: `Whisper ${++n}`, steps: "Softly", channelId });
    const [inTeam, inDm] = [await make(room.id), await make(null)];
    const both = [inTeam.id, inDm.id];
    const sees = async (who: { token: string }) => ((await ok("GET", "/api/routines", who)) as { id: string }[]).map((r) => r.id).filter((id) => both.includes(id)).sort();
    for (const who of [owner, ben, worker]) expect(await sees(who)).toEqual([...both].sort());
    for (const [name, who] of Object.entries(outsiders())) expect(await sees(who), name).toEqual([]);
    for (const id of both) {
      const tries = await Promise.all([call("POST", `/api/routines/${id}/run`, cleo), call("PATCH", `/api/routines/${id}`, cleo, { enabled: false }), call("DELETE", `/api/routines/${id}`, cleo)]);
      expect([tries.map((r) => r.status), hub.store.routine(id)!.enabled]).toEqual([[404, 404, 404], true]);
    }
    const mine = await ok("POST", "/api/routines", cleo, { agentId: worker.id, name: "Mine", steps: "Mine" });
    expect((await call("POST", "/api/routines", cleo, { agentId: worker.id, name: "Into the team", steps: "x", channelId: room.id })).status).toBe(400);
    expect((await call("PATCH", `/api/routines/${mine.id}`, cleo, { channelId: room.id })).status).toBe(400);
    expect((await call("POST", `/api/routines/${inTeam.id}/run`, ben)).status).toBe(200);
  });

  it("what's discussed there isn't sent to them", async () => {
    const other = await newAgent({}, ben);
    const heard: Record<string, string[]> = {};
    const sockets = Object.entries({ owner, ben, cleo, guest }).map(([name, who]) => {
      heard[name] = [];
      const socket = Object.assign(new EventEmitter(), { readyState: 1, send: (m: string) => void (m.includes("hush-hush") && heard[name].push(JSON.parse(m).type)), ping: () => {}, close: () => {}, terminate: () => {} });
      hub.addClient(socket as unknown as WebSocket, wsId, who.id, "test");
      return socket;
    });
    const d = await ok("POST", "/api/discussions", ben, { topic: "hush-hush", goal: "quiet", participants: [worker.handle, other.handle], channelId: room.id });
    await ok("POST", `/api/discussions/${d.id}/cancel`, ben);
    for (const s of sockets) s.emit("close");
    expect([heard.owner.includes("discussion"), heard.ben.includes("discussion"), heard.cleo, heard.guest]).toEqual([true, true, [], []]);
  });

  it("nor what the team and its roles are called, or its steps where guests can't use them", async () => {
    const names = async (who: { token: string }, url: string) => JSON.stringify(await ok("GET", url, who));
    expect(await names(ben, "/api/access")).toContain("Whisperer");
    for (const who of [cleo, guest]) for (const url of ["/api/access?path=agents", `/api/access/agents/${worker.id}`]) {
      const r = await call("GET", url, who);
      expect([url, JSON.stringify(r.data).includes(room.name), JSON.stringify(r.data).includes("Whisperer")]).toEqual([url, false, false]);
    }
    expect(await names(cleo, "/api/access")).not.toContain(room.name);
    expect(await names(ben, `/api/access/agents/${worker.id}`)).toContain(room.name);
    await ok("POST", "/api/team-templates", ben, { channelId: room.id, name: "Whispering" });
    expect([(await names(ben, "/api/team-templates")).includes("Whispers"), await ok("GET", "/api/team-templates", guest)]).toEqual([true, []]);
  });
});

describe("somebody who leaves, but has another workspace", () => {
  it("has nothing running here any more, and no key that works again when they're back", async () => {
    const [dan, agent] = [await join("member"), await newAgent()];
    const other = hub.store.createWorkspace(`Dan's ${++n}`);
    hub.store.addMember(other.id, dan.id, "member");
    const dans = hub.store.createAgent({ workspaceId: other.id, handle: "dans", name: "Dan's", harness: "custom" });
    const count = (table: string, where = "1") => (hub.store.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ? AND ${where}`).get(dan.id) as { n: number }).n;
    const state = () => [count("background"), count("followups", "status = 'pending'"), count("watches"), count("vault_tokens")];
    for (const [a, ws] of [[agent.id, wsId], [dans.id, other.id]] as const) {
      hub.store.setBackground(a, dan.id, { enabled: true });
      hub.store.createFollowup({ agentId: a, userId: dan.id, dueAt: new Date(Date.now() + 3600_000).toISOString(), note: "Remind Dan" });
      hub.store.db.prepare("INSERT INTO watches (id, workspace_id, user_id, service, label, every_minutes, created_at) VALUES (?, ?, ?, 'github', 'Dan', 60, 'now')").run(`w-${ws}`, ws, dan.id);
      hub.store.addVaultToken({ id: `v-${ws}`, hash: `h-${ws}`, userId: dan.id, workspaceId: ws, label: "Obsidian" });
    }
    await ok("PATCH", `/api/members/${dan.id}`, owner, { role: "guest" });
    expect(state()).toEqual([2, 2, 2, 2]);
    await ok("DELETE", `/api/members/${dan.id}`, owner);
    // (what they have elsewhere goes on)
    expect(state()).toEqual([1, 1, 1, 1]);
    hub.store.addMember(wsId, dan.id, "member");
    expect([state(), hub.store.background(agent.id, dan.id)]).toEqual([[1, 1, 1, 1], undefined]);
  });
});

describe("an app somebody disconnects", () => {
  it("is out for good, whichever of its keys was picked", async () => {
    const agent = await newAgent();
    const [grok, claude] = [await connect("Grok", agent.id), await connect("Claude", agent.id)];
    const first = grok.token;
    for (let i = 0; i < 2; i++) expect((await grok.refresh()).status).toBe(200);
    // an app is one line, however often it got a new key
    const rows = (await list()).filter((c) => c.agentId === agent.id);
    expect(rows.map((r) => r.app ?? null).sort()).toEqual(["Claude", "Grok", null]);
    await ok("DELETE", `/api/connections/${rows.find((r) => r.app === "Grok")!.id}`, owner);
    for (const token of [first, grok.token]) expect((await call("GET", "/api/me", { token })).status).toBe(401);
    expect((await grok.refresh()).data.error).toBe("invalid_grant");
    expect((await ok("GET", `/api/agents/${agent.id}/apps`, owner)).map((a: any) => a.name)).toEqual(["Claude"]);
    // the others go on
    expect((await claude.refresh()).status).toBe(200);
    expect((await call("GET", "/api/me", agent)).status).toBe(200);
    expect((await list()).filter((c) => c.agentId === agent.id).map((r) => r.app ?? null).sort()).toEqual(["Claude", null]);
  });

  it("doesn't come back with a yes it got before", async () => {
    const agent = await newAgent();
    const grok = await connect("Grok", agent.id);
    const later = await grok.again();
    await ok("DELETE", `/api/connections/${(await list()).find((c) => c.agentId === agent.id && c.app === "Grok")!.id}`, owner);
    expect((await later()).data.error).toBe("invalid_grant");
    // nor with one from somebody who left since
    const second = await join("owner");
    // (somebody else's yes to the same app is theirs)
    const shared = await connect("Codex", agent.id);
    const hers = await shared.again(second);
    await ok("DELETE", `/api/connections/${(await list()).find((c) => c.agentId === agent.id && c.app === "Codex")!.id}`, owner);
    expect((await hers()).status).toBe(200);
    const held = await connect("Claude", agent.id, second, true);
    await ok("DELETE", `/api/members/${second.id}`, owner, { ownPassword: "password123" });
    expect((await held.exchange()).data.error).toBe("invalid_grant");
  });

  it("is theirs to disconnect, or an owner's, wherever it's listed", async () => {
    const { node } = await ok("POST", "/api/nodes", ben, { name: `box-${++n}` });
    const [shared, his] = [await newAgent(), await newAgent({ nodeId: node.id }, ben)];
    const [ownersApp, bensApp] = [await connect("Grok", shared.id), await connect("Claude", his.id, ben)];
    const at = async (who: Person, agent: { id: string }) => (await ok("GET", `/api/agents/${agent.id}/apps`, who)).map((a: any) => [a.name, a.canDisconnect]);
    expect([await at(owner, shared), await at(ben, shared), await at(ben, his), await at(owner, his), await at(guest, shared)]).toEqual([[["Grok", true]], [["Grok", false]], [["Claude", true]], [["Claude", true]], []]);
    const names = async (who: Person) => (await ok("GET", "/api/mcp/clients", who)).filter((a: any) => [shared.id, his.id].includes(a.agentId)).map((a: any) => a.name);
    expect([(await names(owner)).sort(), await names(ben), await names(cleo), await names(guest)]).toEqual([["Claude", "Grok"], ["Claude"], [], []]);
    const [{ id: grant }] = await ok("GET", `/api/agents/${shared.id}/apps`, owner);
    for (const url of [`/api/agents/${shared.id}/apps/${grant}`, `/api/mcp/clients/${grant}`, `/api/connections/${grant}`]) for (const who of [ben, cleo, guest]) expect((await call("DELETE", url, who)).status, url).toBe(403);
    expect((await ownersApp.refresh()).status).toBe(200);
    expect((await call("DELETE", `/api/agents/${his.id}/apps/${(await ok("GET", `/api/agents/${his.id}/apps`, ben))[0].id}`, ben)).status).toBe(200);
    expect((await bensApp.refresh()).status).toBe(400);
  });
});

describe("what somebody could only give as an owner", () => {
  it("ends when they aren't one any more, or leave", async () => {
    for (const how of ["demoted", "removed"]) {
      const second = await join("owner");
      const { node } = await ok("POST", "/api/nodes", second, { name: `mac-${++n}` });
      const [shared, own] = [await newAgent(), await newAgent({ nodeId: node.id }, second)];
      const [app1, app2, mine] = [await connect("Claude", shared.id, second), await connect("Claude", own.id, second), await connect("Grok", shared.id)];
      const key = { token: (await ok("POST", `/api/agents/${shared.id}/token`, second)).token as string };
      const ownKey = { token: (await ok("POST", `/api/agents/${own.id}/token`, second)).token as string };
      // a code for a colleague's computer, that's off right now
      const { node: bens } = await ok("POST", "/api/nodes", ben, { name: `ben-${++n}` });
      const bensAgent = await newAgent({ nodeId: bens.id }, ben);
      const code = { token: (await ok("POST", `/api/nodes/${bens.id}/token`, second)).token as string };
      const closed: number[] = [];
      hub.addNode(Object.assign(new EventEmitter(), { readyState: 1, send: () => {}, ping: () => {}, close: (c: number) => closed.push(c), terminate: () => {} }) as unknown as WebSocket, bens.id, wsId);
      expect(hub.isNodeOnline(bens.id), how).toBe(true);
      // with it comes a key for each agent there
      const taken = { token: (await ok("POST", `/api/node/agents/${bensAgent.id}/token`, code)).token as string };
      expect((await call("GET", "/api/me", taken)).status, how).toBe(200);
      // and an agent of their own workspace, let in here
      const home = await createOrganization(hub, { id: second.id, name: "Second", email: "s@example.com" }, `Home ${++n}`);
      const there = { token: issueSignIn(hub.store.db, second.id, home.id, "test") };
      const visitor = await ok("POST", "/api/agents", there, { handle: `visitor-${++n}`, name: "Visitor", harness: "custom" });
      await ok("POST", `/api/agents/${visitor.id}/grants`, there, { workspaceId: wsId, access: "edit" });
      const guestAgent = { token: issueToken(hub.store.db, "agent", visitor.id, home.id, "mcp", second.id) };
      const visit = async () => (await call("GET", "/api/channels", guestAgent, undefined, { "x-bubble-workspace": wsId })).status;
      const works = async (who: { token: string }) => (await call("GET", "/api/agents", who, undefined, who === code ? { "x-wisp-agent": bensAgent.id } : {})).status !== 401;
      expect([await works(key), await works(ownKey), await works(code), await visit()], how).toEqual([true, true, true, 200]);

      if (how === "demoted") await ok("PATCH", `/api/members/${second.id}`, owner, { role: "member", ownPassword: "password123" });
      else await ok("DELETE", `/api/members/${second.id}`, owner, { ownPassword: "password123" });

      expect([await works(key), await works(code), await visit()], how).toEqual([false, false, 403]);
      // whoever connected as Ben's computer with that code is out, and Ben can connect it again
      expect([closed.length, hub.isNodeOnline(bens.id), (await call("GET", "/api/me", taken)).status], how).toEqual([1, false, 401]);
      const [next, after] = [await ok("POST", `/api/nodes/${bens.id}/token`, ben), async (t: { token: string }) => (await call("GET", "/api/me", t)).status];
      const own1 = { token: (await ok("POST", `/api/node/agents/${bensAgent.id}/token`, { token: next.token })).token as string };
      expect(await after(own1), how).toBe(200);
      // and whoever had the code before Ben makes a new one keeps no key either
      await ok("POST", `/api/nodes/${bens.id}/token`, ben);
      expect(await after(own1), how).toBe(401);
      expect((await app1.refresh()).status, how).toBe(400);
      expect((await call("GET", "/api/me", { token: app1.token })).status, how).toBe(401);
      expect(hub.store.agentGrants(wsId).filter((g) => g.agentId === visitor.id), how).toEqual([]);
      // what's theirs as a member stays: their own computer's agent, while they're here
      expect([await works(ownKey), (await app2.refresh()).status], how).toEqual(how === "demoted" ? [true, 200] : [false, 400]);
      // and nobody else's ends with it, nor what they have in their own workspace
      expect((await mine.refresh()).status, how).toBe(200);
      expect((await call("GET", "/api/me", guestAgent)).status, how).toBe(200);
      expect((await call("GET", "/api/me", there)).status, how).toBe(200);
    }
  });

  it("isn't needed for an agent on one's own computer, as long as it's there", async () => {
    const setUp = async () => {
      const { node } = await ok("POST", "/api/nodes", ben, { name: `mac-${++n}` });
      const agent = await newAgent({ nodeId: node.id }, ben);
      const [app1, key] = [await connect("ChatGPT", agent.id, ben), { token: (await ok("POST", `/api/agents/${agent.id}/token`, ben)).token as string }];
      return { node, agent, works: async () => [(await app1.refresh()).status, (await call("GET", "/api/me", key)).status] };
    };
    const a = await setUp();
    expect(await a.works()).toEqual([200, 200]);
    // letting others use the computer changes nothing
    await ok("PATCH", `/api/nodes/${a.node.id}`, ben, { shared: true });
    await ok("PATCH", `/api/agents/${a.agent.id}`, ben, { name: "Same place" });
    expect(await a.works()).toEqual([200, 200]);
    // (but what an owner connected to somebody else's agent on a computer they share isn't theirs to keep)
    const second = await join("owner");
    const { node: host } = await ok("POST", "/api/nodes", second, { name: `host-${++n}` });
    await ok("PATCH", `/api/nodes/${host.id}`, second, { shared: true });
    const [guests, own] = [await newAgent({ nodeId: host.id }), await newAgent({ nodeId: host.id }, second)];
    const [onGuests, onOwn] = [await connect("Grok", guests.id, second), await connect("Grok", own.id, second)];
    await ok("PATCH", `/api/members/${second.id}`, owner, { role: "member", ownPassword: "password123" });
    expect([(await onGuests.refresh()).status, (await onOwn.refresh()).status]).toEqual([400, 200]);
    // (nor from the moment they share it)
    const { node: box } = await ok("POST", "/api/nodes", ben, { name: `box-${++n}` });
    await ok("PATCH", `/api/nodes/${box.id}`, ben, { shared: true });
    const lodger = await newAgent({ nodeId: box.id });
    await ok("PATCH", `/api/nodes/${box.id}`, ben, { shared: false });
    const onLodger = { token: (await ok("POST", `/api/agents/${lodger.id}/token`, ben)).token as string };
    expect((await call("GET", "/api/me", onLodger)).status).toBe(200);
    await ok("PATCH", `/api/nodes/${box.id}`, ben, { shared: true });
    expect((await call("GET", "/api/me", onLodger)).status).toBe(401);
    // the agent goes to somebody else's
    const { node: theirs } = await ok("POST", "/api/nodes", owner, { name: `server-${++n}` });
    await ok("PATCH", `/api/agents/${a.agent.id}`, owner, { nodeId: theirs.id });
    expect(await a.works()).toEqual([400, 401]);
    // or the computer goes
    const b = await setUp();
    await ok("DELETE", `/api/nodes/${b.node.id}`, owner);
    expect(await b.works()).toEqual([400, 401]);
  });

  it("is taken back at the start when it's left over from before", async () => {
    const old = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-not-yours-left-"));
    try {
      const first = await buildHub({ dataDir: old, setupCode: false });
      const post = async (url: string, token: string | null, payload: any) => (await first.app.inject({ method: "POST", url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload })).json();
      const { token } = await post("/api/setup", null, { email: "o@example.com", name: "Owner", password: "password123", features: "everything" });
      const { code } = await post("/api/invites", token, { role: "owner", ownPassword: "password123" });
      const second = await post("/api/invites/accept", null, { code, email: "s@example.com", name: "Second", password: "password123" });
      const agent = await post("/api/agents", token, { handle: "atlas", name: "Atlas", harness: "custom" });
      const [hers, his] = [await post(`/api/agents/${agent.id}/token`, second.token, {}), await post(`/api/agents/${agent.id}/token`, token, {})];
      await post("/api/invites", second.token, { role: "owner", ownPassword: "password123" });
      const db = first.hub.store.db;
      const { id } = db.prepare("SELECT id FROM users WHERE email = 's@example.com'").get() as { id: string };
      // as it was: only the role changed
      db.prepare("UPDATE memberships SET role = 'guest' WHERE user_id = ?").run(id);
      // a computer without a code still had a key, and somebody who wrote in the owner's chat was one of its people
      const { node, token: nodeToken } = await post("/api/nodes", token, { name: "mac" });
      const here = await post("/api/agents", token, { handle: "here", name: "Here", harness: "custom", nodeId: node.id });
      const [good, stray] = [(await post(`/api/node/agents/${here.id}/token`, nodeToken, {})).token, issueToken(db, "agent", here.id, agent.workspaceId, "harness:node_gone")];
      const dm = await post(`/api/dm/${agent.id}`, token, {});
      first.hub.store.addChannelMember(dm.id, { kind: "user", id });
      await first.app.close();
      const again = await buildHub({ dataDir: old, setupCode: false });
      const status = async (t: string) => (await again.app.inject({ method: "GET", url: "/api/me", headers: { authorization: `Bearer ${t}` } })).statusCode;
      expect([await status(hers.token), await status(his.token), await status(second.token)]).toEqual([401, 200, 200]);
      expect([await status(good), await status(stray)]).toEqual([200, 401]);
      expect(again.hub.store.channelMembers(dm.id).filter((m) => m.kind === "user").map((m) => m.id === id)).toEqual([false]);
      // made an owner again, they don't find the old link working
      again.hub.store.addMember(agent.workspaceId, id, "owner");
      expect(again.hub.store.openInvites(agent.workspaceId)).toEqual([]);
      await again.app.close();
    } finally {
      await fs.rm(old, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});

describe("notifications", () => {
  it("of an answer go to whoever asked for it, as long as they can see the chat", async () => {
    const agent = await newAgent();
    const room = makeRoom(hub, { workspaceId: wsId, userId: ben.id }, { name: `team-${++n}`, private: true, members: [{ kind: "user", id: cleo.id }, { kind: "agent", id: agent.id }] }).data;
    const answer = hub.postMessage({ channelId: room.id, author: { kind: "agent", id: agent.id }, body: "Ann earns 200k.", parts: [], route: false });
    const hears = (who: Person) => hub.push.recipients(answer, hub.store.channel(room.id)!, who.id);
    // (an owner sees every chat, so also one they aren't in)
    expect([hears(cleo), hears(owner), hears(guest), hears(outsider())]).toEqual([[cleo.id], [owner.id], [], []]);
    await ok("DELETE", `/api/channels/${room.id}/members/user/${cleo.id}`, ben);
    expect(hears(cleo)).toEqual([]);
    const asks = { ...answer, parts: [{ type: "approval" as const, approvalId: "x" }] };
    expect(hub.push.recipients(asks, hub.store.channel(room.id)!, cleo.id)).toEqual([]);
  });
});
