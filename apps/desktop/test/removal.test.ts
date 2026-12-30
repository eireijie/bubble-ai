import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
const { LIST, WORD, createRemoval, locations, helperScript } = createRequire(import.meta.url)("../src/removal.cjs");

vi.setConfig({ testTimeout: 60_000 }); // each test starts many small processes
const win = process.platform === "win32";
const repo = path.resolve(__dirname, "../../..");
const script = fs.readFileSync(path.join(repo, "uninstall.sh"), "utf8");
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

const STUBS = `
log() { echo "$(basename "$0") $*" >> "$STUB_LOG"; }
log "$@"
case "$(basename "$0") $*" in
  "container ls -a") printf 'ID IMAGE\\nwisp-cmp_new img\\nwarren-cmp_old img\\nbuildkit img\\nmy-wisp-cmp_x img\\n' ;;
  # in two goes, as a real one with many images writes: whoever stops reading at the first match cuts it off
  "container image list") printf 'NAME TAG DIGEST\\nwisp-computer abc d\\n'; sleep 0.1; printf 'ghcr.io/eireijie/wisp-computer def d\\nwarren-computer old d\\nnginx latest d\\n' ;;
  "docker info") exit 0 ;;
  "docker ps -a --format {{.Names}}") printf 'wisp-cmp_dock\\nother\\n' ;;
  "docker images --format {{.Repository}}:{{.Tag}}") printf 'wisp-computer:1\\nredis:7\\n' ;;
  "docker images -q "*) printf 'abc\\n' ;;
  "tailscale status --json") cat "$STUB_DIR/ts-status.json" ;;
  "tailscale serve status --json") cat "$STUB_DIR/ts-serve.json" ;;
  "tailscale funnel --https=443 off"|"tailscale serve --https=443 off"|"tailscale serve --https=443 --set-path=/ off") [ -f "$STUB_DIR/ts-stuck" ] || echo '{}' > "$STUB_DIR/ts-serve.json" ;;
  "tailscale funnel --https=8443 --set-path="*" off") [ -f "$STUB_DIR/ts-stuck" ] || echo '{}' > "$STUB_DIR/ts-serve.json" ;;
esac
[ -f "$STUB_DIR/fail-$(basename "$0")-$1" ] && exit 1
exit 0`;

/** The same stand-ins on Windows, where a shell script isn't a program: the removal gets this in place of starting any. Agents' computers are all Docker's there, and the services are scheduled tasks. */
const windowsRun = (stubs: string, stubLog: string, tasks: Set<string>) => async (bin: string, args: string[]) => {
  const said = (stdout: string, code = 0) => ({ code, stdout, stderr: "" });
  const line = `${bin} ${args.join(" ")}`, serve = path.join(stubs, "ts-serve.json");
  fs.appendFileSync(stubLog, `${line}\n`);
  if (bin === "container") return said("", 1);
  if (fs.existsSync(path.join(stubs, `fail-${bin}-${args[0]}`))) return said("", 1);
  if (bin === "powershell.exe") {
    const named = [...tasks].filter((name) => line.includes(`'${name}'`));
    if (line.includes("Unregister-ScheduledTask")) named.forEach((name) => tasks.delete(name));
    return said(line.includes("Get-ScheduledTask") ? named.join("\r\n") : "");
  }
  if (line === "docker ps -a --format {{.Names}}") return said("wisp-cmp_new\nwarren-cmp_old\nwisp-cmp_dock\nmy-wisp-cmp_x\nother\n");
  if (line === "docker images --format {{.Repository}}:{{.Tag}}") return said("wisp-computer:1\nredis:7\n");
  if (line === "tailscale status --json") return said(fs.readFileSync(path.join(stubs, "ts-status.json"), "utf8"));
  if (line === "tailscale serve status --json") return said(fs.readFileSync(serve, "utf8"));
  if (/^tailscale (?:funnel|serve) --https=\d+ .*off$/.test(line) && !fs.existsSync(path.join(stubs, "ts-stuck"))) fs.writeFileSync(serve, "{}");
  return said("");
};

/** A whole Bubble AI on a made-up computer: a temp HOME, system folders, and stand-ins for every command. */
function computer(platform: "darwin" | "linux" | "win32" = win ? "win32" : process.platform === "linux" ? "linux" : "darwin") {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wisp-removal-"))); roots.push(root);
  const home = path.join(root, "home"), stubs = path.join(root, "stubs"), outside = path.join(root, "outside");
  const appData = platform === "darwin" ? path.join(home, "Library/Application Support") : platform === "win32" ? path.join(home, "AppData/Roaming") : path.join(home, ".config");
  const tasks = new Set<string>(platform === "win32" ? LIST.scheduledTasks : []);
  const write = (file: string, content = "x") => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); return file; };
  const W = (rel: string, content = "x") => write(path.join(home, rel), content);
  fs.mkdirSync(stubs, { recursive: true });
  for (const c of ["launchctl", "systemctl", "container", "docker", "tailscale", "osascript", "sudo", "zenity"]) fs.writeFileSync(path.join(stubs, c), `#!/bin/sh${STUBS}\n`, { mode: 0o755 });
  const stubLog = path.join(root, "stub.log");
  write(path.join(stubs, "ts-status.json"), JSON.stringify({ Self: { DNSName: "mac.tail.ts.net." } }));
  write(path.join(stubs, "ts-serve.json"), JSON.stringify({ Web: { "mac.tail.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4747" } } } } }));
  if (platform === "darwin") {
    for (const s of LIST.launchAgents) W(`Library/LaunchAgents/${s}.plist`);
    for (const [b, id] of LIST.products) write(path.join(root, `Applications/${b}.app/Contents/Info.plist`), `<string>ai.${id}.desktop</string>`);
    W("Library/Logs/Bubble AI/hub.log"); W("Library/Preferences/ai.bubbleai.desktop.plist"); W("Library/Caches/ai.bubbleai.desktop/c"); W("Library/Saved Application State/ai.bubbleai.desktop.savedState/s");
  } else if (platform === "linux") for (const s of LIST.systemdUnits) W(`.config/systemd/user/${s}.service`);
  W(path.relative(home, path.join(appData, "Bubble AI/desktop.json")));
  W(path.relative(home, path.join(appData, "Wisp/desktop.json")));
  W(path.relative(home, path.join(appData, "Warren/desktop.json")));
  fs.mkdirSync(path.join(home, ".local/bin"), { recursive: true });
  /** A command as it's installed: a link, or on Windows a .cmd (and the .ps1 it starts). */
  const command = (name: string) => path.join(home, ".local/bin", platform === "win32" ? `${name}.cmd` : name);
  for (const c of LIST.commands)
    if (platform === "win32") {
      // as install.ps1 writes them
      fs.writeFileSync(command(c), `@echo off\r\n"powershell.exe" -File "%~dp0${c}-entry.ps1" %*\r\n`);
      fs.writeFileSync(path.join(home, ".local/bin", `${c}-entry.ps1`), `\ufeff& 'C:\\node.exe' 'C:\\bubble-ai\\bin\\bubble-ai.mjs' @args\r\nexit $LASTEXITCODE\r\n`);
    } else fs.symlinkSync("/nowhere", command(c));
  W(".local/bin/not-ours");
  W(".bubble-ai/node.json"); W(".bubble-ai/data/wisp.db"); W(".bubble-ai/agents/a/f");
  W("wisp/package.json", '{ "name": "wisp" }'); W("wisp/data/wisp.db"); W("wisp/apps/x");
  W("warren/package.json", '{ "name": "warren" }');
  fs.symlinkSync(path.join(home, ".bubble-ai"), path.join(home, ".wisp"), "junction");
  fs.symlinkSync(path.join(home, ".wisp"), path.join(home, ".warren"), "junction");
  W("Documents/keep.txt");
  write(path.join(outside, "precious"));
  const env = { PATH: `${stubs}:/usr/bin:/bin`, HOME: home, STUB_LOG: stubLog, STUB_DIR: stubs };
  const make = (extra = {}) => createRemoval({ platform, home, appData, root, env, tmpdir: fs.realpathSync(os.tmpdir()), pid: 999999, ...(platform === "win32" ? { run: windowsRun(stubs, stubLog, tasks) } : {}), ...extra });
  const tree = () => (execFileSync("find", [root, "-not", "-path", `${stubs}*`, "-not", "-name", "stub.log", "-not", "-path", "*com.apple.python*"], { encoding: "utf8" }).split("\n").filter(Boolean).map((f) => f.slice(root.length)).sort());
  const calls = () => (fs.existsSync(stubLog) ? fs.readFileSync(stubLog, "utf8").split("\n").filter(Boolean) : []);
  return { platform, root, home, appData, stubs, outside, env, write, W, make, tree, calls, stubLog, tasks, command };
}
/** A path in the home folder as people see it. */
const tilde = (...rel: string[]) => rel.map((r) => path.join("~", r)).join(", ");
const allIds = ["data", "vms", "services", "image", "app", "commands", "state", "install"];
const finishNow = (r: ReturnType<typeof computer>, removal: any) => {
  const { file } = removal.finish();
  if (r.platform === "win32") {
    // its message box waits for a person: what it says goes to the log, as with the Mac's stand-in for osascript
    const script = fs.readFileSync(file, "utf8"), box = "[void][System.Windows.Forms.MessageBox]::Show($message, 'Bubble AI')";
    expect(script).toContain(box);
    fs.writeFileSync(file, script.replace(box, () => `Add-Content -LiteralPath '${r.stubLog}' -Value $message`));
  }
  const out = r.platform === "win32"
    ? spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file], { encoding: "utf8" })
    : spawnSync("/bin/sh", [file], { env: r.env as NodeJS.ProcessEnv, encoding: "utf8" });
  expect(out.status, out.stderr).toBe(0);
};
async function realSpawnless(r: ReturnType<typeof computer>, extra = {}) {
  return r.make({ spawn: () => ({ unref() {} }), ...extra });
}

describe("what's on this computer", () => {
  it("finds both names, including VMs a wisp-only check misses, and nobody else's", async () => {
    const r = computer();
    const removal = await realSpawnless(r);
    const scan = await removal.scan({});
    const byId = Object.fromEntries(scan.items.map((i: any) => [i.id, i]));
    expect(Object.keys(byId).sort()).toEqual([...allIds].sort());
    expect(byId.vms.label).toBe("Agent computers · 3");
    expect(byId.vms.detail).toContain("1 with old warren names");
    expect(byId.data.group).toBe("lost");
    expect(byId.state.detail).toBe(tilde(".bubble-ai", ".wisp", ".warren"));
    expect(byId.install.detail).toBe(tilde("wisp", "warren"));
    expect(scan.tailscale).toBe(true);
  });

  it("leaves a folder that's only called wisp out of the list", async () => {
    const r = computer();
    fs.rmSync(path.join(r.home, "warren"), { recursive: true });
    r.W("wisp/package.json", '{ "name": "my-own-project" }');
    const scan = await (await realSpawnless(r)).scan({});
    expect(scan.items.find((i: any) => i.id === "install")).toBeUndefined();
    expect(scan.items.find((i: any) => i.id === "data").detail).toContain(tilde(".bubble-ai/data"));
    expect(scan.items.find((i: any) => i.id === "data").detail).not.toContain(tilde("wisp/data"));
  });

  it("keeps a memory folder and data folder elsewhere, and says so", async () => {
    const r = computer();
    const scan = await (await realSpawnless(r)).scan({ memoryPath: path.join(r.home, "Documents/Notes"), dataDir: path.join(r.home, "Documents/data") });
    expect(scan.kept).toEqual(expect.arrayContaining([`your memory folder at ${tilde("Documents/Notes")}`, `the data folder at ${tilde("Documents/data")}`]));
  });

  // there are none on Windows
  it.skipIf(win)("hands system installs to an admin instead of asking for a password", async () => {
    const r = computer();
    r.write(path.join(r.root, "var/lib/wisp/wisp.db"));
    r.write(path.join(r.root, "opt/wisp/compose.yaml"));
    const removal = await realSpawnless(r);
    const scan = await removal.scan({});
    expect(scan.manual.map((m: any) => m.command).join()).toContain("sudo rm -rf");
    await removal.start(allIds, WORD);
    expect(fs.existsSync(path.join(r.root, "var/lib/wisp/wisp.db"))).toBe(true);
    expect(r.calls().filter((c) => c.startsWith("sudo"))).toEqual([]);
  });
});

describe("the allow-list", () => {
  const refused = (removal: any, file: string) => expect(() => removal.guard(file), file).toThrow(/Refused/);

  it("refuses everything that isn't Bubble AI's", async () => {
    const r = computer();
    const removal = await realSpawnless(r);
    for (const file of [r.home, path.dirname(r.home), "/", path.join(r.home, "Documents"), path.join(r.home, "Documents/keep.txt"), path.join(r.home, ".bubble-ai/../Documents"), path.join(r.home, ".local/bin/not-ours"), path.join(r.home, ".local/bin"), path.join(r.home, "Library"), path.join(r.outside, "precious"), "relative/.bubble-ai", "", path.join(r.home, ".wisp2"), path.join(r.root, "Applications/Other.app"), path.join(r.root, "var/lib/wisp")]) refused(removal, file);
    refused(removal, undefined as unknown as string);
  });

  it("deletes a link and never what it points at", async () => {
    const r = computer();
    fs.rmSync(path.join(r.home, ".bubble-ai"), { recursive: true });
    fs.symlinkSync(r.outside, path.join(r.home, ".bubble-ai"), "junction");
    fs.rmSync(path.join(r.home, "wisp"), { recursive: true });
    fs.symlinkSync(r.outside, path.join(r.home, "wisp"), "junction");
    const removal = await realSpawnless(r);
    refused(removal, path.join(r.home, ".bubble-ai/precious"));
    await removal.scan({});
    const { steps } = await removal.start(allIds, WORD);
    expect(steps.filter((s: any) => s.state === "failed")).toEqual([]);
    expect(fs.existsSync(path.join(r.outside, "precious"))).toBe(true);
    expect(fs.existsSync(path.join(r.home, ".bubble-ai"))).toBe(false);
    expect(fs.existsSync(path.join(r.home, "wisp"))).toBe(false);
  });

  it("doesn't follow a link inside a folder it deletes", async () => {
    const r = computer();
    fs.symlinkSync(r.outside, path.join(r.home, ".bubble-ai/agents/link"), "junction");
    const removal = await realSpawnless(r);
    await removal.scan({});
    await removal.start(allIds, WORD);
    expect(fs.existsSync(path.join(r.outside, "precious"))).toBe(true);
    expect(fs.existsSync(path.join(r.home, ".bubble-ai"))).toBe(false);
  });

  it.skipIf(win)("deletes a command only when Bubble AI wrote it", async () => {
    const r = computer();
    const file = (name: string) => path.join(r.home, ".local/bin", name);
    for (const name of ["bubble-ai", "bubble-ai-hub", "bubble-ai-mcp", "wisp"]) fs.rmSync(file(name));
    r.W(".local/bin/bubble-ai", "#!/bin/sh\n# bubble-ai-desktop-command: the app's\n"); // the desktop app's
    r.W(".local/bin/bubble-ai-hub", "#!/bin/sh\nexec '/n/node' '/h/bubble-ai/bin/bubble-ai-hub.mjs' \"$@\"\n"); // install.sh's
    r.W(".local/bin/bubble-ai-mcp", "#!/bin/sh\necho someone else's\n");
    fs.symlinkSync(path.join(r.outside, "precious"), file("wisp")); // a link to something else
    const removal = await realSpawnless(r);
    for (const name of ["bubble-ai-mcp", "wisp"]) refused(removal, file(name));
    await removal.scan({});
    const { steps } = await removal.start(["commands"], WORD);
    expect(steps.filter((s: any) => s.state === "failed")).toEqual([]);
    expect(fs.readdirSync(path.join(r.home, ".local/bin")).sort()).toEqual(["bubble-ai-mcp", "not-ours", "wisp"]);
  });

  it.skipIf(win)("in the beta, takes bubble-beta and leaves bubble-ai", async () => {
    const r = computer();
    const mine = r.W(".local/bin/bubble-beta", "#!/bin/sh\n# bubble-ai-desktop-command\n");
    const removal = await realSpawnless(r, { who: createRequire(import.meta.url)("../src/identity.cjs").BETA });
    await removal.scan({});
    await removal.start(["commands"], WORD);
    expect(fs.existsSync(mine)).toBe(false);
    expect(fs.lstatSync(r.command("bubble-ai")).isSymbolicLink()).toBe(true);
  });

  it("refuses an app bundle that isn't Bubble AI, and a folder swapped after the scan", async () => {
    const r = computer();
    if (r.platform !== "darwin") return;
    const removal = await realSpawnless(r);
    await removal.scan({});
    r.write(path.join(r.root, "Applications/Bubble AI.app/Contents/Info.plist"), "com.other.app");
    r.W("wisp/package.json", '{ "name": "someone-else" }');
    expect(() => removal.finish()).toThrow(/Refused|nothing left/);
    const { steps } = await removal.start(["install"], WORD);
    expect(steps.find((s: any) => s.id === "install").state).toBe("failed");
    expect(fs.existsSync(path.join(r.home, "wisp/apps/x"))).toBe(true);
  });

  it("only accepts a test folder in the temp folder", () => {
    expect(() => createRemoval({ platform: "darwin", home: os.homedir(), appData: "/x", root: "/" })).toThrow(/temp folder/);
    const r = computer();
    expect(() => createRemoval({ platform: "darwin", home: os.homedir(), appData: "/x", root: r.root })).toThrow(/temp folder/);
  });

  it("takes the running copy only when it's really an installed Bubble AI", async () => {
    const r = computer();
    if (r.platform !== "darwin") return;
    r.write(path.join(r.home, "Downloads/Bubble AI.app/Contents/Info.plist"), "ai.bubbleai.desktop");
    const packaged = r.make({ packaged: true, execPath: path.join(r.home, "Downloads/Bubble AI.app/Contents/MacOS/Bubble AI") });
    expect(packaged.guard(path.join(r.home, "Downloads/Bubble AI.app"))).toBeTruthy();
    r.write(path.join(r.root, "Applications/wisp.app/Contents/Info.plist"), "ai.bubbleai.desktop");
    const lower = r.make({ packaged: true, execPath: path.join(r.root, "Applications/wisp.app/Contents/MacOS/Bubble AI") });
    expect(lower.guard(path.join(r.root, "Applications/wisp.app"))).toBeTruthy();
    expect((await lower.scan({})).items.find((i: any) => i.id === "app").detail.match(/wisp\.app/gi)).toHaveLength(1);
    // builds named bubble-ai.app (before the Mac executable name was set) are still found
    r.write(path.join(r.home, "Applications/bubble-ai.app/Contents/Info.plist"), "ai.bubbleai.desktop");
    const dashed = r.make({ packaged: true, execPath: path.join(r.home, "Applications/bubble-ai.app/Contents/MacOS/bubble-ai") });
    expect(dashed.guard(path.join(r.home, "Applications/bubble-ai.app"))).toBeTruthy();
    const onDisk = r.make({ packaged: true, execPath: "/Volumes/Bubble AI/Bubble AI.app/Contents/MacOS/Bubble AI" });
    expect((await onDisk.scan({})).manual.map((m: any) => m.label)).toContain("This copy of the app");
    expect(() => onDisk.guard("/Volumes/Bubble AI/Bubble AI.app")).toThrow(/Refused/);
  });
});

describe("removing", () => {
  it("needs the word", async () => {
    const r = computer();
    const removal = await realSpawnless(r);
    await removal.scan({});
    await expect(removal.start(allIds, "remove")).rejects.toThrow(/REMOVE/);
    expect(r.calls().some((c) => / rm /.test(c))).toBe(false);
    expect(fs.existsSync(path.join(r.home, ".bubble-ai"))).toBe(true);
  });

  it("removes only what's ticked, and what relies on a service takes the service", async () => {
    const r = computer();
    const removal = await realSpawnless(r);
    await removal.scan({});
    await removal.start(["install"], WORD);
    expect(fs.readdirSync(path.join(r.home, "wisp"))).toEqual(["data"]);
    expect(fs.existsSync(path.join(r.home, ".bubble-ai/node.json"))).toBe(true);
    expect(fs.lstatSync(r.command("wisp")).isSymbolicLink()).toBe(!win);
    expect(r.calls().some((c) => /^(?:container|docker) rm/.test(c))).toBe(false);
    expect(r.calls().some((c) => c.startsWith("launchctl bootout") || c.startsWith("systemctl --user disable") || c.includes("Unregister-ScheduledTask"))).toBe(true);
    expect([...r.tasks]).toEqual([]);
  });

  it("keeps chats, memory and files when they're unticked, wherever they sit", async () => {
    const r = computer();
    const removal = await realSpawnless(r);
    await removal.scan({});
    const { steps } = await removal.start(allIds.filter((id) => id !== "data"), WORD);
    expect(steps.filter((s: any) => s.state === "failed")).toEqual([]);
    expect(fs.existsSync(path.join(r.home, ".bubble-ai/data/wisp.db"))).toBe(true);
    expect(fs.existsSync(path.join(r.home, "wisp/data/wisp.db"))).toBe(true);
    expect(fs.existsSync(path.join(r.home, ".bubble-ai/node.json"))).toBe(false);
    expect(fs.readdirSync(path.join(r.home, "wisp"))).toEqual(["data"]);
  });

  it("a failed step doesn't hide or stop the others, and the helper repeats it", async () => {
    const r = computer();
    // one of the three is Docker's on a Mac and Linux, and all of them on Windows
    r.write(path.join(r.stubs, win ? "fail-docker-rm" : "fail-container-rm"));
    const removal = await realSpawnless(r);
    await removal.scan({});
    const { steps } = await removal.start(allIds, WORD);
    const vm = steps.find((s: any) => s.id === "vms");
    expect(vm.state).toBe("failed");
    expect(vm.label).toBe(win ? "0 of 3 agent computers deleted" : "1 of 3 agent computers deleted");
    expect(vm.detail).toContain(win ? "Run: docker rm -f wisp-cmp_new" : "Run: container rm wisp-cmp_new");
    expect(steps.find((s: any) => s.id === "state").state).toBe("done");
    expect(steps.at(-1)).toMatchObject({ id: "app", state: "later" });
    finishNow(r, removal);
    const report = fs.readFileSync(path.join(r.home, "Bubble AI removal report.txt"), "utf8");
    expect(report).toContain("wisp-cmp_new");
    expect(r.calls().join("\n")).toContain("except for");
  });

  it("the helper removes the app last and says it's done", async () => {
    const r = computer();
    const removal = await realSpawnless(r);
    await removal.scan({});
    await removal.start(allIds, WORD);
    expect(fs.existsSync(path.join(r.appData, "Bubble AI"))).toBe(true);
    finishNow(r, removal);
    expect(fs.existsSync(path.join(r.appData, "Bubble AI"))).toBe(false);
    expect(fs.existsSync(path.join(r.home, "Bubble AI removal report.txt"))).toBe(false);
    expect(fs.existsSync(path.join(r.home, "Documents/keep.txt"))).toBe(true);
  });
});

describe("Tailscale", () => {
  const off = (calls: string[]) => calls.filter((c) => c.startsWith("tailscale") && c.endsWith("off"));

  it("turns off the address when the hub goes", async () => {
    const r = computer();
    const removal = await realSpawnless(r);
    await removal.scan({});
    const { steps } = await removal.start(["services"], WORD);
    expect(off(r.calls())).toEqual(["tailscale funnel --https=443 off", "tailscale serve --https=443 off"]);
    expect(steps.find((s: any) => s.id === "tailscale").state).toBe("done");
  });

  it("leaves it alone when the hub stays", async () => {
    const r = computer();
    const removal = await realSpawnless(r);
    await removal.scan({});
    await removal.start(["commands", "vms"], WORD);
    expect(off(r.calls())).toEqual([]);
  });

  it("goes with the app when the app runs the hub, and stays for a device-only service", async () => {
    const r = computer();
    for (const name of [...LIST.launchAgents, ...LIST.systemdUnits]) if (!/node/.test(name)) { fs.rmSync(path.join(r.home, "Library/LaunchAgents", `${name}.plist`), { force: true }); fs.rmSync(path.join(r.home, ".config/systemd/user", `${name}.service`), { force: true }); }
    for (const name of [...r.tasks]) if (!/node/.test(name)) r.tasks.delete(name);
    const removal = await realSpawnless(r);
    await removal.scan({ localHub: true });
    await removal.start(["services"], WORD);
    expect(off(r.calls())).toEqual([]);
    await removal.start(["app"], WORD);
    expect(off(r.calls()).length).toBe(2);
  });

  it.each([
    ["another app's address", { "/": { Proxy: "http://127.0.0.1:3000" } }],
    ["a port other than the hub's", { "/": { Proxy: "http://127.0.0.1:47470" } }],
    ["a path that isn't the root", { "/wisp": { Proxy: "http://127.0.0.1:4747" } }],
  ])("doesn't touch %s", async (_name, Handlers) => {
    const r = computer();
    r.write(path.join(r.stubs, "ts-serve.json"), JSON.stringify({ Web: { "mac.tail.ts.net:443": { Handlers } } }));
    const removal = await realSpawnless(r);
    await removal.scan({});
    const { steps } = await removal.start(allIds, WORD);
    expect(off(r.calls())).toEqual([]);
    expect(steps.find((s: any) => s.id === "tailscale")).toBeUndefined();
  });

  it("removes only the root when something else shares the address", async () => {
    const r = computer();
    r.write(path.join(r.stubs, "ts-serve.json"), JSON.stringify({ Web: { "mac.tail.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4747" }, "/mine": { Proxy: "http://127.0.0.1:9000" } } } } }));
    const removal = await realSpawnless(r);
    await removal.scan({});
    await removal.start(["services"], WORD);
    expect(off(r.calls())).toEqual(["tailscale serve --https=443 --set-path=/ off"]);
  });

  it("closes the door for Grok, ChatGPT and Claude, and only Bubble AI's paths on it", async () => {
    const r = computer();
    const door = { "/mcp": { Proxy: "http://127.0.0.1:4747/mcp" }, "/oauth/token": { Proxy: "http://127.0.0.1:4747/oauth/token" }, "/theirs": { Proxy: "http://127.0.0.1:9000/theirs" } };
    r.write(path.join(r.stubs, "ts-serve.json"), JSON.stringify({ Web: { "mac.tail.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4747" } } }, "mac.tail.ts.net:8443": { Handlers: door } }, AllowFunnel: { "mac.tail.ts.net:8443": true } }));
    const removal = await realSpawnless(r);
    await removal.scan({});
    await removal.start(["services"], WORD);
    expect(off(r.calls())).toEqual(["tailscale funnel --https=8443 --set-path=/mcp off", "tailscale funnel --https=8443 --set-path=/oauth/token off", "tailscale funnel --https=443 off", "tailscale serve --https=443 off"]);
  });

  it("reports an address that stayed on", async () => {
    const r = computer();
    r.write(path.join(r.stubs, "ts-stuck"));
    const removal = await realSpawnless(r);
    await removal.scan({});
    const { steps } = await removal.start(["services"], WORD);
    expect(steps.find((s: any) => s.id === "tailscale")).toMatchObject({ state: "failed" });
    expect(steps.find((s: any) => s.id === "tailscale").detail).toContain("tailscale serve --https=443 off");
    expect(steps.find((s: any) => s.id === "services").state).toBe("done");
  });
});

describe("backups", () => {
  it("copies the data folder, with the database through the snapshot, and not into what's going", async () => {
    const r = computer();
    const removal = await realSpawnless(r);
    r.W(".bubble-ai/data/vault/note.md", "hello");
    r.W(".bubble-ai/data/wisp.db-wal", "torn");
    r.W(".bubble-ai/data/wisp.db.before-0.1.24", "old sign-ins in the clear");
    fs.rmSync(path.join(r.home, "wisp/data"), { recursive: true });
    await removal.scan({});
    await expect(removal.backup(path.join(r.home, ".bubble-ai/backups"), async () => {})).rejects.toThrow(/isn't about to remove/);
    const out = await removal.backup(path.join(r.home, "Documents"), async (_from: string, to: string) => fs.writeFileSync(to, "snapshot"), "2026-11-01");
    expect(out).toBe(path.join(r.home, "Documents/Bubble AI backup 2026-11-01"));
    expect(fs.readFileSync(path.join(out, "vault/note.md"), "utf8")).toBe("hello");
    expect(fs.readFileSync(path.join(out, "wisp.db"), "utf8")).toBe("snapshot");
    expect(fs.existsSync(path.join(out, "wisp.db-wal"))).toBe(false);
    expect(fs.existsSync(path.join(out, "wisp.db.before-0.1.24"))).toBe(false);
  });
});

describe("the same list as uninstall.sh", () => {
  it("names everything on the shared list, for every platform's script branch", () => {
    for (const name of [...LIST.launchAgents, ...LIST.systemdUnits, ...LIST.commands, ...LIST.stateDirs.map((d: string) => `$HOME/${d}`), ...LIST.products.flat()]) expect(script, name).toContain(name);
    for (const dir of LIST.systemDirs) expect(script, dir).toContain(`$ROOT${dir}`);
    expect(script).toContain("(wisp|warren)-cmp_");
    expect(script).toContain("(wisp|warren)-computer");
    expect(LIST.vm.source).toBe("^(wisp|warren)-cmp_");
  });

  it("names what the README and the service code say on Windows", () => {
    const readme = fs.readFileSync(path.join(repo, "README.md"), "utf8");
    const at = locations({ platform: "win32", home: "C:\\Users\\a", appData: "C:\\Users\\a\\AppData\\Roaming" });
    for (const needle of ["%USERPROFILE%\\bubble-ai", "%USERPROFILE%\\.bubble-ai", "%APPDATA%\\Bubble AI", "%USERPROFILE%\\wisp", "%USERPROFILE%\\.wisp", "%APPDATA%\\Wisp", "**Bubble AI hub**", "**Wisp hub**", "**Wisp node**"]) expect(readme).toContain(needle);
    expect(at.installDirs[0]).toBe("C:\\Users\\a\\bubble-ai");
    expect(at.stateDirs[0]).toBe("C:\\Users\\a\\.bubble-ai");
    expect(at.appFiles[0]).toBe("C:\\Users\\a\\AppData\\Roaming\\Bubble AI");
    expect(at.commands).toContain("C:\\Users\\a\\.local\\bin\\bubble-ai.cmd");
    expect(at.commands).toContain("C:\\Users\\a\\.local\\bin\\wisp.cmd");
    expect(at.commands).toContain("C:\\Users\\a\\.local\\bin\\wisp-entry.ps1");
    expect(LIST.scheduledTasks).toEqual(["Bubble AI hub", "Bubble AI node", "Wisp hub", "Wisp node", "Warren hub", "Warren node"]);
    const install = fs.readFileSync(path.join(repo, "install.ps1"), "utf8");
    expect(install).toContain('@("bubble-ai", "bubble-ai-mcp", "bubble-ai-hub", "wisp", "wisp-mcp", "wisp-hub")');
    expect(install).toContain("$Alias-entry.ps1");
  });

  // the script is for Mac and Linux; Windows has the README's steps
  it.skipIf(win)("leaves exactly the same files as the script on the same computer", async () => {
    const a = computer(), b = computer();
    const scripted = spawnSync("bash", [path.join(repo, "uninstall.sh"), "--yes"], { env: { ...a.env, BUBBLE_UNINSTALL_ROOT: a.root } as NodeJS.ProcessEnv, encoding: "utf8" });
    expect(scripted.status, scripted.stderr).toBe(0);
    const removal = await realSpawnless(b);
    await removal.scan({});
    await removal.start(allIds, WORD);
    finishNow(b, removal);
    expect(b.tree()).toEqual(a.tree());
    const vmCalls = (calls: string[]) => calls.filter((c) => /^(container rm|docker rm|container image rm|docker rmi|tailscale \w+ --https)/.test(c)).sort();
    expect(vmCalls(b.calls())).toEqual(vmCalls(a.calls()));
    expect(a.tree()).toContain("/home/Documents/keep.txt");
    expect(a.tree()).not.toContain("/home/.bubble-ai");
  });

  it.skipIf(win)("the script's dry run changes nothing", () => {
    const a = computer();
    const before = a.tree();
    spawnSync("bash", [path.join(repo, "uninstall.sh"), "--dry-run"], { env: { ...a.env, BUBBLE_UNINSTALL_ROOT: a.root } as NodeJS.ProcessEnv, encoding: "utf8" });
    expect(a.tree()).toEqual(before);
  });
});

describe("the helper on Windows", () => {
  it("quotes paths, waits for the app and runs only the uninstaller it's given", () => {
    const text = helperScript({ platform: "win32", pid: 42, paths: ["C:\\Users\\o'neil\\AppData\\Roaming\\Bubble AI"], uninstaller: "C:\\Programs\\Bubble AI\\Uninstall Bubble AI.exe", failures: ["it's stuck"], report: "C:\\Users\\o'neil\\Bubble AI removal report.txt" });
    expect(text).toContain("Wait-Process -Id 42");
    expect(text).toContain("'C:\\Users\\o''neil\\AppData\\Roaming\\Bubble AI'");
    expect(text).toContain("Start-Process -Wait -FilePath 'C:\\Programs\\Bubble AI\\Uninstall Bubble AI.exe' -ArgumentList '/S'");
    expect(text).toContain("[void]$fail.Add('it''s stuck')");
  });
  it("quotes paths in the shell helper too", () => {
    const text = helperScript({ platform: "linux", pid: 7, paths: ["/home/o'neil/$(reboot)/.config/Bubble AI"], failures: [], report: "/home/o'neil/r.txt" });
    expect(text).toContain(`remove '/home/o'\\''neil/$(reboot)/.config/Bubble AI'`);
    expect(text).toContain("zenity");
  });
});
