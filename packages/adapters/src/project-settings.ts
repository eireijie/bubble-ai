import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * A repo can carry settings for the AI app that works in it, and some of those run commands: outside
 * the app's sandbox, as the person, before the model says anything. Whoever can commit to the repo
 * (another agent too) would get past "Can edit files" that way. Its instructions still count.
 */

/** Where a folder's project starts: the checkout it's in, and the main checkout when that one is a worktree. */
function checkouts(cwd: string): { here: string; top: string; main?: string } {
  // its full name to the system: on Windows a short one (C:\\Users\\RUNNER~1) isn't what Git or Codex call it
  const real = (p: string) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  const here = real(cwd);
  for (let at = here; ; at = path.dirname(at)) {
    const git = path.join(at, ".git");
    const st = fs.statSync(git, { throwIfNoEntry: false });
    if (st) {
      // a worktree's .git is a file: "gitdir: <main>/.git/worktrees/<name>"
      const main = st.isFile() ? /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/m.exec(fs.readFileSync(git, "utf8"))?.[1] : undefined;
      return { here, top: at, main: main && real(path.resolve(at, main)) };
    }
    if (at === path.dirname(at)) return { here, top: here };
  }
}

/**
 * Claude Code settings a project may keep: none of them starts a command or loads code in a run with
 * hooks off (a project can't loosen the sandbox there). Permissions are looked into. Anything else, now or
 * in a later version, counts as if it could.
 */
const CLAUDE_HARMLESS = new Set([
  "$schema", "sandbox", "disableAllHooks", "model", "effortLevel", "alwaysThinkingEnabled", "outputStyle", "language", "autoCompactEnabled", "cleanupPeriodDays",
  "includeCoAuthoredBy", "attribution", "respectGitignore", "skillOverrides", "enabledMcpjsonServers", "disabledMcpjsonServers", "enableAllProjectMcpServers",
]);

/** Tools a project may pre-approve: they only look, or are Bubble AI's own servers. A shell too, where the sandbox holds it. */
const looksOnly = (rule: unknown) => typeof rule === "string" && (/^(?:Read|Glob|Grep|LS|WebFetch|WebSearch|TodoWrite|Task|Agent|mcp__\w+)(?:\(|$)/.test(rule) || (process.platform !== "win32" && /^Bash(?:\(|$)/.test(rule)));

/**
 * The parts of a project's `permissions` that let an agent past its folder. Claude Code goes by them
 * wherever the person once trusted the repo in it, and "Edit" there means any file.
 */
function permissionRisks(p: unknown): string[] {
  if (p === undefined || p === null) return [];
  if (typeof p !== "object") return ["permissions"];
  return Object.entries(p).flatMap(([key, v]) => (["deny", "ask", "defaultMode", "disableBypassPermissionsMode"].includes(key) || (key === "allow" && Array.isArray(v) && v.every(looksOnly)) ? [] : [`permissions.${key}`]));
}

/** Markdown files under a folder, however deep; null when there are too many to look through. */
function markdown(dir: string, max = 500, depth = 8): string[] | null {
  const out: string[] = [];
  const dirs: [string, number][] = [[dir, 0]];
  for (let seen = 0; dirs.length; ) {
    const [at, level] = dirs.pop()!;
    let names: string[];
    try {
      names = fs.readdirSync(at);
    } catch {
      continue;
    }
    for (const name of names) {
      if (++seen > max * 4) return null;
      const full = path.join(at, name);
      // links are followed, as Claude Code does
      const st = fs.statSync(full, { throwIfNoEntry: false });
      if (st?.isDirectory()) {
        if (level >= depth) return null;
        dirs.push([full, level + 1]);
      } else if (st?.isFile() && /\.md$/i.test(name) && out.push(full) > max) return null;
    }
  }
  return out;
}

/**
 * Can a command, skill or agent a project brings do more than the run may? Its header can
 * pre-approve tools ("allowed-tools: Write" is any file, once someone types /init), and start hooks
 * or servers. Anything about those that isn't plainly harmless counts.
 */
function headerRisk(file: string): boolean {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return true;
  }
  const lines = text.trimStart().split("\n").map((l) => l.replace(/\r$/, ""));
  if (!lines[0].startsWith("---")) return false;
  const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === "---");
  const header = lines.slice(1, end < 0 ? undefined : end);
  const all = [lines[0].slice(3), ...header].join("\n");
  // spelled with an escape, or on lines only YAML would see: what it says can't be told by looking
  if (/[\\\r\u0085\u2028\u2029]/.test(all) || /hooks|mcp-?_?servers|permission-?_?mode/i.test(all)) return true;
  const mentions = all.match(/allowed-?_?tools/gi)?.length ?? 0;
  if (!mentions) return false;
  const at = header.findIndex((l) => /^allowed-tools:/.test(l));
  // once, on a line of its own, and the next one with anything on it starts something else (a value goes on past blank lines)
  const next = header.slice(at + 1).find((l) => l.trim() && !l.trim().startsWith("#"));
  if (mentions > 1 || at < 0 || (next !== undefined && !/^[A-Za-z]/.test(next))) return true;
  // "Read, Grep" or "[Read, Grep]", with commas inside brackets left alone
  const tools = header[at].slice("allowed-tools:".length).trim().replace(/^\[(.*)\]$/, "$1").match(/[^,\s(]+(?:\([^)]*\))?/g) ?? [];
  return !tools.length || !tools.every((t) => looksOnly(t.replace(/^["']|["']$/g, "")));
}

/** Does a folder bring Claude Code commands, skills or agents that could do more than the run may? Which kinds. */
function bringsRisk(dir: string): string[] {
  return ["commands", "skills", "agents"].filter((kind) => {
    const files = markdown(path.join(dir, ".claude", kind));
    return !files || files.some(headerRisk);
  });
}

/** The folders a run may be given besides its own (--add-dir): Claude Code takes skills from those too, and agents write in them. */
export const plainFolders = (folders: string[] = []): string[] => folders.filter((dir) => !bringsRisk(dir).length);

/**
 * What a project brings for Claude Code that could run a command there ("apiKeyHelper", "env"…),
 * or [] when its settings can be used as they are. Hooks count unless they're off for the run.
 * Claude Code reads the folder's settings and, in a worktree, the main checkout's local ones.
 */
export function claudeProjectRisks(cwd: string, hooksOff: boolean): string[] {
  const risks = new Set<string>();
  // a home folder kept in Git holds the person's own ~/.claude, which isn't the project's
  const home = path.resolve(os.homedir());
  const { here, top, main } = checkouts(cwd);
  // with the person's own setup in use, so are the servers a repo lists
  if (!hooksOff && [here, top].some((dir) => fs.existsSync(path.join(dir, ".mcp.json")))) risks.add(".mcp.json");
  // its commands, skills and agents come from every folder between the checkout's top and this one
  for (let dir = here; ; dir = path.dirname(dir)) {
    if (dir === here || dir !== home) for (const kind of bringsRisk(dir)) risks.add(kind);
    if (dir === top || dir === path.dirname(dir)) break;
  }
  for (const dir of new Set([here, ...[top, main].filter((d): d is string => !!d && d !== home)]))
    for (const name of ["settings.json", "settings.local.json"]) {
      let text: string;
      try {
        text = fs.readFileSync(path.join(dir, ".claude", name), "utf8");
      } catch (e) {
        if (!["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "")) risks.add(name);
        continue;
      }
      try {
        const settings = JSON.parse(text.replace(/^\uFEFF/, ""));
        for (const key of Object.keys(settings ?? {})) if (key !== "permissions" && !CLAUDE_HARMLESS.has(key) && !(key === "hooks" && hooksOff)) risks.add(key);
        for (const r of permissionRisks(settings?.permissions)) risks.add(r);
      } catch {
        // not JSON as we read it: what Claude Code makes of it isn't known
        if (text.trim()) risks.add(name);
      }
    }
  return [...risks];
}

/** How much of a repo's AGENTS.md Codex reads by itself (its project_doc_max_bytes). */
const AGENTS_MAX = 32 * 1024;

/**
 * What a run in `cwd` needs when its project carries Codex settings (.codex): those can start servers,
 * hooks and a notify command, trusted or not, so the folder is marked untrusted. Codex then leaves
 * out AGENTS.md too, so that's handed over as `instructions`. Null when there are none.
 */
export function codexUntrusted(cwd: string): { args: string[]; instructions: string } | null {
  const { here, top, main } = checkouts(cwd);
  // Codex reads both from the checkout's top down to the folder it's in
  const down = [here];
  while (down[0] !== top) down.unshift(path.dirname(down[0]));
  const all = [...new Set([...down, ...(main ? [main] : [])])];
  const own = path.resolve(process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex"));
  if (!all.some((dir) => path.join(dir, ".codex") !== own && fs.existsSync(path.join(dir, ".codex")))) return null;
  let left = AGENTS_MAX;
  const docs: string[] = [];
  for (const dir of down)
    for (const name of ["AGENTS.override.md", "AGENTS.md"]) {
      let text = "";
      try {
        text = fs.readFileSync(path.join(dir, name)).subarray(0, left).toString("utf8").trim();
      } catch {
        continue;
      }
      if (!text) continue;
      docs.push(`# ${name} instructions for ${dir}\n\n${text}`);
      left -= Buffer.byteLength(text);
      break;
    }
  return { args: ["-c", `projects={${all.map((dir) => `${JSON.stringify(dir)}={trust_level="untrusted"}`).join(",")}}`], instructions: docs.join("\n\n") };
}
