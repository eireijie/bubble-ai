/**
 * The drive: a workspace's own folders of files, docs and PDFs. It has four kinds of top folder:
 * shared/ (everyone), people/<id> (one person), agents/<id> (one agent) and teams/<id> (one team
 * chat). Who may open which follows the memory rules (access.ts); the differences from memory are
 * here, in driveRules.
 */

import { MEMORY_LEVELS, accessChecker, builtinRules, personDir, type AccessRule, type MemoryLevel, type Viewer } from "./access.ts";
import type { Actor } from "./types.ts";

export type DriveSpace = "shared" | "people" | "agents" | "teams";

export interface DriveEntry {
  /** stable across renames and moves; top folders (shared/, a person's, ...) have none */
  id: string | null;
  /** "shared/Clients/notes.md" */
  path: string;
  /** the file or folder's name; for a top folder, who or what it belongs to */
  name: string;
  kind: "file" | "folder";
  size: number | null;
  mime: string | null;
  /** goes up with every change to a file's content; send it back as ifVersion */
  version: number | null;
  createdAt: string | null;
  updatedAt: string | null;
  updatedBy: Actor | null;
  /** what the person or agent asking may do with it */
  access: "read" | "edit";
  /** folders, when listed: what's directly inside, and how many of those are folders */
  items?: number;
  folders?: number;
}

/** Who can open a top folder, and everything in it. */
export interface DriveAccess {
  root: string;
  people: { id: string; level: "read" | "edit" }[];
  agents: { id: string; level: "read" | "edit" }[];
}

export interface DriveTrashEntry {
  id: string;
  /** where it was */
  path: string;
  name: string;
  kind: "file" | "folder";
  size: number | null;
  trashedAt: string;
  trashedBy: Actor;
}

export interface DriveVersion {
  version: number;
  size: number;
  mime: string;
  at: string;
  by: Actor;
  /** kept past the last 20: the copy from before a PDF was first edited */
  kept: boolean;
}

/** One place this person can browse, and where to ask for what's in it. */
export interface DrivePlace {
  kind: "drive" | "storage" | "computer";
  id: string;
  name: string;
  /** the existing endpoint that lists it */
  list: string;
  access: "read" | "edit";
  /** computers: whether its device is connected right now */
  online?: boolean;
}

/** One page of a PDF as it's shown: width and height in points after its rotation. */
export interface PdfPageInfo {
  page: number;
  width: number;
  height: number;
  rotation: number;
}

export interface PdfFieldInfo {
  name: string;
  type: "text" | "checkbox" | "radio" | "dropdown" | "list" | "signature" | "button" | "other";
  value: string | boolean | string[] | null;
  options?: string[];
  readOnly: boolean;
}

/** How many versions of a file are kept (plus any pinned originals). */
export const DRIVE_VERSIONS = 20;
/** The biggest single file, the same as any other upload. */
export const MAX_DRIVE_BYTES = 100 * 1024 * 1024;
/** The biggest text file that can be read, saved or edited as text. */
export const MAX_DOC_CHARS = 2_000_000;

export class DrivePathError extends Error {}

export const MAX_DRIVE_NAME = 200;
const MAX_DEPTH = 32;
// control characters, path separators and the invisible marks that reverse or hide text
const BAD_IN_NAME = /[\u0000-\u001f\u007f-\u009f/\\\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;

/** One file or folder name, ready to keep; anything odd is refused rather than quietly changed. */
export function driveName(input: string): string {
  const name = String(input ?? "").normalize("NFC").trim();
  if (!name) throw new DrivePathError("Give it a name.");
  if (BAD_IN_NAME.test(name) || /\p{Cs}/u.test(name)) throw new DrivePathError("A name can't contain slashes or hidden characters.");
  if (name === "." || name === ".." || name.endsWith(".")) throw new DrivePathError("A name can't be or end with a dot.");
  if (name.length > MAX_DRIVE_NAME || new TextEncoder().encode(name).length > 255) throw new DrivePathError("That name is too long.");
  return name;
}

/** A path as its names: "/shared//a/b" is ["shared","a","b"]; "." and ".." are refused. */
export function drivePath(input: string): string[] {
  const parts = String(input ?? "").split("/").filter((p) => p !== "");
  if (parts.length > MAX_DEPTH) throw new DrivePathError("That path is too deep.");
  return parts.map(driveName);
}

/** How paths are compared: two names that differ only by capitals are the same file. */
export const driveKey = (path: string) => path.normalize("NFC").toLowerCase();

export interface DriveShape {
  agents: { id: string }[];
  people: { id: string }[];
  teams: {
    id: string;
    name: string;
    /** agents the team reports to */
    above: string[];
    /** a private team chat: only these people (and owners) may open its folder; null = everyone */
    onlyPeople: string[] | null;
  }[];
}

/**
 * The memory defaults, applied to the drive's folders, with three differences: a person's folder is
 * not open to every agent (only to one working for them), a private team chat's folder is closed to
 * people outside the chat, and memory's stored sharing rules don't apply.
 */
export function driveRules(shape: DriveShape, agentWorkingFor: { agentId: string; userId: string } | null = null): AccessRule[] {
  const rules = builtinRules({
    agents: shape.agents,
    people: shape.people,
    teams: shape.teams.map((t) => ({ name: t.name, folder: `teams/${t.id}`, above: t.above })),
  }).filter((r) => !(r.subject.kind === "all_agents" && r.path.startsWith("people/")));
  if (agentWorkingFor) rules.push({ path: personDir(agentWorkingFor.userId), subject: { kind: "agent", id: agentWorkingFor.agentId }, level: "edit", builtin: true });
  for (const t of shape.teams) {
    if (!t.onlyPeople) continue;
    rules.push({ path: `teams/${t.id}`, subject: { kind: "members" }, level: "none", builtin: true });
    for (const id of t.onlyPeople) rules.push({ path: `teams/${t.id}`, subject: { kind: "user", id }, level: "edit", builtin: true });
  }
  return rules;
}

/**
 * What this viewer may do in a top folder. An agent working for a person gets no more than that
 * person has there.
 */
export function driveChecker(viewer: Viewer, rules: AccessRule[], workingFor: Viewer | null = null): (root: string) => MemoryLevel {
  const own = accessChecker(viewer, rules);
  const theirs = workingFor ? accessChecker(workingFor, rules) : null;
  return (root) => {
    const a = own(root).level;
    if (!theirs) return a;
    const b = theirs(root).level;
    return MEMORY_LEVELS.indexOf(a) <= MEMORY_LEVELS.indexOf(b) ? a : b;
  };
}
