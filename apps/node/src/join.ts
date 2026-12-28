import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { discoverWisps, type NearbyWisp } from "./join-discovery.ts";
import { installService } from "./service.ts";

export const INVITE_HINT = "Open Bubble AI on the computer it lives on, choose Add a device, then run: bubble-ai join <invite-link>";
export interface JoinTarget { url: string; invite?: string; host: string }
export function joinTarget(raw: string): JoinTarget {
  const text = raw.trim().replace(/^ws:/i, "http:").replace(/^wss:/i, "https:");
  let url: URL;
  try { url = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`); }
  catch { throw new Error("That link isn't valid; copy a new invite from Add a device in Bubble AI."); }
  if (!/^https?:$/.test(url.protocol) || !url.hostname || url.username || url.password) throw new Error("Use an http or https link from Bubble AI.");
  const match = url.pathname.match(/^\/join\/([^/]+)\/?$/);
  if (url.pathname !== "/" && !match) throw new Error("Copy the invite link from Add a device in Bubble AI.");
  return { url: url.origin, host: url.hostname, ...(match ? { invite: decodeURIComponent(match[1]) } : {}) };
}
interface Grant { nodeId: string; nodeToken: string; hubUrl: string; workspaceName: string; hubId?: string }
interface Request { requestId: string; secret: string; code: string; expiresAt: string }
export interface JoinOptions { dir: string; address?: string; name?: string; service?: boolean; signal?: AbortSignal }
export interface JoinDependencies {
  fetch: typeof fetch;
  discover: () => Promise<NearbyWisp[]>;
  say: (line: string) => void;
  sleep: (ms: number) => Promise<unknown>;
  now: () => number;
  install: (dir: string) => unknown;
  choose?: (bubbles: NearbyWisp[]) => Promise<NearbyWisp>;
}

/** `--dir <folder>` when it isn't the default, so a printed follow-up command finds this computer's settings. */
const dirFlag = (dir: string) => (path.resolve(dir) === path.join(os.homedir(), ".bubble-ai") ? "" : ` --dir ${JSON.stringify(dir)}`);

/** One computer sign-in, as node.json keeps it: the current one at the top, those for other servers in `servers`. */
export interface SignIn { hub: string; token: string; nodeId?: string; name?: string; hubId?: string }
type Saved = Partial<SignIn> & { servers?: SignIn[] } & Record<string, unknown>;

const sameOrigin = (a?: string, b?: string) => {
  try {
    const [x, y] = [a!, b!].map((u) => joinTarget(u).url.replace("//127.0.0.1", "//localhost"));
    return x === y;
  } catch { return false; }
};
const signInOf = ({ hub, token, nodeId, name, hubId }: SignIn): SignIn => ({ hub, token, nodeId, name, hubId });
const savedSignIns = (saved: Saved) => (Array.isArray(saved.servers) ? saved.servers.filter((s) => s?.hub && s.token && s.nodeId) : []);
/** The same computer, so the newer sign-in takes the older one's place (not merely the same address or hubId: another server can have either). */
const replaces = (a: Partial<SignIn>, b: Partial<SignIn>) => !!a.nodeId && a.nodeId === b.nodeId;

/** `servers` once `next` is the current sign-in: the one left behind is kept for coming back (desktop: engine.cjs does the same). */
export function keepSignIns(saved: Saved, next: Partial<SignIn>): SignIn[] | undefined {
  let servers = savedSignIns(saved).filter((s) => !replaces(s, next));
  const { hub, token, nodeId } = saved;
  if (hub && token && nodeId && token !== next.token && !replaces(saved, next)) servers = [signInOf(saved as SignIn), ...servers.filter((s) => !replaces(s, saved))];
  return servers.length ? servers : undefined;
}

/**
 * Whether `url` is the server that gave this sign-in, asked without sending the token: only that server holds its hash.
 * `beside`: only when it's in the same workspace as that computer, which an older server can't say.
 */
async function serverKnows(url: string, me: { nodeId: string; token: string }, fetcher: typeof fetch, beside?: string): Promise<boolean> {
  const nonce = crypto.randomBytes(24).toString("base64url");
  const expected = Buffer.from(crypto.createHmac("sha256", crypto.createHash("sha256").update(me.token).digest("hex")).update(`wisp-relocate:${nonce}`).digest("hex"));
  const res = await fetcher(`${url}/api/join/prove`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nodeId: me.nodeId, nonce, beside }), redirect: "error", signal: AbortSignal.timeout(5000) });
  if (res.status >= 500 || res.status === 429) throw new Error(`the server said ${res.status}`);
  const body = res.ok ? ((await res.json().catch(() => null)) as { macs?: unknown; beside?: unknown } | null) : null;
  if (beside && body?.beside !== beside) return false;
  return Array.isArray(body?.macs) && body.macs.some((m) => typeof m === "string" && m.length === expected.length && crypto.timingSafeEqual(Buffer.from(m), expected));
}

/**
 * The sign-in this computer had in the workspace that just approved it (as `beside`), when that server still knows it.
 * Only for the address it was saved for: a server elsewhere that claims the same hubId could pass the
 * question on to the real one. Throws when the server can't be asked, so nothing is written over it.
 */
async function earlierSignIn(dir: string, url: string, beside: string, fetcher: typeof fetch, sleep: (ms: number) => Promise<unknown>): Promise<SignIn | null> {
  let saved: Saved;
  try { saved = JSON.parse(fs.readFileSync(path.join(dir, "node.json"), "utf8")); } catch { return null; }
  const mine = [saved as SignIn, ...savedSignIns(saved)].filter((s) => s.hub && s.token && s.nodeId && sameOrigin(s.hub, url));
  for (const s of mine)
    for (let tries = 1; ; tries++) {
      try {
        if (await serverKnows(url, { nodeId: s.nodeId!, token: s.token }, fetcher, beside)) return s;
        break;
      } catch {
        if (tries === 3) throw new Error("Couldn't check with your Bubble AI; run bubble-ai join again.");
        await sleep(2000);
      }
    }
  return null;
}

/** Persist credentials before starting the service; a service failure must not lose a one-use grant. */
export function saveJoinedComputer(dir: string, grant: Grant, name: string) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "node.json");
  const saved: Saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const hub = joinTarget(grant.hubUrl).url;
  // the server it was on before may have had a hubId; that one says nothing about this server
  const hubId = grant.hubId ?? (sameOrigin(saved.hub, hub) ? saved.hubId : undefined);
  const mine: SignIn = { hub, token: grant.nodeToken, nodeId: grant.nodeId, name, hubId };
  // a new device: what was allowed on the last one (for one agent, for all, for commands) takes a new yes here
  const next = { ...saved, fullAccess: undefined, allowFullAccess: undefined, fullAccessOff: undefined, ownCommands: undefined, ...mine, local: false, servers: keepSignIns(saved, mine) };
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

export async function joinWisp(options: JoinOptions, overrides: Partial<JoinDependencies> = {}): Promise<Grant> {
  const deps: JoinDependencies = {
    fetch, discover: () => discoverWisps({ signal: options.signal }), say: console.log,
    sleep: (ms) => delay(ms, undefined, { signal: options.signal }), now: Date.now,
    install: (dir) => installService("node", dir), ...overrides,
  };
  const say = deps.say;
  say("Bubble AI");
  let target: JoinTarget;
  if (options.address) target = joinTarget(options.address);
  else {
    say("◌ Looking for your Bubble AI on this Wi-Fi…");
    let bubbles: NearbyWisp[];
    try { bubbles = await deps.discover(); }
    catch { throw new Error(`Couldn't look on this Wi-Fi; ${INVITE_HINT}`); }
    if (!bubbles.length) throw new Error(`Couldn't find your Bubble AI on this Wi-Fi; ${INVITE_HINT}`);
    const selected = bubbles.length === 1 ? bubbles[0] : deps.choose ? await deps.choose(bubbles) : null;
    if (!selected) throw new Error(`Found more than one Bubble AI; ${INVITE_HINT}`);
    target = { url: selected.url, host: selected.host };
    say(`✓ Found “${selected.name}” on this Wi-Fi`);
  }
  const name = options.name ?? os.hostname().split(".")[0];
  const request = async (route: string, init: RequestInit) => {
    options.signal?.throwIfAborted();
    let response: Response;
    try { response = await deps.fetch(`${target.url}${route}`, { ...init, redirect: "error", signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000) }); }
    catch { throw new Error("Couldn't reach your Bubble AI; check your Wi-Fi or copy a new invite link."); }
    if (!response.ok) throw new Error(response.status === 403 ? "This invite can't be used; copy a new one from Add a device in Bubble AI." : response.status === 429 ? "Too many join attempts; wait a minute and run bubble-ai join again." : "Your Bubble AI couldn't finish joining; run bubble-ai join again.");
    return response.json();
  };
  const pending = await request("/api/join/requests", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, kind: "computer", platform: process.platform, ...(target.invite ? { invite: target.invite } : {}) }),
  }) as Request;
  if (!pending.requestId || !pending.secret || !/^\d{6}$/.test(pending.code) || !Number.isFinite(Date.parse(pending.expiresAt))) throw new Error("Your Bubble AI sent an incomplete reply; update Bubble AI and try again.");
  say(`Approve this computer on ${target.host}. It will show this code:`);
  say(`\n    ${pending.code.slice(0, 3)} ${pending.code.slice(3)}\n`);
  say("◌ Waiting for approval…");
  const deadline = Math.min(Date.parse(pending.expiresAt), deps.now() + 10 * 60_000);
  while (deps.now() < deadline) {
    await deps.sleep(Math.min(2000, deadline - deps.now()));
    if (deps.now() >= deadline) break;
    const status = await request(`/api/join/requests/${encodeURIComponent(pending.requestId)}`, { headers: { "x-join-secret": pending.secret } });
    if (status.status === "pending") continue;
    if (status.status === "denied") throw new Error("This computer wasn't approved; run bubble-ai join to try again.");
    if (status.status === "expired") break;
    if (status.status !== "approved") throw new Error("Your Bubble AI sent an incomplete reply; update Bubble AI and try again.");
    if (!status.nodeId || !status.nodeToken || !status.hubUrl || !status.workspaceName) throw new Error("Approval was already collected; run bubble-ai join to ask again.");
    // Bubble AI's suggested address (Tailscale, say) works away from home too, but only keep it if this computer can reach it
    const suggested = joinTarget(status.hubUrl).url;
    const reachable = suggested === target.url || await deps.fetch(`${suggested}/healthz`, { signal: AbortSignal.timeout(4000) }).then((r) => r.ok, () => false);
    const hubUrl = reachable ? suggested : target.url;
    // joined before: the same computer there as then, so the agents on it answer again
    const made = status as Grant;
    const before = await earlierSignIn(options.dir, hubUrl, made.nodeId, deps.fetch, deps.sleep);
    const grant: Grant = { ...made, hubUrl, ...(before ? { nodeId: before.nodeId!, nodeToken: before.token } : {}) };
    saveJoinedComputer(options.dir, grant, name);
    // the one the approval made isn't needed then, so its card goes (one that's left does no harm)
    if (before) await deps.fetch(`${hubUrl}/api/join/unused`, { method: "POST", headers: { authorization: `Bearer ${made.nodeToken}` }, redirect: "error", signal: AbortSignal.timeout(8000) }).catch(() => {});
    say("✓ Approved");
    if (options.service !== false) {
      try { await deps.install(options.dir); }
      catch { throw new Error(`Approval is saved; start this computer with: bubble-ai service install node${dirFlag(options.dir)}`); }
      say(`✓ ${name} joined. Agents can work on this computer now.`);
    } else say(`✓ ${name} joined; connect with: bubble-ai node start${dirFlag(options.dir)}`);
    return grant;
  }
  throw new Error("The code expired; run bubble-ai join to get a new one.");
}

/** The address a joined computer's Bubble AI has on this Wi-Fi now, when it moved (a new DHCP lease, say). */
export async function findMovedWisp(
  me: { hubId: string; nodeId: string; token: string }, current: string,
  discover: () => Promise<NearbyWisp[]> = () => discoverWisps(), fetcher: typeof fetch = fetch,
): Promise<string | null> {
  // https addresses (Tailscale, a domain) don't move with the Wi-Fi
  if (!/^http:/.test(current)) return null;
  const found = (await discover().catch(() => [])).find((w) => w.id === me.hubId);
  if (!found || found.url === joinTarget(current).url) return null;
  // anyone can announce this Bubble AI's id on the Wi-Fi; only the real one can answer this without seeing the credential
  return (await serverKnows(found.url, me, fetcher).catch(() => false)) ? found.url : null;
}
