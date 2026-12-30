#!/usr/bin/env node
// `bubble-ai` CLI: run a hub, or connect a device to one. Runs the TypeScript source; `bubble-ai node
// start` runs under the keeper so it restarts itself after an update.
import "./bundled-git.mjs";
import "./bundled-node.mjs";

const cli = new URL("../apps/node/src/cli.ts", import.meta.url);
const [cmd, sub] = process.argv.slice(2);
// run by the desktop app's command: it starts neither of these itself, and cli.ts says so
const fromApp = process.env.BUBBLE_FROM_APP === "1";

if (!fromApp && cmd === "node" && sub === "start") {
  const { keep } = await import("./keeper.mjs");
  keep(cli);
} else if (!fromApp && cmd === "hub" && sub === "start") {
  const { keep } = await import("./keeper.mjs");
  keep(new URL("../apps/hub/src/main.ts", import.meta.url), []);
} else {
  await import("./typescript.mjs");
  await import(cli.href);
}
