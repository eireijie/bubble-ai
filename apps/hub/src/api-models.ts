import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { CREDENTIAL_SUPPORT, MODEL_PROVIDER_INFO, MODEL_PROVIDERS, ModelProviderId, harnessLabel, providerLabel, withArticle, type ModelLogin, type ModelProvider } from "@bubble-ai/core";
import type { Caller } from "./api.ts";
import { id } from "./auth.ts";
import { ComputerError } from "./computers.ts";
import type { Hub } from "./hub.ts";
import { KeyRejected, hasResponses, localAddress, modelsForHarness, otherModels } from "./model-connections.ts";

interface Helpers {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { owner?: boolean; user?: boolean; member?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
}

const LABEL = z.string().trim().min(1).max(80);
/** fresh=1 asks the provider again at most this often per connection; otherwise the cached list is served */
const FRESH_EVERY_MS = 30_000;
const SIGN_IN_HARNESS = z.enum(["claude-code", "codex", "hermes"]);

/**
 * Model connections: "connect once in Bubble AI". A person signs in to a model provider (on one of
 * their devices, which runs the harness's own sign-in in a scratch folder) or pastes an API key;
 * the hub keeps it and hands it to whichever device or VM runs an agent that uses it. Connections
 * are their owner's: only they list, rename, remove or assign them, and no answer here ever
 * carries a secret (a key's last four characters at most).
 *
 *   GET    /api/model-providers                     → { providers: ModelProviderInfo[], support: CredentialSupport[] }
 *   GET    /api/model-connections                   → { connections: ModelConnection[] }
 *   POST   /api/model-connections                   { provider, kind: "key", key, label? } → ModelConnection
 *   PATCH  /api/model-connections/:id               { label } → ModelConnection
 *   DELETE /api/model-connections/:id               → { ok, agents }  (agents that were on it go back to their device's login)
 *   GET    /api/model-connections/:id/models        ?harness=&agent=&fresh=1 → { connectionId, provider, harness, models, efforts }  (fresh: owner only, every 30 s at most)
 *   POST   /api/model-connections/login             { provider, nodeId?, harness?, label? } → ModelLogin & { nodeId }
 *   GET    /api/model-connections/login/:loginId    → ModelLogin
 *   POST   /api/model-connections/login/:loginId/input  { text } → ModelLogin   (the code Claude's page shows)
 *   DELETE /api/model-connections/login/:loginId    → { ok }
 *   POST   /api/model-connections/import            { provider: "openai", nodeId } → ModelConnection  ("Use this sign-in": the device's own Codex sign-in, kept in step with it)
 *   GET    /api/harnesses                           → { computers: [...] }  (Settings → Harnesses, by computer)
 *
 * A sign-in's progress is also pushed on the browser socket as { type: "model_login", login } to the
 * person who started it, and { type: "model_connections_changed" } when a connection is added,
 * renamed, removed, renewed or reports plan usage.
 */
export function registerModelsApi(app: FastifyInstance, hub: Hub, h: Helpers) {
  const { store } = hub;
  /** when each connection's model list was last fetched fresh (fresh=1) */
  const lastFresh = new Map<string, number>();
  const { need, parse } = h;

  const usedBy = (workspaceId: string, connectionId: string) =>
    store
      .agents(workspaceId)
      .filter((a) => a.settings.connectionId === connectionId)
      .map((a) => ({ id: a.id, handle: a.handle, name: a.name }));

  const view = (c: Caller, connectionId: string) => {
    const r = hub.models.row(connectionId)!;
    return hub.models.view(r, c.actor.id, usedBy(c.workspaceId, r.id));
  };

  /** One of the caller's own connections. */
  const mine = (c: Caller, connectionId: string, reply: FastifyReply) => {
    const r = hub.models.row(connectionId);
    if (!r || r.workspace_id !== c.workspaceId || r.user_id !== c.actor.id) return void reply.code(404).send({ error: "connection not found" });
    return r;
  };

  const changed = (c: Caller) => hub.broadcast(c.workspaceId, { type: "model_connections_changed" }, (u) => u === c.actor.id);

  app.get("/api/model-providers", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    return { providers: MODEL_PROVIDERS.map((p) => MODEL_PROVIDER_INFO[p]), support: CREDENTIAL_SUPPORT };
  });

  app.get("/api/model-connections", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    return { connections: hub.models.mine(c.workspaceId, c.actor.id).map((r) => hub.models.view(r, c.actor.id, usedBy(c.workspaceId, r.id))) };
  });

  /** Connect an API key: checked with the provider first (a key it turns down isn't kept). */
  /**
   * Other AI: any AI that answers the OpenAI-style API at an address (DeepSeek, Groq, a local Ollama…),
   * with its model, and a key when it needs one. Checked by asking it for its models; a local address
   * the hub can't reach is kept anyway (the computer that runs the agent can).
   */
  app.post("/api/model-connections/other", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    // `look`: only the models it offers, to pick one, nothing kept
    const body = parse(z.object({ baseUrl: z.string().trim().url().max(500).refine((u) => /^https?:\/\//.test(u), "an http(s) address"), model: z.string().trim().min(1).max(200).optional(), key: z.string().trim().max(4000).optional(), label: LABEL.optional(), look: z.boolean().optional() }).strict(), req.body, reply);
    if (!body) return;
    if (body.look) {
      try {
        return { models: (await otherModels(fetch, { baseUrl: body.baseUrl, key: body.key || undefined })).map((m) => m.id).slice(0, 300), reached: true };
      } catch (err) {
        if (err instanceof KeyRejected) return reply.code(400).send({ error: `key: ${err.message}` });
        return { models: [], reached: false, local: localAddress(body.baseUrl) };
      }
    }
    if (!body.model) return reply.code(400).send({ error: "model: pick the model to use" });
    if (body.key && /\s/.test(body.key)) return reply.code(400).send({ error: "key: a key has no spaces in it" });
    const baseUrl = body.baseUrl.replace(/\/+$/, "");
    try {
      await otherModels(fetch, { baseUrl, key: body.key || undefined });
    } catch (err) {
      if (err instanceof KeyRejected) return reply.code(400).send({ error: `key: ${err.message}` });
      if (!localAddress(baseUrl)) return reply.code(400).send({ error: `baseUrl: couldn't reach it (${(err as Error).message}). Check the address; it usually ends in /v1.` });
    }
    const responses = await hasResponses(fetch, baseUrl, body.key || undefined);
    const host = (() => {
      try {
        return new URL(baseUrl).hostname.replace(/^api\./, "");
      } catch {
        return "Other AI";
      }
    })();
    const cid = hub.models.create({ workspaceId: c.workspaceId, userId: c.actor.id, provider: "custom", kind: "key", label: body.label ?? (localAddress(baseUrl) ? body.model! : host), secret: { baseUrl, model: body.model, ...(body.key ? { key: body.key } : {}), ...(responses === false ? { responses: false } : {}) } });
    changed(c);
    return view(c, cid);
  });

  app.post("/api/model-connections", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const body = parse(z.object({ provider: ModelProviderId, kind: z.literal("key"), key: z.string().trim().min(8).max(4000), label: LABEL.optional() }).strict(), req.body, reply);
    if (!body) return;
    const info = MODEL_PROVIDER_INFO[body.provider];
    if (body.provider === "custom") return reply.code(400).send({ error: "provider: an Other AI is connected with its address (POST /api/model-connections/other)" });
    if (/\s/.test(body.key)) return reply.code(400).send({ error: "key: a key has no spaces in it" });
    // an OpenRouter key in the Anthropic box, say: the most specific prefix the key has, when it's another provider's
    const ours = info.keyPrefix && body.key.startsWith(info.keyPrefix) ? info.keyPrefix.length : 0;
    const other = MODEL_PROVIDERS.filter((p) => p !== body.provider && MODEL_PROVIDER_INFO[p].keyPrefix && body.key.startsWith(MODEL_PROVIDER_INFO[p].keyPrefix!) && MODEL_PROVIDER_INFO[p].keyPrefix!.length > ours).sort((x, y) => MODEL_PROVIDER_INFO[y].keyPrefix!.length - MODEL_PROVIDER_INFO[x].keyPrefix!.length)[0];
    if (other) return reply.code(400).send({ error: `key: that looks like ${withArticle(providerLabel(other))} key` });
    const problem = await hub.models.checkKey(body.provider, body.key);
    if (problem) return reply.code(400).send({ error: `key: ${problem}` });
    const cid = hub.models.create({ workspaceId: c.workspaceId, userId: c.actor.id, provider: body.provider, kind: "key", label: body.label ?? `${info.label} key`, secret: { key: body.key } });
    changed(c);
    return view(c, cid);
  });

  app.patch("/api/model-connections/:id", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const r = mine(c, (req.params as { id: string }).id, reply);
    if (!r) return;
    const body = parse(z.object({ label: LABEL }).strict(), req.body, reply);
    if (!body) return;
    hub.models.rename(r.id, body.label);
    changed(c);
    return view(c, r.id);
  });

  /** Remove a connection; agents on it go back to the harness's own login where they run. */
  app.delete("/api/model-connections/:id", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const r = mine(c, (req.params as { id: string }).id, reply);
    if (!r) return;
    const agents = usedBy(c.workspaceId, r.id);
    for (const a of agents) store.updateAgent(a.id, { settings: { connectionId: null } });
    hub.models.remove(r.id);
    hub.connectionRemoved(c.workspaceId);
    // its device stops keeping its own sign-in in step with it (and keeps that sign-in)
    if (r.shared_node_id) hub.sendSharedSignins(r.shared_node_id);
    if (agents.length) hub.broadcast(c.workspaceId, { type: "agents_changed" });
    changed(c);
    return { ok: true, agents: agents.map((a) => a.id) };
  });

  /**
   * The models a connection offers, as `harness` can run them (default: the agent's, else the
   * first harness that can use it). Efforts come with each model where the provider says, and
   * `efforts` is the harness's own list for models that don't.
   */
  app.get("/api/model-connections/:id/models", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const r = hub.models.row((req.params as { id: string }).id);
    const q = parse(z.object({ harness: z.string().max(60).optional(), agent: z.string().max(64).optional(), fresh: z.string().optional() }), req.query, reply);
    if (!q) return;
    const agent = q.agent ? store.agent(q.agent) : undefined;
    if (!r || r.workspace_id !== c.workspaceId || (r.user_id !== c.actor.id && agent?.settings.connectionId !== r.id)) return reply.code(404).send({ error: "connection not found" });
    if (q.agent && (!agent || agent.workspaceId !== c.workspaceId)) return reply.code(404).send({ error: "agent not found" });
    const harness = q.harness ?? agent?.harness ?? CREDENTIAL_SUPPORT.find((s) => s.provider === r.provider && s.kind === r.kind)?.harness ?? "";
    // a sign-in's list comes from the harness that runs it: the agent's, else any device's
    let catalog = (agent ? hub.catalogFor({ ...agent, harness }) : undefined) ?? store.nodes(c.workspaceId).flatMap((n) => store.nodeCatalog(n.id)).find((h) => h.harness === harness);
    // a ChatGPT sign-in runs the same models in any harness (Hermes uses Codex's): Codex's list when this one has none
    if (!catalog?.models?.length && r.provider === "openai" && r.kind === "oauth" && harness !== "codex") {
      const codex = store.nodes(c.workspaceId).flatMap((n) => store.nodeCatalog(n.id)).find((h) => h.harness === "codex" && h.models?.length);
      if (codex) catalog = { ...codex, harness };
    }
    // asking the provider again (on the owner's key) is for the owner, and not more than every FRESH_EVERY_MS
    const fresh = !!q.fresh && r.user_id === c.actor.id && Date.now() - (lastFresh.get(r.id) ?? 0) >= FRESH_EVERY_MS;
    if (fresh) lastFresh.set(r.id, Date.now());
    const models = await hub.models.models(r.id, catalog, { fresh }).catch((err) => {
      reply.code(502).send({ error: (err as Error).message });
      return null;
    });
    if (!models) return;
    return { connectionId: r.id, provider: r.provider, harness, models: modelsForHarness(harness, r.provider, models), efforts: catalog?.efforts ?? [], ...(catalog?.defaultModel ? { defaultModel: catalog.defaultModel } : {}) };
  });

  // --- signing in ------------------------------------------------------------------------------

  /**
   * Start a sign-in on one of the caller's online devices: `nodeId` when given, else the first
   * one with a harness that can do it. The answer has the login's id; the link and code follow
   * (poll GET …/login/:loginId or listen for model_login on the socket).
   */
  app.post("/api/model-connections/login", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const body = parse(z.object({ provider: ModelProviderId, nodeId: z.string().max(100).optional(), harness: SIGN_IN_HARNESS.optional(), label: LABEL.optional() }).strict(), req.body, reply);
    if (!body) return;
    const ways = MODEL_PROVIDER_INFO[body.provider].signIn ?? [];
    if (!ways.length) return reply.code(400).send({ error: `${providerLabel(body.provider)} connects with an API key, not a sign-in` });
    const harnesses = body.harness ? ways.filter((w) => w.harness === body.harness).map((w) => w.harness) : ways.map((w) => w.harness);
    if (!harnesses.length) return reply.code(400).send({ error: `harness: ${harnessLabel(body.harness!)} can't sign in to ${providerLabel(body.provider)}` });
    const devices = store.nodes(c.workspaceId).filter((n) => n.ownerId === c.actor.id && hub.isNodeOnline(n.id) && !hub.isNodePaused(n.id) && (!body.nodeId || n.id === body.nodeId));
    if (body.nodeId && !devices.length) return reply.code(400).send({ error: "nodeId: that isn't one of your devices, or it's offline" });
    let pick: { nodeId: string; harness: (typeof harnesses)[number] } | null = null;
    for (const n of devices) {
      const installed = store.nodeCatalog(n.id).map((h) => h.harness);
      const harness = harnesses.find((x) => installed.includes(x));
      if (harness) {
        pick = { nodeId: n.id, harness };
        break;
      }
    }
    if (!pick) return reply.code(400).send({ error: `None of your devices that are online has ${harnesses.map(harnessLabel).join(" or ")} to sign in with. Install it on one, or connect an API key instead.` });
    const loginId = id("ml");
    const state: ModelLogin = { id: loginId, provider: body.provider, harness: pick.harness, status: "running", output: "" };
    hub.modelLogins.set(loginId, { workspaceId: c.workspaceId, userId: c.actor.id, nodeId: pick.nodeId, label: body.label, state });
    try {
      const started = (await hub.computers.nodeRequest(pick.nodeId, (requestId) => ({ type: "model_login", requestId, op: "start", loginId, provider: body.provider, harness: pick!.harness }), 20_000)) as ModelLogin;
      const l = hub.modelLogins.get(loginId);
      // progress may have come in already; keep whichever knows more
      if (l && l.state.status === "running") l.state = { ...started, ...l.state, url: l.state.url ?? started.url, code: l.state.code ?? started.code, wantsInput: started.wantsInput, provider: body.provider };
      return { ...(l?.state ?? state), nodeId: pick.nodeId };
    } catch (err) {
      hub.modelLogins.delete(loginId);
      if (err instanceof ComputerError) return reply.code(err.status === 504 ? 502 : err.status).send({ error: err.status === 504 ? `${store.node(pick.nodeId)?.name ?? "The device"} didn't answer; update Bubble AI there and try again` : err.message });
      throw err;
    }
  });

  /**
   * "Use this sign-in": the hub keeps the Codex sign-in already on one of your devices, checked
   * first with a real call to ChatGPT. Codex renews it by replacing its refresh token (the old one
   * stops working), so the device and the hub keep each other's newest copy from then on: one
   * sign-in for the device and every agent. Importing again refreshes the same connection.
   */
  app.post("/api/model-connections/import", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const body = parse(z.object({ provider: z.literal("openai"), nodeId: z.string().max(100), label: LABEL.optional() }).strict(), req.body, reply);
    if (!body) return;
    const node = store.node(body.nodeId);
    if (!node || node.workspaceId !== c.workspaceId || node.ownerId !== c.actor.id) return reply.code(404).send({ error: "nodeId: that isn't one of your devices" });
    if (!hub.isNodeOnline(node.id)) return reply.code(409).send({ error: `${node.name} is offline` });
    let got: { secret: { auth?: Record<string, unknown> }; account?: string | null; plan?: string | null };
    try {
      got = (await hub.computers.nodeRequest(node.id, (requestId) => ({ type: "signin_import", requestId, provider: "openai" }), 20_000)) as typeof got;
    } catch (err) {
      if (err instanceof ComputerError) return reply.code(err.status === 504 ? 502 : 409).send({ error: err.status === 504 ? `${node.name} didn't answer; update Bubble AI there and try again` : err.message });
      throw err;
    }
    if (!got?.secret?.auth) return reply.code(409).send({ error: `Codex isn't signed in to ChatGPT on ${node.name}` });
    let plan: string | null;
    try {
      plan = (await hub.models.checkChatgpt(got.secret.auth)).plan ?? got.plan ?? null;
    } catch (err) {
      if (err instanceof KeyRejected) return reply.code(409).send({ error: `The Codex sign-in on ${node.name} didn't work: ${err.message}.` });
      return reply.code(502).send({ error: `Couldn't check the sign-in with ChatGPT: ${(err as Error).message}` });
    }
    const existing = hub.models.sharedWith(node.id, "openai").find((r) => r.user_id === c.actor.id);
    let cid: string;
    if (existing) {
      // keep the newer of the two: the hub's copy may have been renewed by a run since
      const before = hub.models.secret(existing.id);
      hub.models.replaceShared(existing.id, got.secret, got.account ?? null, plan);
      if (before) hub.models.saveRenewed(existing.id, before);
      cid = existing.id;
    } else cid = hub.models.create({ workspaceId: c.workspaceId, userId: c.actor.id, provider: "openai", kind: "oauth", label: body.label ?? "ChatGPT", secret: got.secret, account: got.account ?? null, plan, sharedNodeId: node.id });
    hub.sendSharedSignins(node.id);
    changed(c);
    return view(c, cid);
  });

  const myLogin = (c: Caller, loginId: string, reply: FastifyReply) => {
    const l = hub.modelLogins.get(loginId);
    if (!l || l.workspaceId !== c.workspaceId || l.userId !== c.actor.id) return void reply.code(404).send({ error: "that sign-in isn't running anymore; start it again" });
    return l;
  };

  app.get("/api/model-connections/login/:loginId", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const l = myLogin(c, (req.params as { loginId: string }).loginId, reply);
    if (!l) return;
    return l.state;
  });

  app.post("/api/model-connections/login/:loginId/input", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const l = myLogin(c, (req.params as { loginId: string }).loginId, reply);
    if (!l) return;
    const body = parse(z.object({ text: z.string().trim().min(1).max(2000) }).strict(), req.body, reply);
    if (!body) return;
    try {
      const s = (await hub.computers.nodeRequest(l.nodeId, (requestId) => ({ type: "model_login", requestId, op: "input", loginId: l.state.id, text: body.text }), 20_000)) as ModelLogin;
      // its answer so far (a turned-down code shows as `error` while it keeps running)
      if (l.state.status === "running" && s.status === "running") l.state = { ...s, id: l.state.id, provider: l.state.provider };
      return l.state;
    } catch (err) {
      if (err instanceof ComputerError) return reply.code(err.status).send({ error: err.message });
      throw err;
    }
  });

  app.delete("/api/model-connections/login/:loginId", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const l = myLogin(c, (req.params as { loginId: string }).loginId, reply);
    if (!l) return;
    hub.sendToNode(l.nodeId, { type: "model_login", requestId: id("req"), op: "cancel", loginId: l.state.id });
    if (l.state.status === "running") l.state = { ...l.state, status: "failed", error: "Cancelled." };
    return { ok: true };
  });

  // --- harnesses, by computer ---------------------------------------------------------------------

  /**
   * Every harness on every computer the caller can see: each device's own, and each VM's (what
   * agents running inside it use), with versions and the agents on each. VMs a device hasn't
   * reported yet are listed with `reported: false` and no harnesses.
   */
  app.get("/api/harnesses", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const agents = store.agents(c.workspaceId);
    const users = (where: (a: (typeof agents)[number]) => boolean, harness: string) => agents.filter((a) => a.harness === harness && where(a)).map((a) => ({ id: a.id, handle: a.handle, name: a.name }));
    const out: unknown[] = [];
    for (const n of store.nodes(c.workspaceId)) {
      if (n.ownerId && n.ownerId !== c.actor.id && !n.shared) continue;
      const onDevice = (a: (typeof agents)[number]) => a.nodeId === n.id && !hub.runsInComputer(a);
      out.push({ id: n.id, kind: "device", name: n.name, nodeId: n.id, online: hub.isNodeOnline(n.id), reported: true, harnesses: store.nodeCatalog(n.id).map((h) => ({ id: h.harness, label: harnessLabel(h.harness), version: h.version, agents: users(onDevice, h.harness) })) });
      for (const vm of store.computersOnNode(n.id).filter((x) => x.kind === "vm")) {
        const catalog = store.computerCatalog(n.id, vm.id);
        const inVm = (a: (typeof agents)[number]) => a.computerId === vm.id && hub.runsInComputer(a);
        out.push({ id: vm.id, kind: "vm", name: vm.name, nodeId: n.id, online: hub.isNodeOnline(n.id), reported: !!catalog, harnesses: (catalog ?? []).map((h) => ({ id: h.harness, label: harnessLabel(h.harness), version: h.version, agents: users(inVm, h.harness) })) });
        // not reported since the hub last heard: ask (the device answers only when the VM is already up)
        if (!catalog && hub.isNodeOnline(n.id)) hub.sendToNode(n.id, { type: "computer_catalog", computer: hub.computers.spec(vm) });
      }
    }
    return { computers: out };
  });
}

/** For API code that checks a connection before assigning it to an agent. */
export function connectionProblem(hub: Hub, c: Caller, connectionId: string, harness: string, nodeId?: string | null): string | null {
  const r = hub.models.row(connectionId);
  if (!r || r.workspace_id !== c.workspaceId) return "settings.connectionId: no such connection";
  if (r.user_id !== c.actor.id) return "settings.connectionId: only its owner can put an agent on that connection";
  // a connection only ever goes to its owner's own devices (Hub.connectionWithheld)
  const node = nodeId ? hub.store.node(nodeId) : undefined;
  if (node && node.ownerId !== r.user_id) return `settings.connectionId: your ${providerLabel(r.provider)} ${r.kind === "oauth" ? "sign-in" : "key"} only goes to your own devices, and ${node.name} isn't one`;
  if (!CREDENTIAL_SUPPORT.some((s) => s.harness === harness && s.provider === r.provider && s.kind === r.kind)) return `${harnessLabel(harness)} can't use ${withArticle(providerLabel(r.provider as ModelProvider))} ${r.kind === "oauth" ? "sign-in" : "key"}`;
  return null;
}
