import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { PATH_LINE, commandFiles, installCommand, ourCommand } = require("../src/commands.cjs");
const { RELEASE, BETA } = require("../src/identity.cjs");

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

/** A made-up computer with an installed app, whose Node is a stand-in that prints what it was started with. */
function computer({ platform = "darwin", who = RELEASE, folder = "Apps" } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bubble-command-"))); roots.push(root);
  const home = path.join(root, "home"), app = path.join(root, folder, `${who.name}.app`);
  const resourcesPath = path.join(app, "Resources");
  const wisp = path.join(resourcesPath, "wisp");
  const node = path.join(wisp, "node", "bin", "node"), cli = path.join(wisp, "bin", "bubble-ai.mjs");
  const write = (file: string, text: string, mode = 0o644) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, { mode }); return file; };
  const NODE = `#!/bin/sh
echo "script=$1"
shift
for a in "$@"; do echo "arg=$a"; done
for v in BUBBLE_DATA_DIR WISP_DATA_DIR BUBBLE_NODE_DIR BUBBLE_CHANNEL PORT BUBBLE_FROM_APP BUBBLE_APP_LOGS; do eval "echo $v=\\"\\\${$v-unset}\\""; done
`;
  if (platform === "win32") write(path.join(wisp, "node", "node.exe"), "x"); else write(node, NODE, 0o755);
  write(cli, "x");
  fs.mkdirSync(home, { recursive: true });
  const config: Record<string, any> = {};
  const lines: string[] = [];
  const ran: string[][] = [];
  const options = {
    packaged: true, who, home, logs: path.join(home, "logs"), config, save: vi.fn(), log: (l: string) => lines.push(l), ownPath: vi.fn(async () => "/usr/bin:/bin"),
    platform, env: { SHELL: "/bin/zsh" } as Record<string, string>, execPath: path.join(app, "MacOS", who.name), resourcesPath,
    run: vi.fn(async (file: string, args: string[]) => { ran.push([file, ...args]); }),
  };
  const name = who.beta ? "bubble-beta" : "bubble-ai";
  const bin = path.join(home, ".local/bin");
  const command = path.join(bin, name);
  const profile = path.join(home, ".zshrc");
  const install = (over: Record<string, unknown> = {}) => installCommand({ ...options, ...over });
  /** Run the command as a terminal would, with only `env` set. */
  const sh = (args: string[] = [], env: Record<string, string> = {}) => spawnSync("/bin/sh", [command, ...args], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: home, ...env } });
  return { root, home, app, wisp, node, cli, bin, command, profile, config, lines, ran, options, install, sh, write };
}

const unix = process.platform !== "win32";

describe.skipIf(!unix)("the app's command on a Mac and Linux", () => {
  it("is written on a fresh install, runs the app's Node with the app's data folder, and is left alone when it hasn't changed", async () => {
    const c = computer();
    expect(await c.install()).toBe("written");
    expect(fs.statSync(c.command).mode & 0o777).toBe(0o755);
    const out = c.sh(["node", "files"]);
    expect(out.status, out.stderr).toBe(0);
    expect(out.stdout.trim().split("\n")).toEqual([`script=${c.cli}`, "arg=node", "arg=files", `BUBBLE_DATA_DIR=${c.home}/.bubble-ai/data`, "WISP_DATA_DIR=unset", "BUBBLE_NODE_DIR=unset", "BUBBLE_CHANNEL=unset", "PORT=unset", "BUBBLE_FROM_APP=1", `BUBBLE_APP_LOGS=${c.home}/logs`]);
    const before = fs.statSync(c.command);
    expect(await c.install()).toBe("unchanged");
    expect(fs.statSync(c.command).ino).toBe(before.ino);
    expect(fs.readdirSync(c.bin)).toEqual(["bubble-ai"]);
  });

  it("lets what the person set themselves win for the released app", async () => {
    const c = computer();
    await c.install();
    expect(c.sh([], { BUBBLE_DATA_DIR: "/mine", PORT: "5000", BUBBLE_NODE_DIR: "/n" }).stdout).toContain("BUBBLE_DATA_DIR=/mine\nWISP_DATA_DIR=unset\nBUBBLE_NODE_DIR=/n\nBUBBLE_CHANNEL=unset\nPORT=5000\n");
    expect(c.sh([], { WISP_DATA_DIR: "/old" }).stdout).toContain("BUBBLE_DATA_DIR=/old\n");
  });

  it("stays the released app's in a terminal the beta opened, instead of changing the beta's computer", async () => {
    const c = computer();
    await c.install();
    const beta = { BUBBLE_CHANNEL: "beta", BUBBLE_NODE_DIR: "/me/.bubble-beta", BUBBLE_DATA_DIR: "/me/.bubble-beta/data", WISP_DATA_DIR: "/me/.bubble-beta/data", PORT: "4757" };
    expect(c.sh([], beta).stdout).toContain(`BUBBLE_DATA_DIR=${c.home}/.bubble-ai/data\nWISP_DATA_DIR=unset\nBUBBLE_NODE_DIR=unset\nBUBBLE_CHANNEL=unset\nPORT=unset\n`);
  });

  it("is bubble-beta for the beta, with its own folder and port whatever the terminal has", async () => {
    const c = computer({ who: BETA });
    expect(await c.install()).toBe("written");
    expect(fs.existsSync(path.join(c.bin, "bubble-ai"))).toBe(false);
    const out = c.sh([], { BUBBLE_DATA_DIR: "/released", WISP_DATA_DIR: "/released", BUBBLE_NODE_DIR: "/released", PORT: "4747" });
    expect(out.stdout).toContain(`BUBBLE_DATA_DIR=${c.home}/.bubble-beta/data\nWISP_DATA_DIR=unset\nBUBBLE_NODE_DIR=${c.home}/.bubble-beta\nBUBBLE_CHANNEL=beta\nPORT=4757\nBUBBLE_FROM_APP=1\n`);
  });

  it("works with spaces, apostrophes, dollars and letters outside English in every path", async () => {
    const c = computer({ folder: "Zoë's $HOME `apps` \"here\" 漢字" });
    expect(await c.install({ home: path.join(c.root, "Jo's hömé") })).toBe("written");
    const command = path.join(c.root, "Jo's hömé/.local/bin/bubble-ai");
    const out = execFileSync("/bin/sh", [command, "a b", "it's"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
    expect(out).toContain(`script=${c.cli}\narg=a b\narg=it's\n`);
    expect(out).toContain(`BUBBLE_DATA_DIR=${c.root}/Jo's hömé/.bubble-ai/data\n`);
  });

  it("says one sentence and exits 127 once the app is gone", async () => {
    const c = computer();
    await c.install();
    fs.rmSync(c.app, { recursive: true });
    const out = c.sh(["doctor"]);
    expect(out.status).toBe(127);
    expect(out.stderr).toBe("The Bubble AI app was moved or removed. Open it once to fix this command.\n");
  });

  it("follows the app when it moves", async () => {
    const c = computer();
    await c.install();
    const moved = path.join(c.root, "Elsewhere", "Bubble AI.app");
    fs.mkdirSync(path.dirname(moved));
    fs.renameSync(c.app, moved);
    expect(await c.install({ resourcesPath: path.join(moved, "Resources"), execPath: path.join(moved, "MacOS/Bubble AI") })).toBe("written");
    expect(c.sh().stdout).toContain(`script=${moved}/`);
  });

  it("keeps a command someone else made: a script, install.sh's, a link, or one elsewhere on their PATH", async () => {
    const script = computer();
    script.write(script.command, "#!/bin/sh\necho mine\n", 0o755);
    expect(await script.install()).toBe("kept");
    expect(fs.readFileSync(script.command, "utf8")).toBe("#!/bin/sh\necho mine\n");
    expect(fs.existsSync(script.profile)).toBe(false);

    const installed = computer();
    const target = installed.write(path.join(installed.home, "bubble-ai/bin/bubble-ai.mjs"), "x");
    const wrapper = `#!/bin/sh\nexec '/bin/sh' '${target}' "$@"\n`;
    installed.write(installed.command, wrapper, 0o755);
    expect(await installed.install()).toBe("kept");
    expect(fs.readFileSync(installed.command, "utf8")).toBe(wrapper);

    const linked = computer();
    const real = linked.write(path.join(linked.root, "npm/bubble-ai.mjs"), "linked");
    fs.mkdirSync(linked.bin, { recursive: true });
    fs.symlinkSync(real, linked.command);
    expect(await linked.install()).toBe("kept");
    expect(fs.lstatSync(linked.command).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(real, "utf8")).toBe("linked");

    const other = computer();
    const theirs = path.join(other.root, "brew");
    other.write(path.join(theirs, "bubble-ai"), "#!/bin/sh\n", 0o755);
    expect(await other.install({ ownPath: async () => `${theirs}:/usr/bin` })).toBe("kept");
    expect(fs.existsSync(other.command)).toBe(false);
  });

  it("doesn't count the Linux package's own launcher, which is the app, as another command", async () => {
    const c = computer({ platform: "linux" });
    const launcher = c.write(c.options.execPath, "x", 0o755);
    const usr = path.join(c.root, "usr/bin");
    fs.mkdirSync(usr, { recursive: true });
    fs.symlinkSync(launcher, path.join(usr, "bubble-ai"));
    expect(await c.install({ ownPath: async () => `${usr}:/bin` })).toBe("written");
  });

  it("replaces one that starts something that's gone, without writing through a link", async () => {
    const wrapper = computer();
    wrapper.write(wrapper.command, "#!/bin/sh\nexec '/nowhere/node' '/nowhere/bin/bubble-ai.mjs' \"$@\"\n", 0o755);
    expect(await wrapper.install()).toBe("written");
    expect(wrapper.sh().status).toBe(0);

    const link = computer();
    const target = path.join(link.root, "gone");
    fs.mkdirSync(link.bin, { recursive: true });
    fs.symlinkSync(target, link.command);
    expect(await link.install()).toBe("written");
    expect(fs.lstatSync(link.command).isFile()).toBe(true);
    expect(fs.existsSync(target)).toBe(false);
  });

  it("isn't written from a disk image, a translocated copy, an AppImage or a source run", async () => {
    const c = computer();
    expect(await c.install({ execPath: "/Volumes/Bubble AI/Bubble AI.app/Contents/MacOS/Bubble AI" })).toBe("skipped");
    expect(await c.install({ execPath: "/private/var/folders/x/AppTranslocation/y/d/Bubble AI.app/Contents/MacOS/Bubble AI" })).toBe("skipped");
    expect(await c.install({ platform: "linux", env: { APPIMAGE: "/home/me/Bubble-AI.AppImage" } })).toBe("skipped");
    expect(await c.install({ packaged: false })).toBe("skipped");
    expect(fs.existsSync(c.bin)).toBe(false);
    expect(c.options.ownPath).not.toHaveBeenCalled();
  });

  it("logs a problem and never throws", async () => {
    const c = computer();
    c.write(path.join(c.home, ".local"), "a file where a folder belongs");
    expect(await c.install()).toBe("failed");
    expect(c.lines.join()).toContain("couldn't write it");
  });
});

describe.skipIf(!unix)("~/.local/bin on the PATH", () => {
  it("adds install.sh's line once, and not again after the person takes it out", async () => {
    const c = computer();
    c.write(c.profile, "alias a=b\n");
    await c.install();
    expect(fs.readFileSync(c.profile, "utf8")).toBe(`alias a=b\n\n${PATH_LINE}\n`);
    expect(c.config.commandPathAdded).toBe(true);
    expect(c.options.save).toHaveBeenCalled();
    fs.writeFileSync(c.profile, "alias a=b\n");
    await c.install();
    expect(fs.readFileSync(c.profile, "utf8")).toBe("alias a=b\n");
    expect(fs.readFileSync(path.resolve(__dirname, "../../../install.sh"), "utf8")).toContain(`'${PATH_LINE}'`);
  });

  it("picks the profile the shell's new terminals read", async () => {
    for (const [platform, shell, file, has] of [["linux", "/bin/bash", ".bashrc"], ["linux", "/usr/bin/fish", ".profile"], ["darwin", "/bin/bash", ".bash_profile"], ["darwin", "/bin/bash", ".profile", ".profile"]]) {
      const c = computer({ platform });
      // a new .bash_profile would hide it
      if (has) c.write(path.join(c.home, has), "");
      await c.install({ env: { SHELL: shell } });
      expect(fs.readFileSync(path.join(c.home, file), "utf8")).toBe(`\n${PATH_LINE}\n`);
    }
  });

  it("leaves the profile alone when the PATH has it, the line is there, the shell can't be asked or it can't be read", async () => {
    const has = computer();
    await has.install({ ownPath: async () => `/usr/bin:${has.bin}` });
    expect(fs.existsSync(has.profile)).toBe(false);

    // install.sh's line, later deleted: that was the once
    const there = computer();
    there.write(there.profile, `${PATH_LINE}\n`);
    await there.install();
    fs.writeFileSync(there.profile, "");
    await there.install();
    expect(fs.readFileSync(there.profile, "utf8")).toBe("");

    const unknown = computer();
    await unknown.install({ ownPath: async () => null });
    expect(fs.existsSync(unknown.profile)).toBe(false);
    expect(unknown.config.commandPathAdded).toBeUndefined();

    const folder = computer();
    fs.mkdirSync(folder.profile);
    expect(await folder.install()).toBe("written");
    expect(folder.lines.join()).toContain("couldn't read");
  });
});

describe("the app's command on Windows", () => {
  const files = (who = RELEASE, folder = "C:\\Program Files\\Bubble AI") =>
    commandFiles({ platform: "win32", bin: "C:\\Users\\Zoë\\.local\\bin", who, node: `${folder}\\resources\\wisp\\node\\node.exe`, cli: `${folder}\\resources\\wisp\\bin\\bubble-ai.mjs`, stateDir: `C:\\Users\\Zoë\\${who.stateDir}`, logs: "C:\\Users\\Zoë\\logs" });

  it("is install.ps1's pair: an ASCII .cmd that starts a UTF-8 .ps1", () => {
    const [entry, cmd] = files();
    expect(entry.file).toBe("C:\\Users\\Zoë\\.local\\bin\\bubble-ai-entry.ps1");
    expect(cmd.file).toBe("C:\\Users\\Zoë\\.local\\bin\\bubble-ai.cmd");
    expect(cmd.content).toMatch(/^@echo off\r\nrem bubble-ai-desktop-command[^\r\n]*\r\nsetlocal\r\nset "PSModulePath="\r\n"%SystemRoot%\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0bubble-ai-entry\.ps1" %\*\r\n$/);
    expect(/^[\x00-\x7f]*$/.test(cmd.content)).toBe(true);
    expect(entry.content.startsWith("\ufeff# bubble-ai-desktop-command")).toBe(true);
    for (const line of ["$node = 'C:\\Program Files\\Bubble AI\\resources\\wisp\\node\\node.exe'", "[Console]::Error.WriteLine('The Bubble AI app was moved or removed. Open it once to fix this command.')", "  exit 127", "$env:BUBBLE_DATA_DIR = 'C:\\Users\\Zoë\\.bubble-ai\\data'", "$env:BUBBLE_FROM_APP = '1'", "& $node $cli @args", "exit $LASTEXITCODE"])
      expect(entry.content).toContain(`${line}`);
    expect(entry.content).not.toContain("$env:PORT");
    expect(entry.content).toContain("if (\"$env:BUBBLE_CHANNEL$env:WISP_CHANNEL$env:WARREN_CHANNEL\" -match 'beta') {\r\n");
  });

  it("is bubble-beta for the beta, and doubles every kind of single quote", () => {
    const [entry, cmd] = files(BETA, "C:\\O'Brien\\Jo’s apps");
    expect(cmd.file.endsWith("\\bubble-beta.cmd")).toBe(true);
    expect(entry.content).toContain("$cli = 'C:\\O''Brien\\Jo’’s apps\\resources\\wisp\\bin\\bubble-ai.mjs'");
    for (const line of ["$env:BUBBLE_CHANNEL = 'beta'", "$env:BUBBLE_NODE_DIR = 'C:\\Users\\Zoë\\.bubble-beta'", "$env:PORT = '4757'", "Remove-Item Env:WISP_DATA_DIR -ErrorAction SilentlyContinue"]) expect(entry.content).toContain(line);
  });

  // made on this computer, so the paths are this computer's; what Windows does with them isn't run here
  it.skipIf(!unix)("writes both, adds the folder to the user's Path once and keeps install.ps1's", async () => {
    const c = computer({ platform: "win32" });
    const posix = c.options.resourcesPath.replace(/\//g, "\\");
    const fake = new Map<string, string>([[`${posix}\\wisp\\node\\node.exe`, "x"], [`${posix}\\wisp\\bin\\bubble-ai.mjs`, "x"]]);
    const win = fakeWindows(fake);
    const options = { home: "C:\\Users\\me", resourcesPath: posix, execPath: "C:\\Apps\\Bubble AI.exe", env: {}, fs: win };
    expect(await c.install(options)).toBe("written");
    expect([...fake.keys()].filter((k) => k.includes(".local\\bin\\bubble"))).toEqual(["C:\\Users\\me\\.local\\bin\\bubble-ai-entry.ps1", "C:\\Users\\me\\.local\\bin\\bubble-ai.cmd"]);
    expect(await c.install(options)).toBe("unchanged");
    expect(c.ran).toHaveLength(1);
    const script = c.ran[0].at(-1)!;
    expect(script).toContain("$bin = 'C:\\Users\\me\\.local\\bin'");
    expect(script).toContain("DoNotExpandEnvironmentNames");
    expect(script).toContain("GetValueKind('Path')");

    const theirs = "@echo off\r\n\"%SystemRoot%\\powershell.exe\" -File \"%~dp0bubble-ai-entry.ps1\" %*\r\n";
    fake.set("C:\\Users\\me\\.local\\bin\\bubble-ai.cmd", theirs);
    fake.set("C:\\Users\\me\\.local\\bin\\bubble-ai-entry.ps1", `\ufeff& '${posix}\\wisp\\node\\node.exe' '${posix}\\wisp\\bin\\bubble-ai.mjs' @args\r\nexit $LASTEXITCODE\r\n`);
    expect(await c.install(options)).toBe("kept");
    fake.set("C:\\Users\\me\\.local\\bin\\bubble-ai-entry.ps1", "\ufeff& 'C:\\gone\\node.exe' 'C:\\gone\\bin\\bubble-ai.mjs' @args\r\nexit $LASTEXITCODE\r\n");
    fake.set("C:\\Users\\me\\.local\\bin\\bubble-ai.cmd", "@echo off\r\n\"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\" -NoProfile -ExecutionPolicy Bypass -File \"%~dp0bubble-ai-entry.ps1\" %*\r\n");
    expect(await c.install(options)).toBe("written");
  });
});

/** Just enough of a file system for Windows paths, which this computer's can't hold. */
function fakeWindows(files: Map<string, string>) {
  const stat = (file: string) => {
    const text = files.get(file);
    if (text === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return { isFile: () => true, isSymbolicLink: () => false, size: text.length, mode: 0o755 };
  };
  return {
    lstatSync: stat, statSync: stat, existsSync: (f: string) => files.has(f), realpathSync: (f: string) => f,
    readFileSync: (f: string) => files.get(f)!, writeFileSync: (f: string, text: string) => void files.set(f, text),
    renameSync: (a: string, b: string) => { files.set(b, files.get(a)!); files.delete(a); },
    rmSync: (f: string) => void files.delete(f), chmodSync: () => {}, mkdirSync: () => {}, appendFileSync: () => {},
  };
}

describe.skipIf(!unix)("which commands removal may delete", () => {
  it("knows the app's and the installers' wrappers, and leaves anyone else's", async () => {
    const c = computer();
    await c.install();
    expect(ourCommand(fs, c.command)).toBe(true);
    const file = (name: string, text: string) => c.write(path.join(c.root, name), text);
    expect(ourCommand(fs, file("a", "#!/bin/sh\nexec '/n/node' '/o'\\''k/bin/wisp-hub.mjs' \"$@\"\n"))).toBe(true);
    expect(ourCommand(fs, file("b", "#!/bin/sh\nexec '/n/node' '/o'\\''k/bin/bubble-ai-hub.mjs' \"$@\"\n"))).toBe(true);
    expect(ourCommand(fs, file("c", "#!/bin/sh\necho mine\n"))).toBe(false);
    expect(ourCommand(fs, file("d", "#!/bin/sh\nexec '/n/node' '/x/other.mjs' \"$@\"\n"))).toBe(false);
    fs.symlinkSync(file("tool", "x"), path.join(c.root, "link"));
    expect(ourCommand(fs, path.join(c.root, "link"))).toBe(false);
  });
});
