import { envVar } from "@bubble-ai/core";
import crypto from "node:crypto";
import fs from "node:fs";
import http2 from "node:http2";
import { parseMentions, type ClientEvent, type Message } from "@bubble-ai/core";
import type { Hub } from "./hub.ts";
import { PushRelay } from "./push-relay.ts";
import { canSeeChannel, viewOf } from "./widget-snapshot.ts";

/**
 * Push notifications to Bubble AI's iOS app through Apple's push service (APNs), so people hear about
 * agent replies, @mentions, approvals and "needs you on its computer" while the app is closed.
 *
 * A hub without an APNs key sends through Bubble AI's push relay (push-relay.ts), unless that's off. One
 * with its own app and key (Apple Developer → Keys → a .p8 with Apple Push Notifications) sends
 * straight to Apple; the key comes from env vars (BUBBLE_APNS_*) or, if those aren't set, from
 * Settings (an owner's PUT /api/settings/push).
 */
export interface ApnsConfig {
  keyId: string;
  teamId: string;
  /** the .p8 file's contents (PEM) */
  key: string;
  /** the app's bundle id; a device that sends its own wins */
  topic: string;
  /** which APNs a device that didn't say goes to */
  environment: "production" | "sandbox";
}

export interface PushDevice {
  /** the phone's APNs or FCM token, or its handle at the relay */
  token: string;
  userId: string;
  workspaceId: string;
  bundleId: string | null;
  environment: "production" | "sandbox" | null;
  platform: "ios" | "android";
  via: "relay" | null;
}

export interface PushPayload {
  /** `category` "CHECKBACK": an agent checking back; the phone offers a Reply action */
  aps: { alert: { title: string; body: string }; sound?: string; badge?: number; "thread-id"?: string; category?: string; "content-available"?: 1 };
  /** `replies`: the check-back's quick answers */
  wisp: { kind: "message" | "approval" | "computer" | "test"; category: "dm" | "reply" | "mention" | "channel" | "approval" | "help" | "other"; channelId?: string; threadId?: string | null; approvalId?: string; computerId?: string; replies?: string[]; widgets?: true };
}

/** What a send came back with: APNs' status and reason ("BadDeviceToken", "Unregistered"…). */
export interface PushResult {
  status: number;
  reason?: string;
}

/** One that didn't arrive, and whether it went by way of the relay. */
type Refused = PushResult & { via?: "relay" };

export type PushTransport = (origin: string, path: string, headers: Record<string, string>, body: string) => Promise<PushResult>;

export const DEFAULT_TOPIC = "ai.bubbleai.ios";
const SETTING = "push.apns";
const ORIGINS = { production: "https://api.push.apple.com", sandbox: "https://api.sandbox.push.apple.com" };
/** APNs refuses provider tokens older than an hour and too-frequent new ones; 50 minutes sits between. */
const JWT_TTL_MS = 50 * 60_000;
/** reasons that mean the device token will never work again */
const DEAD = new Set(["BadDeviceToken", "Unregistered", "DeviceTokenNotForTopic", "ExpiredToken"]);

export class Apns {
  /** how pushes reach APNs; tests swap it, or point `origin` at a local HTTP/2 server */
  transport: PushTransport = http2Transport();
  /** overrides Apple's address (tests) */
  origin: string | null = null;
  private jwt: { key: string; value: string; at: number } | null = null;
  /** approvals and help requests already pushed, so a re-broadcast doesn't push twice */
  private seen = new Set<string>();
  /** Bubble AI's push relay, for workspaces without a key of their own */
  readonly relay: PushRelay;
  /** why the last push to someone's iPhones or Android phones didn't arrive ("workspace:platform:user" → plain words), until one does */
  private problems = new Map<string, string>();

  constructor(private hub: Hub) {
    this.relay = new PushRelay(hub.store, (workspaceId) => !!this.config(workspaceId));
  }

  private get db() {
    return this.hub.store.db;
  }

  // --- configuration ----------------------------------------------------------------------------

  /** The APNs key in use: env vars win over Settings. Null when push isn't set up. */
  config(workspaceId: string): (ApnsConfig & { source: "env" | "settings" }) | null {
    const env = process.env;
    const keyFile = envVar("APNS_KEY_FILE", env);
    const envKey = envVar("APNS_KEY", env) ?? (keyFile ? readKey(keyFile) : undefined);
    const keyId = envVar("APNS_KEY_ID", env), teamId = envVar("APNS_TEAM_ID", env);
    if (keyId && teamId && envKey)
      return {
        keyId,
        teamId,
        key: envKey.replace(/\\n/g, "\n"),
        topic: envVar("APNS_TOPIC", env) || DEFAULT_TOPIC,
        environment: envVar("APNS_ENV", env) === "sandbox" ? "sandbox" : "production",
        source: "env",
      };
    const saved = this.hub.store.setting(workspaceId, SETTING);
    if (!saved) return null;
    try {
      return { ...(JSON.parse(saved) as ApnsConfig), source: "settings" };
    } catch {
      return null;
    }
  }

  saveConfig(workspaceId: string, cfg: ApnsConfig | null) {
    if (cfg) validKey(cfg.key);
    this.hub.store.setSetting(workspaceId, SETTING, cfg ? JSON.stringify(cfg) : null);
    this.jwt = null;
    this.relay.settle();
    this.clearProblems(workspaceId, "ios");
  }

  /**
   * Whether iPhones can be notified from here, and what one needs to sign up with the relay when that's
   * how. Only an app that can do that asks with `relay`; for anything else nothing is asked of the relay.
   */
  async reach(workspaceId: string, relay: boolean): Promise<{ available: boolean; relay: { url: string; server: string } | null }> {
    if (this.config(workspaceId)) return { available: true, relay: null };
    const through = relay ? await this.relay.forPhone(workspaceId) : null;
    return { available: !!through, relay: through };
  }

  // --- devices ----------------------------------------------------------------------------------

  /** Remember a phone for this sign-in. Signing out deletes the sign-in, and the phone with it. */
  register(sessionHash: string, userId: string, workspaceId: string, d: { token: string; bundleId?: string | null; environment?: "production" | "sandbox" | null; platform?: "ios" | "android"; via?: "relay" | null }) {
    const platform = d.platform ?? "ios";
    const token = platform === "ios" && !d.via ? d.token.toLowerCase() : d.token;
    // one iPhone per sign-in: a new handle takes over from what the same phone had before, and so does its token once there's a key here to use it
    if (platform === "ios" && (d.via || this.config(workspaceId))) this.db.prepare("DELETE FROM push_devices WHERE session_hash = ? AND platform = 'ios' AND token != ? AND (via = 'relay' OR ? = 'relay')").run(sessionHash, token, d.via ?? null);
    // signed out and in again before the relay heard: it's wanted after all
    if (d.via === "relay") this.db.prepare("DELETE FROM push_relay_gone WHERE handle = ?").run(token);
    const at = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO push_devices (token, session_hash, user_id, workspace_id, platform, bundle_id, environment, via, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (token) DO UPDATE SET session_hash = excluded.session_hash, user_id = excluded.user_id, workspace_id = excluded.workspace_id, platform = excluded.platform,
           bundle_id = excluded.bundle_id, environment = excluded.environment, via = excluded.via, updated_at = excluded.updated_at`,
      )
      // APNs tokens are hex (case doesn't matter); FCM tokens and the relay's handles are case-sensitive
      .run(token, sessionHash, userId, workspaceId, platform, d.bundleId ?? null, d.environment ?? null, d.via ?? null, at, at);
  }

  /** Forget one phone, or every phone on this sign-in. */
  unregister(sessionHash: string, token?: string) {
    if (token) return this.db.prepare("DELETE FROM push_devices WHERE (token = ? OR token = ?) AND session_hash = ?").run(token, token.toLowerCase(), sessionHash).changes;
    return this.db.prepare("DELETE FROM push_devices WHERE session_hash = ?").run(sessionHash).changes;
  }

  devices(userId: string): PushDevice[] {
    return this.db
      .prepare("SELECT token, user_id AS userId, workspace_id AS workspaceId, bundle_id AS bundleId, environment, platform, via FROM push_devices WHERE user_id = ?")
      .all(userId) as PushDevice[];
  }

  // --- what's worth a push (the same rules as the web app's notifications.ts) --------------------

  /** Called with every event the hub broadcasts, and who it went to. Never throws. */
  onEvent(workspaceId: string, event: ClientEvent, only?: (userId: string) => boolean) {
    try {
      for (const [userId, payload] of this.decide(workspaceId, event)) if (!only || only(userId)) void this.sendTo(workspaceId, userId, payload);
    } catch {}
  }

  /** The pushes an event is worth, per person. */
  decide(workspaceId: string, e: ClientEvent): [string, PushPayload][] {
    if (!this.hasDevices(workspaceId)) return [];
    const { store } = this.hub;
    const agentName = (id: string) => store.agent(id)?.name ?? "An agent";
    const out = new Map<string, PushPayload>();

    if (e.type === "message") {
      const m = e.message;
      if (!m.body.trim() || m.author.id === "system") return [];
      // approval and "needs you" cards: their own events below push for them
      if (m.parts.some((p) => p.type === "approval" || p.type === "computer")) return [];
      // what its voice said on a live call: they just heard it
      if (m.author.kind === "agent" && m.parts.some((p) => p.type === "status" && p.text === "Voice message")) return [];
      const ch = store.channel(m.channelId);
      if (!ch) return [];
      const members = store.channelMembers(ch.id).filter((a) => a.kind === "user" && !(m.author.kind === "user" && a.id === m.author.id));
      const from = m.author.kind === "agent" ? agentName(m.author.id) : this.personName(m.author.id);
      const where = { kind: "message" as const, channelId: ch.id, threadId: m.threadId };
      const push = (userId: string, title: string, category: PushPayload["wisp"]["category"]) => out.has(userId) || out.set(userId, { aps: { alert: { title, body: preview(m) }, "thread-id": ch.id }, wisp: { ...where, category } });

      // an agent wrote to you in a DM; checking back, you can answer from the notification
      if (ch.kind === "dm" && m.author.kind === "agent") {
        for (const u of members) push(u.id, from, "dm");
        const back = m.parts.find((p) => p.type === "checkback");
        if (back?.type === "checkback") for (const p of out.values()) Object.assign(p, { aps: { ...p.aps, category: "CHECKBACK" }, wisp: { ...p.wisp, replies: back.replies } });
      }
      // an agent answered in a thread you started
      if (m.threadId && m.author.kind === "agent") {
        const root = store.message(m.threadId);
        if (root?.author.kind === "user") push(root.author.id, `${from} in a thread`, "reply");
      }
      // someone @mentioned you (people go by their preferred or first name)
      const mentioned = new Set(parseMentions(m.body));
      if (mentioned.size && ch.kind === "channel")
        for (const p of store.members(workspaceId))
          if (!(m.author.kind === "user" && m.author.id === p.id) && handlesOf(p).some((h) => mentioned.has(h)) && store.isMember(ch.id, { kind: "user", id: p.id }))
            push(p.id, `${from} mentioned you in #${ch.name}`, "mention");
      if (ch.kind === "channel") {
        // people who asked for every message here, and nobody who muted it
        for (const u of store.notifyAll(ch.id)) if (!(m.author.kind === "user" && m.author.id === u)) push(u, `${from} in #${ch.name}`, "channel");
        for (const u of store.mutedBy(ch.id)) out.delete(u);
      }
    }

    if (e.type === "approval" && e.approval.status === "pending" && !this.hub.flows.silentApproval(e.approval) && this.once(`approval:${e.approval.id}`)) {
      const a = e.approval;
      for (const u of store.channelMembers(a.channelId))
        if (u.kind === "user") out.set(u.id, { aps: { alert: { title: `${agentName(a.agentId)} wants your OK`, body: a.summary } }, wisp: { kind: "approval", category: "approval", approvalId: a.id, channelId: a.channelId, threadId: a.threadId } });
    }

    if (e.type === "computer") {
      const c = e.computer;
      if (!c.help) this.seen.delete(`help:${c.id}`);
      else if (this.once(`help:${c.id}`))
        for (const p of store.members(workspaceId))
          out.set(p.id, { aps: { alert: { title: `${agentName(c.help.agentId)} needs you on ${c.name}`, body: c.help.request } }, wisp: { kind: "computer", category: "help", computerId: c.id } });
    }
    return [...out];
  }

  // --- what's wrong (GET /api/me/push) ------------------------------------------------------------

  /** Why pushes to this person's phones aren't arriving, in plain words; null when nothing says they aren't. */
  problem(workspaceId: string, userId: string, platform: "ios" | "android"): string | null {
    return this.problems.get(`${workspaceId}:${platform}:${userId}`) ?? null;
  }

  /** A new key or service account: what the old one was refused for says nothing about it. */
  clearProblems(workspaceId: string, platform: "ios" | "android") {
    for (const key of this.problems.keys()) if (key.startsWith(`${workspaceId}:${platform}:`)) this.problems.delete(key);
  }

  /** A refused push is otherwise silent: remember why for the app, and say it once in the log. */
  private noteResult(workspaceId: string, userId: string, platform: "ios" | "android", result: { sent: number; failed: Refused[] }) {
    const key = `${workspaceId}:${platform}:${userId}`;
    if (result.sent) return void this.problems.delete(key);
    for (const f of result.failed) {
      const said = problemText(platform, f);
      if (!said) continue;
      // only a status and a one-word reason: an error's message could hold anything
      const why = /^[A-Za-z_]{1,60}$/.test(f.reason ?? "") ? `${f.status} ${f.reason}` : String(f.status);
      if (this.problems.get(key) !== said) console.warn(`[bubble-ai] a notification didn't reach an ${platform === "ios" ? "iPhone" : "Android phone"}: ${why}`);
      return void this.problems.set(key, said);
    }
  }

  // --- sending ------------------------------------------------------------------------------------

  /** Push to this person's phones in the event's workspace, with that workspace's unread badge. */
  async sendTo(workspaceId: string, userId: string, payload: PushPayload): Promise<{ sent: number; failed: { status: number; reason?: string }[] }> {
    const all = this.devices(userId).filter((d) => d.workspaceId === workspaceId);
    const result = { sent: 0, failed: [] as { status: number; reason?: string }[] };
    if (!all.length) return result;
    const badge = this.unread(userId, workspaceId);
    // Android phones go through Firebase (fcm.ts)
    if (all.some((d) => d.platform === "android")) {
      const android = await this.hub.fcm.sendTo(workspaceId, userId, payload, badge);
      this.noteResult(workspaceId, userId, "android", android);
      result.sent += android.sent;
      result.failed.push(...android.failed);
    }
    const devices = all.filter((d) => d.platform !== "android");
    const cfg = devices.length ? this.config(workspaceId) : null;
    const refused: Refused[] = [];
    let arrived = 0;
    // a phone with widgets refreshes them with it, by whichever way it's sent
    const ridden = devices.length ? this.hub.widgets.ride(workspaceId, userId, payload) : payload;
    const full = { ...ridden, aps: { sound: "default", badge, ...ridden.aps } };
    const body = JSON.stringify(full);
    for (const d of devices) {
      if (d.via === "relay") {
        const r = await this.throughRelay(d, full);
        if (r.status === 200) result.sent++, arrived++;
        else {
          result.failed.push(r);
          refused.push({ ...r, via: "relay" });
        }
        continue;
      }
      if (!cfg) continue;
      const env = d.environment ?? cfg.environment;
      let r = await this.post(cfg, env, d, body).catch((err: Error) => ({ status: 0, reason: err.message }) as PushResult);
      if (r.status === 403 && r.reason === "ExpiredProviderToken") {
        this.jwt = null;
        r = await this.post(cfg, env, d, body).catch((err: Error) => ({ status: 0, reason: err.message }) as PushResult);
      }
      if (r.status === 200) result.sent++, arrived++;
      else {
        result.failed.push(r);
        refused.push(r);
        if (goneForGood(r)) this.db.prepare("DELETE FROM push_devices WHERE token = ?").run(d.token);
      }
    }
    this.noteResult(workspaceId, userId, "ios", { sent: arrived, failed: refused });
    return result;
  }

  /** One notification by way of the relay. A phone it says is gone goes here too. */
  private async throughRelay(d: PushDevice, payload: object, background = false): Promise<PushResult> {
    const r = await this.relay.send(d.workspaceId, d.token, payload, background).catch((err: Error) => ({ status: 0, reason: err.message }) as PushResult);
    if (goneForGood(r)) this.db.prepare("DELETE FROM push_devices WHERE token = ?").run(d.token);
    return r;
  }

  /**
   * Wake this person's iPhones without showing anything (a background push), e.g. to ask for the
   * location an agent needs. The phone answers through the API; nothing is shown or counted.
   */
  async sendSilent(workspaceId: string, userId: string, wisp: Record<string, string>): Promise<{ sent: number }> {
    const devices = this.devices(userId).filter((d) => d.workspaceId === workspaceId && d.platform !== "android");
    const cfg = devices.length ? this.config(workspaceId) : null;
    const payload = { aps: { "content-available": 1 }, wisp };
    const body = JSON.stringify(payload);
    let sent = 0;
    for (const d of devices) {
      if (d.via === "relay") {
        if ((await this.throughRelay(d, payload, true)).status === 200) sent++;
        continue;
      }
      if (!cfg) continue;
      const r = await this.post(cfg, d.environment ?? cfg.environment, d, body, true).catch((err: Error) => ({ status: 0, reason: err.message }) as PushResult);
      if (r.status === 200) sent++;
    }
    return { sent };
  }

  /** A Live Activity start, update or end, to the token ActivityKit gave for it (live-activities.ts). Null without an APNs key. */
  async sendActivity(workspaceId: string, d: Pick<PushDevice, "token" | "bundleId" | "environment">, body: string, priority: 5 | 10): Promise<PushResult | null> {
    const cfg = this.config(workspaceId);
    if (!cfg) return null;
    return this.post(cfg, d.environment ?? cfg.environment, d, body, false, { type: "liveactivity", topic: `${d.bundleId || cfg.topic}.push-type.liveactivity`, priority });
  }

  private post(cfg: ApnsConfig, env: "production" | "sandbox", d: Pick<PushDevice, "token" | "bundleId">, body: string, background = false, as?: { type: string; topic: string; priority: number }) {
    const headers = {
      authorization: `bearer ${this.providerToken(cfg)}`,
      "apns-topic": as?.topic ?? (d.bundleId || cfg.topic),
      // a background push must be priority 5, or APNs refuses it
      "apns-push-type": as?.type ?? (background ? "background" : "alert"),
      "apns-priority": as ? String(as.priority) : background ? "5" : "10",
      "content-type": "application/json",
    };
    return this.transport(this.origin ?? ORIGINS[env], `/3/device/${d.token}`, headers, body);
  }

  /** The signed JWT APNs wants, made again every 50 minutes. */
  private providerToken(cfg: ApnsConfig): string {
    const cacheKey = `${cfg.teamId}:${cfg.keyId}`;
    if (this.jwt && this.jwt.key === cacheKey && Date.now() - this.jwt.at < JWT_TTL_MS) return this.jwt.value;
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const unsigned = `${b64({ alg: "ES256", kid: cfg.keyId })}.${b64({ iss: cfg.teamId, iat: Math.floor(Date.now() / 1000) })}`;
    const sig = crypto.sign("sha256", Buffer.from(unsigned), { key: cfg.key, dsaEncoding: "ieee-p1363" }).toString("base64url");
    this.jwt = { key: cacheKey, value: `${unsigned}.${sig}`, at: Date.now() };
    return this.jwt.value;
  }

  // --- helpers ------------------------------------------------------------------------------------

  private hasDevices(workspaceId: string) {
    return !!this.db.prepare("SELECT 1 FROM push_devices WHERE workspace_id = ? LIMIT 1").get(workspaceId);
  }

  private once(key: string) {
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    if (this.seen.size > 5000) this.seen.delete(this.seen.values().next().value!);
    return true;
  }

  private personName(userId: string) {
    const u = this.hub.store.user(userId);
    return u?.preferredName || u?.name || "Someone";
  }

  /** Unread across the chats the app lists (every team you can open, and your DMs), as the app's badge. */
  private unread(userId: string, workspaceId: string) {
    const { store } = this.hub;
    const role = store.role(workspaceId, userId);
    if (!role) return 0;
    const view = viewOf(this.hub, { userId, workspaceId, role, sessionHash: "" });
    const ids = store
      .channels(workspaceId)
      .filter((ch) => canSeeChannel(view, ch) && (ch.kind === "channel" || view.memberOf.has(ch.id)))
      .map((ch) => ch.id);
    return Object.values(store.readState(userId, ids)).reduce((n, r) => n + r.unread, 0);
  }
}

/** Apple says this phone is gone: the app was deleted, or the token is for another app or server. */
const goneForGood = (r: PushResult) => r.status === 410 || (r.status === 400 && DEAD.has(r.reason ?? ""));

/** "@alex", "@alexandra": what people are @mentioned as (their preferred name and first name). */
function handlesOf(p: { name: string; preferredName: string | null }) {
  return [p.preferredName, p.name.split(/\s+/)[0]].filter((x): x is string => !!x).map((x) => x.toLowerCase());
}

/**
 * What a refused push means for the person, in a sentence. Null when it says nothing about the next one: the
 * app was deleted from a phone that is now forgotten.
 */
function problemText(platform: "ios" | "android", f: Refused): string | null {
  // no key of this server's to blame: the relay signs with its own
  if (f.via === "relay") return goneForGood(f) ? null : "Bubble AI's notification service couldn't deliver the last notification.";
  if (f.reason === "Unregistered" || f.reason === "UNREGISTERED" || f.reason === "ExpiredToken") return null;
  const who = platform === "ios" ? "Apple" : "Google";
  const keyRefused = f.status === 401 || f.status === 403 || /ProviderToken$|^SENDER_ID_MISMATCH$|^THIRD_PARTY_AUTH_ERROR$|^Google refused/.test(f.reason ?? "");
  if (platform === "ios" && (f.reason === "TopicDisallowed" || f.reason === "DeviceTokenNotForTopic" || f.reason === "BadDeviceToken"))
    return "Apple says this server's notification key doesn't work for this app.";
  if (keyRefused) return `${who} turned down this server's notification key. Its owner needs to check it.`;
  if (f.status === 0) return `This server couldn't reach ${who}.`;
  return `${who} didn't accept the last notification.`;
}

function preview(m: Message) {
  const text = m.body.replace(/```[\s\S]*?```/g, "[code]").replace(/\s+/g, " ").trim();
  return text.length > 180 ? `${text.slice(0, 179)}…` : text;
}

function readKey(file: string) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/** Throws when the text isn't a private key Node can sign with (a .p8 is PKCS#8 PEM). */
export function validKey(key: string) {
  crypto.createPrivateKey(key);
}

/** One HTTP/2 connection per APNs host, kept open between pushes as Apple asks. */
function http2Transport(): PushTransport {
  const sessions = new Map<string, http2.ClientHttp2Session>();
  const session = (origin: string) => {
    let s = sessions.get(origin);
    if (!s || s.closed || s.destroyed) {
      s = http2.connect(origin);
      s.on("error", () => sessions.delete(origin));
      s.on("close", () => sessions.delete(origin));
      s.unref();
      sessions.set(origin, s);
    }
    return s;
  };
  return (origin, path, headers, body) =>
    new Promise((resolve, reject) => {
      const req = session(origin).request({ ":method": "POST", ":path": path, ...headers });
      req.setTimeout(15_000, () => req.close(http2.constants.NGHTTP2_CANCEL));
      let status = 0;
      let data = "";
      req.on("response", (h) => (status = Number(h[":status"])));
      req.setEncoding("utf8");
      req.on("data", (c: string) => (data += c));
      req.on("end", () => {
        let reason: string | undefined;
        try {
          reason = data ? (JSON.parse(data) as { reason?: string }).reason : undefined;
        } catch {}
        resolve({ status, reason });
      });
      req.on("error", reject);
      req.end(body);
    });
}
