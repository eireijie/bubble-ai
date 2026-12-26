import path from "node:path";
import { holdsAppSettings } from "@bubble-ai/mcp/src/save-dirs.ts";

/** Said when a file that would run by itself is about to be changed from Bubble AI. */
export const RUNS_BY_ITSELF = "That file can run by itself on this device, at sign-in or when an app opens (hidden settings, Library, AppData, programs), so it isn't changed from Bubble AI. Someone at the device can change it, or an agent with full access that runs there can, with a command";

/** Folders in a home folder that hold programs, or what starts them. Hidden ones (.zshrc, .ssh, .config…) all count. */
const PROGRAMS = ["library", "appdata", "applications", "bin", "go/bin"];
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
  const at = parts.join("/");
  const under = (dir: string) => at === dir || at.startsWith(`${dir}/`);
  if (parts[0].startsWith(".") || holdsAppSettings(rel)) return true;
  if (CLOUD_DRIVES.some(under)) return false;
  // PowerShell reads its profile from Documents, wherever that is (OneDrive too)
  return PROGRAMS.some(under) || parts.some((p) => p === "powershell" || p === "windowspowershell" || p.endsWith(".app"));
}
