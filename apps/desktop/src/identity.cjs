// Which Bubble this app is: the released Bubble AI, or Bubble Beta, which testers run beside it.
// Whatever two copies on one computer would fight over differs here and in packages/core/src/channel.ts:
// app name and settings folder, home folder, port, terminal command, updates, links, name on the Wi-Fi.
// The build decides (electron-builder.beta.cjs puts bubbleChannel in package.json). From source, BUBBLE_CHANNEL=beta does.
const os = require("node:os");
const path = require("node:path");

const RELEASE = {
  beta: false,
  name: "Bubble AI",
  bundleId: "ai.bubbleai.desktop",
  stateDir: ".bubble-ai",
  port: 4747,
  command: "bubble-ai",
  bonjour: "wisp",
  vm: "wisp",
  tailscale: { private: 443, door: 8443 },
  /** what its downloads are called, and the tags its updates have */
  files: "Bubble-AI",
  tag: /^desktop-v(\d+\.\d+\.\d+)$/,
  links: ["wisp", "warren"],
};
const BETA = {
  beta: true,
  name: "Bubble Beta",
  bundleId: "ai.bubblebeta.desktop",
  stateDir: ".bubble-beta",
  port: 4757,
  command: "bubble-beta",
  bonjour: "bubble-beta",
  vm: "bubblebeta",
  tailscale: { private: 8444, door: 10000 },
  files: "Bubble-Beta",
  tag: /^beta-v(\d+\.\d+\.\d+-beta\.\d+)$/,
  // wisp:// stays with the released app; phones read a beta's pairing code themselves
  links: [],
};

const which = ({ pkg = require("../package.json"), env = process.env, fromSource = !!process.defaultApp } = {}) =>
  pkg.bubbleChannel === "beta" || (fromSource && env.BUBBLE_CHANNEL === "beta") ? BETA : RELEASE;

/**
 * Before anything else in the app: what it starts (its server, this computer as a device) inherits these. A beta
 * never takes over folders or ports it was handed by the shell or the released app that opened it.
 */
function start(options = {}) {
  const env = options.env ?? process.env;
  const me = which(options);
  // these say a person ran the app's `bubble-ai` command (commands.cjs): never true of what the app itself starts
  delete env.BUBBLE_FROM_APP;
  delete env.BUBBLE_APP_LOGS;
  if (!me.beta) {
    delete env.BUBBLE_CHANNEL;
    return me;
  }
  for (const brand of ["BUBBLE", "WISP", "WARREN"]) for (const name of ["DATA_DIR", "DEFAULT_DATA_DIR", "LOCAL_DEVICE_DIR", "NODE_DIR", "VAULT_DIR", "DIR", "PUBLIC_URL"]) delete env[`${brand}_${name}`];
  env.BUBBLE_CHANNEL = "beta";
  env.BUBBLE_NODE_DIR = path.join(options.home ?? os.homedir(), me.stateDir);
  env.PORT = String(me.port);
  return me;
}

module.exports = { RELEASE, BETA, which, start, identity: which() };
