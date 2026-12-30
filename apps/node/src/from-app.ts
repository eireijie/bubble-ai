// The CLI as run by the desktop app's `bubble-ai` command (apps/desktop/src/commands.cjs sets BUBBLE_FROM_APP and
// BUBBLE_APP_LOGS). That app already runs the server and this computer, keeps itself running and updates itself.
import fs from "node:fs";
import path from "node:path";
import { channel } from "@bubble-ai/core";

export const fromApp = () => process.env.BUBBLE_FROM_APP === "1";
export const appName = () => (channel().beta ? "Bubble Beta" : "Bubble AI");

export const APP_NOTE = () => `The ${appName()} app runs the server and this computer itself, so join, hub start, node start,
service install and update are done in the app.
`;

/** For what mustn't be done from a terminal beside the app: what to do in it instead, and how to exit. Otherwise null. */
export function appInstead(cmd: string | undefined, sub: string | undefined, check = false): { say: string; code: number } | null {
  if (!fromApp()) return null;
  const app = `the ${appName()} app`;
  const say =
    cmd === "hub" && sub === "start" ? `Open ${app}: it runs the server itself.`
    : cmd === "node" && sub === "start" ? `Open ${app} and turn on this computer in Settings → Devices.`
    : cmd === "service" && sub === "install" ? `Nothing to install: ${app} runs itself while it's open.`
    : cmd === "join" ? `To join another server, open ${app} and go to Settings → Devices.`
    : cmd === "update" ? `The ${appName()} app updates itself; see Settings → About.`
    : null;
  return say ? { say, code: cmd === "update" && check ? 0 : 1 } : null;
}

/** Bubble Beta's command is `bubble-beta`, so that's what everything printed here tells a person to run. */
export function sayOwnCommand(out: Console = console) {
  if (!fromApp() || !channel().beta) return;
  for (const stream of ["log", "error"] as const) {
    const real = out[stream].bind(out);
    // the command only: not a folder, a file or a package of that name
    out[stream] = (...args: unknown[]) => real(...args.map((a) => (typeof a === "string" ? a.replace(/(?<![\w./\\~-])bubble-ai(?![\w/\\-]|\.\w)/g, channel().command) : a)));
  }
}

/** The app's own run of this computer's device: the file its output goes to, and whether it's running now. */
export function appDevice(): { log: string; running: boolean } | null {
  const logs = process.env.BUBBLE_APP_LOGS;
  if (!fromApp() || !logs) return null;
  let running = false;
  try {
    const pid = Number(fs.readFileSync(path.join(logs, "device.pid"), "utf8"));
    if (Number.isInteger(pid) && pid > 0) running = process.kill(pid, 0);
  } catch {}
  return { log: path.join(logs, "device.log"), running };
}
