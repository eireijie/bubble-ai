import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";

let built: Awaited<ReturnType<typeof buildHub>>, dir: string, owner: string, second: string;
async function api(method: "GET" | "POST" | "PUT" | "PATCH", url: string, body?: object, token = owner) {
  return built.app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload: body });
}
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-voice-"));
  built = await buildHub({ dataDir: dir, setupCode: false });
  owner = (await api("POST", "/api/setup", { email: "me@example.com", name: "Me", password: "password123", features: "everything", workspaceName: "Lab" }, "")).json().token;
  await api("POST", "/api/members", { email: "second@example.com", name: "Second", password: "password123", role: "member" });
  second = (await api("POST", "/api/auth/login", { email: "second@example.com", password: "password123" }, "")).json().token;
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => { await built.app.close(); await fs.rm(dir, { recursive: true, force: true }); });
const settings = { listen: "device", speak: "device", openaiKey: "sk-private-secret-1234", elevenlabsKey: "eleven-secret-5678" };

describe("personal voice credentials and proxy", () => {
  it("requires authentication, defaults to free, masks and isolates personal keys", async () => {
    expect((await api("GET", "/api/voice/settings", undefined, "")).statusCode).toBe(401);
    expect((await api("GET", "/api/voice/settings")).json()).toEqual({ listen: "device", speak: "device", own: true, openaiKey: "", elevenlabsKey: "" });
    const saved = (await api("PUT", "/api/voice/settings", settings)).json();
    expect(saved.openaiKey).toBe("••••1234");
    expect(saved.elevenlabsKey).toBe("••••5678");
    expect((await api("PUT", "/api/voice/settings", saved)).json()).toEqual(saved);
    expect((await api("GET", "/api/voice/settings", undefined, second)).json().openaiKey).toBe("");
    expect((await api("PUT", "/api/voice/settings", { ...settings, listen: "openai", openaiKey: "" })).statusCode).toBe(400);
  });
  it("gives apps from before Bubble's voice only words they know, and they can't switch it off by saving", async () => {
    const old = { listen: "device", speak: "device", openaiKey: "", elevenlabsKey: "" };
    const save = async (body: object) => (await api("PUT", "/api/voice/settings", body, second)).json();
    expect(await save(old)).toMatchObject({ speak: "device", own: true });
    expect(await save({ ...old, own: false })).toMatchObject({ speak: "device", own: false });
    expect(await save(old)).toMatchObject({ speak: "device", own: false });
    expect((await api("PUT", "/api/voice/settings", { ...old, speak: "bubble" }, second)).statusCode).toBe(400);
    await save({ ...old, own: true });
  });
  it("uses only fixed upstreams and the caller's saved key, with no credential in a response", async () => {
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/mpeg" } }));
    vi.stubGlobal("fetch", fetcher);
    const body = { kind: "speak", provider: "openai", text: "Hello", voice: "coral" };
    const res = await api("POST", "/api/voice/audio", body);
    expect(res.statusCode).toBe(200); expect(res.headers["cache-control"]).toBe("no-store");
    expect(fetcher.mock.calls[0][0]).toBe("https://api.openai.com/v1/audio/speech");
    expect((fetcher.mock.calls[0][1] as RequestInit).headers).toMatchObject({ authorization: `Bearer ${settings.openaiKey}` });
    expect((await api("POST", "/api/voice/audio", body, second)).statusCode).toBe(400);
    expect((await api("POST", "/api/voice/audio", { ...body, voice: "../../private" })).statusCode).toBe(400);
    expect((await api("POST", "/api/voice/audio", { ...body, url: "https://bad.example" })).statusCode).toBe(400);
    expect((await api("POST", "/api/voice/audio", { ...body, text: "x".repeat(1501) })).statusCode).toBe(400);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("transcribes supported audio and redacts provider errors", async () => {
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ text: "Hello ghost" }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetcher);
    const res = await api("POST", "/api/voice/audio", { kind: "listen", audio: "YXVkaW8=", mime: "audio/webm" });
    expect(res.json()).toEqual({ text: "Hello ghost" });
    expect(fetcher.mock.calls[0][0]).toBe("https://api.openai.com/v1/audio/transcriptions");
    fetcher.mockImplementationOnce(async () => new Response(settings.openaiKey, { status: 401 }));
    const error = await api("POST", "/api/voice/audio", { kind: "speak", provider: "openai", voice: "coral", text: "Hi" });
    expect(error.statusCode).toBe(502); expect(error.body).not.toContain(settings.openaiKey);
  });
  it("stores a voice turn through normal chat and keeps per-agent voices", async () => {
    const agent = (await api("POST", "/api/agents", { handle: "ghost", name: "Ghost", harness: "custom" })).json();
    const voice = { device: "local-voice", openai: "coral", elevenlabs: "JBFqnCBsd6RMkjVDRZzb" };
    expect((await api("PATCH", `/api/agents/${agent.id}`, { settings: { voice } })).statusCode).toBe(200);
    const agents = (await api("GET", "/api/agents")).json();
    expect(agents.find((a: { id: string }) => a.id === agent.id).settings.voice).toEqual(voice);
    const dm = (await api("POST", `/api/dm/${agent.id}`)).json();
    const message = (await api("POST", `/api/channels/${dm.id}/messages`, { body: "Please help me", voice: true })).json();
    expect(message.body).toBe("Please help me");
    expect(message.parts).toContainEqual({ type: "status", text: "Voice message" });
    expect(built.hub.store.db.prepare("SELECT id FROM runs WHERE trigger_message_id = ?").get(message.id)).toBeTruthy();
    // the agent is told to answer briefly, since the reply is read aloud; a typed message isn't
    expect(await built.hub.buildPrompt(agent.id, dm.id, null, message.id)).toContain("You're on a voice call");
    const typed = (await api("POST", `/api/channels/${dm.id}/messages`, { body: "Typed this" })).json();
    expect(await built.hub.buildPrompt(agent.id, dm.id, null, typed.id)).not.toContain("You're on a voice call");
    // a spoken message is answered at low effort when the model offers it
    vi.spyOn(built.hub.store, "nodeCatalog").mockReturnValue([{ harness: "custom", efforts: [], models: [{ id: "m", label: "M", efforts: ["low", "high"] }], defaultModel: "m" }] as never);
    const onNode = { ...built.hub.store.agent(agent.id)!, nodeId: "n1" };
    const voiceEffort = (id: string) => (built.hub as unknown as { voiceEffort(a: typeof onNode, id: string): string | undefined }).voiceEffort(onNode, id);
    expect(voiceEffort(message.id)).toBe("low");
    expect(voiceEffort(typed.id)).toBeUndefined();
    vi.restoreAllMocks();
  });
  async function group(name: string, agentId: string, settings: object = {}) {
    const other = (await api("POST", "/api/agents", { handle: `${name}-two`, name: "Two", harness: "custom" })).json();
    const room = (await api("POST", "/api/channels", { name, settings, members: [{ kind: "agent", id: agentId }, { kind: "agent", id: other.id }] })).json();
    expect(room.id).toBeTruthy();
    return room as { id: string };
  }
  it("stops only the caller's own replies from that agent in that chat", async () => {
    const agent = (await api("POST", "/api/agents", { handle: "stopper", name: "Stopper", harness: "custom" })).json();
    const dm = (await api("POST", `/api/dm/${agent.id}`)).json();
    const sent = (await api("POST", `/api/channels/${dm.id}/messages`, { body: "Sort every photo", voice: true })).json();
    const status = () => (built.hub.store.db.prepare("SELECT status FROM runs WHERE trigger_message_id = ?").get(sent.id) as { status: string }).status;
    const stop = { agentId: agent.id, channelId: dm.id, messageIds: [sent.id] };
    expect((await api("POST", "/api/voice/stop", stop, "")).statusCode).toBe(401);
    expect((await api("POST", "/api/voice/stop", { agentId: agent.id })).statusCode).toBe(400);
    expect((await api("POST", "/api/voice/stop", { ...stop, agentId: "nobody" })).statusCode).toBe(404);
    // a member who isn't in the chat can't see it, so can't stop anything there
    expect((await api("POST", "/api/voice/stop", stop, second)).statusCode).toBe(404);
    // in a channel both can see, one person's stop leaves the other's work alone
    const room = await group("voice-room", agent.id);
    expect((await api("PATCH", `/api/agents/${agent.id}`, { settings: { respondTo: "anyone" } })).statusCode).toBe(200);
    const theirs = (await api("POST", `/api/channels/${room.id}/messages`, { body: "@stopper count the files" }, second)).json();
    expect((await api("POST", "/api/voice/stop", { agentId: agent.id, channelId: room.id })).json()).toEqual({ stopped: 0 });
    expect(built.hub.store.db.prepare("SELECT status FROM runs WHERE trigger_message_id = ?").get(theirs.id)).toEqual({ status: "queued" });
    expect((await api("POST", "/api/voice/stop", { agentId: agent.id, channelId: room.id }, second)).json()).toEqual({ stopped: 1 });
    expect(status()).toBe("queued");
    const chat = async () => (await api("GET", `/api/channels/${dm.id}/messages`)).json().messages.map((m: { id: string }) => m.id);
    const before = await chat();
    expect((await api("POST", "/api/voice/stop", stop)).json()).toEqual({ stopped: 1 });
    expect(status()).toBe("cancelled");
    // stopping writes nothing into the chat
    expect(await chat()).toEqual(before);
    // the next spoken words reach an agent that knows what it was stopped on; typed ones don't
    const next = (await api("POST", `/api/channels/${dm.id}/messages`, { body: "Only the ones from June", voice: true })).json();
    const prompt = await built.hub.buildPrompt(agent.id, dm.id, null, next.id);
    expect(prompt).toContain('your work on "Sort every photo" was stopped');
    // a passing question is answered and the work goes on; other words replace it; "stop" ends it
    expect(prompt).toContain("only a question or a remark, answer it, then carry on with the stopped work");
    expect(prompt).toContain("If it changes or replaces that work, do that instead");
    const enough = (await api("POST", `/api/channels/${dm.id}/messages`, { body: "Never mind, stop.", voice: true })).json();
    const ended = await built.hub.buildPrompt(agent.id, dm.id, null, enough.id);
    expect(ended).toContain('your work on "Sort every photo" was stopped');
    expect(ended).toContain("don't finish the old request first");
    expect(ended).not.toContain("carry on with the stopped work");
    const typed = (await api("POST", `/api/channels/${dm.id}/messages`, { body: "Typed this" })).json();
    expect(await built.hub.buildPrompt(agent.id, dm.id, null, typed.id)).not.toContain("was stopped");
  });
  it("finds the call's run in the thread a team channel answers in", async () => {
    const agent = (await api("POST", "/api/agents", { handle: "threader", name: "Threader", harness: "custom" })).json();
    const room = await group("threads", agent.id, { replyInThread: true });
    const sent = (await api("POST", `/api/channels/${room.id}/messages`, { body: "@threader hello", voice: true })).json();
    const run = () => built.hub.store.db.prepare("SELECT status, thread_id AS threadId FROM runs WHERE trigger_message_id = ?").get(sent.id);
    expect(run()).toEqual({ status: "queued", threadId: sent.id });
    // a thread the call didn't start isn't touched
    expect((await api("POST", "/api/voice/stop", { agentId: agent.id, channelId: room.id, messageIds: [] })).json()).toEqual({ stopped: 0 });
    expect((await api("POST", "/api/voice/stop", { agentId: agent.id, channelId: room.id, messageIds: [sent.id] })).json()).toEqual({ stopped: 1 });
    expect(run()).toMatchObject({ status: "cancelled" });
  });
  it("deletes a cleared key", async () => {
    expect((await api("PUT", "/api/voice/settings", { ...settings, openaiKey: "", elevenlabsKey: "" })).statusCode).toBe(200);
    expect((await api("GET", "/api/voice/settings")).json().openaiKey).toBe("");
  });
});
