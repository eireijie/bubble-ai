import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { withDetails } from "@bubble-ai/core";
import { prefixBin } from "./npm.ts";
import { UV_RELEASE, installRelease } from "./release-install.ts";

/**
 * Harnesses that are Python tools (Mistral Vibe): the device puts a pinned uv in Bubble AI's harness
 * folder (installRelease, checked against GitHub's hash), then `uv tool install <pkg>==<version>`
 * with everything uv makes (the tool, the Python it runs on, uv's cache) kept in that same folder,
 * so nothing lands in the person's own Python or ~/.local.
 */
export function uvEnv(prefix: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...base,
    UV_TOOL_DIR: path.join(prefix, "uv", "tools"),
    UV_TOOL_BIN_DIR: prefixBin(prefix),
    UV_PYTHON_INSTALL_DIR: path.join(prefix, "uv", "python"),
    UV_CACHE_DIR: path.join(prefix, "uv", "cache"),
    UV_NO_MODIFY_PATH: "1",
  };
}

export async function installUvTool(o: { prefix: string; pkg: string; label: string; device: string; timeoutMs?: number }): Promise<string> {
  const bin = prefixBin(o.prefix);
  const uv = path.join(bin, process.platform === "win32" ? "uv.exe" : "uv");
  if (!fs.existsSync(uv)) await installRelease(UV_RELEASE, { dest: bin, device: o.device });
  const args = ["tool", "install", "--force", "--managed-python", o.pkg];
  const out = await new Promise<{ code: number | null; text: string }>((resolve) => {
    const child = spawn(uv, args, { stdio: ["ignore", "pipe", "pipe"], env: uvEnv(o.prefix), windowsHide: true });
    let text = "";
    child.stdout.on("data", (d) => (text = (text + d).slice(-8000)));
    child.stderr.on("data", (d) => (text = (text + d).slice(-8000)));
    const timer = setTimeout(() => child.kill("SIGKILL"), o.timeoutMs ?? 15 * 60_000);
    child.on("error", (e) => (clearTimeout(timer), resolve({ code: -1, text: e.message })));
    child.on("close", (code) => (clearTimeout(timer), resolve({ code, text })));
  });
  if (out.code === 0) return out.text.trim().split("\n").slice(-3).join("\n");
  const log = `uv ${args.join(" ")}\n${out.code === null ? "(stopped: it took too long)\n" : ""}${out.text.trim()}`;
  const why = out.code === null ? `${o.label} took too long to install.` : /network|connect|dns|timed out/i.test(out.text) ? `Couldn't download ${o.label} on ${o.device}. Check its internet and try again.` : `${o.label} didn't install on ${o.device}.`;
  throw new Error(withDetails(why, log));
}
