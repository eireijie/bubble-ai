import { envVar } from "@bubble-ai/core";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { REMOTE_APPS, formatRustdeskId } from "@bubble-ai/core";
import { deviceAdapters } from "@bubble-ai/adapters";
import { detectEngine } from "./computers/index.ts";
import { ensureImage } from "./computers/docker.ts";
import { remoteDesktopSupport, setUpRemoteDesktop } from "./computers/remote-desktop.ts";
import { detectRemoteApps } from "./remote-apps.ts";
import { rustdeskId, rustdeskInstalled, setUpRustdesk } from "./rustdesk.ts";
import { codeProblem, hashCode, type CodeKind } from "./screen-lock.ts";
import { installService, isService, serviceStatus, servicePort, uninstallService, type ServiceKind } from "./service.ts";
import { NodeDaemon, fullAccessAtStart, normalizeHubUrl, switchedFullAccess, type NodeConfig } from "./daemon.ts";
import { expandHome, folderProblem } from "./agent-folders.ts";
import { findProgram, programPath } from "@bubble-ai/core/src/programs.ts";
import { REPO_ROOT, RESTART_CODE, checkForUpdate, leaveOldKeeper, runUpdate, underKeeper, version, watchForUpdates } from "@bubble-ai/update";

import { migrateHomes, defaultHubDataDir } from "./migrate-home.ts";
import { migrateServices } from "./migrate-services.ts";
import { findMovedWisp, joinTarget, joinWisp } from "./join.ts";
import { doctor } from "./doctor.ts";
import { Reach } from "../../hub/src/reach.ts";

const HELP = `bubble-ai — start Bubble AI on this computer, or join your Bubble AI

Usage:
  bubble-ai join [invite-link] [--name NAME] [--dir DIR] [--no-service]
      Join my Bubble AI: find it on this Wi-Fi, then approve this computer where Bubble AI lives.
  bubble-ai doctor
      Check Bubble AI, this computer, agent apps, VM engine and Away from home.
  bubble-ai hub start
      Start Bubble AI on this computer (default http://localhost:4747).
  bubble-ai setup-code
      Show the code (and link) that makes the first account on a new Bubble AI.
  bubble-ai service install hub
  bubble-ai service install node [--hub URL --token TOKEN | --local] [--name NAME]
      Start Bubble AI or this computer's connection again when you log in.
  bubble-ai service uninstall hub|node
  bubble-ai service status
  bubble-ai setup [--yes]
      Get agent computers ready; asks before installing a VM engine.
  bubble-ai node start [--hub URL --token TOKEN] [--name NAME] [--dir DIR] [--allow-full-access]
      Connect with saved settings; the older --hub and --token flags still work.
  bubble-ai node screen on|off|code|remote [off]
      Control screen sharing and its code on this computer.
  bubble-ai node files on|off
      Let agents you allowed use files in your home folder here (on unless turned off).
  bubble-ai node full-access on|off
      Let agents set to full access (or their app's own "Bypass permissions") run any command and
      change any file on this computer. Off unless turned on here.
  bubble-ai node commands on|off
      Let you start commands here from Bubble AI: terminals, command apps you add, a project's checks.
      Off unless turned on here.
  bubble-ai node folders [add|remove <folder>]
      Folders agents may change with their own tools at "Can edit files", besides their working folders.
  bubble-ai node rustdesk [off]
      Set up RustDesk to reach this computer from anywhere; its ID shows on this device's page.
  bubble-ai node pause | bubble-ai node resume
      Pause or resume agents on this computer.
  bubble-ai migrate [--json]
      Move an existing Warren home and services to Bubble AI. Safe to repeat.
  bubble-ai update [--check]
      Update Bubble AI and restart after agents finish; --check only shows what is new.

Settings in DIR/node.json (all optional):
  "harnesses": { "qwen": { "args": ["--experimental-acp"] },
                 "acp:my-bot": { "label": "My bot", "command": "my-bot", "args": ["acp"] } }
      Change how an ACP harness starts here, or add your own ACP agent.
  "vmEngine": "podman"     use Podman instead of Docker for VMs
  "shareScreen": true      what \`bubble-ai node screen on\` sets
  "noScreen": true         never offer this device's own screen, even if shareScreen is on
  "shareFiles": false      what \`bubble-ai node files off\` sets
  "allowFullAccess": true  what \`bubble-ai node full-access on\` sets
  "ownCommands": true      what \`bubble-ai node commands on\` sets
  "agentFolders": ["~/Projects/site"]   what \`bubble-ai node folders add\` sets
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    hub: { type: "string" },
    token: { type: "string" },
    name: { type: "string" },
    dir: { type: "string" },
    "allow-full-access": { type: "boolean" },
    local: { type: "boolean" },
    "no-service": { type: "boolean" },
    check: { type: "boolean" },
    json: { type: "boolean" },
    yes: { type: "boolean", short: "y" },
    help: { type: "boolean", short: "h" },
  },
});

const migrationLines: string[] = [];
const migration = migrateHomes({ home: os.homedir(), log: (line) => migrationLines.push(line) });
if (!values.json) for (const line of migrationLines) console.log(line);
const dir = path.resolve(values.dir ?? envVar("NODE_DIR") ?? migration.dir);
const configFile = path.join(dir, "node.json");
/** `node start` exits with this once the hub turns its token down, when $BUBBLE_EXIT_IF_REJECTED asks it to (the desktop app does) */
const REJECTED_CODE = 78;
/** `node start` exits with this once another one with the same token keeps taking its place, when $BUBBLE_EXIT_IF_REPLACED asks it to (the desktop app does, to stop that one and run its own) */
const REPLACED_CODE = 79;
/** and with this instead of REJECTED_CODE when someone just forgot this computer in Bubble AI, so it stays out until it's added again */
const FORGOTTEN_CODE = 80;
const [cmd, sub] = positionals;
function isInviteAddress(raw: string): boolean {
  try { return !!joinTarget(raw).invite; } catch { return false; }
}

if (values.help || !cmd) {
  console.log(HELP);
} else if (cmd === "migrate") {
  const services = migrateServices({ home: os.homedir(), log: (line) => migrationLines.push(line) });
  if (values.json) console.log(JSON.stringify({ home: migration, services, messages: migrationLines }));
  else console.log(services.length ? migrationLines.slice(migration.moved ? 1 : 0).join("\n") : "No old services to migrate.");
} else if (cmd === "join") {
  try {
    await joinWisp({ dir, address: sub ?? values.hub, name: values.name, service: !values["no-service"] });
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
} else if (cmd === "doctor") {
  if (!(await doctor(dir))) process.exitCode = 1;
  await remoteDesktopDoctor();
} else if (cmd === "setup") {
  await setup(values.yes ?? false);
} else if (cmd === "setup-code") {
  if (!printSetupLink()) console.log("This Bubble AI already has an owner, so it doesn't need a setup code.");
} else if (cmd === "service") {
  await service(sub, positionals[2]);
} else if (cmd === "node" && sub === "start") {
  leaveOldKeeper();
  migrateServices({ home: os.homedir(), log: console.log });
  if (values.hub && isInviteAddress(values.hub)) {
    await joinWisp({ dir, address: values.hub, name: values.name, service: false });
    values.hub = undefined;
    values.token = undefined;
  }
  let cfg = saveNodeConfig();
  const kept = underKeeper();
  // two daemons with one token would take turns replacing each other on the hub
  // the installed service uses the default folder, so a device kept in another folder (--dir) is a different device
  const service = envVar("SERVICE") || dir !== path.join(os.homedir(), ".bubble-ai") ? null : serviceStatus("node", dir);
  if (service?.running && !isService(service)) {
    console.error(`This computer is already connected to your Bubble AI in the background, so there's nothing to start. To run it in this terminal instead: bubble-ai service uninstall node`);
    process.exit(1);
  }
  if (cfg.local && !cfg.token) cfg = await waitForLocalHub(cfg);
  // it works from Bubble AI's own folder, as the service and the app's device do, not from where this was typed
  if (process.platform === "win32") process.chdir(REPO_ROOT);
  const daemon = new NodeDaemon(cfg);
  const { hubId, nodeId } = cfg as NodeConfig & { nodeId?: string };
  if (hubId && nodeId)
    daemon.relocate = async () => {
      const url = await findMovedWisp({ hubId, nodeId, token: cfg.token }, cfg.hub);
      if (url) fs.writeFileSync(configFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(configFile, "utf8")), hub: url }, null, 2), { mode: 0o600 });
      return url;
    };
  // the desktop app asks for this, so it can add this computer again instead of leaving a dead device running
  if (envVar("EXIT_IF_REJECTED")) daemon.onRejected = (forgotten) => process.exit(forgotten ? FORGOTTEN_CODE : REJECTED_CODE);
  if (envVar("EXIT_IF_REPLACED")) daemon.onReplaced = () => void daemon.stop().finally(() => process.exit(REPLACED_CODE));
  daemon.start();
  watchForUpdates(async () => {
    if (!kept) return console.log("[wisp] Bubble AI was updated; restart `bubble-ai node start` to use the new version");
    console.log("[wisp] Bubble AI was updated; restarting once no agent is running");
    await daemon.idle();
    await daemon.stop();
    process.exit(RESTART_CODE);
  });
  // runs in flight get a moment to tell the hub they were stopped, so nothing stays "busy" forever
  let stopping = false;
  for (const sig of ["SIGINT", "SIGTERM"] as const)
    process.on(sig, () => {
      if (stopping) process.exit(0);
      stopping = true;
      void daemon.stop().finally(() => process.exit(0));
    });
} else if (cmd === "node" && sub === "screen") {
  await screen(positionals[2], positionals[3]);
} else if (cmd === "node" && sub === "files") {
  // agents using this device's files is decided here, like its screen; on unless turned off
  const saved: Partial<NodeConfig> = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")) : {};
  const what = positionals[2];
  if (what === "on" || what === "off") {
    saved.shareFiles = what === "on";
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify(saved, null, 2), { mode: 0o600 });
  }
  console.log(
    saved.shareFiles === false
      ? "Files are off. Agents can't find, read or change files on this computer. `bubble-ai node files on` to allow it."
      : "Files are on. Agents you allowed (in Bubble AI, on each agent's page) can find, read, copy and change files in your home folder here, and ask you before deleting any. `bubble-ai node files off` to stop it.",
  );
  if (what && what !== "on" && what !== "off") process.exit(1);
} else if (cmd === "node" && sub === "full-access") {
  // any file, any command: decided at the device; an agent's level in Bubble AI isn't enough by itself
  const saved: Partial<NodeConfig> = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")) : {};
  const what = positionals[2];
  if (what === "on" || what === "off") {
    Object.assign(saved, switchedFullAccess(what === "on"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify(saved, null, 2), { mode: 0o600 });
  }
  console.log(
    saved.allowFullAccess === true
      ? "Full access is on. Agents set to it in Bubble AI can run any command and change any file on this computer, as you. `bubble-ai node full-access off` to stop it."
      : "Full access is off. Every agent here is kept to its own folder. `bubble-ai node full-access on` to let the agents set to it run any command.",
  );
  if (what && what !== "on" && what !== "off") process.exit(1);
} else if (cmd === "node" && sub === "commands") {
  // whoever is signed in as its owner could ask for these, so the yes is given here
  const saved: Partial<NodeConfig> = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")) : {};
  const what = positionals[2];
  if (what === "on" || what === "off") {
    saved.ownCommands = what === "on";
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify(saved, null, 2), { mode: 0o600 });
  }
  console.log(
    saved.ownCommands === true
      ? "Commands from Bubble AI are on. You can open a terminal here, use command apps you added and run a project's checks. `bubble-ai node commands off` to stop it."
      : `Commands from Bubble AI are off here${saved.allowFullAccess === true ? ", but full access is on, which allows them too" : ""}. \`bubble-ai node commands on\` to allow terminals, command apps you add and a project's checks.`,
  );
  if (what && what !== "on" && what !== "off") process.exit(1);
} else if (cmd === "node" && sub === "folders") {
  // which folders agents' own tools may change here besides their working folders is decided at the device too
  const saved: Partial<NodeConfig> = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")) : {};
  const [what, target] = [positionals[2], positionals[3]];
  const list = Array.isArray(saved.agentFolders) ? saved.agentFolders : [];
  if ((what === "add" || what === "remove") && target) {
    const full = path.resolve(expandHome(target));
    if (what === "add") {
      const problem = folderProblem(full);
      if (problem) {
        console.error(problem);
        process.exit(1);
      }
    }
    saved.agentFolders = what === "add" ? [...new Set([...list, full])] : list.filter((f) => path.resolve(expandHome(f)) !== full);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify(saved, null, 2), { mode: 0o600 });
  } else if (what) {
    console.error("usage: bubble-ai node folders [add|remove <folder>]");
    process.exit(1);
  }
  const now = saved.agentFolders ?? [];
  console.log(
    now.length
      ? `Agents at "Can edit files" can change files in their own working folders and in:\n${now.map((f) => `  ${f}`).join("\n")}\nEverything else here they can only read, or change through Bubble AI after asking you.`
      : "Agents at \"Can edit files\" can change files only in their own working folders here; anything else they change through Bubble AI after asking you. `bubble-ai node folders add <folder>` to give them another folder.",
  );
} else if (cmd === "node" && sub === "rustdesk") {
  await rustdesk(positionals[2]);
} else if (cmd === "node" && (sub === "pause" || sub === "resume")) {
  const saved: Partial<NodeConfig> = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")) : {};
  saved.paused = sub === "pause";
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(configFile, JSON.stringify(saved, null, 2), { mode: 0o600 });
  console.log(saved.paused ? "Paused. Bubble AI stops agents and computers on this device within a second or two. `bubble-ai node resume` to continue." : "Resumed.");
} else if (cmd === "update") {
  const v = await version();
  console.log(`Bubble AI ${v.commit ?? "(not a git checkout)"}${v.date ? ` from ${v.date.slice(0, 10)}` : ""}`);
  const check = await checkForUpdate();
  for (const c of check.changes.slice(0, 20)) console.log(`  ${c}`);
  if (check.changes.length > 20) console.log(`  …and ${check.changes.length - 20} more`);
  console.log(check.reason);
  if (values.check || !check.canUpdate) process.exit(check.canUpdate || check.behind === 0 ? 0 : 1);
  try {
    const r = await runUpdate(undefined, { log: (line) => console.log(line) });
    console.log(`Bubble AI ${r.from} → ${r.to}. A hub or device running from this folder restarts in a few seconds (a device waits for running agents).`);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
} else {
  console.log(HELP);
  process.exit(1);
}

/** A yes/no question in the terminal; no terminal means no. */
async function ask(q: string, yes = false): Promise<boolean> {
  if (yes) return true;
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`${q} [Y/n] `)).trim().toLowerCase();
  rl.close();
  return a === "" || a === "y" || a === "yes";
}

/** Read a line without showing what's typed. */
async function askHidden(q: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const out = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WritableStream };
  let prompted = false;
  out._writeToOutput = (str: string) => {
    if (!prompted) {
      out.output.write(str);
      prompted = true;
    } else if (str.includes("\n") || str.includes("\r")) out.output.write("\n");
  };
  const a = await rl.question(q);
  rl.close();
  return a;
}

/** Pick the screen's code at the terminal: a 6-digit PIN or a password, typed twice. */
async function pickCode(): Promise<NonNullable<NodeConfig["screenCode"]> | null> {
  if (!process.stdin.isTTY) return null;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const choice = (await rl.question("   A 6-digit PIN or a password (8+ characters)? [pin/password] ")).trim().toLowerCase();
  rl.close();
  const kind: CodeKind = choice.startsWith("pass") ? "password" : "pin";
  const label = kind === "pin" ? "PIN" : "password";
  for (let i = 0; i < 3; i++) {
    const code = await askHidden(`   New ${label}: `);
    const problem = codeProblem(kind, code);
    if (problem) {
      console.log(`   ${problem}`);
      continue;
    }
    if ((await askHidden(`   Type it again: `)) !== code) {
      console.log("   Those didn't match.");
      continue;
    }
    return hashCode(kind, code);
  }
  return null;
}

/** `bubble-ai node screen on|off|code|remote`: everything about this device's own screen, decided here. */
async function screen(what: string | undefined, arg: string | undefined) {
  const saved: Partial<NodeConfig> = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")) : {};
  const save = () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify(saved, null, 2), { mode: 0o600 });
  };
  const on = !!saved.shareScreen && !saved.noScreen;
  const setUpRemote = async () => {
    const rd = await setUpRemoteDesktop(dir, { ask: (q) => ask(q), run, say: (l) => console.log(l) });
    if (!rd) return false;
    saved.remoteDesktop = rd;
    return true;
  };

  if (what === "off") {
    saved.shareScreen = false;
    save();
    return console.log("This screen is off. Nobody in Bubble AI can see or use it.");
  }

  if (what === "on") {
    saved.shareScreen = true;
    delete saved.noScreen;
    save();
    console.log("This screen is on. In Bubble AI, only the person who connected this device can see or use it, and agents only if they run on this device.");
    if (!saved.screenCode) {
      console.log("\nPick a code. Opening this screen from Bubble AI will need it, so someone who gets into your Bubble AI account still can't see this computer.");
      const code = await pickCode();
      if (code) {
        saved.screenCode = code;
        save();
        console.log(`   Done. You'll enter this ${code.kind === "pin" ? "PIN" : "password"} in Bubble AI to watch this screen.`);
      } else console.log("   No code set, so your Bubble AI sign-in alone opens this screen. Pick one any time: bubble-ai node screen code");
    }
    if (!saved.remoteDesktop && remoteDesktopSupport().ok) {
      console.log("");
      if (await ask("Turn on Remote Desktop? Live view is much smoother, and it only listens on this computer.")) {
        if (await setUpRemote()) {
          save();
          console.log("   Remote Desktop is on.");
        }
      } else console.log("   Live view uses screenshots. Turn Remote Desktop on any time: bubble-ai node screen remote");
    }
    return;
  }

  if (what === "code") {
    if (arg === "off") {
      delete saved.screenCode;
      save();
      return console.log("This screen has no code now: your Bubble AI sign-in alone opens it.");
    }
    const code = await pickCode();
    if (!code) {
      console.log(process.stdin.isTTY ? "The code didn't change." : "Run this in a terminal to pick a code.");
      process.exit(1);
    }
    saved.screenCode = code;
    save();
    return console.log("New code saved. Anything the old one opened is closed now.");
  }

  if (what === "remote") {
    if (arg === "off") {
      delete saved.remoteDesktop;
      save();
      return console.log("Remote Desktop is off for Bubble AI; live view uses screenshots. (The VNC server stays installed; Bubble AI doesn't run or use it.)");
    }
    if (!(await setUpRemote())) process.exit(1);
    save();
    return console.log(on ? "Remote Desktop is on." : "Remote Desktop is set up. Turn the screen on to use it: bubble-ai node screen on");
  }

  console.log(`This screen is ${on ? "on" : "off"}${saved.screenCode ? `, opened with a ${saved.screenCode.kind === "pin" ? "PIN" : "password"}` : ", with no code"}${saved.remoteDesktop ? ", with Remote Desktop" : ""}.`);
  console.log("Use `bubble-ai node screen on|off`, `bubble-ai node screen code`, or `bubble-ai node screen remote`.");
  process.exit(what ? 1 : 0);
}

/** `bubble-ai node rustdesk [off]`: set RustDesk up here and show its ID in Bubble AI, or stop showing it. */
/** `bubble-ai doctor`'s Remote desktop lines (the mod): what else reaches this computer from anywhere. */
async function remoteDesktopDoctor() {
  let saved: Partial<NodeConfig> = {};
  try { saved = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")) : {}; } catch {}
  const lines: string[] = [];
  if (saved.rustdesk) lines.push(`RustDesk on, ID ${formatRustdeskId(saved.rustdesk.id)}`);
  else if (await rustdeskInstalled().catch(() => false)) lines.push("RustDesk installed, not shown in Bubble AI (`bubble-ai node rustdesk`)");
  const others = await detectRemoteApps().catch(() => []);
  if (others.length) lines.push(`Also here: ${others.map((a) => REMOTE_APPS[a].label).join(", ")} (pick it under Remote desktop on this device's page)`);
  if (!lines.length) return;
  console.log("\nRemote desktop");
  for (const line of lines) console.log(`  ${line}`);
}

async function rustdesk(what: string | undefined) {
  const saved: Partial<NodeConfig> = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")) : {};
  const save = () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify(saved, null, 2), { mode: 0o600 });
  };
  if (what === "off") {
    delete saved.rustdesk;
    save();
    return console.log("Bubble AI doesn't show this computer's RustDesk ID anymore. RustDesk itself stays installed and works as before.");
  }
  if (what) {
    console.log("Use `bubble-ai node rustdesk` or `bubble-ai node rustdesk off`.");
    process.exit(1);
  }
  // already set up: just make sure the ID is current
  const known = saved.rustdesk && (await rustdeskInstalled()) ? await rustdeskId() : null;
  const r = known ? { id: known } : await setUpRustdesk(dir, { ask: (q) => ask(q), run, say: (l) => console.log(l) });
  if (!r) process.exit(1);
  saved.rustdesk = r;
  save();
  console.log(known ? `RustDesk is set up. This computer's ID is ${formatRustdeskId(r.id)}.` : "RustDesk is set up. Its ID is on this device's page in Bubble AI (turn on the Remote desktop mod to see it).");
}

/** Run a command with the terminal attached, showing it first. */
function run(cmd: string, args: string[]): boolean {
  console.log(`  $ ${[cmd, ...args].join(" ")}`);
  try {
    execFileSync(programPath(cmd), args, { stdio: "inherit" });
    return true;
  } catch {
    return false;
  }
}

/** Merges --hub, --token, --name and --allow-full-access into DIR/node.json; exits if hub or token is missing. */
function saveNodeConfig(): NodeConfig {
  const saved: Partial<NodeConfig> = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")) : {};
  const token = values.token ?? envVar("NODE_TOKEN") ?? saved.token ?? "";
  // another token is another device: what was allowed for the last one isn't allowed for it
  if (saved.token && token !== saved.token) {
    delete saved.allowFullAccess;
    delete saved.fullAccessOff;
    delete saved.ownCommands;
  }
  if (values["allow-full-access"] && saved.fullAccessOff) console.log("Full access was turned off here, so --allow-full-access is ignored. `bubble-ai node full-access on` to allow it again.");
  const cfg: NodeConfig = {
    ...saved,
    hub: values.hub ?? envVar("HUB") ?? saved.hub ?? "",
    token,
    // "Mac.fios-router.home" → "Mac": the network's domain isn't part of the computer's name
    name: values.name ?? saved.name ?? (os.hostname().split(".")[0] || os.hostname()),
    allowFullAccess: fullAccessAtStart(values["allow-full-access"], saved),
    dir,
  };
  // --local: the hub on this computer hands over the connection once its first account exists
  if (!cfg.token && (values.local || saved.local)) {
    const { dir: _d, ...keep } = { ...cfg, local: true };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify(keep, null, 2), { mode: 0o600 });
    return { ...cfg, local: true };
  }
  if (!cfg.hub || !cfg.token) {
    console.error("Run bubble-ai join to connect this computer to your Bubble AI.");
    process.exit(1);
  }
  try {
    cfg.hub = normalizeHubUrl(cfg.hub);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
  fs.mkdirSync(dir, { recursive: true });
  const { dir: _dir, ...keep } = cfg;
  fs.writeFileSync(configFile, JSON.stringify(keep, null, 2), { mode: 0o600 });
  return cfg;
}

/** Where the hub on this computer keeps its data (the same default as the hub itself). */
function hubDataDir(): string {
  return path.resolve(envVar("DATA_DIR") ?? envVar("DEFAULT_DATA_DIR") ?? defaultHubDataDir(migration.dir));
}

/** Where the hub on this computer and its device leave each other notes (apps/hub/src/local-device.ts). */
function localDeviceDir(): string {
  return envVar("LOCAL_DEVICE_DIR") ?? hubDataDir();
}

/** A new Bubble AI's setup link (apps/hub/src/setup-code.ts), when nobody has made the first account yet. */
function printSetupLink(): boolean {
  let code = "";
  try { code = fs.readFileSync(path.join(hubDataDir(), "setup-code"), "utf8").trim(); } catch {}
  if (!code) return false;
  console.log(`Make your account at http://localhost:${process.env.PORT ?? "4747"}/#/setup/${code}`);
  console.log(`(setup code: ${code})`);
  return true;
}

/**
 * `--local`: ask the hub on this computer to make it a device, then wait (as long as it takes,
 * since the first account is made in the browser) for it to hand over the connection.
 */
async function waitForLocalHub(cfg: NodeConfig): Promise<NodeConfig> {
  const data = localDeviceDir();
  const grant = path.join(data, "local-device.json");
  const request = path.join(data, "local-device.request");
  if (!fs.existsSync(grant)) {
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(request, JSON.stringify({ name: values.name ?? cfg.name }), { mode: 0o600 });
    console.log("◌ Waiting for you to finish getting ready in Bubble AI…");
  }
  while (!fs.existsSync(grant)) await new Promise((r) => setTimeout(r, 2000));
  const got = JSON.parse(fs.readFileSync(grant, "utf8")) as { hub: string; token: string; name: string };
  const next: NodeConfig = { ...cfg, hub: got.hub, token: got.token, name: got.name, local: false };
  const { dir: _d, ...keep } = next;
  fs.writeFileSync(configFile, JSON.stringify(keep, null, 2), { mode: 0o600 });
  // the token now lives only in this device's own settings
  fs.rmSync(grant, { force: true });
  return next;
}

/** `bubble-ai service`: start the hub or this device at login and keep it running. */
async function service(action: string | undefined, kind: string | undefined) {
  const kinds: ServiceKind[] = ["hub", "node"];
  if (action === "status") {
    const states = [];
    for (const k of kind ? [kind as ServiceKind] : kinds) {
      const s = serviceStatus(k, dir);
      states.push({ kind: k, ...s, ...(k === "hub" ? { port: servicePort(k, dir) } : {}) });
      if (!values.json) console.log(`${(k === "hub" ? "Bubble AI" : "This computer").padEnd(13)} ${s.running ? "running" : s.installed ? "installed, not running" : "not installed"}${s.installed ? ` (${s.name}, log: ${s.log})` : ""}`);
    }
    if (values.json) console.log(JSON.stringify(states));
    return;
  }
  if ((action !== "install" && action !== "uninstall") || !kinds.includes(kind as ServiceKind)) {
    console.log("Usage: bubble-ai service install|uninstall hub|node, or bubble-ai service status");
    process.exit(1);
  }
  const k = kind as ServiceKind;
  if (action === "uninstall") {
    const s = uninstallService(k, dir);
    console.log(`Removed ${s.name}. Bubble AI's data and settings are untouched.`);
    // Tailscale keeps serving the address on its own; left on, it would send visitors to whatever
    // uses this port next
    if (k === "hub") {
      const reach = new Reach(Number(process.env.PORT ?? 4747));
      const t = await reach.tailscale(true).catch(() => null);
      if (t?.serving || t?.connectors) {
        const after = await reach.act("unserve").catch(() => null);
        console.log(after && !after.serving && !after.connectors ? "Turned off Bubble AI's Tailscale address." : "Turn off Bubble AI's Tailscale address yourself: tailscale funnel --https=443 off && tailscale serve --https=443 off");
      }
    }
    return;
  }
  if (k === "node" && values.hub && isInviteAddress(values.hub)) {
    await joinWisp({ dir, address: values.hub, name: values.name });
    return;
  }
  const cfg = k === "node" ? saveNodeConfig() : undefined;
  if (cfg?.local && !cfg.token) {
    // a fresh request even if one is there, so the hub answers this install
    const data = localDeviceDir();
    fs.mkdirSync(data, { recursive: true });
    if (!fs.existsSync(path.join(data, "local-device.json"))) fs.writeFileSync(path.join(data, "local-device.request"), JSON.stringify({ name: cfg.name }), { mode: 0o600 });
  }
  const log = path.join(dir, `${k}.log`);
  const from = fs.existsSync(log) ? fs.statSync(log).size : 0;
  let s;
  try {
    s = installService(k, dir);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
  console.log(`✓ ${k === "hub" ? "Started Bubble AI" : "Started this computer's connection"} (starts again when you log in)`);
  // wait for it to come up, so problems show here instead of in a log nobody reads
  const deadline = Date.now() + 30_000;
  const port = servicePort(k, dir);
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1000));
    if (k === "hub") {
      const ok = await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.ok, () => false);
      if (ok) {
        console.log(`✓ Bubble AI is running at http://localhost:${port}`);
        return void printSetupLink();
      }
    } else if (cfg?.local && !cfg.token) {
      return console.log("This computer becomes a device as soon as you've made your account in the browser.");
    } else if (fs.existsSync(s.log)) {
      const recent = fs.readFileSync(s.log, "utf8").slice(from).split("\n").slice(-50).join("\n");
      if (recent.includes(`connected to ${cfg!.hub} as`)) return console.log(`Connected to ${cfg!.hub} as "${cfg!.name}".`);
    }
  }
  console.log(`It hasn't ${k === "hub" ? "answered yet" : "connected yet"}. Check ${s.log}${process.platform === "linux" ? ` or journalctl ${process.getuid?.() === 0 ? "" : "--user "}-u ${s.name}` : ""}.`);
}

/** `bubble-ai setup`: harnesses, a VM engine, and the VM image, so agents get their own computers here. */
async function setup(yes: boolean) {
  const saved: Partial<NodeConfig> = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")) : {};
  const askHere = (q: string) => ask(q, yes);
  const which = (bin: string) => {
    if (process.platform === "win32") return !!findProgram(bin, { scripts: true });
    try {
      execFileSync("which", [bin], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  };

  console.log("1. Harnesses");
  const found = Object.values(deviceAdapters(saved.harnesses)).filter((a) => which(a.binary));
  console.log(found.length ? `   ${found.map((a) => a.label).join(", ")}` : "   none yet. Agents can still run inside their VMs (Claude Code, Codex, Hermes and Kimi CLI come with it).");

  console.log("\n2. Something to run VMs");
  let { engine, detail } = await detectEngine(saved.vmEngine);
  if (!engine && process.platform === "darwin") {
    if (which("container")) {
      if (await askHere("   Apple's container is installed but not running. Start it now?")) run("container", ["system", "start", "--enable-kernel-install"]);
    } else if (process.arch === "arm64" && which("brew")) {
      console.log("   Apple's container runs each VM in its own small virtual machine. It's free and open source, from Apple.");
      if (await askHere("   Install it with Homebrew now?")) {
        if (run("brew", ["install", "container"])) run("container", ["system", "start", "--enable-kernel-install"]);
      }
    } else if (process.arch === "arm64") {
      console.log("   Install Apple's container from https://github.com/apple/container/releases (the .pkg), then run `bubble-ai setup` again.");
    } else {
      console.log("   On an Intel Mac, install OrbStack (https://orbstack.dev) or Docker Desktop, then run `bubble-ai setup` again.");
    }
    ({ engine, detail } = await detectEngine(saved.vmEngine));
  } else if (!engine && process.platform === "linux") {
    console.log("   Install Docker Engine or Podman, for example:");
    console.log("     curl -fsSL https://get.docker.com | sh && sudo usermod -aG docker $USER   # then log out and in");
    console.log("     sudo apt-get install -y podman                                             # or this");
  } else if (!engine && process.platform === "win32") {
    console.log("   Install Docker Desktop (https://www.docker.com/products/docker-desktop/), start it, then run `bubble-ai setup` again.");
  }
  console.log(`   ${detail}`);
  if (!engine) {
    console.log("\nAgents can still use an Orgo cloud computer (Settings → Computers in Bubble AI) until this device can run VMs.");
    process.exit(1);
  }

  console.log("\n3. The VM image");
  let last = "";
  const image = await ensureImage(engine, (text) => {
    if (text !== last) console.log(`   ${(last = text)}`);
  });
  console.log(`   ready: ${image}`);

  console.log("\nThis device is ready to give agents their own computers.");
  console.log(saved.hub ? "If `bubble-ai node start` is running, Bubble AI sees it within a few seconds." : "Next: connect it to your hub with the command from Bubble AI → Devices → Add device.");
}
