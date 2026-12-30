import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HARNESSES, VM_HARNESSES, harnessInfo, runsInVm } from "@bubble-ai/core";
import { DockerVm, PRUNE_CONNECTIONS_SCRIPT, SIGNED_IN, SIGN_IN_COMMAND, recipeTag, runArgs, vmHostname, writeFileScript } from "../src/computers/docker.ts";
import { exec, jpegSize, perform, type Driver, type Look } from "../src/computers/driver.ts";
import { AT_SPI_INSTALL } from "../src/computers/at-spi.ts";
import { localFiles, shellFiles } from "../src/computers/transfer.ts";
import { spawn, spawnSync } from "node:child_process";
import { xdo } from "../src/computers/x11.ts";
import { textPieces } from "../src/computers/macos.ts";
import { discoverAgents, frontmatter, hermesModel, readDiscovered } from "../src/discover.ts";

describe("VM containers", () => {
  it("keep their home in a volume, share files with the device, and expose no ports", () => {
    const args = runArgs({ id: "cmp_x", name: "Nova's Desk!", kind: "vm", config: { resolution: "1440x900", cpus: 2, memoryGb: 4 } }, { name: "wisp-cmp_x", volume: "wisp-cmp_x-home", files: "/n/files", image: "wisp-computer:1" });
    expect(args.slice(0, 4)).toEqual(["run", "-d", "--name", "wisp-cmp_x"]);
    expect(args).toEqual(expect.arrayContaining(["--hostname", "nova-s-desk", "--restart", "no"]));
    expect(args).toEqual(expect.arrayContaining(["-e", "RESOLUTION=1440x900", "-v", "wisp-cmp_x-home:/home/wisp", "-v", "/n/files:/home/wisp/files", "--cpus", "2", "--memory", "4g"]));
    expect(args.join(" ")).not.toMatch(/ -p /);
    expect(args.at(-1)).toBe("wisp-computer:1");
    expect(runArgs({ id: "c", name: "x", kind: "vm", config: { resolution: "bad; rm -rf" } }, { name: "n", volume: "v", files: "f", image: "i" })).toContain("RESOLUTION=1280x800");
    // Apple's container has no hostname, restart policy or host alias options
    const apple = runArgs({ id: "c", name: "x", kind: "vm", config: { cpus: 1.5 } }, { name: "n", volume: "v", files: "f", image: "i", kind: "apple" });
    expect(apple).not.toContain("--hostname");
    expect(apple).not.toContain("--restart");
    expect(apple).not.toContain("--add-host");
    expect(apple).toEqual(expect.arrayContaining(["--cpus", "2"]));
  });

  it("name their image after a hash of its recipe, the same one CI publishes", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-recipe-"));
    fs.writeFileSync(path.join(dir, "start.sh"), "c");
    fs.writeFileSync(path.join(dir, "Dockerfile"), "a");
    fs.mkdirSync(path.join(dir, "desktop"));
    fs.writeFileSync(path.join(dir, "desktop", "dock.xml"), "b");
    // sha256 of every file's contents in path order (Dockerfile, desktop/dock.xml, start.sh): sha256("abc")
    expect(recipeTag(dir)).toBe("ba7816bf8f01");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("harnesses inside a VM", () => {
  it("can all be signed in from the VM's screen and checked, and are installed by the image", () => {
    const dockerfile = fs.readFileSync(new URL("../../../docker/computer/Dockerfile", import.meta.url), "utf8");
    expect(VM_HARNESSES).toEqual(expect.arrayContaining(["claude-code", "codex", "hermes", "kimi"]));
    for (const id of VM_HARNESSES) {
      expect(runsInVm(id)).toBe(true);
      expect(SIGN_IN_COMMAND[id], `${id} sign-in command`).toBeTruthy();
      expect(SIGNED_IN[id], `${id} signed-in check`).toBeTruthy();
      // the sign-in command starts the harness's own binary, which the image has to provide
      expect(SIGN_IN_COMMAND[id].split(" ")[0]).toBe(harnessInfo(id)!.binary);
    }
    expect(SIGN_IN_COMMAND.hermes).toBe("hermes setup");
    expect(SIGN_IN_COMMAND.kimi).toBe("kimi login");
    expect(dockerfile).toContain("@moonshot-ai/kimi-code@");
    expect(dockerfile).toContain("hermes-agent");
    expect(dockerfile).toContain("ln -s /opt/hermes/hermes-agent/venv/bin/hermes /usr/local/bin/hermes");
    // agents that only borrow the VM's screen are the other harnesses
    expect(HARNESSES.filter((h) => !runsInVm(h.id) && h.protocol === "acp").map((h) => h.id)).not.toContain("hermes");
  });
});

describe("X11 input", () => {
  it("builds xdotool commands", () => {
    expect(xdo.click(10, 20, "right", 2)).toEqual(["mousemove", "10", "20", "click", "--repeat", "2", "--delay", "80", "3"]);
    expect(xdo.scroll(5, 5, "down", 3)).toEqual(["mousemove", "5", "5", "click", "--repeat", "3", "--delay", "30", "5"]);
    expect(xdo.key({ mods: ["ctrl", "meta"], key: "Enter" })).toEqual(["key", "--clearmodifiers", "--", "ctrl+super+Return"]);
    // text after -- can't be read as an option
    expect(xdo.type("--help")).toEqual(["type", "--delay", "12", "--", "--help"]);
  });

  it("splits typed text into keystrokes and Return/Tab presses on a Mac", () => {
    expect(textPieces("a\r\nb\tc")).toEqual([{ text: "a" }, { code: 36 }, { text: "b" }, { code: 48 }, { text: "c" }]);
  });

  it("reads JPEG sizes", () => {
    const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");
    expect(jpegSize(jpeg)).toEqual({ width: 1, height: 1 });
    expect(jpegSize(Buffer.from("not a jpeg"))).toBeNull();
  });
});

describe("discovering existing agents", () => {
  it("finds Hermes profiles, OpenClaw workspaces and subagents, and reads one in full on demand", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-discover-"));
    const w = (p: string, t: string) => (fs.mkdirSync(path.dirname(path.join(home, p)), { recursive: true }), fs.writeFileSync(path.join(home, p), t));
    w(".hermes/SOUL.md", "# Desk Agent\nCalm.");
    w(".hermes/config.yaml", "model:\n  default: x\n");
    w(".hermes/profiles/work/SOUL.md", "Focused.");
    w(".hermes/profiles/work/memories/MEMORY.md", "- uses vim");
    w(".openclaw/workspace/SOUL.md", "Curious.");
    w(".openclaw/workspace/IDENTITY.md", "- **Name:** Clawd\n- Emoji: 🦞");
    w(".openclaw/workspace/AGENTS.md", "Check email every morning.");
    w(".openclaw/workspace/memory/2026-10-10.md", "Met Dana.");
    w(".config/opencode/agent/docs.md", "---\ndescription: Writes docs\n---\nWrite clear docs.");

    const found = discoverAgents(home);
    expect(found.map((a) => `${a.key}=${a.name}`).sort()).toEqual(["hermes:default=Desk Agent", "hermes:work=Hermes (work)", "openclaw:workspace=Clawd", "opencode:docs=docs"]);
    expect(found.find((a) => a.key === "hermes:work")).toMatchObject({ hasSoul: true, memoryCount: 1 });
    expect(found.every((a) => a.soul === undefined && a.memories === undefined)).toBe(true);

    const claw = readDiscovered("openclaw:workspace", home)!;
    expect(claw.soul).toContain("Curious.");
    expect(claw.instructions).toBe("Check email every morning.");
    expect(claw.memories).toEqual([{ name: "2026-10-10.md", content: "Met Dana." }]);
    expect(readDiscovered("nope", home)).toBeNull();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("finds the harness you already use, with its instructions and saved memories", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-setup-"));
    const w = (p: string, t: string) => (fs.mkdirSync(path.dirname(path.join(home, p)), { recursive: true }), fs.writeFileSync(path.join(home, p), t));
    w(".claude/CLAUDE.md", "Always answer in British English.");
    w(".claude/settings.json", JSON.stringify({ model: "opus" }));
    w(".claude/projects/-Users-me-shop/memory/user-likes.md", "Likes short answers.");
    w(".codex/AGENTS.md", "Run the tests before saying it's done.");
    w(".codex/config.toml", 'model = "gpt-5.6"\n');
    const found = discoverAgents(home);
    expect(found.find((a) => a.key === "claude-code:main")).toMatchObject({ name: "Claude Code (your setup)", model: "opus", memoryCount: 1, description: "your CLAUDE.md and 1 saved memory" });
    expect(found.find((a) => a.key === "codex:main")).toMatchObject({ name: "Codex (your setup)", model: "gpt-5.6" });
    expect(readDiscovered("claude-code:main", home)).toMatchObject({ instructions: "Always answer in British English.", memories: [{ name: "Users-me-shop-user-likes.md", content: "Likes short answers." }] });
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("reads Hermes' model setting as its ACP model id", () => {
    expect(hermesModel("model:\n  default: gpt-5.6-luna\n  provider: openai-codex\n  base_url: ''\nother: 1\n")).toBe("openai-codex:gpt-5.6-luna");
    expect(hermesModel("model: 'claude-x'\n")).toBe("claude-x");
    expect(hermesModel("model:\n  default: m1\n")).toBe("m1");
    expect(hermesModel("nothing: here\n")).toBeUndefined();
  });

  it("reads frontmatter", () => {
    expect(frontmatter("---\nname: a\nmodel: 'opus'\n---\nbody")).toEqual({ meta: { name: "a", model: "opus" }, body: "body" });
    expect(frontmatter("no meta")).toEqual({ meta: {}, body: "no meta" });
  });
});

// what runs inside a VM is for the Linux there: Windows has no sh, and Git's would write its own kind of paths
const describeInVm = describe.skipIf(process.platform === "win32");

describeInVm("moving files to and from a VM", () => {
  // the same scripts run inside VMs; here with this device's sh, HOME pointing at a scratch folder
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-vmfiles-"));
  const files = shellFiles((script, args, input) => exec("sh", ["-c", script, "sh", ...args], { input, env: { HOME: home } }));
  const gnuFind = spawnSync("find", [home, "-maxdepth", "0", "-printf", "%Y"]).stdout?.toString() === "d";

  it("saves into a folder it makes, numbering a name that's taken, and reads it back", async () => {
    expect(await files.write("~/Desktop", "notes.tar.gz", Buffer.from("one"))).toBe(path.join(home, "Desktop", "notes.tar.gz"));
    expect(await files.write("~/Desktop", "notes.tar.gz", Buffer.from("two"))).toBe(path.join(home, "Desktop", "notes.tar (1).gz"));
    expect(await files.write("~", ".env", Buffer.from("x"))).toBe(path.join(home, ".env"));
    expect(await files.write("~", ".env", Buffer.from("y"))).toBe(path.join(home, ".env (1)"));
    const bytes = Buffer.from([0, 255, 10, 13, 0]);
    const where = await files.write("~/odd name's", "bin.dat", bytes);
    expect((await files.read(where)).data).toEqual(bytes);
    expect(await files.mkdir("~", "Projects")).toBe(path.join(home, "Projects"));
    await expect(files.mkdir("~", "Projects")).rejects.toThrow(/already exists/);
    await expect(files.read("~/missing.txt")).rejects.toThrow(/no file/);
  });

  it.runIf(gnuFind)("lists a folder, folders first", async () => {
    const l = await files.list("~");
    expect(l.path).toBe(home);
    expect(l.entries.slice(0, 3).map((e) => [e.name, e.dir])).toEqual([["Desktop", true], ["odd name's", true], ["Projects", true]]);
  });
});

describe("files on a device's own screen", () => {
  it("stay inside the home folder", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-home-"));
    const files = localFiles(home);
    await files.write("~/Downloads", "a.txt", Buffer.from("hi"));
    expect((await files.list("~")).entries.map((e) => e.name)).toEqual(["Downloads"]);
    expect((await files.list("~")).parent).toBeNull();
    await expect(files.list(os.tmpdir())).rejects.toThrow(/home folder/);
    await expect(files.read("~/../../etc/hosts")).rejects.toThrow(/home folder|no hosts/);
    fs.symlinkSync(os.tmpdir(), path.join(home, "sneaky"), "junction");
    await expect(files.list("~/sneaky")).rejects.toThrow(/home folder/);
  });
});

describeInVm("secrets written inside a VM", () => {
  it("are never readable by others, even while being written, and folders made for them are private", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-vmwrite-"));
    const file = path.join(dir, "conn", "auth.json");
    const child = spawn("sh", ["-c", writeFileScript(file, "600")], { stdio: ["pipe", "ignore", "ignore"] });
    child.stdin.write("sec");
    let tmp: string | undefined;
    for (let i = 0; i < 200 && !tmp; i++) {
      await new Promise((r) => setTimeout(r, 10));
      tmp = fs.existsSync(path.dirname(file)) ? fs.readdirSync(path.dirname(file)).find((f) => f.endsWith(".tmp")) : undefined;
    }
    expect(tmp).toBeTruthy();
    // half written: private already, and not yet where a harness would read it
    expect(fs.statSync(path.join(path.dirname(file), tmp!)).mode & 0o777).toBe(0o600);
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    child.stdin.end("ret");
    await new Promise((r) => child.on("close", r));
    expect(fs.readFileSync(file, "utf8")).toBe("secret");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(file))).toEqual(["auth.json"]);
  });

  it("go when their run ends", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-vmclean-"));
    const log = path.join(dir, "args");
    const engine = path.join(dir, "engine");
    fs.writeFileSync(engine, `#!/bin/sh\necho "$@" > '${log}'\n`, { mode: 0o755 });
    const vm = Object.assign(Object.create(DockerVm.prototype), { engine: { bin: engine, kind: "docker" }, user: "wisp", name: "wisp-cmp_x" }) as DockerVm;
    await vm.cleanupRun("run_1/../x");
    expect(fs.readFileSync(log, "utf8").trim()).toBe("exec -u wisp wisp-cmp_x rm -rf /tmp/wisp-run-run_1x /tmp/wisp-run-run_1x.pid");
  });

  it("leave public files public", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-vmwrite-"));
    const file = path.join(dir, "tools.json");
    expect(spawnSync("sh", ["-c", writeFileScript(file, "644")], { input: "{}" }).status).toBe(0);
    expect(fs.statSync(file).mode & 0o777).toBe(0o644);
  });

  it("go when their connection does, and only then", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-vmprune-"));
    for (const name of ["mc_keep", "mc_gone", "mc gone too"]) {
      fs.mkdirSync(path.join(dir, name, "codex"), { recursive: true });
      fs.writeFileSync(path.join(dir, name, "codex", "auth.json"), "{}");
    }
    expect(spawnSync("sh", ["-c", PRUNE_CONNECTIONS_SCRIPT, "sh", dir, "mc_keep"]).status).toBe(0);
    expect(fs.readdirSync(dir)).toEqual(["mc_keep"]);
    // no folder at all is fine
    expect(spawnSync("sh", ["-c", PRUNE_CONNECTIONS_SCRIPT, "sh", path.join(dir, "missing")]).status).toBe(0);
  });
});

describe("a VM's name inside", () => {
  it("is \"shared\" for the shared computer, and its name otherwise (never the container's id)", () => {
    expect(vmHostname({ name: "Shared computer", config: { shared: true } })).toBe("shared");
    expect(vmHostname({ name: "Atlas's computer", config: {} })).toBe("atlas-s-computer");
    const spec = { id: "cmp_x", kind: "vm", name: "Shared computer", config: { shared: true } } as never;
    const args = runArgs(spec, { name: "wisp-cmp_x", volume: "v", files: "/f", image: "img", kind: "docker" });
    expect(args[args.indexOf("--hostname") + 1]).toBe("shared");
  });
});

// a script for the VM's Linux, run by this computer's shell
describe.skipIf(process.platform === "win32")("what AT-SPI needs, put into a VM that lacks it", () => {
  /** Runs the script with a dpkg-query and apt-get that only write down what they're asked. */
  const install = (o: { installed?: number; apt?: boolean; update?: number } = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-apt-"));
    const log = path.join(dir, "log");
    const program = (name: string, body: string) => fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    // only what the script needs, so there's no apt-get but the one here
    for (const tool of ["grep", "mktemp", "chmod", "mkdir", "rm"]) fs.symlinkSync(spawnSync("/bin/sh", ["-c", `command -v ${tool}`]).stdout.toString().trim(), path.join(dir, tool));
    program("dpkg-query", `for i in $(echo ${"x ".repeat(o.installed ?? 0)}); do echo 'install ok installed'; done`);
    if (o.apt !== false) program("apt-get", `echo "$DEBIAN_FRONTEND $*" >> ${log}; for a in "$@"; do [ "$a" = update ] && exit ${o.update ?? 0}; done; exit 0`);
    const r = spawnSync("/bin/sh", ["-c", AT_SPI_INSTALL], { env: { PATH: dir } });
    const asked = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [];
    fs.rmSync(dir, { recursive: true, force: true });
    return { code: r.status, asked };
  };

  it("installs only when something is missing, with package lists of its own that go afterwards", () => {
    expect(install({ installed: 3 })).toEqual({ code: 0, asked: [] });
    const { code, asked } = install({ installed: 2 });
    expect(code).toBe(0);
    expect(asked.map((a) => a.split(" ").includes("update"))).toEqual([true, false]);
    expect(asked[1]).toMatch(/^noninteractive .*install --no-install-recommends at-spi2-core gir1\.2-atspi-2\.0 python3-gi$/);
    const lists = asked.map((a) => /Dir::State::Lists=(\S+)/.exec(a)![1]!);
    expect(lists[0]).toBe(lists[1]);
    expect(lists[0]).not.toContain("/var/lib/apt");
    expect(fs.existsSync(lists[0]!)).toBe(false);
    for (const a of asked) expect(a).toContain("DPkg::Lock::Timeout=60");
  });

  it("gives up quietly offline, or without apt", () => {
    const offline = install({ update: 100 });
    expect(offline.code).toBe(0);
    expect(offline.asked).toHaveLength(1);
    expect(install({ apt: false })).toEqual({ code: 0, asked: [] });
  });
});

// the engine that stands in here is a shell script
describe.skipIf(process.platform === "win32")("starting a VM", () => {
  /** An engine that only writes down what it's asked. `running`: how its container is found; `detached` what `exec -d` does. */
  const engine = (running: "true" | "false", detached = "exit 0") => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-engine-"));
    const log = path.join(dir, "log"), bin = path.join(dir, "docker");
    fs.writeFileSync(bin, `#!/bin/sh\nprintf '%s ' "$@" | tr '\\n' ' ' >> ${log}; echo >> ${log}\ncase "$*" in "inspect -f"*) echo ${running};; "exec -d"*) ${detached};; esac\n`, { mode: 0o755 });
    const vm = new DockerVm({ id: "cmp_at", name: "Desk", kind: "vm", config: {} }, dir, { bin, kind: "docker" });
    const installs = () => fs.readFileSync(log, "utf8").split("\n").filter((l) => l.includes("python3-gi"));
    return { vm, installs, remove: () => fs.rmSync(dir, { recursive: true, force: true }) };
  };

  it("sets AT-SPI going once, as root and detached, when its desktop comes up", async () => {
    const e = engine("false");
    await Promise.all([e.vm.ready(), e.vm.ready()]);
    for (let i = 0; i < 100 && !e.installs().length; i++) await new Promise((r) => setTimeout(r, 20));
    expect(e.installs()).toHaveLength(1);
    expect(e.installs()[0]).toMatch(/^exec -d -u root wisp-cmp_at sh -c /);
    e.remove();
  });

  it("leaves a VM that's already up alone", async () => {
    const e = engine("true");
    await e.vm.ready();
    await new Promise((r) => setTimeout(r, 100));
    expect(e.installs()).toEqual([]);
    e.remove();
  });

  it("never waits for it, and doesn't mind it failing", async () => {
    for (const detached of ["sleep 20", "exit 1"]) {
      const e = engine("false", detached);
      const began = Date.now();
      await e.vm.ready();
      expect(Date.now() - began, detached).toBeLessThan(5000);
      e.remove();
    }
  }, 15_000);
});

describe("asking what's on a screen", () => {
  const place = { x: 101, y: 50, width: 201, height: 41 };
  /** A 1280×800 screen that answers everything, whatever's asked, and writes down the question. */
  const screen = (asked: Look[]): Driver =>
    ({
      label: "VM",
      screenSize: async () => ({ width: 1280, height: 800 }),
      inspect: async (look: Look) => {
        asked.push(look);
        return { element: { url: "", role: "button", name: "Go", rect: place }, window: { id: 5, title: "t", app: "a", rect: place }, things: [{ role: "button", name: "Go", rect: place }], text: "Go", secrets: [place] };
      },
    }) as unknown as Driver;

  it("puts the question in the screen's pixels and every place of the answer back in the picture's", async () => {
    const asked: Look[] = [];
    const found = await perform(screen(asked), { action: "inspect", x: 100, y: 50, up: 2, any: true, window: 5, rect: { x: 50, y: 25, width: 100, height: 50 }, space: { width: 640, height: 400 } });
    expect(asked).toEqual([{ x: 200, y: 100, up: 2, any: true, window: 5, rect: { x: 100, y: 50, width: 200, height: 100 } }]);
    const half = { x: 51, y: 25, width: 101, height: 21 };
    // a private box is rounded outwards, so none of it is left showing
    expect(found).toMatchObject({ element: { rect: half }, window: { rect: half }, things: [{ rect: half }], secrets: [{ x: 50, y: 25, width: 101, height: 21 }] });
  });

  it("answers the old question with the element alone", async () => {
    expect(await perform(screen([]), { action: "inspect", x: 5, y: 5 })).toEqual({ element: { url: "", role: "button", name: "Go", rect: place } });
  });

  it("is never an error", async () => {
    const broken = { label: "VM", screenSize: async () => ({ width: 1, height: 1 }), inspect: async () => Promise.reject(new Error("gone")) } as unknown as Driver;
    expect(await perform(broken, { action: "inspect", x: 0, y: 0, any: true })).toEqual({ element: null });
    expect(await perform({ label: "device" } as Driver, { action: "inspect", x: 0, y: 0 })).toEqual({ element: null });
  });

  it.skipIf(process.platform === "win32")("says a place couldn't be checked for private boxes when asking about it failed, so no picture is taken of it", async () => {
    const rect = { x: 0, y: 0, width: 1, height: 1 };
    const broken = { label: "VM", screenSize: async () => ({ width: 1, height: 1 }), inspect: async () => Promise.reject(new Error("gone")) } as unknown as Driver;
    expect(await perform(broken, { action: "inspect", x: 0, y: 0, any: true, rect })).toEqual({ element: null, unsure: true });
    // the VM's engine: the script didn't run, or was cut off
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-engine-look-")), bin = path.join(dir, "docker");
    for (const says of ["exit 1", "echo '{\"elem'"]) {
      fs.writeFileSync(bin, `#!/bin/sh\ncase "$*" in "inspect -f"*) echo true;; *"--input-type=module"*) cat >/dev/null; ${says};; esac\n`, { mode: 0o755 });
      const vm = new DockerVm({ id: "cmp_look", name: "Desk", kind: "vm", config: {} }, dir, { bin, kind: "docker" });
      expect(await vm.inspect({ x: 0, y: 0, up: 0, any: true, rect }), says).toEqual({ element: null, unsure: true });
      expect(await vm.inspect({ x: 0, y: 0, up: 0, any: true }), says).toEqual({ element: null });
    }
    fs.rmSync(dir, { recursive: true, force: true });
    // a computer that never can says neither
    expect(await perform({ label: "device" } as Driver, { action: "inspect", x: 0, y: 0, rect })).toEqual({ element: null });
  });
});
