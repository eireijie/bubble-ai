import { z } from "zod";
import { AppleMacStatus } from "./apple.ts";

/**
 * Agents work on computers, like people do. A computer is one of:
 *   device  the screen of a device running `bubble-ai node` (a laptop, a desktop, a server with a display)
 *   vm      a virtual computer that a device runs for its agents (a Linux desktop in Docker)
 *   window  a browser window of an agent's own on a device: no desktop, shell or files of the device,
 *           never shown on its screen, public websites only. Light, and needs nothing but Chrome or Edge
 *   orgo    a cloud computer from orgo.ai
 * Several agents can share one computer (its files, browser and sign-ins), and people can watch
 * it live and take control.
 */
export type ComputerKind = "device" | "vm" | "window" | "orgo";

export interface VmConfig {
  /** container image; default is the one Bubble AI builds from docker/computer */
  image?: string;
  /** screen size, e.g. "1280x800" */
  resolution?: string;
  cpus?: number;
  memoryGb?: number;
  /**
   * the workspace's shared computer: its agents share its browser sign-ins, files and apps, each
   * working in its own folder under files/ and its own browser tabs
   */
  shared?: boolean;
}

export interface OrgoConfig {
  /** Orgo computer UUID */
  computerId: string;
  /** used for its VNC address */
  instanceId?: string;
  ram?: number;
  cpu?: number;
}

export interface DeviceConfig {
  /** a VNC server already running on the device (e.g. macOS Screen Sharing), for smoother live view */
  vncPort?: number;
}

export type ComputerConfig = VmConfig & Partial<OrgoConfig> & DeviceConfig;

export type ComputerStatus = "ready" | "starting" | "stopped" | "offline" | "error";

export interface ComputerController {
  kind: "user";
  id: string;
  since: string;
  /** on the shared computer, the agent whose own screen they took; absent: the whole computer, every screen on it */
  screen?: string;
  /** taken only to sign an agent's app in, on the shared screen: agents with screens of their own go on */
  signin?: boolean;
}

export interface Computer {
  id: string;
  workspaceId: string;
  name: string;
  kind: ComputerKind;
  /** the device it runs on (its own screen, or the VM host); null for cloud computers */
  nodeId: string | null;
  config: ComputerConfig;
  status: ComputerStatus;
  statusText: string;
  /** a person who took control; while set, agents wait */
  controller: ComputerController | null;
  /** an agent's open request for a person ("Sign in to Zendesk"), until someone hands the computer back */
  help: { agentId: string; request: string; channelId: string; threadId: string | null; at: string } | null;
  createdAt: string;
}

/** What a device can offer as computers, reported when it connects. */
export const DeviceCapabilities = z.object({
  platform: z.string(),
  arch: z.string(),
  /** the device's memory in GB, so the shared computer is sized to fit a small machine */
  memoryGb: z.number().positive().max(100_000).optional(),
  /** can agents see and use this device's own screen? `off`: it could, but it's turned off at the device (the default) */
  screen: z.object({
    ok: z.boolean(),
    detail: z.string().max(500),
    off: z.boolean().optional(),
    /** Remote Desktop is set up at the device: live view goes through its own VNC server */
    remote: z.boolean().optional(),
    /** AI apps' setup screens there open with the code picked at the device (a 6-digit PIN or a password); an older device's own screen does too */
    code: z.enum(["pin", "password"]).optional(),
  }),
  /** can this device run VMs for its agents? `engine`: what runs them; `image`: whether the VM image is here yet */
  vm: z.object({
    ok: z.boolean(),
    detail: z.string().max(500),
    engine: z.string().max(60).optional(),
    image: z.enum(["ready", "preparing", "missing", "failed"]).optional(),
  }),
  /** can this device give agents a browser window of their own? `browser`: the one it would use. Unset: an older device, which can't */
  window: z.object({ ok: z.boolean(), detail: z.string().max(500), browser: z.string().max(60).optional() }).optional(),
  /** RustDesk is set up for this device (`bubble-ai node rustdesk`): its ID, for its owner to connect with. Its password stays in RustDesk */
  rustdesk: z.object({ id: z.string().max(40) }).optional(),
  /** other remote desktop apps found here (installed, or a VNC or Remote Desktop server answering), to suggest on the device's page */
  remoteApps: z.array(z.string().max(40)).max(10).optional(),
  /** someone ran `bubble-ai node pause` on the device: no agent runs and no computer use until they resume */
  paused: z.boolean().optional(),
  /** someone at the device allowed full access: the agents set to it may run any command there */
  fullAccess: z.boolean().optional(),
  /** someone at the device allowed commands started from Bubble AI there: AI apps' own setup screens, their own command apps, checks */
  ownCommands: z.boolean().optional(),
  /**
   * The agents someone at this device gave full access here, one by one: for the job they asked it for,
   * or until it's turned off. Kept in the device's own settings, so only the device can add one. Unset:
   * an older device, which only has the switch for every agent above.
   */
  fullAccessAgents: z.array(z.object({ agentId: z.string().max(100), until: z.enum(["job", "off"]), at: z.string().max(40) })).max(500).optional(),
  /**
   * This device can hold an AI app to its own folder when the app doesn't do that itself (write-lock.ts).
   * Without it, such an app only runs here with full access. Unset: an older device, or a cloud server's container, which don't check.
   */
  writeLock: z.boolean().optional(),
  /**
   * Agents its owner allowed may use the files in its home folder (find, read, copy, change, delete),
   * with or without its screen on. On unless someone at the device turned it off (`bubble-ai node
   * files off`). Unset: an older device, where files open only with the screen.
   */
  files: z.boolean().optional(),
  /** what its owner types there before a command of Bubble AI's, where that isn't just `bubble-ai`: a cloud server's device, in its container */
  cli: z.string().max(200).optional(),
  /** which commands connectors need are on the device's PATH (npx, uvx, docker…), so a connector that can't start is caught before it's enabled */
  commands: z.record(z.string().max(100), z.boolean()).optional(),
  /** a Mac: what the Apple mod's bridge can reach (Messages, Contacts, Calendar, Reminders) */
  apple: AppleMacStatus.optional(),
  /** takes a run's `system` and `context` apart from its prompt (RunRequest); older devices get them joined into the prompt */
  runParts: z.boolean().optional(),
  /** can bring an agent's app up ahead of a message (RunRequest.ready) */
  getReady: z.boolean().optional(),
  /** harnesses whose kept-open app can start on words that aren't certain yet, and undo it (RunRequest.early) */
  startsEarly: z.array(z.string()).optional(),
  /** Codex is here and can carry a live voice call (voice_start) */
  liveVoice: z.boolean().optional(),
});
export type DeviceCapabilities = z.infer<typeof DeviceCapabilities>;

const coord = z.number().finite().min(0).max(100_000);
/** The size of the image the coordinates refer to. Unset: the computer's own screen pixels. */
const Space = z.object({ width: z.number().int().positive().max(100_000), height: z.number().int().positive().max(100_000) });
export const MouseButton = z.enum(["left", "right", "middle"]);
export const ScrollDirection = z.enum(["up", "down", "left", "right"]);

/** The biggest file moved to or from a computer in one go. */
export const MAX_TRANSFER_BYTES = 50 * 1024 * 1024;

/**
 * A URL that only means something on the machine it's opened on: localhost, 127.x, [::1], 0.0.0.0,
 * *.localhost ("localhost:3000" without a scheme too). Its host, or null.
 */
export function loopbackHost(target: string): string | null {
  // "view-source:http://localhost:3000/" is the same page
  const t = target.trim().replace(/^view-source:/i, "");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(t) && !/^(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(t)) return null;
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `http://${t}`);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const h = u.hostname.toLowerCase();
  return h === "localhost" || h.endsWith(".localhost") || /^127\.\d+\.\d+\.\d+$/.test(h) || h === "[::1]" || h === "0.0.0.0" ? h : null;
}

/** The most files or folders one delete removes. */
export const DEVICE_DELETE_MAX = 200;

/** The most text a device tool reads or writes in one go. */
export const DEVICE_TEXT_MAX = 400_000;

/** A file or folder name: one path segment. */
export const FileName = z
  .string()
  .min(1)
  .max(255)
  .refine((n) => !/[/\\\0]/.test(n) && n !== "." && n !== "..", "a name can't contain / or \\, or be . or ..");

export const ComputerAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("screenshot") }),
  z.object({ action: z.literal("click"), x: coord, y: coord, button: MouseButton.optional(), double: z.boolean().optional(), space: Space.optional() }),
  z.object({ action: z.literal("move"), x: coord, y: coord, space: Space.optional() }),
  /** press or release a button where the pointer is (live view drags) */
  z.object({ action: z.literal("mouse"), x: coord, y: coord, button: MouseButton.optional(), down: z.boolean(), space: Space.optional() }),
  z.object({ action: z.literal("drag"), x: coord, y: coord, toX: coord, toY: coord, space: Space.optional() }),
  z.object({ action: z.literal("scroll"), x: coord, y: coord, direction: ScrollDirection, amount: z.number().int().min(1).max(50).optional(), space: Space.optional() }),
  z.object({ action: z.literal("type"), text: z.string().max(10_000) }),
  /** a key or combination, e.g. "Enter", "ctrl+l", "cmd+shift+t" */
  z.object({ action: z.literal("key"), keys: z.string().min(1).max(100) }),
  /** a shell command on the computer (VMs and cloud computers) */
  /** `secretEnv` (set by the hub from the Vault, never an agent): variables for this one command, sent on stdin, never in arguments */
  z.object({ action: z.literal("run"), command: z.string().min(1).max(20_000), timeout: z.number().int().min(1).max(600).optional(), secretEnv: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(20_000)).optional() }),
  /** open a URL, file or app the way double-clicking it would */
  /** `viaHost` (set by the hub, never an agent): a localhost URL means the device this VM runs on, so open it through that device */
  z.object({ action: z.literal("open"), target: z.string().min(1).max(4000), viaHost: z.boolean().optional() }),
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("stop") }),
  z.object({ action: z.literal("status") }),
  /** remove a VM and its disk for good */
  z.object({ action: z.literal("destroy") }),
  /** is this harness signed in inside the VM? → { signedIn: boolean | null } */
  z.object({ action: z.literal("harness_status"), harness: z.string().max(60) }),
  /** open a terminal on the VM's screen that signs this harness in; a person finishes it there */
  z.object({ action: z.literal("signin"), harness: z.string().max(60) }),
  /**
   * Sign in on the page open in the VM's browser, only if it's on `site`: the hub sends this with
   * a login from the password manager, never an agent. → LoginFillResult
   */
  z.object({ action: z.literal("fill_login"), site: z.string().min(1).max(253), username: z.string().max(1000), password: z.string().max(1000), otp: z.string().max(20).optional() }),
  /** the web page element at a point on the screen (a VM's browser, an agent's own window), for recordings and Point and Chat; `up` goes to what holds it → { element: PageElement | null } */
  /**
   * `any`: in its other apps too, and which window it's in. `rect`: everything in that place instead (x and y are
   * its middle), with the private boxes there so a picture of it can leave them out. `window`: only that
   * window, wherever it is now → Inspected
   */
  z.object({ action: z.literal("inspect"), x: coord, y: coord, space: Space.optional(), up: z.number().int().min(0).max(20).optional(), any: z.boolean().optional(), rect: z.object({ x: coord, y: coord, width: coord, height: coord }).optional(), window: z.number().int().min(0).optional() }),
  /** which box typing goes to, for recording what a person does → { focused: FocusedBox | null } */
  z.object({ action: z.literal("focused") }),
  // --- keeping a computer in step with yours: its clipboard and files ---
  /** the text on its clipboard → { text } */
  z.object({ action: z.literal("clipboard_get") }),
  z.object({ action: z.literal("clipboard_set"), text: z.string().max(1_000_000) }),
  /** what's in a folder ("~" or unset: its home folder) → FolderListing */
  z.object({ action: z.literal("files_list"), path: z.string().max(4000).optional() }),
  /** a file's contents → FileData */
  z.object({ action: z.literal("file_read"), path: z.string().min(1).max(4000) }),
  /** put a file in a folder (made if missing); a name that's taken gets " (1)" → { path } */
  z.object({ action: z.literal("file_write"), folder: z.string().max(4000), name: FileName, data: z.string().max(Math.ceil(MAX_TRANSFER_BYTES / 3) * 4) }),
  /** make a folder inside `folder` → { path } */
  z.object({ action: z.literal("file_mkdir"), folder: z.string().max(4000), name: FileName }),
  // --- an agent using a person's own device as if it ran there (device tools); paths are inside its home folder ---
  /** what's in a folder → DeviceListing */
  z.object({ action: z.literal("fs_list"), path: z.string().max(4000).optional() }),
  /** a text file, by lines (1-based `offset`, up to `limit` lines) → DeviceText */
  z.object({ action: z.literal("fs_read"), path: z.string().min(1).max(4000), offset: z.number().int().min(1).optional(), limit: z.number().int().min(1).max(5000).optional() }),
  /** write a whole text file (folders made as needed) → { path, bytes } */
  z.object({ action: z.literal("fs_write"), path: z.string().min(1).max(4000), content: z.string().max(DEVICE_TEXT_MAX) }),
  /** replace `find` with `replace` in a text file: `find` must be there once, unless `all` → { path, replaced } */
  z.object({ action: z.literal("fs_edit"), path: z.string().min(1).max(4000), find: z.string().min(1).max(100_000), replace: z.string().max(100_000), all: z.boolean().optional() }),
  /** files by name (a glob like "*.pdf", or part of the name) or by what's in them → DeviceSearch */
  z.object({ action: z.literal("fs_search"), query: z.string().min(1).max(500), by: z.enum(["name", "content"]), path: z.string().max(4000).optional(), limit: z.number().int().min(1).max(500).optional() }),
  /** a whole file, any kind, exactly as it is (for copying it to another device) → FileData */
  z.object({ action: z.literal("fs_get"), path: z.string().min(1).max(4000) }),
  /** put a whole file (base64) at `path`, folders made as needed; an existing file is kept and the copy gets " (1)" → { path, bytes } */
  z.object({ action: z.literal("fs_put"), path: z.string().min(1).max(4000), data: z.string().max(Math.ceil(MAX_TRANSFER_BYTES / 3) * 4) }),
  /**
   * remove files or folders: to the Trash where the device has one (Mac, Linux), else for good. The
   * hub sends it only after the device's owner approved this exact list → DeviceDeleted
   */
  z.object({ action: z.literal("fs_delete"), paths: z.array(z.string().min(1).max(4000)).min(1).max(DEVICE_DELETE_MAX) }),
]);

/** Why a person's own screen can't be used from here, and what to do instead. There is no switch for it. */
export const SCREEN_OFF_HOW = "Agents can't use a person's own screen from somewhere else. Use a computer of your own, or, for apps on their Mac, ask them to start it with you there.";
/** The same for pausing: the app's switch first. */
export const PAUSED_HOW = "Resume it at that computer: click the Bubble AI icon in the menu bar (the system tray on Windows) and untick Pause Agents on This Computer. Without the app: bubble-ai node resume";
/**
 * Commands someone starts from Bubble AI rather than an agent: an AI app's own setup screen, their own
 * command app, a project's checks. Said when they're off on a device; the web app looks for these words to offer the yes.
 */
export const OWN_COMMANDS_OFF = "Commands from Bubble AI are off";
/** How its owner turns them on: only at the device, since a stolen sign-in could ask for them too. */
export const OWN_COMMANDS_HOW = "Turn them on at that computer: click the Bubble AI icon in the menu bar (the system tray on Windows) and choose Let Me Run Commands from Bubble AI. Without the app: bubble-ai node commands on";
/** The same for full access (any file, any command), for the agents set to it: only someone at the device can say yes. */
export const FULL_ACCESS_HOW = "Turn it on at that computer: click the Bubble AI icon in the menu bar (the system tray on Windows) and choose Allow Full Access on This Computer. Without the app: bubble-ai node full-access on";

/** Actions an agent takes on a person's own device that read, change or run, apart from its screen. */
export const DEVICE_READ_ACTIONS = ["fs_list", "fs_read", "fs_search", "fs_get"] as const;
export const DEVICE_WRITE_ACTIONS = ["fs_write", "fs_edit", "fs_put", "fs_delete"] as const;
/** The device's files, apart from its screen: they need the device's files permission, not its screen. */
export const DEVICE_FILE_ACTIONS: readonly string[] = [...DEVICE_READ_ACTIONS, ...DEVICE_WRITE_ACTIONS];
export function isFileAction(action: { action: string }): boolean {
  return DEVICE_FILE_ACTIONS.includes(action.action);
}

/** Personal OS control is never granted by enrollment or a Bubble login. */
export const HOST_CONTROL_REMOVED = "Bubble AI no longer controls personal-device screens, input or shells. Use a dedicated agent desktop, or your own independently authenticated remote-desktop integration.";
export type ComputerAction = z.infer<typeof ComputerAction>;

interface Place { x: number; y: number; width: number; height: number }
/** A window on an agent's computer. */
export interface InspectedWindow {
  /** the same for as long as it's open */
  id: number;
  title: string;
  app: string;
  rect: Place;
  /** a browser's: the page in front */
  url?: string;
}
/** What inspect answers. Older devices only say `element`, so everything else may be missing. Places are in the question's `space`. */
export interface Inspected {
  element: import("./types.ts").PageElement | null;
  /** the window the point or place is in; null: none (the desktop). With `window` asked: that one now, null when it's gone */
  window?: InspectedWindow | null;
  /** `rect`: the things in it, front ones only, top to bottom */
  things?: { role: string; name: string; value?: string; rect: Place }[];
  /** `rect`: the words in it */
  text?: string;
  /** `rect`: the password, code and card boxes it knows of there, whichever window they're in. Missing: this computer can't look */
  secrets?: Place[];
  /** `rect`: a window there can't be looked into (its app says nothing of itself), so what's private in it isn't in `secrets`; asking again won't help */
  blind?: boolean;
  /** `rect`: something there didn't answer in time or in full, so a private box may be missing from `secrets`; asking again may find it */
  unsure?: boolean;
}

/** What filling a login did: which boxes it filled and whether it pressed sign in. */
export interface LoginFillResult {
  filled: ("username" | "password" | "otp")[];
  submitted: boolean;
  /** the page's site, when it isn't the login's (nothing was filled) */
  wrongSite?: string;
  /** why nothing was filled */
  problem?: string;
  /** the password was taken out of its box again: nothing pressed sign in, or the page didn't move on after it */
  cleared?: boolean;
}

/** The box typing goes to on a computer (`focused`), as a recorder needs it: never what's in it. */
export interface FocusedBox {
  /** a password, a code, a card: never keep what's typed there */
  secret: boolean;
  /** textbox, combobox, button, link, document… */
  role: string;
  /** its label, when it has one */
  name?: string;
  /** the page's address, without its query or fragment */
  url: string;
  title?: string;
}

export interface Screenshot {
  /** base64 JPEG */
  image: string;
  mime: string;
  /** size of the image */
  width: number;
  height: number;
  /** an agent's own window: the page in front. Its title, and what it said, are the website's words */
  page?: WindowPage;
}

/** The page in front in an agent's own window. */
export const WindowPage = z.object({
  url: z.string().max(4000),
  title: z.string().max(500),
  tabs: z.number().int(),
  /** what a pop-up on the page said since the last look; pop-ups are answered for it and don't show in pictures */
  notice: z.string().max(500).optional(),
});
export type WindowPage = z.infer<typeof WindowPage>;

/**
 * A page's address as people see it beside a picture of it: the site and the path. Never what comes
 * after "?" or "#", nor a name and password in front, since those can hold sign-in codes and keys.
 */
export function pageAddress(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return `${u.host}${u.pathname === "/" ? "" : u.pathname}`.slice(0, 300);
  } catch {
    return null;
  }
}

/** Actions that move things between a person's device and a computer, not input on its screen. */
export const TRANSFER_ACTIONS = ["clipboard_get", "clipboard_set", "files_list", "file_read", "file_write", "file_mkdir"] as const;

export interface FileEntry {
  name: string;
  dir: boolean;
  /** bytes; 0 for folders */
  size: number;
  modified: string | null;
}

export interface FolderListing {
  /** the folder, absolute */
  path: string;
  /** the folder above it, or null at the top */
  parent: string | null;
  home: string;
  entries: FileEntry[];
}

/** A folder on a person's device, for device tools. */
export interface DeviceListing {
  path: string;
  entries: { name: string; dir: boolean; size: number; modified: string | null }[];
  /** more entries than were listed */
  more: number;
}

/** Part of a text file on a person's device. */
export interface DeviceText {
  path: string;
  /** the lines asked for, each as it is in the file */
  text: string;
  /** the first line returned (1-based) and how many lines the file has */
  from: number;
  lines: number;
  /** there's more after what was returned */
  truncated: boolean;
}

/** What a delete on a person's device did. `trash`: moved there (it can be put back); else removed for good. */
export interface DeviceDeleted {
  deleted: string[];
  missing: string[];
  trash: boolean;
}

/** What a search on a person's device found. */
export interface DeviceSearch {
  root: string;
  /** file paths; for a content search, the matching line too */
  matches: { path: string; line?: number; text?: string }[];
  /** it stopped early (limit or time), so there may be more */
  truncated: boolean;
  /** what searched: "rg", "mdfind", "find", "grep" or "walk" */
  via: string;
}

export interface FileData {
  name: string;
  size: number;
  /** base64 */
  data: string;
}

/** `~` or `~/x` and a home folder → an absolute path (POSIX or Windows). */
export function expandHome(p: string | undefined, home: string): string {
  if (!p || p === "~") return home;
  if (p.startsWith("~/") || p.startsWith("~\\")) return home.replace(/[/\\]+$/, "") + p.slice(1);
  return p;
}

/**
 * Shell scripts for files on a Linux computer (a VM, a cloud computer), run as `sh -c SCRIPT sh ARGS…`.
 * Each takes the folder or file as $1, with ~ meaning the home folder.
 */
const HOME_ARG = 'p="$1"; case "$p" in ""|"~") p="$HOME";; "~/"*) p="$HOME/${p#??}";; esac';
export const POSIX_FILES = {
  /** prints the folder, the home folder, then one "type\tsize\tmtime\tname" line per entry */
  list: [HOME_ARG, 'cd -- "$p" 2>/dev/null || { echo "There is no folder $p" >&2; exit 2; }', "pwd", 'printf "%s\\n" "$HOME"', "find . -mindepth 1 -maxdepth 1 -printf '%Y\\t%s\\t%T@\\t%f\\n' 2>/dev/null; true"].join("\n"),
  /** the file's bytes; `base64` prints them as base64 (for shells that only return text) */
  read: (maxBytes: number, base64 = false) =>
    [HOME_ARG, '[ -f "$p" ] || { echo "There is no file $p" >&2; exit 2; }', `[ "$(wc -c < "$p")" -le ${maxBytes} ] || { echo "It's bigger than ${Math.round(maxBytes / 1024 / 1024)} MB" >&2; exit 3; }`, base64 ? 'base64 < "$p" | tr -d "\\n"' : 'cat -- "$p"'].join("\n"),
  /** $2 is the name; stdin is the contents; prints where it went */
  write: [HOME_ARG, 'mkdir -p -- "$p" || exit 2', 'n="$2"; b="$n"; e=""', 'case "$n" in ?*.*) b="${n%.*}"; e=".${n##*.}";; esac', 'f="$p/$n"; i=1', 'while [ -e "$f" ]; do f="$p/$b ($i)$e"; i=$((i+1)); done', 'cat > "$f" && printf "%s\\n" "$f"'].join("\n"),
  /** $2 is the new folder's name; prints its path */
  mkdir: [HOME_ARG, 'f="$p/$2"', '[ -e "$f" ] && { echo "$2 already exists" >&2; exit 2; }', 'mkdir -p -- "$f" && printf "%s\\n" "$f"'].join("\n"),
};

/** Read POSIX_FILES.list's output. */
export function parseListing(out: string): FolderListing {
  const [dir = "/", home = "/", ...lines] = out.split("\n");
  const entries: FileEntry[] = [];
  for (const line of lines) {
    const [type, size, mtime, ...rest] = line.split("\t");
    const name = rest.join("\t");
    if (!name) continue;
    const dirEntry = type === "d";
    entries.push({ name, dir: dirEntry, size: dirEntry ? 0 : Number(size) || 0, modified: Number(mtime) ? new Date(Number(mtime) * 1000).toISOString() : null });
  }
  return { path: dir, parent: dir === "/" ? null : dir.replace(/\/[^/]*$/, "") || "/", home, entries: sortEntries(entries) };
}

/** Folders first, then by name. */
export function sortEntries(entries: FileEntry[]): FileEntry[] {
  return entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) : a.dir ? -1 : 1));
}

export interface RunOutput {
  exitCode: number;
  output: string;
}

/**
 * Remote desktop apps a person may already use to reach a device (besides RustDesk, which Bubble AI sets
 * up). They paste the app's ID, address or link on the device's page; Bubble AI only keeps that and opens
 * the app with it, never a password. `field`: what identifies the device in that app.
 */
export const REMOTE_APPS = {
  rustdesk: { label: "RustDesk", field: "id" },
  teamviewer: { label: "TeamViewer", field: "id" },
  anydesk: { label: "AnyDesk", field: "id" },
  chrome: { label: "Chrome Remote Desktop", field: "link" },
  rdp: { label: "Windows Remote Desktop", field: "address" },
  "screen-sharing": { label: "Screen Sharing (Mac)", field: "address" },
  vnc: { label: "VNC", field: "address" },
  other: { label: "Another app", field: "link" },
} as const;
export type RemoteApp = keyof typeof REMOTE_APPS;
export const REMOTE_APP_IDS = Object.keys(REMOTE_APPS) as RemoteApp[];

/** The pattern each kind of field must match: an app's ID, a host[:port], or an https link. */
const REMOTE_FIELD = {
  id: /^[A-Za-z0-9@._-]{3,60}$/,
  address: /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/,
  link: /^https:\/\/[^\s<>"']{4,500}$/,
};

/** The remote desktop app a device's owner already uses, saved on the hub for them only. */
export const OwnRemoteDesktop = z
  .object({ app: z.enum(REMOTE_APP_IDS as [RemoteApp, ...RemoteApp[]]), value: z.string().trim(), name: z.string().trim().max(60).optional() })
  .superRefine((r, ctx) => {
    const field = REMOTE_APPS[r.app].field;
    if (!REMOTE_FIELD[field].test(r.value)) ctx.addIssue({ code: "custom", path: ["value"], message: field === "id" ? "That doesn't look like an ID." : field === "address" ? "Enter a computer name or address, like shop-pc.local or 192.168.1.20." : "Paste a link that starts with https://" });
  });
export type OwnRemoteDesktop = z.infer<typeof OwnRemoteDesktop>;

/** One saved per app, so each app's row on a device's page has its own. */
export const OwnRemoteDesktops = z
  .array(OwnRemoteDesktop)
  .max(REMOTE_APP_IDS.length)
  .refine((list) => new Set(list.map((r) => r.app)).size === list.length, "Each app can be saved once.");

/** A link that opens the app on this device, or null when the app has none (copy the ID instead). */
export function remoteDesktopLink(r: OwnRemoteDesktop): string | null {
  const v = r.value;
  switch (r.app) {
    case "rustdesk":
      return `rustdesk://${v}`;
    case "anydesk":
      return `anydesk:${v}`;
    case "teamviewer":
      return /^\d+$/.test(v) ? `teamviewer10://control?device=${v}` : null;
    case "rdp":
      // Microsoft writes "s:host" with plain colons, which no browser takes for an address (the page went blank)
      return `rdp://full%20address=s%3A${v.replace(":", "%3A")}`;
    case "screen-sharing":
    case "vnc":
      return `vnc://${v}`;
    case "chrome":
    case "other":
      return REMOTE_FIELD.link.test(v) ? v : null;
  }
}

/** "482117903" → "482 117 903", the way RustDesk shows an ID. */
export function formatRustdeskId(id: string): string {
  return /^\d+$/.test(id) ? id.replace(/\B(?=(\d{3})+(?!\d))/g, " ") : id;
}

/** Screenshots for agents are scaled to fit this box: big enough to read, small enough to be cheap. */
export const AGENT_SCREEN = { width: 1280, height: 800 };

/** The size an image of a `w`×`h` screen gets when scaled down to fit `box` (never up). */
export function fitInto(w: number, h: number, box = AGENT_SCREEN): { width: number; height: number } {
  const s = Math.min(1, box.width / w, box.height / h);
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

/** Map a point in `space` (e.g. the screenshot the agent saw) onto a screen of `screen` size. */
export function toScreen(x: number, y: number, space: { width: number; height: number } | undefined, screen: { width: number; height: number }) {
  if (!space) return { x: Math.round(x), y: Math.round(y) };
  return { x: Math.round((x * screen.width) / space.width), y: Math.round((y * screen.height) / space.height) };
}

// --- keys ------------------------------------------------------------------------------------

export type Modifier = "ctrl" | "alt" | "shift" | "meta";

/** A key combination, normalized: modifiers plus one key name ("Enter", "a", "F5", "Up"). */
export interface KeyCombo {
  mods: Modifier[];
  key: string;
}

const MOD_ALIASES: Record<string, Modifier> = {
  ctrl: "ctrl",
  control: "ctrl",
  ctl: "ctrl",
  alt: "alt",
  option: "alt",
  opt: "alt",
  shift: "shift",
  meta: "meta",
  cmd: "meta",
  command: "meta",
  super: "meta",
  win: "meta",
  windows: "meta",
};

const KEY_ALIASES: Record<string, string> = {
  enter: "Enter",
  return: "Enter",
  kp_enter: "Enter",
  esc: "Escape",
  escape: "Escape",
  tab: "Tab",
  backspace: "Backspace",
  back_space: "Backspace",
  delete: "Delete",
  del: "Delete",
  space: "Space",
  " ": "Space",
  up: "Up",
  arrowup: "Up",
  down: "Down",
  arrowdown: "Down",
  left: "Left",
  arrowleft: "Left",
  right: "Right",
  arrowright: "Right",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  page_up: "PageUp",
  prior: "PageUp",
  pagedown: "PageDown",
  page_down: "PageDown",
  next: "PageDown",
  insert: "Insert",
  capslock: "CapsLock",
  caps_lock: "CapsLock",
  plus: "+",
  minus: "-",
};

const MOD_KEY: Record<Modifier, string> = { ctrl: "Ctrl", alt: "Alt", shift: "Shift", meta: "Meta" };

/** Parse "cmd+shift+t", "ctrl-c", "Return" or "ctrl++" into a combo. Throws on nonsense. */
export function parseKeys(input: string): KeyCombo {
  const norm = input.trim().replace(/\+\+$/, "+plus");
  if (norm === "+" || norm === "-") return { mods: [], key: norm };
  const parts = norm.split(/\s*\+\s*|(?<=[a-z])-(?=\w)/i).filter((p) => p !== "");
  if (!parts.length) throw new Error("no key given");
  const mods: Modifier[] = [];
  for (const raw of parts.slice(0, -1)) {
    const mod = MOD_ALIASES[raw.toLowerCase()];
    if (!mod) throw new Error(`"${raw}" in "${input}" isn't ctrl, alt, shift or cmd`);
    if (!mods.includes(mod)) mods.push(mod);
  }
  const last = parts[parts.length - 1];
  const lower = last.toLowerCase();
  const asMod = MOD_ALIASES[lower];
  // a lone modifier ("shift") is a press of that key
  let key = asMod ? MOD_KEY[asMod] : (KEY_ALIASES[lower] ?? (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower) ? lower.toUpperCase() : last.length === 1 ? last : null));
  if (!key) throw new Error(`unknown key "${last}"`);
  // ctrl+C means ctrl+c; shift is its own modifier
  if (mods.length && key.length === 1) key = key.toLowerCase();
  return { mods, key };
}

/** X11 keysym for a normalized key name (xdotool and Orgo both take these). */
export function x11Key(key: string): string {
  const map: Record<string, string> = {
    Enter: "Return",
    Escape: "Escape",
    Tab: "Tab",
    Backspace: "BackSpace",
    Delete: "Delete",
    Space: "space",
    Up: "Up",
    Down: "Down",
    Left: "Left",
    Right: "Right",
    Home: "Home",
    End: "End",
    PageUp: "Prior",
    PageDown: "Next",
    Insert: "Insert",
    CapsLock: "Caps_Lock",
    Ctrl: "Control_L",
    Alt: "Alt_L",
    Shift: "Shift_L",
    Meta: "Super_L",
    "+": "plus",
    "-": "minus",
    ".": "period",
    ",": "comma",
    "/": "slash",
    "\\": "backslash",
    ";": "semicolon",
    "'": "apostrophe",
    "[": "bracketleft",
    "]": "bracketright",
    "`": "grave",
    "=": "equal",
  };
  return map[key] ?? key;
}

/** "ctrl+shift+t" as an X11 combo string: "ctrl+shift+t", with Super for meta. */
export function x11Combo(c: KeyCombo): string {
  return [...c.mods.map((m) => (m === "meta" ? "super" : m)), x11Key(c.key)].join("+");
}

// --- starting computers: what's worth trying again, and what went wrong in plain words ---------------

/**
 * Network hiccups that pass on their own: a DNS lookup that failed for a moment (EAI_AGAIN, the
 * usual one inside a VM engine), a reset or timed-out connection, a registry that was briefly busy.
 */
const TRANSIENT = [
  /EAI_AGAIN/,
  /ENOTFOUND/,
  /ETIMEDOUT|ESOCKETTIMEDOUT|ERR_SOCKET_TIMEOUT/,
  /ECONNRESET|ECONNREFUSED|ECONNABORTED|EPIPE/,
  /ENETUNREACH|EHOSTUNREACH|ENETDOWN/,
  /temporary failure in name resolution/i,
  /could not resolve host|name or service not known|no such host/i,
  /i\/o timeout|tls handshake timeout|context deadline exceeded/i,
  /connection (reset|refused|timed out)|network is unreachable|socket hang up/i,
  /unexpected EOF/i,
  /\b(429|502|503|504)\b|too many requests|service unavailable|bad gateway|gateway time-?out/i,
  /fetch failed|network ?error/i,
  /the device disconnected/i,
];

/** Is this error a network hiccup that's worth trying again after a moment? */
export function isTransientError(message: string | null | undefined): boolean {
  return !!message && TRANSIENT.some((p) => p.test(message));
}

/**
 * Run `fn`, and run it again after each of `delaysMs` while it fails with an error `retryable`
 * says is worth another go (network hiccups, by default). The last error is thrown.
 */
export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  opts: { delaysMs: readonly number[]; retryable?: (err: unknown) => boolean; onRetry?: (err: unknown, attempt: number, delayMs: number) => void; sleep?: (ms: number) => Promise<void> },
): Promise<T> {
  const retryable = opts.retryable ?? ((err: unknown) => isTransientError(err instanceof Error ? err.message : String(err)));
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      const delay = opts.delaysMs[attempt];
      if (delay === undefined || !retryable(err)) throw err;
      opts.onRetry?.(err, attempt + 1, delay);
      await sleep(delay);
    }
  }
}

/** Why a computer couldn't start, in a few plain words, from the raw error its device sent. */
export function computerProblem(raw: string | null | undefined): string {
  const t = raw ?? "";
  if (isTransientError(t)) return "Couldn't reach the internet while setting it up.";
  if (/no space left|disk (is )?full|ENOSPC/i.test(t)) return "Its device is out of disk space.";
  if (/out of memory|OOM|cannot allocate memory|exit code:? 137/i.test(t)) return "Its device ran out of memory.";
  if (/can't run VMs|not running|cannot connect to the docker daemon|is the docker daemon running|container system start|podman machine start/i.test(t)) return "The VM engine on its device isn't running.";
  if (/offline|isn't connected|disconnected/i.test(t)) return "Its device is offline.";
  if (/didn't come up|desktop didn't/i.test(t)) return "It started, but its screen didn't come up.";
  if (/orgo api key/i.test(t)) return "Add an Orgo API key in Settings first.";
  return "It couldn't start.";
}
