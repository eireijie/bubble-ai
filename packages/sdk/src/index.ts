import type { ComputerMarkRequest, MacAnswer, MacMode, MacRequest, MacSurface, Agent, AgentWatching, AppleApp, AppleLevel, AppleOp, Allowance, Approval, Channel, ComputerAction, ConnectionModel, DeviceApp, DriveEntry, PdfFieldInfo, PdfPageInfo, HarnessSettings, HarnessSettingsChange, Message, ModelConnection, ModelLogin, ModelProvider, Routine, Followup, ChatLoop, Skill, StorageEntry, StorageFolder, StorageService, VaultListing, Watch, WatchService, WatchServiceInfo, Session, SessionState, SessionStep, CustomWidget, WidgetContent, Recording, TaskPlan, TaughtTaskView, TaughtHandedIn, TaughtTryReport, TaughtTryStarted, TaughtVersion, TaughtWork } from "@bubble-ai/core";

export interface WispClientOptions {
  /** give up on a request after this long (default: wait) */
  timeoutMs?: number;
  url: string; // hub base URL, e.g. http://localhost:4747
  token: string; // agent token, or node token + agentId
  agentId?: string;
  /** the request the agent is working on, so the hub knows which chat its calls are about; a function is asked on every call */
  runId?: string | (() => string | undefined);
  /** used instead of the global fetch, e.g. by the hub calling its own API in-process */
  fetch?: typeof fetch;
  /** another workspace this agent was let into: every call goes there (the hub checks the grant each time) */
  workspaceId?: string;
}

export class WispError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Minimal typed client for the Bubble AI hub API. Used by wisp-mcp, the node daemon, and custom agents. */
export class WispClient {
  readonly url: string;
  constructor(private opts: WispClientOptions) {
    this.url = opts.url.replace(/\/+$/, "");
  }

  async request<T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const runId = typeof this.opts.runId === "function" ? this.opts.runId() : this.opts.runId;
    const res = await (this.opts.fetch ?? fetch)(this.url + path, {
      method,
      headers: {
        authorization: `Bearer ${this.opts.token}`,
        ...(this.opts.agentId ? { "x-wisp-agent": this.opts.agentId } : {}),
        ...(runId ? { "x-wisp-run": runId } : {}),
        ...(this.opts.workspaceId ? { "x-bubble-workspace": this.opts.workspaceId } : {}),
        ...(body !== undefined && !(body instanceof Uint8Array) ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : body instanceof Uint8Array ? (body as unknown as BodyInit) : JSON.stringify(body),
      ...(this.opts.timeoutMs ? { signal: AbortSignal.timeout(this.opts.timeoutMs) } : {}),
    });
    const text = await res.text();
    const data = text ? safeJson(text) : null;
    if (!res.ok) throw new WispError((data as { error?: string })?.error ?? `${res.status} ${res.statusText}`, res.status);
    return data as T;
  }

  /** The same agent, working in another workspace it was let into (reads chats and shared notes; posts and writes with an edit grant). */
  inWorkspace(workspaceId: string): WispClient {
    return new WispClient({ ...this.opts, workspaceId });
  }
  /** The other workspaces this agent was let into, and how far. */
  otherWorkspaces() {
    return this.request<{ id: string; name: string; access: "read" | "edit" }[]>("GET", "/api/agent/workspaces");
  }
  me() {
    return this.request<{ kind: "user" | "agent"; agent?: Agent; workspace: { id: string; name: string } }>("GET", "/api/me");
  }
  agents() {
    return this.request<Agent[]>("GET", "/api/agents");
  }
  channels() {
    return this.request<Channel[]>("GET", "/api/channels");
  }
  async channelByName(name: string) {
    const n = name.replace(/^#/, "");
    const all = await this.channels();
    return all.find((c) => c.name === n || c.id === n);
  }
  messages(channelId: string, opts: { thread?: string; limit?: number; before?: string; latest?: boolean } = {}) {
    const q = new URLSearchParams();
    if (opts.thread) q.set("thread", opts.thread);
    if (opts.before) q.set("before", opts.before);
    if (opts.limit) q.set("limit", String(opts.limit));
    if (opts.latest) q.set("latest", "1");
    return this.request<{ messages: Message[]; replyCounts?: Record<string, number>; latestReplies?: Record<string, Message> }>("GET", `/api/channels/${channelId}/messages?${q}`);
  }
  /** Without threadId, an agent working in a thread of this channel posts in that thread; `topLevel` posts at the top instead. */
  send(channelId: string, body: string, opts: { threadId?: string; topLevel?: boolean; replyToId?: string; fileIds?: string[] } = {}) {
    return this.request<Message>("POST", `/api/channels/${channelId}/messages`, { body, threadId: opts.threadId, ...(opts.topLevel ? { topLevel: true } : {}), replyToId: opts.replyToId, fileIds: opts.fileIds ?? [] });
  }
  /** Take a request through a team's steps; the result comes back to the agent that ran it. */
  runTeam(team: string, request: string, title?: string) {
    return this.request<{ taskId: string; flowId: string; channel: string; threadId: string }>("POST", "/api/teams/run", { team, request, ...(title ? { title } : {}) });
  }
  react(messageId: string, emoji: string, on?: boolean) {
    return this.request("POST", `/api/messages/${messageId}/reactions`, { emoji, on });
  }
  /** Make an agent (a lead) or a sub-agent (an agent a lead made), when the organization allows it. */
  spawnAgent(a: { name: string; role?: string; instructions?: string; handle?: string }) {
    return this.request("POST", "/api/agents/spawn", a);
  }
  delegate(to: string, title: string, brief: string, opts: { channelId?: string; fileIds?: string[]; parentTaskId?: string } = {}) {
    return this.request("POST", "/api/tasks", { to, title, brief, ...opts });
  }
  updateTask(id: string, status: "open" | "in_progress" | "done" | "failed", result?: string, verdict?: "approved" | "changes") {
    return this.request("PATCH", `/api/tasks/${id}`, { status, result, ...(verdict ? { verdict } : {}) });
  }
  tasks(filter: { agent?: string; status?: string } = {}) {
    return this.request("GET", `/api/tasks?${new URLSearchParams(filter as Record<string, string>)}`);
  }
  notes() {
    return this.request<{ path: string; title: string; tags: string[]; links: string[] }[]>("GET", "/api/vault/notes");
  }
  /** A note, the readable notes linking to it, and where its own [[links]] go (`path` null: not written yet). */
  readNote(path: string) {
    return this.request<{ path: string; content: string; backlinks: string[]; outgoing?: { target: string; path: string | null }[] }>("GET", `/api/vault/note?path=${encodeURIComponent(path)}`);
  }
  /** Move or rename a note; links to it in notes you can edit are updated in the same commit. */
  moveNote(from: string, to: string) {
    return this.request<{ path: string; relinked: string[]; notRelinked: string[] }>("POST", "/api/vault/move", { from, to });
  }
  /** Recent changes to notes you can read, newest first: `since` an ISO date, `path` a folder. */
  changes(opts: { limit?: number; since?: string; path?: string; author?: string } = {}) {
    const q = new URLSearchParams(Object.entries(opts).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    return this.request<{ hash: string; author: string; date: string; message: string; files: { path: string; change: "added" | "modified" | "deleted" | "renamed"; from?: string }[] }[]>("GET", `/api/vault/changes?${q}`);
  }
  /** Pass something on to another agent, a team or "all agents": a note shared with them and listed in their next run until they read it. */
  handoff(h: { to: string; title: string; text: string; links?: string[] }) {
    return this.request<{ path: string; to: string; alsoShared: string[] }>("POST", "/api/vault/handoff", h);
  }
  writeNote(path: string, content: string, message?: string) {
    return this.request<SavedNote>("PUT", "/api/vault/note", { path, content, message });
  }
  appendNote(path: string, text: string) {
    return this.request<SavedNote>("POST", "/api/vault/append", { path, text });
  }
  search(q: string, limit = 10) {
    return this.request<{ path: string; title: string; snippet: string }[]>("GET", `/api/vault/search?q=${encodeURIComponent(q)}&limit=${limit}`);
  }
  deleteNote(path: string) {
    return this.request("DELETE", `/api/vault/note?path=${encodeURIComponent(path)}`);
  }
  /** Save something about a person (default: who you're working with). */
  remember(m: { kind: "preference" | "plan" | "did" | "detail"; text?: string; about?: string; title?: string; status?: "active" | "done" | "dropped"; due?: string | null; pinned?: boolean; replaces?: string; force?: boolean }) {
    return this.request<{ saved: boolean; path?: string; similar?: { path: string; text: string }[]; person: { id: string; name: string } }>("POST", "/api/memory/remember", m);
  }
  /** What this agent would start a run with: who it works with, its teams, pinned and related notes. */
  memoryContext(q = "", about?: string) {
    return this.request<{ text: string }>("GET", `/api/memory/context?${new URLSearchParams({ q, ...(about ? { about } : {}) })}`);
  }
  /** Start a discussion between agents; it runs on its own and ends with a decision note. */
  startDiscussion(d: { topic: string; goal?: string; participants?: string[]; moderator?: string; rounds?: number; team?: string; channelId?: string }) {
    return this.request<{ id: string; threadId: string; channelId: string; rounds: number }>("POST", "/api/discussions", d);
  }
  /** Merge a task's branch into its team's base branch. */
  mergeTask(taskId: string) {
    return this.request<{ ok: boolean; output: string }>("POST", `/api/tasks/${taskId}/merge`);
  }
  /** Set up a channel's roles and steps by role names and agent handles. */
  setTeamSteps(channel: string, team: AgentTeamSpec) {
    return this.request("PUT", `/api/channels/${encodeURIComponent(channel.replace(/^#/, ""))}/team-steps`, team);
  }
  /** Make a new team chat for the person this agent is working for, when they asked for one. */
  createTeam(t: { name: string; purpose?: string; agents?: string[]; lead?: string; private?: boolean } & Partial<AgentTeamSpec>) {
    return this.request<{ id: string; name: string }>("POST", "/api/teams", t);
  }
  /** Every channel's team: `name` is the channel's, `folder` "" when it has no memory folder. */
  teams() {
    return this.request<{ id: string; channelId: string; name: string; leads: string[]; leadId: string | null; reportsTo: string | null; folder: string; repo: string | null; members: { agentId: string; role: string }[] }[]>("GET", "/api/teams");
  }
  /** Give an agent ("@nova"), a team, or "all agents" read access to a note or folder you can edit. */
  shareNote(path: string, withWho: string) {
    return this.request<{ id: string; path: string }>("POST", "/api/access/share", { path, with: withWho });
  }
  /** The computer this agent uses, or null when it's headless. */
  async myComputer(): Promise<{ id: string; name: string; kind: string; online: boolean; status: string; statusText: string } | null> {
    try {
      return await this.request("GET", "/api/computers/mine");
    } catch (err) {
      if (err instanceof WispError && err.status === 404) return null;
      throw err;
    }
  }
  /**
   * Do something on this agent's computer (screenshots come back as base64 JPEG), or with `on`, on
   * one of its person's own computers they allowed it (`why` goes on the card when it has to ask).
   */
  computer<T = any>(action: ComputerAction, on?: { device: string; why?: string }) {
    return this.request<T>("POST", "/api/computers/mine/act", { action, ...(on ? { on: on.device, ...(on.why ? { why: on.why } : {}) } : {}) });
  }
  /** Draw on this agent's own computer's screen for the people watching it; no marks takes them away. */
  computerMarks(marks: ComputerMarkRequest["marks"], space: ComputerMarkRequest["space"]) {
    return this.request<{ ok: true }>("POST", "/api/computers/mine/marks", { marks, space });
  }
  /** Is someone sharing their own Mac with this agent right now, and how far? */
  macWork() {
    return this.request<{ on: boolean; person: string | null; mode?: MacMode; surface?: MacSurface }>("GET", "/api/work/mac");
  }
  /** The next step there: read an app's window, or press, fill, type, scroll or use a menu in it. */
  mac(request: MacRequest) {
    return this.request<MacAnswer>("POST", "/api/work/mac/act", request);
  }
  /** Take a task on in a session of the agent's own, beside the chat it was asked in. */
  workOnMyOwn(task: string) {
    return this.request<{ sessionId: string; threadId: string; message: string }>("POST", "/api/work/own", { task });
  }
  /** Its person's devices this agent may use: on or asleep, OS, how it asks, and what it may do there (look, change, run). */
  devices() {
    return this.request<{ runsOn: string | null; devices: { name: string; os: string; state: string; lastSeen?: string; asks: string; can: ("look" | "change" | "run")[]; screen?: boolean; youRunHere?: boolean }[] }>("GET", "/api/devices/mine");
  }
  /** Ask to move the chat it's answering in to another device; a person says yes first. */
  suggestChatMove(device: string, handoff: string, why = "") {
    return this.request<{ status: "asked"; message: string }>("POST", "/api/chats/move", { device, handoff, why });
  }
  /** Its person's own computers this agent may use, and whether it asks first ("ask") or tells after ("tell"). */
  myDevices() {
    return this.request<{ id: string; name: string; how: "ask" | "tell"; online: boolean; screenOn: boolean }[]>("GET", "/api/computers/mine/devices");
  }
  /**
   * Every screen this agent can work on: its own computer (null without one), its person's own
   * computers it may use, and whether a shared computer is made for it the first time it needs one.
   * Null from a hub too old to say.
   */
  async computerChoices(): Promise<{
    own: { id: string; name: string; kind: string; online: boolean; status: string; statusText: string } | null;
    devices: { id: string; name: string; how: "ask" | "tell"; online: boolean; screenOn: boolean }[];
    onDemand: boolean;
  } | null> {
    try {
      return await this.request("GET", "/api/computers/mine/choices");
    } catch (err) {
      if (err instanceof WispError && err.status === 404) return null;
      throw err;
    }
  }
  /** Sign in to a website on this agent's own computer with a login from the person's password manager; may ask them first. */
  fillLogin(site: string, account?: string) {
    return this.request<{ status: "filled" | "not_filled" | "asked"; message: string; approvalId?: string }>("POST", "/api/logins/fill", { site, ...(account ? { account } : {}) });
  }
  /** The Vault items this agent could use (names, types, sites) and whether it may now or must ask. Never a value. */
  vaultMine() {
    return this.request<VaultListing[]>("GET", "/api/vault/mine");
  }
  /** One HTTP request made by Bubble AI with a Vault item's values put into its {{KEY}}s. */
  vaultFetch(req: { item: string; url: string; method?: string; headers?: Record<string, string>; body?: string }) {
    return this.request<{ status: "done" | "asked"; message: string; approvalId?: string; response?: { status: number; contentType: string | null; body: string } }>("POST", "/api/vault/fetch", req);
  }
  /** One command on this agent's computer with a Vault item's values in its environment. */
  vaultRun(item: string, command: string, timeout?: number) {
    return this.request<{ status: "done" | "asked"; message: string; approvalId?: string; exitCode?: number; output?: string }>("POST", "/api/vault/run", { item, command, ...(timeout ? { timeout } : {}) });
  }
  /** A Vault note's text. */
  vaultRead(item: string) {
    return this.request<{ status: "done" | "asked"; message: string; approvalId?: string; text?: string }>("POST", "/api/vault/read", { item });
  }
  /** Which Apple apps this agent may use and how far (1 read, 2 read and change); empty when none. */
  appleMine() {
    return this.request<Partial<Record<AppleApp, AppleLevel>>>("GET", "/api/apple/mine");
  }
  /** Read something in the person's Apple apps, or ask to change something (a person is always asked first). */
  apple<T = unknown>(op: AppleOp) {
    return this.request<{ status: "done"; result: T } | { status: "asked"; approvalId: string; message: string }>("POST", "/api/apple/agent", op);
  }
  /** Where the person is, from their iPhone (Location in the Apple mod). */
  appleLocation() {
    return this.request<{ latitude: number; longitude: number; accuracyMeters: number; at: string; ageMinutes: number; near?: string }>("POST", "/api/apple/agent/location", {});
  }
  /** The storage this agent may use (the Storage mod), with its folders; empty when it has none. */
  /** The agent's connected apps, a line each saying what it does and how to reach it, and the ones it just got. */
  connectorsMine() {
    return this.request<{ apps: string[]; recent: string | null }>("GET", "/api/connectors/mine");
  }
  /** The agent's apps that live on the owner's other devices, and whether each can be used now. */
  deviceAppsMine() {
    return this.request<DeviceApp[]>("GET", "/api/device-apps/mine");
  }
  /** Call a tool of an app living on another device (through the hub, while that device is online). */
  deviceAppCall(app: string, tool: string, args: Record<string, unknown> = {}) {
    return this.request<{ content: unknown[]; isError?: boolean }>("POST", "/api/device-apps/call", { app, tool, arguments: args });
  }
  storageMine() {
    return this.request<{ id: string; name: string; service: StorageService; folders: StorageFolder[] }[]>("GET", "/api/storage/mine");
  }
  /** What's in a folder on a storage, or (without a path) the folders the agent may use there. */
  storageList(storage: string, path?: string) {
    return this.request<{ connection: string; path: string; entries: StorageEntry[] } | { connection: string; folders: StorageFolder[] }>("POST", "/api/storage/agent/list", { storage, ...(path ? { path } : {}) });
  }
  storageRead(storage: string, path: string) {
    return this.request<{ name: string; mime: string; size: number; text?: string; base64?: string }>("POST", "/api/storage/agent/read", { storage, path });
  }
  storageSearch(storage: string, query: string, path?: string) {
    return this.request<StorageEntry[]>("POST", "/api/storage/agent/search", { storage, query, ...(path ? { path } : {}) });
  }
  /** Copy a file from a storage into Bubble AI; returns the Bubble AI file. */
  storageToWisp(storage: string, path: string) {
    return this.request<{ id: string; name: string; size: number; mime: string }>("POST", "/api/storage/agent/download", { storage, path });
  }
  /** Put a Bubble AI file on a storage, make a folder or delete something: done, or a person is asked first. */
  storageChange(storage: string, action: "put" | "delete" | "mkdir", path: string, fileId?: string) {
    return this.request<{ status: "done" | "asked"; message: string; approvalId?: string }>("POST", "/api/storage/agent/change", { storage, action, path, ...(fileId ? { fileId } : {}) });
  }
  /** Ask a person to do something on this agent's computer (sign in, enter a code). */
  computerHelp(request: string) {
    return this.request<{ ok: boolean; messageId: string }>("POST", "/api/computers/mine/help", { request });
  }
  /** This agent's harness settings on its device (or another harness's there): model, provider, apps, plugins, skills. */
  harnessSettings(harness?: string) {
    return this.request<HarnessSettings & { device: string; models: string[] }>("GET", `/api/agent/harness-settings${harness ? `?harness=${encodeURIComponent(harness)}` : ""}`);
  }
  /** Change them; only works while doing something the device's owner asked for. */
  changeHarnessSettings(changes: HarnessSettingsChange[], harness?: string, useAccount?: string) {
    return this.request<HarnessSettings & { device: string; changed: string[] }>("PATCH", "/api/agent/harness-settings", { changes, ...(harness ? { harness } : {}), ...(useAccount ? { useAccount } : {}) });
  }
  // --- model connections (a person's token; see apps/hub/src/api-models.ts) ---

  /** The caller's model connections: sign-ins and API keys, never their secrets. */
  modelConnections() {
    return this.request<{ connections: ModelConnection[] }>("GET", "/api/model-connections").then((r) => r.connections);
  }
  /** Connect an API key (the hub checks it with the provider first). */
  connectModelKey(provider: ModelProvider, key: string, label?: string) {
    return this.request<ModelConnection>("POST", "/api/model-connections", { provider, kind: "key", key, ...(label ? { label } : {}) });
  }
  /** Start signing in to a provider on one of the caller's devices; poll modelLogin for the link and code. */
  startModelLogin(provider: ModelProvider, opts: { nodeId?: string; harness?: "claude-code" | "codex" | "hermes"; label?: string } = {}) {
    return this.request<ModelLogin & { nodeId: string }>("POST", "/api/model-connections/login", { provider, ...opts });
  }
  modelLogin(loginId: string) {
    return this.request<ModelLogin>("GET", `/api/model-connections/login/${loginId}`);
  }
  /** Type the code a sign-in page showed (Claude's) into the sign-in. */
  modelLoginInput(loginId: string, text: string) {
    return this.request<ModelLogin>("POST", `/api/model-connections/login/${loginId}/input`, { text });
  }
  /** What a connection offers, as `harness` runs it. */
  connectionModels(connectionId: string, harness?: string) {
    return this.request<{ connectionId: string; provider: ModelProvider; harness: string; models: ConnectionModel[]; efforts: string[] }>("GET", `/api/model-connections/${connectionId}/models${harness ? `?harness=${encodeURIComponent(harness)}` : ""}`);
  }

  /** Ask a person's OK before doing something; the answer arrives as a message that wakes the agent. */
  requestApproval(summary: string, details = "") {
    return this.request<Approval>("POST", "/api/approvals", { summary, details });
  }
  /** Ask for full access to the computer this agent runs on: a card, and a yes only at that computer. */
  requestFullAccess(say: string, task: string) {
    return this.request<{ text: string }>("POST", "/api/full-access", { say, task });
  }
  /** Ask the person to let this problem in Bubble AI go to its developer: a card with all that would be sent. */
  askToReport(report: { title: string; what: string; error?: string }) {
    return this.request<{ approvalId: string; message: string }>("POST", "/api/reports/ask", report);
  }
  /** Write to the person this agent works for, in their DM; it reaches their phone by push. */
  messagePerson(text: string, fileIds: string[] = [], replies: string[] = [], about?: string, due?: string) {
    return this.request<{ messageId: string; channelId: string }>("POST", "/api/message-person", { text, fileIds, replies, ...(about ? { about } : {}), ...(due ? { due } : {}) });
  }
  /** Watches on people's apps: an agent sees the ones it's on; a person sees theirs. Both get what can be watched. */
  watches() {
    return this.request<{ watches: (Watch & { estimate: { checksPerDay: number; tokensPerDay: number; shareOfAllowance: number | null; note: string } })[]; services: WatchServiceInfo[]; watching?: AgentWatching }>("GET", "/api/watches");
  }
  /** Start watching an app for the person (an agent watches for itself; a person names agentIds). The first look happens now, so a bad key fails here. */
  startWatch(w: { service: WatchService; connectorId?: string; app?: string; key?: Record<string, string>; config?: Record<string, string | string[]>; label?: string; everyMinutes?: number; agentIds?: string[] }) {
    return this.request<Watch & { backgroundOn: boolean; turnedOn?: boolean; pageRead?: boolean; estimate: { note: string }; announce?: string | null }>("POST", "/api/watches", w);
  }
  /** What an agent watches for you, and the apps it's connected to that nothing watches, with why. */
  agentWatching(agentId: string) {
    return this.request<AgentWatching>("GET", `/api/agents/${agentId}/watching`);
  }
  /** An agent takes itself off a watch; a person stops it altogether. */
  stopWatch(watchId: string) {
    return this.request<{ ok: boolean }>("DELETE", `/api/watches/${watchId}`);
  }
  /** What agents are working on, one entry per agent and chat: a person sees chats they're in, an agent its own and those it made. */
  sessions(opts: { state?: SessionState | SessionState[]; agent?: string; channel?: string; limit?: number; offset?: number } = {}) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(opts)) if (v !== undefined) q.set(k, String(v));
    return this.request<{ sessions: Session[]; total: number; next: number | null }>("GET", `/api/sessions?${q}`);
  }
  /** One session with its recent steps. */
  session(id: string) {
    return this.request<{ session: Session; steps: SessionStep[] }>("GET", `/api/sessions/${encodeURIComponent(id)}`);
  }
  stopSession(id: string) {
    return this.request<{ stopped: number; offline: string[]; message: string }>("POST", `/api/sessions/${encodeURIComponent(id)}/stop`);
  }
  /** Every agent at once (owners only). */
  stopAllSessions() {
    return this.request<{ stopped: number; offline: string[]; message: string }>("POST", "/api/sessions/stop-all", { confirm: true });
  }
  /** More words for it: added to the working run where its app allows, else next in line. */
  sendToSession(id: string, text: string) {
    return this.request<{ delivery: "added" | "queued" | "started"; runId?: string; messageId: string; message: string }>("POST", `/api/sessions/${encodeURIComponent(id)}/send`, { text });
  }
  retrySession(id: string) {
    return this.request<{ runId: string }>("POST", `/api/sessions/${encodeURIComponent(id)}/retry`);
  }
  /** A new conversation in the same chat; memory is kept. */
  freshSession(id: string) {
    return this.request<{ conversationId: string; message: string }>("POST", `/api/sessions/${encodeURIComponent(id)}/fresh`);
  }
  /** This agent's custom widgets on the phone of the person it's working for. */
  widgets() {
    return this.request<{ widgets: CustomWidget[]; off: boolean; onPhone?: boolean }>("GET", "/api/widgets");
  }
  setWidget(w: { key: string; content: WidgetContent; channelId?: string; staleAfterMinutes?: number }) {
    return this.request<{ widget: CustomWidget; onPhone?: boolean }>("PUT", "/api/widgets", w);
  }
  removeWidget(widgetId: string) {
    return this.request<{ ok: boolean }>("DELETE", `/api/widgets/${encodeURIComponent(widgetId)}`);
  }
  /** This agent's background settings for the person it works for, the organization's mods, and today's allowance. */
  mySettings() {
    return this.request<{
      background: { enabled: boolean; everyMinutes: number; quietStart: string; quietEnd: string; focus: string } | null;
      mods: { key: string; name: string; description: string; on: boolean }[];
      canChangeMods: boolean;
      allowance: Allowance;
    }>("GET", "/api/agent/settings");
  }
  /** Change background settings or mods for the person this agent works for; they see what changed and can undo it. */
  changeSettings(patch: { background?: Partial<{ enabled: boolean; everyMinutes: number; quietStart: string; quietEnd: string; focus: string }>; mods?: Record<string, boolean> }) {
    return this.request<{ changed: string[]; changeId?: string; note?: string; asked?: string }>("POST", "/api/agent/settings", patch);
  }
  /** When this agent's next background check should be. */
  nextCheck(minutes: number, reason = "") {
    return this.request<{ nextAt: string; minutes: number; on: boolean }>("POST", "/api/background/next", { minutes, reason });
  }
  followups() {
    return this.request<Followup[]>("GET", "/api/followups");
  }
  setFollowup(f: { at?: string; inMinutes?: number; note: string; label?: string; waitingOn?: "agent" | "person"; condition?: string }) {
    return this.request<Followup & { timezone: string }>("POST", "/api/followups", f);
  }
  /** `done`: it happened, rather than no longer being needed. */
  cancelFollowup(followupId: string, done = false) {
    return this.request<{ ok: boolean }>("DELETE", `/api/followups/${followupId}${done ? "?done=1" : ""}`);
  }
  /** Where this agent's DM stands: waiting on the person, done (with a wrap-up), open, or dropped. */
  chatStatus(s: { status: ChatLoop["status"]; summary?: string; did?: string; saved?: string; next?: string; checkBackInMinutes?: number }) {
    return this.request<ChatLoop>("POST", "/api/chat-status", s);
  }
  setupStep(s: { step?: string; summary?: string; role?: string; accounts?: string[]; watch?: { service: string; label?: string; url?: string; lookFor?: string; app?: string; tool?: string; args?: string }[]; done?: boolean }) {
    return this.request<{ done: boolean; left: string[]; watched: ({ label: string; watching: true; watchId: string } | { label: string; watching: false; why: string })[] }>("POST", "/api/setup-step", s);
  }
  /** Suggest apps to connect: a card with a one-tap Connect on each goes under this reply. */
  connectSuggest(apps: { id: string; name?: string; why?: string }[]) {
    return this.request<{ shown: string[]; unknown: string[]; valid?: string[] }>("POST", "/api/connect-suggest", { apps });
  }
  routines() {
    return this.request<Routine[]>("GET", "/api/routines");
  }
  saveRoutine(r: { routineId?: string; name?: string; steps: string; schedule?: string | null; timezone?: string }) {
    return this.request<Routine & { /** why it's off for now */ waiting?: string }>("POST", "/api/routines/save", r);
  }
  // --- taught tasks (core taught.ts): a person shows one, the agent writes it up, they check and save it ---

  /**
   * The ones you may see: yours, all of the workspace's for an owner, an agent's own. Without the recorded
   * steps (`recorded` says how many) unless `full`; taughtTask has them.
   */
  taughtTasks(agentId?: string, o: { full?: boolean } = {}) {
    const q = [agentId ? `agent=${encodeURIComponent(agentId)}` : "", o.full ? "full=1" : ""].filter(Boolean).join("&");
    return this.request<TaughtTaskView[]>("GET", `/api/taught${q ? `?${q}` : ""}`);
  }
  taughtTask(id: string) {
    return this.request<TaughtTaskView>("GET", `/api/taught/${encodeURIComponent(id)}`);
  }
  /** Hand a recording to an agent. Upload its pictures first and put their ids in the steps. */
  startTaught(agentId: string, recording: Recording) {
    return this.request<{ task: TaughtTaskView; channelId: string; threadId: string; messageId: string }>("POST", "/api/taught", { agentId, recording });
  }
  /** Put a recorded step out (or back), or mark it as the part that matters; only until it's saved. */
  markTaughtStep(id: string, stepId: string, mark: { left?: boolean; important?: boolean }) {
    return this.request<TaughtTaskView>("PATCH", `/api/taught/${encodeURIComponent(id)}/steps`, { id: stepId, ...mark });
  }
  /** Ask the agent to write the plan, or write it again. */
  askForPlan(id: string, note?: string) {
    return this.request<TaughtTaskView>("POST", `/api/taught/${encodeURIComponent(id)}/write`, note ? { note } : {});
  }
  changeTaught(id: string, plan: TaskPlan) {
    return this.request<TaughtTaskView>("PUT", `/api/taught/${encodeURIComponent(id)}/plan`, { plan });
  }
  /** Save the plan as the agent's skill; left-out steps and their pictures are gone for good. */
  saveTaught(id: string) {
    return this.request<TaughtTaskView>("POST", `/api/taught/${encodeURIComponent(id)}/save`);
  }
  taughtVersions(id: string) {
    return this.request<TaughtVersion[]>("GET", `/api/taught/${encodeURIComponent(id)}/versions`);
  }
  /** An older version's plan becomes a new saved version. */
  restoreTaught(id: string, version: number) {
    return this.request<TaughtTaskView>("POST", `/api/taught/${encodeURIComponent(id)}/versions/${version}/restore`);
  }
  /** Try all of it, or one step. For a task on your own computer, send `say` in `channelId` to start it. */
  tryTaught(id: string, o: { step?: string; inputs?: Record<string, string>; channelId?: string } = {}) {
    return this.request<TaughtTryStarted>("POST", `/api/taught/${encodeURIComponent(id)}/try`, o);
  }
  deleteTaught(id: string) {
    return this.request<{ ok: true }>("DELETE", `/api/taught/${encodeURIComponent(id)}`);
  }
  /** Your yes, after looking `version` over: it runs on this schedule from now on. */
  scheduleTaught(id: string, o: { version: number; schedule: string; timezone: string; inputs?: Record<string, string>; channelId?: string | null }) {
    return this.request<TaughtTaskView>("POST", `/api/taught/${encodeURIComponent(id)}/schedule`, o);
  }
  unscheduleTaught(id: string) {
    return this.request<TaughtTaskView>("DELETE", `/api/taught/${encodeURIComponent(id)}/schedule`);
  }
  /** For agents: is this request about a taught task? */
  taughtWork() {
    return this.request<TaughtWork>("GET", "/api/taught/work");
  }
  handInPlan(id: string, plan: unknown) {
    return this.request<TaughtHandedIn>("POST", `/api/taught/${encodeURIComponent(id)}/plan`, { plan });
  }
  taughtDone(id: string, tryId: string, report: TaughtTryReport) {
    return this.request<{ ok: true }>("POST", `/api/taught/${encodeURIComponent(id)}/tries/${encodeURIComponent(tryId)}/done`, report);
  }

  /** Save how this agent did something as a skill (or update one it learned before, by name or slug). */
  saveSkill(s: { name: string; description?: string; content: string; slug?: string }) {
    return this.request<{ skill: Skill }>("POST", "/api/skills/learn", s);
  }
  runRoutine(routineId: string) {
    return this.request<{ ok: boolean }>("POST", `/api/routines/${routineId}/run`);
  }
  uploadFile(name: string, data: Uint8Array, mime = "application/octet-stream", channelId?: string) {
    return this.request<{ id: string; name: string; size: number }>("POST", "/api/files", data, {
      "content-type": "application/octet-stream",
      "x-filename": encodeURIComponent(name),
      "x-mime-type": mime,
      ...(channelId ? { "x-channel-id": channelId } : {}),
    });
  }
  downloadFile(id: string) {
    return this.download(`/api/files/${id}`, id);
  }

  private async download(path: string, fallback: string): Promise<{ data: Uint8Array; name: string; mime: string }> {
    const res = await (this.opts.fetch ?? fetch)(this.url + path, { headers: { authorization: `Bearer ${this.opts.token}`, ...(this.opts.agentId ? { "x-wisp-agent": this.opts.agentId } : {}) } });
    if (!res.ok) throw new WispError(((safeJson(await res.text()) as { error?: string }).error) ?? `download failed: ${res.status}`, res.status);
    const cd = res.headers.get("content-disposition") ?? "";
    const name = decodeURIComponent(cd.match(/filename\*=UTF-8''([^;]+)/)?.[1] ?? fallback);
    return { data: new Uint8Array(await res.arrayBuffer()), name, mime: res.headers.get("content-type") ?? "application/octet-stream" };
  }

  // --- the drive: this workspace's folders of files, docs and PDFs ---
  driveList(path = "") {
    return this.request<{ path: string; entries: DriveEntry[] }>("GET", `/api/drive?path=${encodeURIComponent(path)}`);
  }
  driveSearch(q: string, path?: string) {
    return this.request<{ entries: DriveEntry[] }>("GET", `/api/drive/search?q=${encodeURIComponent(q)}${path ? `&path=${encodeURIComponent(path)}` : ""}`);
  }
  driveInfo(path: string) {
    return this.request<DriveEntry>("GET", `/api/drive/info?path=${encodeURIComponent(path)}`);
  }
  driveDownload(path: string, version?: number) {
    return this.download(`/api/drive/file?path=${encodeURIComponent(path)}${version ? `&version=${version}` : ""}`, "file");
  }
  driveText(path: string) {
    return this.request<{ entry: DriveEntry; text: string }>("GET", `/api/drive/doc?path=${encodeURIComponent(path)}`);
  }
  driveSaveText(path: string, text: string, opts: { ifVersion?: number; replace?: boolean } = {}) {
    return this.request<DriveEntry>("PUT", "/api/drive/doc", { path, text, ...opts });
  }
  driveAppend(path: string, text: string) {
    return this.request<DriveEntry>("POST", "/api/drive/doc/append", { path, text });
  }
  driveReplace(path: string, find: string, replace: string, opts: { all?: boolean; ifVersion?: number } = {}) {
    return this.request<{ entry: DriveEntry; replaced: number }>("POST", "/api/drive/doc/edit", { path, find, replace, ...opts });
  }
  driveUpload(folder: string, name: string, data: Uint8Array, opts: { replace?: boolean; ifVersion?: number } = {}) {
    const q = `path=${encodeURIComponent(folder)}${opts.replace ? "&replace=1" : ""}${opts.ifVersion !== undefined ? `&ifVersion=${opts.ifVersion}` : ""}`;
    return this.request<DriveEntry>("POST", `/api/drive/upload?${q}`, data, { "content-type": "application/octet-stream", "x-filename": encodeURIComponent(name) });
  }
  /** Keep a chat attachment in the drive. */
  driveImport(path: string, fileId: string, opts: { replace?: boolean; ifVersion?: number } = {}) {
    return this.request<DriveEntry>("POST", "/api/drive/import", { path, fileId, ...opts });
  }
  driveMove(path: string, to: string) {
    return this.request<DriveEntry>("POST", "/api/drive/move", { path, to });
  }
  driveTrash(path: string) {
    return this.request<{ id: string; path: string }>("POST", "/api/drive/trash", { path });
  }
  /** A drive file as a chat attachment; post it with send()'s fileIds. Without a chat, an agent's file goes with the reply it's writing. */
  driveShare(path: string, channelId?: string, asPdf = false) {
    return this.request<{ id: string; name: string; size: number }>("POST", "/api/drive/share", { path, channelId, ...(asPdf ? { asPdf } : {}) });
  }
  /** `text`: the words on each page as well */
  drivePdf(path: string, text = false) {
    return this.request<{ entry: DriveEntry; pages: PdfPageInfo[]; fields: PdfFieldInfo[]; text?: { pages: string[]; more: boolean } }>("GET", `/api/drive/pdf?path=${encodeURIComponent(path)}${text ? "&text=1" : ""}`);
  }
  drivePdfEdit(path: string, ops: Record<string, unknown>[], opts: { to?: string; ifVersion?: number } = {}) {
    return this.request<DriveEntry>("POST", "/api/drive/pdf/edit", { path, ops, ...opts });
  }
  drivePdfMerge(paths: string[], to: string) {
    return this.request<DriveEntry>("POST", "/api/drive/pdf/merge", { paths, to });
  }
  /** Whether there's a PDF in reach (the PDF tools are only offered when there is). */
  driveHasPdf() {
    return this.request<{ pdf: boolean }>("GET", "/api/drive/agent").then((r) => r.pdf);
  }
}

function safeJson(t: string) {
  try {
    return JSON.parse(t);
  } catch {
    return { error: t };
  }
}

/** One step of a team as an agent describes it: by role names, agent handles, team names and step numbers. */
export interface AgentTeamStep {
  role?: string;
  agent?: string;
  kind?: "do" | "review" | "hand_out" | "ask" | "handoff" | "branch" | "custom";
  action: string;
  prompt?: string;
  inputs?: number[];
  send_back_to?: number;
  max_rounds?: number;
  hand_to?: string[];
  review_by?: string;
  team?: string;
  wait_for_reply?: boolean;
  condition?: string;
  rule?: { op: "contains" | "not_contains" | "starts_with" | "equals"; value: string };
  if_true?: number;
  if_false?: number;
}

/** A team's roles, steps and schedules as an agent describes them (team_setup, team_create). */
export interface AgentTeamSpec {
  schedules?: { cron: string; ask: string; timezone?: string }[];
  roles: { name: string; description: string; agent: string }[];
  steps: AgentTeamStep[];
}

/** What the hub says after an agent saves a note: hints only (similar notes to merge into, names it could link). */
export interface SavedNote {
  path: string;
  similar?: { path: string; title: string }[];
  linkable?: string[];
  /** [[links]] Bubble AI added because the note linked to nothing */
  linked?: string[];
}
