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
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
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
 * hooks off (permissions and sandbox can't be loosened from a project there). Anything else, now or
 * in a later version, counts as if it could.
 */
const CLAUDE_HARMLESS = new Set([
  "$schema", "permissions", "sandbox", "disableAllHooks", "model", "effortLevel", "alwaysThinkingEnabled", "outputStyle", "language", "autoCompactEnabled", "cleanupPeriodDays",
  "includeCoAuthoredBy", "attribution", "respectGitignore", "skillOverrides", "enabledMcpjsonServers", "disabledMcpjsonServers", "enableAllProjectMcpServers",
]);

/**
 * What in a project's own Claude Code settings could run a command there ("apiKeyHelper", "env"…),
 * or [] when its settings can be used as they are. Hooks count unless they're off for the run.
 * Claude Code reads the folder's settings and, in a worktree, the main checkout's local ones.
 */
export function claudeProjectRisks(cwd: string, hooksOff: boolean): string[] {
  const risks = new Set<string>();
  // a home folder kept in Git holds the person's own ~/.claude, which isn't the project's
  const home = path.resolve(os.homedir());
  const { here, top, main } = checkouts(cwd);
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
        for (const key of Object.keys(settings ?? {})) if (!CLAUDE_HARMLESS.has(key) && !(key === "hooks" && hooksOff)) risks.add(key);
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
