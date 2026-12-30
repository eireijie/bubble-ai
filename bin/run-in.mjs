#!/usr/bin/env node
// Starts a connected app's command in a folder of Bubble AI's own: run-in.mjs <folder> <command> [args…].
// npx and uvx read settings from the folder they start in (.npmrc, uv.toml, node_modules), so started in
// an agent's folder or a repo, those would decide what gets downloaded and run, outside the agent's limits.
import spawn from "cross-spawn";

const [folder, command, ...args] = process.argv.slice(2);
// in the desktop app this "node" is the app itself, told to run a script; what it starts isn't
const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
const child = spawn(command, args, { cwd: folder, env, stdio: "inherit", windowsHide: true });
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => child.kill(signal));
child.on("error", (e) => {
  console.error(e.message);
  process.exit(127);
});
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
