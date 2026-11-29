import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEVICE_TEXT_MAX, type DeviceListing, type DeviceSearch, type DeviceText } from "@bubble-ai/core";
import { ActionError, has } from "./driver.ts";
import { insideHome } from "./transfer.ts";

/**
 * A person's own device used by an agent elsewhere, as if it ran there: list, read, write, edit and
 * search the files in its home folder. Commands go through the device's `run` (full access only).
 */
export interface DeviceFiles {
  list(folder?: string): Promise<DeviceListing>;
  read(file: string, offset?: number, limit?: number): Promise<DeviceText>;
  write(file: string, content: string): Promise<{ path: string; bytes: number }>;
  edit(file: string, find: string, replace: string, all?: boolean): Promise<{ path: string; replaced: number }>;
  search(query: string, by: "name" | "content", folder?: string, limit?: number): Promise<DeviceSearch>;
}

/** The most entries a listing returns. */
const LIST_MAX = 500;
/** Lines a read returns when it doesn't say. */
const READ_LINES = 400;
/** The biggest file read at all (its lines are then sliced). */
const READ_FILE_MAX = 20 * 1024 * 1024;
/** How long a search may take before it returns what it found so far. */
const SEARCH_MS = 25_000;
/** Folders a search never goes into below where it starts (huge, and never what people mean). */
const SKIP_DIRS = new Set([".git", "node_modules", ".Trash", ".cache", ...(process.platform === "darwin" ? ["Library"] : process.platform === "win32" ? ["AppData"] : [])]);

export interface DeviceFilesOptions {
  /** is this program on the PATH? (tests turn tools off to reach the fallbacks) */
  has?: (bin: string) => Promise<boolean>;
  platform?: NodeJS.Platform;
  searchMs?: number;
}

export function deviceFiles(home = os.homedir(), opts: DeviceFilesOptions = {}): DeviceFiles {
  const inside = (p: string, mustExist = true) => insideHome(home, p, mustExist);
  const tool = opts.has ?? has;
  const platform = opts.platform ?? process.platform;
  const searchMs = opts.searchMs ?? SEARCH_MS;

  const readText = async (p: string): Promise<string> => {
    const st = await fs.stat(p).catch(() => null);
    if (!st) throw new ActionError(`There is no ${path.basename(p)} here`);
    if (!st.isFile()) throw new ActionError(`${p} is a folder; use device_list for it`);
    if (st.size > READ_FILE_MAX) throw new ActionError(`${p} is ${Math.round(st.size / 1024 / 1024)} MB, too big to read here; use device_run (head, tail, grep) on it`);
    const buf = await fs.readFile(p);
    if (buf.subarray(0, 8192).includes(0)) throw new ActionError(`${p} isn't a text file (${Math.round(buf.length / 1024)} KB)`);
    return buf.toString("utf8");
  };

  return {
    async list(folder) {
      const dir = await inside(folder ?? "~");
      const names = await fs.readdir(dir).catch(() => {
        throw new ActionError(`Can't open ${dir}`);
      });
      const entries: DeviceListing["entries"] = [];
      for (const name of names.slice(0, LIST_MAX)) {
        const st = await fs.stat(path.join(dir, name)).catch(() => null);
        if (!st) continue;
        entries.push({ name, dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, modified: st.mtime.toISOString() });
      }
      entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
      return { path: dir, entries, more: Math.max(0, names.length - LIST_MAX) };
    },

    async read(file, offset = 1, limit = READ_LINES) {
      const p = await inside(file);
      const all = (await readText(p)).split("\n");
      const from = Math.min(offset, Math.max(1, all.length));
      let picked = all.slice(from - 1, from - 1 + limit);
      let text = picked.join("\n");
      if (text.length > DEVICE_TEXT_MAX) {
        // a few very long lines: cut at whole lines that fit
        let size = 0;
        const keep = picked.findIndex((l) => (size += l.length + 1) > DEVICE_TEXT_MAX);
        picked = picked.slice(0, Math.max(1, keep));
        text = picked.join("\n").slice(0, DEVICE_TEXT_MAX);
      }
      return { path: p, text, from, lines: all.length, truncated: from - 1 + picked.length < all.length };
    },

    async write(file, content) {
      const p = await inside(file, false);
      const st = await fs.stat(p).catch(() => null);
      if (st?.isDirectory()) throw new ActionError(`${p} is a folder`);
      await fs.mkdir(path.dirname(p), { recursive: true });
      await fs.writeFile(p, content, "utf8");
      return { path: p, bytes: Buffer.byteLength(content) };
    },

    async edit(file, find, replace, all = false) {
      const p = await inside(file);
      const text = await readText(p);
      const count = text.split(find).length - 1;
      if (!count) throw new ActionError(`That text isn't in ${p}. Read the file again and copy it exactly`);
      if (count > 1 && !all) throw new ActionError(`That text is in ${p} ${count} times. Give more of the text around it, or set all to replace every one`);
      await fs.writeFile(p, all ? text.split(find).join(replace) : text.replace(find, () => replace), "utf8");
      return { path: p, replaced: all ? count : 1 };
    },

    async search(query, by, folder, limit = 100) {
      const root = await inside(folder ?? "~");
      const glob = /[*?[]/.test(query);
      const skip = [...SKIP_DIRS];
      const found = (matches: DeviceSearch["matches"], truncated: boolean, via: string): DeviceSearch => ({ root, matches: matches.slice(0, limit), truncated: truncated || matches.length > limit, via });

      if (by === "name") {
        if (await tool("rg")) {
          const r = await lines("rg", ["--files", "--hidden", "--no-messages", ...skip.flatMap((d) => ["-g", `!${d}`]), "--iglob", glob ? query : `*${query}*`, root], limit + 1, searchMs);
          return found(r.lines.map((l) => ({ path: l })), r.cut, "rg");
        }
        // Spotlight finds a name in a moment, but only part of one (no globs), and only where it indexes
        if (platform === "darwin" && !glob) {
          const r = await lines("mdfind", ["-onlyin", root, "-name", query], limit + 1, searchMs);
          if (r.lines.length) return found(r.lines.map((l) => ({ path: l })), r.cut, "mdfind");
        }
        if (platform !== "win32") {
          const prune = skip.flatMap((d, i) => [...(i ? ["-o"] : []), "-name", d]);
          const r = await lines("find", [root, "(", ...prune, ")", "-prune", "-o", "-iname", glob ? query : `*${query}*`, "-print"], limit + 1, searchMs);
          return found(r.lines.filter((l) => l !== root).map((l) => ({ path: l })), r.cut, "find");
        }
        const pattern = nameMatcher(query);
        const r = await walk(root, searchMs, limit + 1, async (p, name) => (pattern(name) ? [{ path: p }] : []));
        return found(r.matches, r.cut, "walk");
      }

      // by what's in the files: each match is a line, at most a few a file
      if (await tool("rg")) {
        const r = await lines("rg", ["--line-number", "--null", "--fixed-strings", "--smart-case", "--hidden", "--no-messages", "--max-count", "3", "--max-columns", "300", "--max-columns-preview", ...skip.flatMap((d) => ["-g", `!${d}`]), "--", query, root], limit + 1, searchMs);
        return found(r.lines.map(lineMatch), r.cut, "rg");
      }
      if (platform === "darwin") {
        const r = await lines("mdfind", ["-onlyin", root, query], limit + 1, searchMs);
        if (r.lines.length) return found(r.lines.map((l) => ({ path: l })), r.cut, "mdfind");
      }
      if (platform !== "win32") {
        const r = await lines("grep", ["-rIn", "--null", "-F", "-i", "-m", "3", ...skip.map((d) => `--exclude-dir=${d}`), "--", query, root], limit + 1, searchMs);
        return found(r.lines.map(lineMatch), r.cut, "grep");
      }
      const want = query.toLowerCase();
      const r = await walk(root, searchMs, limit + 1, async (p) => {
        const st = await fs.stat(p).catch(() => null);
        if (!st || st.size > 2 * 1024 * 1024) return [];
        const buf = await fs.readFile(p).catch(() => null);
        if (!buf || buf.subarray(0, 8192).includes(0)) return [];
        const out: DeviceSearch["matches"] = [];
        const ls = buf.toString("utf8").split("\n");
        for (let i = 0; i < ls.length && out.length < 3; i++) if (ls[i].toLowerCase().includes(want)) out.push({ path: p, line: i + 1, text: ls[i].trim().slice(0, 300) });
        return out;
      });
      return found(r.matches, r.cut, "walk");
    },
  };
}

/** "path\0line:text" from rg or grep with --null. */
function lineMatch(l: string): DeviceSearch["matches"][number] {
  const nul = l.indexOf("\0");
  if (nul < 0) return { path: l };
  const rest = l.slice(nul + 1);
  const colon = rest.indexOf(":");
  return { path: l.slice(0, nul), line: Number(rest.slice(0, colon)) || undefined, text: rest.slice(colon + 1).trim().slice(0, 300) };
}

/** A glob ("*.pdf", "report-??.txt") or part of a name, as a case-insensitive test of a file name. */
export function nameMatcher(query: string): (name: string) => boolean {
  if (!/[*?[]/.test(query)) {
    const want = query.toLowerCase();
    return (name) => name.toLowerCase().includes(want);
  }
  let re = "";
  for (let i = 0; i < query.length; i++) {
    const ch = query[i];
    if (ch === "*") re += ".*";
    else if (ch === "?") re += ".";
    else if (ch === "[") {
      const end = query.indexOf("]", i + 1);
      if (end < 0) re += "\\[";
      else {
        re += `[${query.slice(i + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\")}]`;
        i = end;
      }
    } else re += ch.replace(/[.+^${}()|\\\]]/g, "\\$&");
  }
  const rx = new RegExp(`^${re}$`, "i");
  return (name) => rx.test(name);
}

/**
 * Run a program and keep its first `max` lines of output, stopping it once it has them or `ms`
 * passed. A program that isn't there, or fails, just gives what it printed.
 */
export function lines(cmd: string, args: string[], max: number, ms: number): Promise<{ lines: string[]; cut: boolean }> {
  return new Promise((resolve) => {
    const out: string[] = [];
    let rest = "";
    let cut = false;
    let done = false;
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"] });
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (rest && out.length < max) out.push(rest);
      resolve({ lines: out.filter(Boolean), cut });
    };
    const timer = setTimeout(() => {
      cut = true;
      child.kill("SIGKILL");
      finish();
    }, ms);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      const parts = (rest + chunk).split("\n");
      rest = parts.pop() ?? "";
      for (const p of parts) {
        if (out.length >= max) {
          cut = true;
          child.kill("SIGKILL");
          rest = "";
          return finish();
        }
        out.push(p);
      }
    });
    child.on("error", () => finish());
    child.on("close", () => finish());
  });
}

/** Go through the files under `root` (not into SKIP_DIRS), collecting what `match` returns, within `ms`. */
async function walk(root: string, ms: number, max: number, match: (p: string, name: string) => Promise<DeviceSearch["matches"]>): Promise<{ matches: DeviceSearch["matches"]; cut: boolean }> {
  const end = Date.now() + ms;
  const matches: DeviceSearch["matches"] = [];
  const queue = [root];
  while (queue.length) {
    if (Date.now() > end || matches.length >= max) return { matches, cut: true };
    const dir = queue.shift()!;
    const items = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const it of items) {
      const p = path.join(dir, it.name);
      if (it.isDirectory()) {
        if (!SKIP_DIRS.has(it.name)) queue.push(p);
        continue;
      }
      if (!it.isFile()) continue;
      matches.push(...(await match(p, it.name)));
      if (matches.length >= max) return { matches, cut: true };
    }
  }
  return { matches, cut: false };
}
