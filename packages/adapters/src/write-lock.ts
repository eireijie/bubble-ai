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
  /** in those, what it may not change after all: programs and settings a later, unlocked run would load */
  keep?: string[];
  /** files and folders it can't even read (Bubble AI's own keys here) */
  hidden?: string[];
  /** folders whose local sockets it may use: its own scratch folder, and the tools that run outside the lock. No others, writable or not: a terminal's (tmux) would run anything */
  sockets?: string[];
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
const quoted = (p: string) => `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const paths = (list: string[] = []) => [...new Set(list.map(real))].map((p) => `(subpath ${quoted(p)})`).join(" ");

/** The sandbox-exec profile. The last rule that matches wins. Exported for tests. */
export function macProfile(to: LockedTo): string {
  return [
    "(version 1)",
    "(deny default)",
    "(allow process-exec) (allow process-fork) (allow process-info*)",
    "(allow signal (target same-sandbox))",
    "(allow sysctl-read) (allow system-socket) (allow user-preference-read) (allow ipc-posix-sem) (allow ipc-posix-shm)",
    '(allow iokit-open (iokit-registry-entry-class "RootDomainUserClient"))',
    "(allow file-read*) (allow file-test-existence) (allow file-map-executable)",
    '(allow pseudo-tty) (allow file-write* file-ioctl (literal "/dev/null") (literal "/dev/zero") (literal "/dev/ptmx") (literal "/dev/dtracehelper") (regex #"^/dev/(tty|fd/)"))',
    `(allow mach-lookup ${MAC_SERVICES.map((s) => `(global-name "${s}")`).join(" ")})`,
    // the network, but not other programs' sockets on this computer: Docker's would undo all of this
    '(allow network-outbound (remote ip) (literal "/private/var/run/mDNSResponder"))',
    "(allow network-inbound (local ip)) (allow network-bind (local ip))",
    ...(to.sockets?.length ? [`(allow network-outbound network-inbound network-bind ${paths(to.sockets)})`] : []),
    ...(to.writable.length ? [`(allow file-write* ${paths(to.writable)})`] : []),
    ...(to.keep?.length ? [`(deny file-write* ${paths(to.keep)})`] : []),
    ...(to.hidden?.length ? [`(deny file-read* file-write* ${paths(to.hidden)})`] : []),
  ].join("\n");
}

/** The bubblewrap arguments. Later mounts cover earlier ones. Exported for tests. */
export function bwrapArgs(to: LockedTo, is: (p: string) => "dir" | "file" | null = kind): string[] {
  const args = ["--die-with-parent", "--unshare-pid", "--unshare-ipc", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"];
  // other programs' sockets (Docker, the session bus) live here: empty, but for looking names up
  if (is("/run") === "dir") args.push("--tmpfs", "/run");
  if (is("/run/systemd/resolve")) args.push("--ro-bind", "/run/systemd/resolve", "/run/systemd/resolve");
  for (const p of new Set(to.writable.map(real))) args.push("--bind", p, p);
  for (const p of new Set((to.sockets ?? []).map(real))) if (is(p)) args.push("--ro-bind", p, p);
  for (const p of new Set((to.keep ?? []).map(real))) if (is(p)) args.push("--ro-bind", p, p);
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
