import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Holding an AI app to its own folder. Claude Code and Codex do that themselves ("Can edit files" is
 * their own sandbox); the rest run whatever they like, and only ask about commands they find risky.
 * Here the operating system does it: the app, and everything it starts, reads what the person can read
 * and reaches the network, but changes files only in the folders it's given. It isn't let near what
 * could do it for them either: Apple events, opening apps, launchd, Docker, other programs' sockets.
 *
 * macOS has this built in (sandbox-exec, what Claude Code and Codex use there too). Linux needs
 * bubblewrap (`bwrap`), and its own say-so for unprivileged namespaces. Windows has nothing like it.
 * `writeLockWorks` tries it for real before anyone relies on it.
 */
export interface LockedTo {
  /** folders it may change (made if missing) */
  writable: string[];
  /**
   * its own folders, where it changes only these things (`*` is any letters): what it saves as it works. The rest it
   * only reads: settings, skills, jobs and programs there are what a later, unlocked run would load or start. It makes
   * no folders there either: one moved in could hold a link (see noLinks), so what it needs is made before
   */
  parts?: { dir: string; names: string[] }[];
  /** folders of its own where it can't leave a link: a later, unlocked run would write its logs through it, wherever it points (a Mac only) */
  noLinks?: string[];
  /** in all of those, what it may not change after all: programs and settings a later, unlocked run would load */
  keep?: string[];
  /** files and folders it can't even read (Bubble AI's own keys here) */
  hidden?: string[];
  /**
   * of the folders it may change, those other programs use too (temp folders; a Mac only, see `temp`). Their sockets
   * are out of its reach where they are, so it can't move one, or the folder one is in, to where it may use sockets
   */
  shared?: string[];
  /** folders whose local sockets it may use: its own scratch folder, and the tools that run outside the lock. No others, writable or not: a terminal's (tmux) would run anything */
  sockets?: string[];
  /** Linux: a folder of its own that it sees as /tmp and /var/tmp. In the real ones are other programs' sockets, and new ones come there while it runs. A Mac tells sockets from files, so there it shares them */
  temp?: string;
  /** for an app that hands its work to a service of its own outside the lock (Hermes, hermes-service.ts): the folder a service in here works from, made from the person's own, `from` */
  home?: { dir: string; from: string };
  /** Linux: what it still needs to read in those: Bubble AI itself, when that runs from there (an AppImage does) */
  shown?: string[];
}

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** What programs need from macOS to start, resolve names, check certificates and read the keychain. Nothing that opens or drives apps, or starts jobs. */
const MAC_SERVICES = [
  "com.apple.system.opendirectoryd.libinfo", "com.apple.system.opendirectoryd.membership", "com.apple.system.DirectoryService.membership_v1", "com.apple.system.DirectoryService.libinfo_v1",
  "com.apple.system.logger", "com.apple.logd", "com.apple.diagnosticd", "com.apple.system.notification_center", "com.apple.bsd.dirhelper", "com.apple.PowerManagement.control",
  "com.apple.SystemConfiguration.configd", "com.apple.SystemConfiguration.DNSConfiguration", "com.apple.networkd", "com.apple.nsurlsessiond", "com.apple.cfnetwork.cfnetworkagent", "com.apple.cfnetwork.AuthBrokerAgent",
  "com.apple.SecurityServer", "com.apple.securityd.xpc", "com.apple.trustd", "com.apple.trustd.agent", "com.apple.ocspd",
  "com.apple.cfprefsd.agent", "com.apple.cfprefsd.daemon", "com.apple.FSEvents", "com.apple.fonts", "com.apple.FontObjectsServer", "com.apple.lsd.mapdb", "com.apple.analyticsd",
];

const real = (p: string) => {
  // the part that exists, with its links followed, and the rest as given: rules match real paths
  for (let at = path.resolve(p), rest = ""; ; rest = path.join(path.basename(at), rest), at = path.dirname(at)) {
    try {
      return path.join(fs.realpathSync(at), rest);
    } catch {
      if (at === path.dirname(at)) return path.resolve(p);
    }
  }
};
/** Text for a rule's pattern. A quote would end the rule early, so any letter stands in for it. */
const exact = (t: string) => t.replace(/[.\\+*?()[\]{}|^$]/g, "\\$&").replace(/"/g, ".");
const named = (names: string[]) => `(${names.map((n) => n.split("*").map(exact).join("[^/]*")).join("|")})`;
/** The thing at `p` by its name there, in capitals or not (a Mac's disk doesn't tell them apart), so a link in its place can't be swapped for something else either. */
const byName = (p: string) => `(regex #"^${exact(real(path.dirname(p)))}/${exact(path.basename(p)).replace(/[a-z]/gi, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`)}(/|$)")`;
const quoted = (p: string) => `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const paths = (list: string[] = []) => [...new Set(list.map(real))].map((p) => `(subpath ${quoted(p)})`).join(" ");

/**
 * The folders themselves, and any between them and one above that it may change too: with something else put in the
 * place of one, a link to the person's home folder say, the next lock would let it change that.
 */
const places = (writable: string[]) => {
  const roots = [...new Set(writable.map(real))];
  const between = roots.flatMap((r) => {
    const above: string[] = [];
    for (let at = path.dirname(r); roots.some((o) => at.startsWith(path.join(o, path.sep))); at = path.dirname(at)) above.push(at);
    return above;
  });
  return [...new Set([...roots, ...between])];
};

/** What other programs keep in a folder it shares with them, and the ones there that are its own after all. */
const sharedRules = (to: LockedTo) => {
  const shared = [...new Set((to.shared ?? []).map(real))], own = to.writable.map(real).filter((p) => shared.some((d) => p.startsWith(path.join(d, path.sep))));
  if (!shared.length) return [];
  return [
    // a folder it made right in there stays too, once emptied: whose one is can't be told
    `(deny file-write-unlink ${shared.map((d) => `(require-all (vnode-type SOCKET) (subpath ${quoted(d)})) (require-all (vnode-type DIRECTORY) (regex #"^${exact(d)}/[^/]+$"))`).join(" ")})`,
    // other agents' tools, which run outside the lock (apps/node outside.ts)
    `(deny file-write* ${shared.map((d) => `(regex #"^${exact(d)}/${TOOLS_AT}[^/]*(/|$)")`).join(" ")})`,
    ...(own.length ? [`(allow file-write* ${paths(own)})`] : []),
  ];
};
/** How the folders of sockets for an app's tools are named, in the temp folder. */
export const TOOLS_AT = "bbl-";

/** The sandbox-exec profile. The last rule that matches wins. Exported for tests. */
export function macProfile(to: LockedTo): string {
  return [
    "(version 1)",
    "(deny default)",
    "(allow process-exec) (allow process-fork) (allow process-info*)",
    "(allow signal (target same-sandbox))",
    // lowering its own priority (Hermes does, for each command): raising it takes an administrator, lock or not
    "(allow system-sched)",
    "(allow sysctl-read) (allow system-socket) (allow user-preference-read) (allow ipc-posix-sem) (allow ipc-posix-shm)",
    '(allow iokit-open (iokit-registry-entry-class "RootDomainUserClient"))',
    "(allow file-read*) (allow file-test-existence) (allow file-map-executable)",
    '(allow pseudo-tty) (allow file-write* file-ioctl (literal "/dev/null") (literal "/dev/zero") (literal "/dev/ptmx") (literal "/dev/dtracehelper") (regex #"^/dev/(tty|fd/)"))',
    `(allow mach-lookup ${MAC_SERVICES.map((s) => `(global-name "${s}")`).join(" ")})`,
    // the network, but not other programs' sockets on this computer: Docker's would undo all of this
    '(allow network-outbound (remote ip) (literal "/private/var/run/mDNSResponder"))',
    "(allow network-inbound (local ip)) (allow network-bind (local ip))",
    ...(to.sockets?.length ? [`(allow network-outbound network-inbound network-bind ${paths(to.sockets)})`] : []),
    ...(to.writable.length ? [`(allow file-write* ${paths(to.writable)})`, ...sharedRules(to), `(deny file-write-unlink file-write-create ${places(to.writable).map((p) => `(literal ${quoted(p)})`).join(" ")})`] : []),
    // an app may ask whether its folder can be written before it saves anything (Hermes does): just that one yes for the folder itself. With all of file-write*, it could be moved somewhere open, changed, and moved back
    ...(to.parts ?? []).filter((p) => p.names.length).map((p) => `(allow file-write* (regex #"^${exact(real(p.dir))}/${named(p.names)}(/|$)")) (allow file-write-data (literal ${quoted(real(p.dir))})) (deny file-write-create (require-all (require-any (vnode-type SYMLINK) (vnode-type DIRECTORY)) (subpath ${quoted(real(p.dir))})))`),
    ...(to.noLinks?.length ? [`(deny file-write-create (require-all (vnode-type SYMLINK) (require-any ${paths(to.noLinks)})))`] : []),
    ...(to.keep?.length ? [`(deny file-write* ${paths(to.keep)} ${[...new Set(to.keep.map(byName))].join(" ")})`] : []),
    ...(to.hidden?.length ? [`(deny file-read* file-write* ${paths(to.hidden)})`] : []),
  ].join("\n");
}

/** The shared temp folders on Linux: tmux, X and ssh keep their sockets there. */
const TEMPS = ["/tmp", "/var/tmp"];
/** The one service whose sockets stay, where people sign in with a company account: it only looks up who they are. */
const LOOKS_UP_NAMES = "/var/lib/sss/pipes";
const within = (dirs: string[], p: string) => dirs.some((d) => p.startsWith(path.join(d, path.sep)));

/** The bubblewrap arguments. Later mounts cover earlier ones. Exported for tests. */
export function bwrapArgs(to: LockedTo, is: (p: string) => "dir" | "file" | null = kind, list: (dir: string) => string[] = inside, open: () => string[] = openSockets): string[] {
  const args = ["--die-with-parent", "--unshare-pid", "--unshare-ipc", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"];
  // other programs' sockets (Docker, the session bus) live here: empty, but for looking names up
  if (is("/run") === "dir") args.push("--tmpfs", "/run");
  if (is("/run/systemd/resolve")) args.push("--ro-bind", "/run/systemd/resolve", "/run/systemd/resolve");
  const temps = to.temp ? [...new Set(TEMPS.filter((d) => is(d) === "dir").map(real))] : [];
  for (const d of temps) args.push("--bind", real(to.temp!), d);
  for (const p of new Set((to.shown ?? []).map(real))) if (within(temps, p) && is(p)) args.push("--ro-bind", p, p);
  // there to be used, wherever they are; before what it may change, as its scratch folder is in with them
  for (const p of new Set((to.sockets ?? []).map(real))) if (is(p)) args.push("--ro-bind", p, p);
  for (const p of new Set(to.writable.map(real))) args.push("--bind", p, p);
  // no patterns here, and an app's database needs its folder open: so all of it, then what's there and isn't its to change
  for (const { dir, names } of to.parts ?? []) {
    const p = real(dir), its = new RegExp(`^${named(names)}$`);
    if (is(p) !== "dir") continue;
    args.push("--bind", p, p);
    for (const n of list(p)) if (!its.test(n) && is(path.join(p, n)) && real(path.join(p, n)) === path.join(p, n)) args.push("--ro-bind", path.join(p, n), path.join(p, n));
  }
  for (const p of new Set((to.keep ?? []).map(real))) if (is(p)) args.push("--ro-bind", p, p);
  // a socket can be used wherever it can be seen, read-only or not. Those with no file (X's old kind) can't be covered without taking the network too
  const used = [...(to.sockets ?? []), LOOKS_UP_NAMES].map(real), gone = ["/run", ...temps], back = [...to.writable, ...(to.parts ?? []).map((p) => p.dir)].map(real);
  for (const p of new Set(open().map(real))) if (!within(used, p) && (!within(gone, p) || within(back, p))) args.push("--ro-bind", "/dev/null", p);
  for (const p of new Set((to.hidden ?? []).map(real))) {
    const what = is(p);
    if (what === "dir") args.push("--tmpfs", p);
    else if (what === "file") args.push("--ro-bind", "/dev/null", p);
  }
  return [...args, "--"];
}

const kind = (p: string): "dir" | "file" | null => {
  try {
    return fs.statSync(p).isDirectory() ? "dir" : "file";
  } catch {
    return null;
  }
};

const inside = (dir: string): string[] => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
};

/** Every program's local sockets that have a place on the disk, on Linux. One that starts later isn't here: most are in /run or a temp folder, which the lock leaves out. */
function openSockets(): string[] {
  const there = (p: string) => {
    try {
      return fs.lstatSync(p).isSocket();
    } catch {
      return false; // gone, or in a folder this person can't look in, so the app can't either
    }
  };
  try {
    // Num RefCount Protocol Flags Type St Inode Path
    return fs.readFileSync("/proc/net/unix", "utf8").split("\n").flatMap((l) => /^(?:\S+\s+){7}(\/.*)$/.exec(l)?.[1] ?? []).filter(there);
  } catch {
    return [];
  }
}

/** `command args` held to `to`, or null where this system can't (see writeLockWorks). */
export function lockCommand(to: LockedTo, command: string, args: string[], platform: NodeJS.Platform = process.platform): { command: string; args: string[] } | null {
  for (const dir of to.writable) fs.mkdirSync(dir, { recursive: true });
  if (platform === "darwin") return { command: SANDBOX_EXEC, args: ["-p", macProfile(to), command, ...args] };
  if (platform === "linux") return { command: "bwrap", args: [...bwrapArgs(to), command, ...args] };
  return null;
}

let works: Promise<boolean> | null = null;

/** Whether an app can really be held to a folder here: tried once, with a program that tries to write inside and outside it. */
export function writeLockWorks(platform: NodeJS.Platform = process.platform): Promise<boolean> {
  return (works ??= tryLock(platform));
}

async function tryLock(platform: NodeJS.Platform): Promise<boolean> {
  if (platform !== "darwin" && platform !== "linux") return false;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-lock-"));
  try {
    const [inside, outside] = ["in", "out"].map((d) => path.join(dir, d));
    fs.mkdirSync(outside);
    const l = lockCommand({ writable: [inside] }, "/bin/sh", ["-c", 'echo x > "$1/x"; echo x > "$2/x"; exit 0', "sh", inside, outside], platform)!;
    await new Promise<void>((resolve) => execFile(l.command, l.args, { timeout: 10_000 }, () => resolve()));
    return fs.existsSync(path.join(inside, "x")) && !fs.existsSync(path.join(outside, "x"));
  } catch {
    return false;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
