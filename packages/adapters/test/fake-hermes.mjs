#!/usr/bin/env node
// A Hermes that works through a service, for hermes-service.test.ts: its `hermes` command and its Python
// in one. The service only shows it's there (FAKE_SERVICE=broken: it doesn't start; stubborn: it ignores
// being asked to stop); `acp` is the other fake (fake-acp-live.mjs).
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2), home = process.env.HERMES_HOME;
const code = path.join(path.dirname(process.argv[1]), "code");
if (args[0] === "--print-runtime-command") {
  console.log("a line of something else first");
  console.log(JSON.stringify([process.argv[1], "-I", "-c", `import sys; sys.path.insert(0, '${code}'); run()`]));
} else if (args[2]?.includes("committed_venv")) {
  console.log(JSON.stringify([process.argv[1]]));
} else if (args.at(-1) === "acp") {
  await import("./fake-acp-live.mjs");
} else {
  fs.writeFileSync(path.join(home, "started"), JSON.stringify({ pid: process.pid, args, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("HERMES_"))) }));
  if (process.env.FAKE_SERVICE === "broken") {
    console.error("the disk is full");
    process.exit(1);
  }
  if (process.env.FAKE_SERVICE === "stubborn") process.on("SIGTERM", () => {});
  await new Promise((r) => setTimeout(r, 200));
  for (const n of ["gateway.lock", "state.db", "state.db-wal", "logs/agent.log"]) fs.writeFileSync(path.join(home, n), fs.existsSync(path.join(home, n)) ? fs.readFileSync(path.join(home, n), "utf8") + "+" : "new");
  setInterval(() => {}, 1000);
}
