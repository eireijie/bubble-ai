const { envVar } = require("./env.cjs");
// Runs Bubble AI's own processes for the desktop app: a hub on this computer, and this computer as a
// device. Both are the same `wisp` CLI a terminal would run. A built app carries its own copy of
// Bubble AI (scripts/bundle-bubble-ai.mjs) and runs it with the app itself as Node, so it needs nothing
// else installed; run from source, it uses this repo and the person's own Node.js 22+.
const { spawn, execFile, execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const isWin = process.platform === "win32";
const { identity } = require("./identity.cjs");
const NODE_DIR = envVar("NODE_DIR", process.env) ?? path.join(os.homedir(), identity.stateDir);
const NODE_CONFIG = path.join(NODE_DIR, "node.json");

/**
 * Apps opened from the Dock or Finder get a bare PATH, so ask the person's login shell for theirs:
 * the device needs it to find `node`, `claude`, `codex` and the VM engine, just as in a terminal.
 */
let shellPath = null;
/** What the login shell itself said, once it has: the command in ~/.local/bin asks for it too (commands.cjs). */
let ownPath = null;
const ASK_PATH = ["-ilc", 'printf "__BUBBLE_PATH__%s" "$PATH"'];
const pathIn = (out) => String(out ?? "").match(/__BUBBLE_PATH__(.*)$/m)?.[1] || null;
function loginPath() {
  if (shellPath !== null) return shellPath;
  shellPath = process.env.PATH || "";
  if (isWin) return shellPath;
  try {
    const shell = process.env.SHELL || "/bin/zsh";
    const found = pathIn(execFileSync(shell, ASK_PATH, { encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "ignore"] }));
    if (found) shellPath = ownPath = found;
  } catch {}
  const extra = ["/opt/homebrew/bin", "/usr/local/bin", path.join(os.homedir(), ".local/bin"), path.join(os.homedir(), ".volta/bin")];
  const parts = shellPath.split(path.delimiter);
  for (const p of extra) if (!parts.includes(p)) parts.push(p);
  shellPath = parts.join(path.delimiter);
  return shellPath;
}

/** The login shell's PATH as it is, without what loginPath() adds, asked in the background. Null when it can't say. */
function loginShellPath() {
  if (isWin || ownPath !== null) return Promise.resolve(ownPath);
  return new Promise((resolve) => {
    const shell = process.env.SHELL || "/bin/zsh";
    const child = execFile(shell, ASK_PATH, { encoding: "utf8", timeout: 8000 }, (_err, out) => resolve((ownPath = pathIn(out))));
    child?.stdin?.end();
  });
}

function env(extra = {}) {
  const out = { ...process.env, PATH: loginPath(), ELECTRON_RUN_AS_NODE: undefined, ...extra };
  // a Wisp folder from before the rename reads WISP_* settings, so it gets those names too
  for (const [key, value] of Object.entries(extra)) if (key.startsWith("BUBBLE_") && value !== undefined) out[`WISP_${key.slice(7)}`] ??= value;
  return out;
}

/** The `node` that runs Bubble AI: 22 or newer, as Bubble AI needs. */
function findNode() {
  for (const dir of loginPath().split(path.delimiter)) {
    const bin = path.join(dir, isWin ? "node.exe" : "node");
    if (!fs.existsSync(bin)) continue;
    try {
      const v = execFileSync(bin, ["-v"], { encoding: "utf8", timeout: 5000 }).trim();
      if (Number(v.replace(/^v/, "").split(".")[0]) >= 22) return { bin, version: v };
    } catch {}
  }
  return null;
}

// bin/wisp.mjs is still there (as another name for bin/bubble-ai.mjs), so older folders count too
const cliOf = (dir) => ["bubble-ai.mjs", "wisp.mjs"].map((cli) => path.join(dir, "bin", cli)).find((file) => fs.existsSync(file)) ?? path.join(dir, "bin", "bubble-ai.mjs");
const isWisp = (dir) => !!dir && fs.existsSync(cliOf(dir)) && fs.existsSync(path.join(dir, "apps", "hub"));

/** The Bubble AI folder a `bubble-ai service install` points at (its LaunchAgent runs <dir>/bin/…). */
function serviceWisp() {
  // services belong to the released Bubble AI
  if (process.platform !== "darwin" || identity.beta) return [];
  return ["wisp", "warren"].flatMap((brand) => ["hub", "node"].map((kind) => {
    try {
      const plist = fs.readFileSync(path.join(os.homedir(), "Library/LaunchAgents", `ai.${brand}.${kind}.plist`), "utf8");
      const m = plist.match(/<string>([^<]+)\/bin\/(?:bubble-ai|wisp|warren)(?:-hub)?\.mjs<\/string>/);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  }));
}

/** Where Bubble AI is: the saved folder, $BUBBLE_DIR, install.sh's ~/bubble-ai (or ~/wisp from before the rename), a service's folder, or the repo this app runs from. */
function findWisp(saved) {
  const candidates = [saved, envVar("DIR", process.env), path.join(os.homedir(), "bubble-ai"), path.join(os.homedir(), "wisp"), ...serviceWisp(), path.resolve(__dirname, "../../..")];
  return candidates.find(isWisp) || null;
}

function readNodeConfig() {
  try {
    return JSON.parse(fs.readFileSync(NODE_CONFIG, "utf8"));
  } catch {
    return {};
  }
}

/** The same server address; this computer by its number or by name is one. */
function sameOrigin(a, b) {
  try {
    const x = new URL(a);
    const y = new URL(b);
    const host = (h) => (h === "127.0.0.1" ? "localhost" : h);
    return x.protocol === y.protocol && host(x.hostname) === host(y.hostname) && x.port === y.port;
  } catch {
    return false;
  }
}

/** One computer sign-in, as kept for a server this computer left. Nothing a person allowed is part of it. */
const signInOf = ({ hub, token, nodeId, name, hubId }) => ({ hub, token, nodeId, name, hubId });
/** node.json's `servers`: the sign-ins of the other servers. */
const savedSignIns = (cfg) => (Array.isArray(cfg.servers) ? cfg.servers.filter((s) => s?.hub && s.token && s.nodeId) : []);
/**
 * The same computer, so the newer sign-in takes the older one's place. Not merely the same address or
 * hubId: another server can have either, and a sign-in dropped for it can never be had again.
 */
const replaces = (a, b) => !!a.nodeId && a.nodeId === b.nodeId;

/**
 * Another token (or none) is another device: what was allowed on the last one (for one agent, for all, for commands) ends with it.
 * The sign-in left behind for another server is kept, so this computer is the same one when it comes back there.
 * Taking the token away forgets it, unless `keep`: a server turned it down, which may not be the one that gave it.
 */
function writeNodeConfig(patch, { keep = false } = {}) {
  const now = readNodeConfig();
  const other = "token" in patch && patch.token !== now.token;
  const next = { ...now, ...(other ? { fullAccess: undefined, allowFullAccess: undefined, fullAccessOff: undefined, ownCommands: undefined } : {}), ...patch };
  // which computer it was on one server says nothing about another
  if (other && patch.token && !sameOrigin(now.hub, next.hub)) for (const key of ["nodeId", "hubId"]) if (!(key in patch)) next[key] = undefined;
  let servers = savedSignIns(now);
  if (patch.token) servers = servers.filter((s) => !replaces(s, next));
  if (other && now.token && now.hub && now.nodeId && !(patch.token && replaces(now, next))) {
    servers = servers.filter((s) => !replaces(s, now));
    if (patch.token || keep) servers = [signInOf(now), ...servers];
  }
  next.servers = servers.length ? servers : undefined;
  for (const [k, v] of Object.entries(next)) if (v === undefined) delete next[k];
  fs.mkdirSync(NODE_DIR, { recursive: true });
  fs.writeFileSync(NODE_CONFIG, JSON.stringify(next, null, 2), { mode: 0o600 });
  // it holds sign-ins: its owner's alone, however it was first made
  fs.chmodSync(NODE_CONFIG, 0o600);
  return next;
}

/**
 * Whether the server at `origin` is the one that gave this sign-in, asked without sending the token:
 * only that server holds its hash (apps/hub/src/join.ts). `beside`: only when it's in the same workspace as
 * that computer, which an older server can't say. Throws when it can't be asked right now.
 */
async function serverKnows(origin, { nodeId, token }, { beside, fetchImpl = fetch } = {}) {
  const nonce = crypto.randomBytes(24).toString("base64url");
  const expected = Buffer.from(crypto.createHmac("sha256", crypto.createHash("sha256").update(token).digest("hex")).update(`wisp-relocate:${nonce}`).digest("hex"));
  const res = await fetchImpl(new URL("/api/join/prove", origin), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nodeId, nonce, beside }), redirect: "error", signal: AbortSignal.timeout(5000) });
  if (res.status >= 500 || res.status === 429) throw new Error(`the server said ${res.status}`);
  const body = res.ok ? await res.json().catch(() => null) : null;
  if (beside && body?.beside !== beside) return false;
  return Array.isArray(body?.macs) && body.macs.some((m) => typeof m === "string" && m.length === expected.length && crypto.timingSafeEqual(Buffer.from(m), expected));
}

/**
 * Be the same computer again on a server this one was on before: its saved sign-in, once the server
 * shows it still knows it. What was allowed then takes a new yes. Null when there's none, it was
 * forgotten there, or `still` says the person has moved on; throws when the server can't be asked.
 *
 * Only for the address it was saved for: a server elsewhere that claims the same hubId could pass the
 * question on to the real one. A server can hold several workspaces, each with this computer as another one:
 * `beside` (the computer an approval just made) or `among` (asks for the ids of the computers in the workspace
 * someone here is signed in to) says which is meant. With neither, it's the one it was last.
 */
async function restoreSignIn(origin, { hubId, beside, among, still = () => true, fetchImpl = fetch } = {}) {
  const now = readNodeConfig();
  let mine = [now, ...savedSignIns(now)].filter((s) => s.hub && s.token && s.nodeId && sameOrigin(s.hub, origin));
  if (among && mine.length) {
    const ids = await among();
    mine = mine.filter((s) => ids.includes(s.nodeId));
  }
  const unknown = [];
  for (const s of mine) {
    // not known any more where it was last: it mustn't go back to an earlier workspace there by itself, only to
    // another server that has this address too
    if (!beside && !among && unknown.some((u) => !u.hubId || !s.hubId || u.hubId === s.hubId)) continue;
    if (!(await serverKnows(origin, s, { beside, fetchImpl }))) {
      unknown.push(s);
      continue;
    }
    // a slow answer mustn't undo what was written meanwhile
    const { token } = readNodeConfig();
    if (!still() || (token !== now.token && token !== s.token)) return null;
    return writeNodeConfig({ ...signInOf(s), hub: origin, hubId: hubId ?? s.hubId, fullAccess: undefined, allowFullAccess: undefined, fullAccessOff: undefined, ownCommands: undefined });
  }
  return null;
}

/** The computer an approval just made, when this one turned out to be there already: its unused card goes (one that's left does no harm). */
async function dropUnused(origin, token, { fetchImpl = fetch } = {}) {
  await fetchImpl(new URL("/api/join/unused", origin), { method: "POST", headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(8000) }).catch(() => {});
}

/** The copy of Bubble AI inside a built app ($BUBBLE_RUNTIME points a source run at a staged one). */
function bundledWisp() {
  const dir = envVar("RUNTIME", process.env) ?? (process.resourcesPath ? path.join(process.resourcesPath, "wisp") : null);
  return isWisp(dir) ? dir : null;
}

/**
 * How to run Bubble AI here: the app's own copy with the app as Node (its data in ~/.bubble-ai/data), or
 * from source, a Bubble AI folder and the person's Node.js. `problem` says what's missing.
 */
function runtime(saved) {
  const bundled = bundledWisp();
  if (bundled)
    return { node: process.execPath, version: process.versions.node, wispDir: bundled, bundled: true, env: { ELECTRON_RUN_AS_NODE: "1", BUBBLE_DATA_DIR: envVar("DATA_DIR", process.env) ?? path.join(NODE_DIR, "data") } };
  const node = findNode();
  const wispDir = findWisp(saved);
  if (!node) return { problem: "Bubble AI needs Node.js 22 or newer. Install it from nodejs.org, then try again." };
  if (!wispDir) return { problem: "This copy of Bubble AI is missing its server. Download Bubble AI again, or run it from a Bubble AI folder." };
  return { node: node.bin, version: node.version, wispDir, bundled: false, env: {} };
}

/** Where this computer's own server could keep its data: the app's own copy, a source folder, or a service's. */
function localDataDirs(saved) {
  const found = runtime(saved);
  return [envVar("DATA_DIR", process.env), found.env?.BUBBLE_DATA_DIR, found.wispDir && path.join(found.wispDir, "data"), ...serviceWisp().map((d) => d && path.join(d, "data"))].filter(Boolean);
}

/**
 * The setup code a new Bubble AI on this computer saved in <data>/setup-code (apps/hub/src/setup-code.ts),
 * wherever this computer's hub keeps its data: the app's own copy, a source folder, or a service's.
 */
function localSetupCode(saved) {
  for (const dir of localDataDirs(saved)) {
    try {
      const code = fs.readFileSync(path.join(dir, "setup-code"), "utf8").trim();
      if (/^[\w-]{8,200}$/.test(code)) return code;
    } catch {}
  }
  return null;
}

/** Whether `bubble-ai service install` already keeps this running (then the app leaves it alone). */
function serviceRunning(kind) {
  // a service reads ~/.wisp; with another BUBBLE_NODE_DIR, it isn't this app's device
  if (envVar("NODE_DIR", process.env)) return Promise.resolve(false);
  return new Promise((resolve) => {
    // Same service names and user/system scope as apps/node/src/service.ts.
    if (process.platform === "darwin")
      execFile("launchctl", ["print", `gui/${process.getuid()}/ai.wisp.${kind}`], { timeout: 4000 }, (err, out) => resolve(!err && /state = running/.test(out)));
    else if (process.platform === "linux")
      execFile("systemctl", [...(process.getuid?.() === 0 ? [] : ["--user"]), "is-active", "--quiet", kind === "hub" ? "wisp" : "wisp-node"], { timeout: 4000 }, (err) => resolve(!err));
    else if (process.platform === "win32")
      execFile("powershell.exe", ["-NoProfile", "-Command", `(Get-ScheduledTask -TaskName 'Bubble AI ${kind}','Wisp ${kind}' -ErrorAction SilentlyContinue | Select-Object -First 1).State`], { timeout: 4000 }, (err, out) => resolve(!err && out.trim() === "Running"));
    else resolve(false);
  });
}

/** Restart a `bubble-ai service`, so it picks up a node.json that now points at another hub. */
function restartService(kind) {
  return new Promise((resolve) => {
    const done = (err) => resolve(!err);
    if (process.platform === "darwin") execFile("launchctl", ["kickstart", "-k", `gui/${process.getuid()}/ai.wisp.${kind}`], { timeout: 8000 }, done);
    else if (process.platform === "linux") execFile("systemctl", [...(process.getuid?.() === 0 ? [] : ["--user"]), "restart", kind === "hub" ? "wisp" : "wisp-node"], { timeout: 8000 }, done);
    else if (process.platform === "win32") execFile("powershell.exe", ["-NoProfile", "-Command", `$ErrorActionPreference = 'Stop'; $n = if (Get-ScheduledTask -TaskName 'Bubble AI ${kind}' -ErrorAction SilentlyContinue) { 'Bubble AI ${kind}' } else { 'Wisp ${kind}' }; Stop-ScheduledTask -TaskName $n; Start-ScheduledTask -TaskName $n`], { timeout: 8000 }, done);
    else resolve(false);
  });
}

async function hubUp(url, { fetchImpl = fetch } = {}) {
  try {
    const res = await fetchImpl(new URL("/api/setup", url), { signal: AbortSignal.timeout(2500) });
    const body = res.ok ? await res.json() : null;
    return !!body && typeof body.needsSetup === "boolean";
  } catch {
    return false;
  }
}

/** Confirm authentication and the hub's live device state; a running process alone proves neither. */
async function deviceConnected(origin, cfg, session, { fetchImpl = fetch } = {}) {
  if (!session || !cfg.token) return false;
  try {
    const get = async (route, token) => {
      const res = await fetchImpl(new URL(route, origin), { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error("unauthorized");
      return res.json();
    };
    const [agents, nodes] = await Promise.all([get("/api/node/agents", cfg.token), get("/api/nodes", session)]);
    if (!Array.isArray(agents) || !Array.isArray(nodes)) return false;
    const id = agents[0]?.nodeId || cfg.nodeId;
    // Older node.json files have no id. Only accept an unambiguous device owned by this person.
    const matches = id ? nodes.filter((n) => n.id === id) : nodes.filter((n) => n.mine && n.name === cfg.name);
    return matches.length === 1 && matches[0].online === true;
  } catch {
    return false;
  }
}

/** The hub turned this device token down for good (its device was forgotten there). Not when it just can't be reached. */
async function tokenRejected(origin, token, { fetchImpl = fetch } = {}) {
  try {
    const res = await fetchImpl(new URL("/api/node/agents", origin), { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
    return res.status === 401;
  } catch {
    return false;
  }
}

/** The latest connection event in the device log, including restarts and rejected tokens. */
function deviceLogConnected(origin, file = path.join(NODE_DIR, "node.log")) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    const bytes = Buffer.alloc(Math.min(size, 64 * 1024));
    fs.readSync(fd, bytes, 0, bytes.length, size - bytes.length);
    const lines = bytes.toString("utf8").split("\n");
    if (size > bytes.length) lines.shift();
    for (const line of lines.reverse()) {
      const connected = line.match(/^\[(?:wisp|warren)\] connected to (\S+) as /);
      if (connected) return new URL(connected[1]).origin === new URL(origin).origin;
      if (/^--- .* starting node start|^\[(?:wisp|warren)\] (?:disconnected |connection error:|hub rejected the node token|another `(?:bubble-ai|wisp|warren) node start`)/.test(line)) return false;
    }
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return false;
}

/** What a person typed as a server address, as the addresses to try in order. */
function candidates(input) {
  const text = String(input || "").trim().replace(/\/+$/, "");
  if (!text) return [];
  if (/^https?:\/\//i.test(text)) {
    try {
      return [new URL(text).origin];
    } catch {
      return [];
    }
  }
  let u;
  try {
    u = new URL(`http://${text}`);
  } catch {
    return [];
  }
  if (!u.hostname) return [];
  const local = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.)|\.local$/.test(u.hostname) || /^[\d.]+$/.test(u.hostname) || !u.hostname.includes(".");
  const https = `https://${u.host}`;
  const http = `http://${u.host}`;
  const list = local ? [http, https] : [https, http];
  if (!u.port) list.push(`http://${u.hostname}:${identity.port}`); // Bubble AI's own port, when it isn't behind a proxy
  return [...new Set(list)];
}

/** Why a fetch failed, in words. */
function reason(err, origin) {
  const code = err?.cause?.code || err?.code || err?.name;
  const host = new URL(origin).host;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return `Couldn't find ${new URL(origin).hostname}. Check the spelling, or that this computer is on the same network (or Tailscale).`;
  if (code === "ECONNREFUSED") return `Nothing is answering at ${host}. Is the server running?`;
  if (code === "TimeoutError" || code === "AbortError" || code === "UND_ERR_CONNECT_TIMEOUT") return `${host} didn't answer in time.`;
  if (/CERT|SSL|TLS/i.test(String(code)) || /certificate/i.test(String(err?.cause?.message))) return `${host}'s HTTPS certificate isn't valid.`;
  return `Couldn't reach ${host} (${err?.cause?.message || err?.message || code}).`;
}

/**
 * Check a server address before joining it: can this computer reach it, and is it a Bubble AI hub.
 * Resolves with the address that worked (`url`), whether nobody has set it up yet, and the checks
 * to show, or `ok: false` with why not.
 */
async function testHub(input, { timeoutMs = 5000, fetchImpl = fetch } = {}) {
  const list = candidates(input);
  if (!list.length) return { ok: false, error: "That isn't a server address. Try something like wisp.example.com or wisp.local:4747.", checks: [] };
  let first = null;
  let answered = null;
  for (const origin of list) {
    let res;
    try {
      res = await fetchImpl(new URL("/api/setup", origin), { signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
    } catch (err) {
      first ??= { ok: false, error: reason(err, origin), checks: [{ label: "Reach the server", ok: false }] };
      continue;
    }
    const body = await res.json().catch(() => null);
    if (!res.ok || !body || typeof body.needsSetup !== "boolean") {
      answered ??= { ok: false, url: origin, error: `${new URL(origin).host} answered, but it isn't a Bubble AI server${res.ok ? "" : ` (${res.status})`}.`, checks: [{ label: "Reach the server", ok: true }, { label: "It's a Bubble AI server", ok: false }] };
      continue;
    }
    const finalOrigin = res.url ? new URL(res.url).origin : origin;
    return {
      ok: true,
      url: finalOrigin,
      needsSetup: body.needsSetup,
      checks: [
        { label: `Reach ${new URL(finalOrigin).host}`, ok: true },
        { label: "It's a Bubble AI server", ok: true },
        { label: body.needsSetup ? "Nobody has set it up yet: you'll create the first account" : "Ready for you to sign in", ok: true },
      ],
    };
  }
  return answered || first;
}

/** This computer's addresses other computers can join its server at (LAN and Tailscale). */
function lanAddresses(port) {
  const out = [];
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list || []) if (a.family === "IPv4" && !a.internal) out.push(`http://${a.address}:${port}`);
  return out;
}

/** what `bubble-ai node start` exits with when the hub turns its token down ($BUBBLE_EXIT_IF_REJECTED) */
const REJECTED_CODE = 78;
/** what it exits with when another one with the same token keeps taking its place ($BUBBLE_EXIT_IF_REPLACED) */
const REPLACED_CODE = 79;
/** and when someone just forgot this computer in Bubble AI */
const FORGOTTEN_CODE = 80;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
};

/** A process's command line, or "" when it can't be read. */
function commandOf(pid) {
  try {
    // a busy PC can take seconds to start PowerShell; giving up early would start a second copy beside this one
    if (isWin)
      return execFileSync("powershell.exe", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: "utf8", timeout: 20_000, windowsHide: true }).trim();
    return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 3000 }).trim();
  } catch {
    return "";
  }
}

/**
 * The process an earlier run of the app started and never stopped (it crashed, or was force
 * quit), when it's still running: still that Bubble AI command, not some other process that got its id.
 */
function leftover(pidFile, args) {
  let pid;
  try {
    pid = Number(fs.readFileSync(pidFile, "utf8").trim());
  } catch {
    return null;
  }
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid || !alive(pid)) return null;
  const cmd = commandOf(pid);
  return /(?:bubble-ai|wisp|warren)\.mjs/.test(cmd) && cmd.includes(args.join(" ")) ? pid : null;
}

/** `--dir <folder>` or `--dir=<folder>` on a command line, quoted or not. */
const dirArg = (cmd) => cmd.match(/\s--dir(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/)?.slice(1).find(Boolean);

/**
 * The Bubble AI folder whose CLI a command line runs (…/bin/bubble-ai.mjs), when that file can be
 * found: paths may hold spaces, so each place a word starts is tried. Undefined when it can't be.
 */
function cliDirOf(command) {
  const end = command.search(/(?:bubble-ai|wisp|warren)\.mjs["']?\s+node\s+start/);
  if (end < 0) return undefined;
  const stop = command.indexOf(".mjs", end) + 4;
  for (let i = 0; i < stop; i++) {
    if (i > 0 && !/\s/.test(command[i - 1])) continue;
    const file = command.slice(i, stop).replace(/^["']/, "");
    if (path.isAbsolute(file) && fs.existsSync(file)) return path.dirname(path.dirname(file));
  }
  return undefined;
}

/**
 * Of a list of running processes, the `bubble-ai node start`s that run this computer's device: the
 * same node.json, so the same token (or an older one for a server it left). Its folder is the one
 * after `--dir`, else $BUBBLE_NODE_DIR, else ~/.bubble-ai; a process whose settings can't be read
 * (`envOf` gives null: Windows, another person's) counts by its command line alone, and one whose
 * script lies outside a Bubble AI folder doesn't count. The installed service is never one: the app runs the device through it when it's there.
 */
function deviceProcesses(rows, { nodeDir = NODE_DIR, home = os.homedir(), envOf = () => null, exclude = [] } = {}) {
  const want = path.resolve(nodeDir);
  return rows
    .filter(({ pid, command }) => Number.isInteger(pid) && pid > 0 && pid !== process.pid && !exclude.includes(pid)
      && /(?:bubble-ai|wisp|warren)\.mjs["']?\s+node\s+start(?:\s|$)/.test(command))
    .filter(({ pid, command }) => {
      // a script that isn't a Bubble AI folder's (a test's stand-in, say) isn't a device
      const cli = cliDirOf(command);
      if (cli !== undefined && !isWisp(cli)) return false;
      const env = envOf(pid) ?? {};
      if (envVar("SERVICE", env) || /^ai\.wisp\.node$/.test(env.XPC_SERVICE_NAME ?? "")) return false;
      return path.resolve(dirArg(command) ?? envVar("NODE_DIR", env) ?? path.join(home, ".bubble-ai")) === want;
    })
    .map(({ pid }) => pid);
}

/** Every process's id and command line, or none when they can't be listed. */
async function listProcesses() {
  const run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { encoding: "utf8", timeout: 10_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, out) => resolve(err ? "" : out)));
  const out = isWin
    ? await run("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process -Filter \"CommandLine like '%node start%'\" | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }"])
    : await run("ps", ["-A", "-o", "pid=", "-o", "command="]);
  return out.split(/\r?\n/).map((line) => line.trim().match(/^(\d+)\s+(.*)$/)).filter(Boolean).map((m) => ({ pid: Number(m[1]), command: m[2] }));
}

/** A process's environment as name → value, or null when it can't be read. */
function envOf(pid) {
  try {
    if (process.platform === "linux")
      return Object.fromEntries(fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").filter(Boolean).map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)]));
    if (process.platform === "darwin") {
      // `ps -E` puts the environment after the command; only the folder and service settings matter here
      const out = execFileSync("ps", ["-E", "-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 3000 });
      return Object.fromEntries([...out.matchAll(/(?:^|\s)((?:BUBBLE|WISP|WARREN)_(?:NODE_DIR|SERVICE)|XPC_SERVICE_NAME)=(\S+)/g)].map((m) => [m[1], m[2]]));
    }
  } catch {}
  return null;
}

/** The other `bubble-ai node start`s running this computer's device (see deviceProcesses). */
async function otherDevices({ exclude = [] } = {}) {
  return deviceProcesses(await listProcesses(), { envOf, exclude: exclude.filter(Boolean) });
}

/** Ask each to stop, wait for them (8 seconds at most, then force them), and say so in `log`. */
async function stopProcesses(pids, { log } = {}) {
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  }
  if (log && pids.length)
    try {
      fs.appendFileSync(log, `--- ${new Date().toISOString()} stopped another \`bubble-ai node start\` running this computer's device (process ${pids.join(", ")}), so the app's own runs it\n`);
    } catch {}
  const until = Date.now() + 8000;
  while (pids.some(alive) && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
  for (const pid of pids.filter(alive)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
}

/** A Bubble AI process this app started; it stops when the app quits. */

class Child {
  constructor(name, logDir, onChange) {
    this.name = name;
    this.log = path.join(logDir, `${name}.log`);
    this.onChange = onChange;
    this.proc = null;
    this.state = "stopped";
    this.detail = "";
    this.wanted = false;
    this.restarts = 0;
    this.stopping = null;
    this.pidFile = path.join(logDir, `${name}.pid`);
    this.reaping = false;
  }

  /**
   * Start it, or, while a stopped one is still exiting, start it again as soon as that one has.
   * One an earlier run of the app left running is stopped first: a second device with the same
   * token would fight it for the hub, and nothing would stop the old one on Quit or Disconnect.
   */
  start(node, wispDir, args, extraEnv = {}) {
    this.wanted = true;
    this.spec = { node, wispDir, args, extraEnv };
    if (this.proc || this.reaping) return;
    const old = leftover(this.pidFile, args);
    if (!old) return this.launch();
    this.reaping = true;
    try {
      process.kill(old, "SIGTERM");
    } catch {}
    const until = Date.now() + 8000;
    const wait = () => {
      if (alive(old) && Date.now() < until) return void setTimeout(wait, 200);
      try {
        if (alive(old)) process.kill(old, "SIGKILL");
      } catch {}
      this.reaping = false;
      if (this.wanted && !this.proc) this.launch();
    };
    wait();
  }

  /** Forget the process id saved for `proc`, once it has exited. */
  forget(proc) {
    try {
      if (fs.readFileSync(this.pidFile, "utf8").trim() === String(proc.pid)) fs.rmSync(this.pidFile, { force: true });
    } catch {}
  }

  launch() {
    const { node, wispDir, args, extraEnv } = this.spec;
    let proc;
    try {
      fs.mkdirSync(path.dirname(this.log), { recursive: true });
      const out = fs.openSync(this.log, "a");
      fs.writeSync(out, `\n--- ${new Date().toISOString()} starting ${args.join(" ")}\n`);
      try {
        proc = spawn(node, [cliOf(wispDir), ...args], { cwd: wispDir, env: env(extraEnv), stdio: ["ignore", out, out], windowsHide: true });
      } finally {
        fs.closeSync(out);
      }
    } catch (err) {
      this.wanted = false;
      return this.set("error", `couldn't start (${err.message}); see ${this.log}`);
    }
    this.proc = proc;
    if (proc.pid)
      try {
        fs.writeFileSync(this.pidFile, String(proc.pid));
      } catch {}
    this.set("starting", "");
    const startedAt = Date.now();
    // spawning failed (no such Node, no permission): there's no process, and maybe no 'exit' either
    proc.on("error", (err) => {
      fs.appendFile(this.log, `--- ${err.message}\n`, () => {});
      if (this.proc !== proc || proc.pid !== undefined) return; // a failed kill of a live process: its 'exit' still comes
      this.proc = null;
      this.stopping = null;
      this.wanted = false;
      this.set("error", `couldn't start (${err.message}); see ${this.log}`);
    });
    proc.on("exit", (code, signal) => {
      this.forget(proc);
      if (this.proc !== proc) return;
      this.proc = null;
      const stopped = this.stopping === proc;
      this.stopping = null;
      if (stopped) return this.wanted ? this.launch() : this.set("stopped", "");
      if (!this.wanted) return this.set("stopped", "");
      if (code === REJECTED_CODE) {
        // the hub turned the device's token down: restarting can't help
        this.wanted = false;
        return this.set("rejected", "");
      }
      if (code === FORGOTTEN_CODE) {
        this.wanted = false;
        return this.set("forgotten", "");
      }
      if (code === REPLACED_CODE) {
        // another process runs this device and took its place on the hub: restarting would just fight it
        this.wanted = false;
        return this.set("replaced", "");
      }
      // crashed: try again a few times, then say so
      if (Date.now() - startedAt > 60_000) this.restarts = 0;
      if (this.restarts < 3) {
        this.restarts++;
        this.set("starting", `restarting (exited ${signal || code})`);
        setTimeout(() => this.wanted && !this.proc && this.launch(), 1500 * this.restarts);
      } else this.set("error", `stopped unexpectedly (${signal || `exit ${code}`}); see ${this.log}`);
    });
  }

  running() {
    return !!this.proc;
  }

  set(state, detail) {
    this.state = state;
    this.detail = detail;
    this.onChange();
  }

  stop() {
    this.wanted = false;
    this.restarts = 0;
    if (!this.proc) return;
    const p = this.proc;
    this.stopping = p;
    p.kill(isWin ? undefined : "SIGTERM");
    setTimeout(() => p.exitCode === null && p.kill("SIGKILL"), 8000).unref();
  }

  /** Last lines of its log, to show when something goes wrong. */
  tail(lines = 30) {
    try {
      return fs.readFileSync(this.log, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
    } catch {
      return "";
    }
  }
}

module.exports = { env, loginShellPath, Child, deviceProcesses, otherDevices, stopProcesses, findNode, findWisp, isWisp, cliOf, runtime, localDataDirs, localSetupCode, hubUp, deviceConnected, tokenRejected, deviceLogConnected, testHub, restartService, sameOrigin, restoreSignIn, dropUnused, candidates, lanAddresses, serviceRunning, readNodeConfig, writeNodeConfig, NODE_CONFIG };
