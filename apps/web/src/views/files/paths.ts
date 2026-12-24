/** Where the Files screen is, from its address, and how paths, dates and sizes are said. */
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import { fileKind } from "../../components/fileKind.ts";

export type Place =
  /** a folder or file of the drive; "" is the screen itself */
  | { kind: "drive"; path: string }
  | { kind: "trash" }
  /** what changed lately, wherever it is */
  | { kind: "recent" }
  | { kind: "storage"; id: string; path: string }
  | { kind: "computer"; id: string };

export function placeOf(path: string | null): Place {
  const parts = (path ?? "").split("/").filter(Boolean);
  if (parts[0] === "trash") return { kind: "trash" };
  if (parts[0] === "recent") return { kind: "recent" };
  if (parts[0] === "storage" && parts[1]) return { kind: "storage", id: parts[1], path: "/" + parts.slice(2).join("/") };
  if (parts[0] === "computer" && parts[1]) return { kind: "computer", id: parts[1] };
  return { kind: "drive", path: parts.join("/") };
}

const SPACES = ["shared", "people", "agents", "teams"];
/** The top folder a path is in: "shared", "people/usr_1". */
export function rootOf(path: string): string {
  const [space, owner] = path.split("/");
  return space === "shared" || !owner ? space : `${space}/${owner}`;
}
export const isRoot = (path: string) => path !== "" && rootOf(path) === path;
export const isDrivePath = (path: string) => SPACES.includes(path.split("/")[0]);
export const parentOf = (path: string) => (isRoot(path) ? "" : path.slice(0, path.lastIndexOf("/")));
export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export interface Who {
  meId?: string;
  members: { id: string; name: string }[];
  agents: { id: string; name: string; handle?: string }[];
  teams: { id: string; name: string }[];
}

/** What a top folder is called. */
export function rootName(root: string, who: Who): string {
  const [space, id] = root.split("/");
  if (space === "shared") return "Shared";
  if (space === "people") return id === who.meId ? "Only you" : (who.members.find((m) => m.id === id)?.name ?? "Someone");
  if (space === "agents") return who.agents.find((a) => a.id === id)?.name ?? "Removed agent";
  return who.teams.find((t) => t.id === id)?.name ?? "Removed team";
}

/** What a doc is called when its file ending would be in the way: in a rename box, in a sentence. */
export const isDocName = (name: string) => /\.(md|markdown)$/i.test(name);
export const displayName = (name: string) => (isDocName(name) && name.lastIndexOf(".") > 0 ? name.slice(0, name.lastIndexOf(".")) : name);

export interface Crumb {
  name: string;
  path: string;
}
export function crumbs(path: string, who: Who): Crumb[] {
  if (!path) return [];
  const root = rootOf(path);
  const rest = path === root ? [] : path.slice(root.length + 1).split("/");
  return [{ name: rootName(root, who), path: root }, ...rest.map((name, i) => ({ name, path: `${root}/${rest.slice(0, i + 1).join("/")}` }))];
}

/** A path the way an agent's file tools take it. */
export function agentPath(path: string, agentId: string, who: Who): string {
  const root = rootOf(path);
  const rest = path.slice(root.length);
  const [space, id] = root.split("/");
  if (space === "shared") return path;
  if (space === "people") return (id === who.meId ? "person" : root) + rest;
  if (space === "agents") {
    if (id === agentId) return `me${rest}`;
    const handle = who.agents.find((a) => a.id === id)?.handle;
    return (handle ? `agents/${handle}` : root) + rest;
  }
  const team = who.teams.find((t) => t.id === id)?.name;
  return (team ? `teams/${team}` : root) + rest;
}

export type EntryKind = "folder" | "doc" | "pdf" | "image" | "audio" | "video" | "csv" | "sheet" | "text" | "other";

export function kindOf(e: { kind: DriveEntry["kind"]; name: string }): EntryKind {
  if (e.kind === "folder") return "folder";
  if (isDocName(e.name)) return "doc";
  if (/\.(mp3|m4a|wav|ogg|oga|flac|aac)$/i.test(e.name)) return "audio";
  if (/\.(mp4|mov|m4v|webm|ogv)$/i.test(e.name)) return "video";
  if (/\.(csv|tsv)$/i.test(e.name)) return "csv";
  if (/\.(xlsx|xlsm)$/i.test(e.name)) return "sheet";
  const kind = fileKind(e.name);
  if (kind === "image" || /\.svg$/i.test(e.name)) return "image";
  return kind === "pdf" ? "pdf" : kind === "text" ? "text" : "other";
}

export function sizeLabel(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "";
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toFixed(1).replace(/\.0$/, "")} MB`;
  return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
}

export function folderSize(e: { items?: number; folders?: number }): string {
  if (e.items === undefined) return "";
  const word = e.folders ? "item" : "file";
  return `${e.items} ${word}${e.items === 1 ? "" : "s"}`;
}

/** "Now", "Today, 7:52 PM", "Yesterday", "Friday", "Dec 12", "Dec 12, 2025". */
export function whenLabel(iso: string | null | undefined, now = new Date(), clock?: "auto" | "12h" | "24h"): string {
  if (!iso) return "";
  const at = new Date(iso);
  const age = now.getTime() - at.getTime();
  if (age < 60_000) return "Now";
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days <= 0) return `Today, ${at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", ...(clock && clock !== "auto" ? { hourCycle: clock === "24h" ? "h23" : "h12" } : {}) })}`;
  if (days === 1) return "Yesterday";
  if (days < 7) return at.toLocaleDateString("en-US", { weekday: "long" });
  return at.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

/** The same, after who did it: "Atlas, 12:48 AM", "Fern, yesterday", "You, Saturday". */
export function whenWord(iso: string | null | undefined, now = new Date(), clock?: "auto" | "12h" | "24h"): string {
  const label = whenLabel(iso, now, clock);
  if (label.startsWith("Today, ")) return label.slice(7);
  return label === "Now" || label === "Yesterday" ? label.toLowerCase() : label;
}

export type SortBy = "name" | "changed" | "size";
export interface Sort {
  by: SortBy;
  /** the other way round: Z to A, oldest first, smallest first */
  down: boolean;
}

/** Folders first, whatever the order; then by the column picked. With none picked, the latest changed first (inOrder). */
export function sorted(entries: DriveEntry[], sort: Sort | null): DriveEntry[] {
  if (!sort) return inOrder(entries);
  const byName = (a: DriveEntry, b: DriveEntry) => a.name.localeCompare(b.name, undefined, { numeric: true });
  const value: Record<SortBy, (a: DriveEntry, b: DriveEntry) => number> = {
    name: byName,
    // newest and biggest first is the plain way round
    changed: (a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
    size: (a, b) => (b.size ?? b.items ?? 0) - (a.size ?? a.items ?? 0),
  };
  const turn = sort.down ? -1 : 1;
  return [...entries].sort((a, b) => Number(b.kind === "folder") - Number(a.kind === "folder") || turn * value[sort.by](a, b) || byName(a, b));
}

/** A name nothing in `taken` has: "Menu.md", "Menu (2).md". */
export function freeName(name: string, taken: string[]): string {
  const have = new Set(taken.map((t) => t.toLowerCase()));
  if (!have.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let n = 2; ; n++) if (!have.has(`${stem} (${n})${ext}`.toLowerCase())) return `${stem} (${n})${ext}`;
}

/** A name typed by a person, ready to be a file's: slashes can't be in one. */
export const cleanName = (name: string) => name.replace(/[/\\]+/g, "-").trim().replace(/\.+$/, "");

/** Where a picture or link written in a doc points, inside the drive; null when it points elsewhere. */
export function resolveIn(docPath: string, src: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:|^\/\/|^#/i.test(src)) return null;
  let decoded = src;
  try {
    decoded = decodeURIComponent(src);
  } catch {
    // a stray % is part of the name
  }
  const parts = src.startsWith("/") ? [] : parentOf(docPath).split("/").filter(Boolean);
  const given = decoded.split("/").filter((p) => p && p !== ".");
  for (const p of given) {
    if (p === "..") parts.pop();
    else parts.push(p);
  }
  const out = parts.join("/");
  return isDrivePath(out) ? out : null;
}

/** Rows of a CSV or TSV file, quotes understood; stops after `max` rows. */
export function parseCsv(text: string, delimiter = ",", max = 500): { rows: string[][]; cut: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === delimiter) (row.push(cell), (cell = ""));
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      if (rows.length >= max) return { rows, cut: i + 1 < text.length };
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return { rows, cut: false };
}

/** Folders first, by name; then files, the latest changed first. */
export function inOrder<T extends { kind: string; name: string; updatedAt: string | null }>(entries: T[]): T[] {
  return [...entries].sort((a, b) => Number(b.kind === "folder") - Number(a.kind === "folder") || (a.kind === "folder" ? 0 : (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}
