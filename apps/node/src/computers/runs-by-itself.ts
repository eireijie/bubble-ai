import fs from "node:fs/promises";
import path from "node:path";
import { holdsAppSettings } from "@bubble-ai/mcp/src/save-dirs.ts";
import { REPO_ROOT } from "@bubble-ai/update";

/** Said when a file that would run by itself is about to be changed from Bubble AI. */
export const RUNS_BY_ITSELF = "That file can run by itself on this device, at sign-in or when an app opens (hidden settings, Library, AppData, programs), so it isn't changed from Bubble AI. Someone at the device can change it, or an agent with full access that runs there can, with a command";

/** Bubble AI's own folder in a home folder: the device's (now, the beta's, and by its old names). */
export const STATE_DIRS = [".bubble-ai", ".bubble-beta", ".wisp", ".warren"];

/**
 * Whether a path (relative to one of Bubble AI's own folders) is an agent's work and not Bubble AI's:
 * the agents' working folders, and the files folder of a computer hosted here. Not the settings an
 * AI app or Git reads there: a hook in them would run outside the agent's limits.
 */
export function agentsWork(rel: string): boolean {
  if (holdsAppSettings(rel)) return false;
  const [top, name, third] = rel.split(path.sep);
  if (!name || name.startsWith(".")) return false;
  return top === "agents" || (top === "computers" && third === "files");
}

/** Folders in a home folder that hold programs, or what starts them. Hidden ones (.zshrc, .ssh, .config…) all count. */
const PROGRAMS = ["bubble-ai", "library", "appdata", "applications", "bin", "go/bin", "scoop", "google-cloud-sdk", "miniconda3", "anaconda3", "miniforge3", "mambaforge", "micromamba", "vimfiles"];
/** What's a person's own files in there all the same: iCloud Drive, Dropbox, Google Drive and the like. */
const CLOUD_DRIVES = ["library/mobile documents", "library/cloudstorage"];

/**
 * Would a file here run without anyone starting it, or change what does? `rel` is relative to the home
 * folder. One written there runs as the person at their next sign-in or terminal, past anything
 * decided here, so nobody changes one from Bubble AI: not an agent, not a signed-in browser. A rule
 * for whole places rather than a list of names, because every shell, editor and AI app has its own.
 */
export function runsByItself(rel: string): boolean {
  const parts = rel.split(path.sep).filter(Boolean).map((p) => p.toLowerCase());
  if (!parts.length) return false;
  if (STATE_DIRS.includes(parts[0])) return !agentsWork(rel.split(path.sep).filter(Boolean).slice(1).join(path.sep));
  const at = parts.join("/");
  const under = (dir: string) => at === dir || at.startsWith(`${dir}/`);
  if (parts[0].startsWith(".") || holdsAppSettings(rel)) return true;
  if (CLOUD_DRIVES.some(under)) return false;
  // Vim's settings on Windows; PowerShell reads its profile from Documents, wherever that is (OneDrive too)
  return PROGRAMS.some(under) || /^_(?:g?vimrc|netrc)$/.test(parts[0]) || parts.some((p) => p === "powershell" || p === "windowspowershell" || p.endsWith(".app"));
}

/** Where links in the places above lead (dotfiles kept in a folder of their own): the same files by another name. */
async function linkedFrom(home: string): Promise<string[]> {
  const places = ["", ".config", ".local/bin", "bin", ".ssh", ".claude", ".codex", "Library/LaunchAgents", ".config/autostart", ".config/systemd/user", ".config/fish"];
  const found = await Promise.all(
    places.map(async (place) => {
      const dir = path.join(home, place);
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      const links = entries.filter((e) => e.isSymbolicLink() && runsByItself(path.join(place, e.name)));
      return Promise.all(links.map((e) => fs.realpath(path.join(dir, e.name)).catch(() => null)));
    }),
  );
  return found.flat().filter((p): p is string => !!p);
}

/**
 * May this file be changed from Bubble AI? `asked` is the path as it was given and `real` where it
 * leads: both have to be fine, and so does what the person's own startup files link to. Bubble AI's
 * code counts too, where it runs from a folder in the home folder.
 */
export async function mayChange(home: string, asked: string, real: string): Promise<boolean> {
  const homeReal = await fs.realpath(home).catch(() => home);
  // most Macs and every Windows PC ignore case
  const same = (p: string) => (process.platform === "linux" ? p : p.toLowerCase());
  const inside = (p: string, dir: string) => {
    const rel = path.relative(same(dir), same(p));
    return !rel || (rel.split(path.sep)[0] !== ".." && !path.isAbsolute(rel));
  };
  for (const [dir, p] of [[home, asked], [homeReal, asked], [homeReal, real]]) if (inside(p, dir) && runsByItself(path.relative(same(dir), same(p)))) return false;
  if (inside(real, await fs.realpath(REPO_ROOT).catch(() => REPO_ROOT))) return false;
  return !(await linkedFrom(homeReal)).some((p) => inside(real, p));
}
