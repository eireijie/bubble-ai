import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const temporary: string[] = [];
afterEach(() => temporary.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
function fixture(oldNode = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-install-")); temporary.push(dir);
  const home = path.join(dir, "home with spaces"); const fake = path.join(dir, "tools");
  fs.mkdirSync(home); fs.mkdirSync(fake);
  const script = (name: string, body: string) => fs.writeFileSync(path.join(fake, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  script("node", oldNode ? `if [ "$1" = -p ]; then echo 18; else exec ${quote(process.execPath)} "$@"; fi` : `exec ${quote(process.execPath)} "$@"`);
  script("npm", 'printf "%s\\n" "$*" >> "$HOME/npm-calls"');
  script("git", `if [ "$1" = clone ]; then
    mkdir -p "$3/.git" "$3/bin"
    printf '%s\\n' 'console.log(JSON.stringify(process.argv.slice(2)))' > "$3/bin/bubble-ai.mjs"
  fi`);
  script("curl", 'exit 0');
  return { dir, home, fake, script, env: { ...process.env, HOME: home, BUBBLE_DIR: path.join(home, "wisp"), PATH: `${fake}:${process.env.PATH}`, SHELL: "/bin/zsh" } };
}
function run(f: ReturnType<typeof fixture>, args: string[]) {
  return execFileSync("/bin/sh", [path.join(root, "install.sh"), ...args], { env: f.env, encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] });
}

describe("service runtime", () => {
  it("keeps npm beside the selected runtime available in service children", () => {
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(new URL("../../../bin/keeper.mjs", import.meta.url).href)}); console.log(process.env.PATH)`], { env: { ...process.env, PATH: "/empty-service-path" }, encoding: "utf8" });
    expect(output.trim().split(path.delimiter)[0]).toBe(path.dirname(process.execPath));
  }, 30_000);
});

describe.skipIf(process.platform === "win32")("POSIX installer", () => {
  it("runs with sh, defaults to start mode without questions and creates persistent aliases", () => {
    const f = fixture();
    const output = run(f, ["--no-service", "--no-open"]);
    expect(output).toContain("Bubble AI\n"); expect(output).toContain("✓ Downloaded Bubble AI"); expect(output).toContain("Stuck? → bubble-ai doctor");
    expect(output).not.toMatch(/Choose|\[Y\/n\]/);
    expect(fs.readFileSync(path.join(f.home, "npm-calls"), "utf8")).toContain("run build --silent");
    expect(fs.readFileSync(path.join(f.home, "npm-calls"), "utf8")).toContain("ci --prefix bin");
    const bin = path.join(f.home, ".local/bin");
    expect(execFileSync(path.join(bin, "wisp"), ["doctor"], { env: f.env, encoding: "utf8" }).trim()).toBe('["doctor"]');
    expect(fs.readFileSync(path.join(bin, "wisp-hub"), "utf8")).toContain("bubble-ai-hub.mjs");
    expect(fs.existsSync(path.join(bin, "warren"))).toBe(false);
    expect(fs.readFileSync(path.join(f.home, ".zshrc"), "utf8")).toContain('export PATH="$HOME/.local/bin:$PATH"');
  }, 30_000);
  it("defaults to starting Bubble AI and the local device service", () => {
    const f = fixture();
    const output = run(f, ["--no-open"]);
    expect(output).toContain("✓ Started Bubble AI (starts again when you log in)");
    expect(output).not.toContain("Getting computers ready");
    expect(output).toContain("Opening Bubble AI in your browser… http://localhost:");
    const log = fs.readFileSync(path.join(f.home, ".bubble-ai/install.log"), "utf8");
    expect(log).toContain('["service","install","hub"]');
    expect(log).toContain('["service","install","node","--local"]');
  }, 30_000);
  it("opens the setup link that already contains the code", () => {
    const f = fixture();
    f.script("git", `if [ "$1" = clone ]; then
    mkdir -p "$3/.git" "$3/bin"
    cat > "$3/bin/bubble-ai.mjs" <<'JS'
const args = process.argv.slice(2);
if (args[0] === "setup-code") {
  console.log("Make your account at http://localhost:" + (process.env.PORT || "4747") + "/#/setup/k7qm-29xd-hp4c");
} else console.log(JSON.stringify(args));
JS
  fi`);
    const output = run(f, ["--no-open", "--no-device"]);
    expect(output).toContain("Opening Bubble AI in your browser… http://localhost:4747/#/setup/k7qm-29xd-hp4c");
  }, 30_000);
  it("exits non-zero when this computer does not connect", () => {
    const f = fixture();
    f.script("git", `if [ "$1" = clone ]; then
    mkdir -p "$3/.git" "$3/bin"
    cat > "$3/bin/bubble-ai.mjs" <<'JS'
const args = process.argv.slice(2);
console.log(JSON.stringify(args));
if (args[0] === "service" && args[2] === "node") process.exit(1);
JS
  fi`);
    try {
      run(f, ["--no-open"]);
      throw new Error("expected failure");
    } catch (error) {
      const err = error as { status?: number; stdout?: string; message: string };
      if (err.message === "expected failure") throw error;
      expect(err.status).not.toBe(0);
      expect(String(err.stdout)).toContain("This computer needs a check");
      expect(String(err.stdout)).not.toContain("Getting computers ready");
      expect(String(err.stdout)).not.toContain("Opening Bubble AI");
    }
  }, 30_000);
  it("passes join, invite and legacy flags without building the web app", () => {
    const f = fixture();
    const output = run(f, ["join", "https://wisp.example/join/hello", "--no-service", "--name", "My Laptop"]);
    expect(output).toContain('["join","https://wisp.example/join/hello","--name","My Laptop","--no-service"]');
    expect(fs.readFileSync(path.join(f.home, "npm-calls"), "utf8")).not.toContain("run build");
  }, 30_000);
  it("accepts an invite in the old --hub option", () => {
    const f = fixture();
    expect(run(f, ["--hub", "https://wisp.example/join/hello", "--no-service"])).toContain('["join","https://wisp.example/join/hello","--no-service"]');
  }, 30_000);
  it("downloads and checks Node 22 when the system runtime is old", () => {
    const f = fixture(true);
    const runtime = path.join(f.dir, "archive/bin"); fs.mkdirSync(runtime, { recursive: true });
    fs.writeFileSync(path.join(runtime, "node"), `#!/bin/sh\nexec ${quote(process.execPath)} "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(runtime, "npm"), `#!/bin/sh\nexec ${quote(path.join(f.fake, "npm"))} "$@"\n`, { mode: 0o755 });
    const arch = process.arch === "arm64" ? "arm64" : "x64";
    const archive = `node-v22.23.4-${process.platform}-${arch}.tar.gz`;
    execFileSync("tar", ["-czf", path.join(f.dir, archive), "-C", f.dir, "archive"]);
    const checksum = createHash("sha256").update(fs.readFileSync(path.join(f.dir, archive))).digest("hex");
    fs.writeFileSync(path.join(f.dir, "SHASUMS256.txt"), `${checksum}  ${archive}\n`);
    f.script("curl", `case "$2" in *SHASUMS256.txt) cp ${quote(path.join(f.dir, "SHASUMS256.txt"))} "$4" ;; *) cp ${quote(path.join(f.dir, archive))} "$4" ;; esac`);
    const output = run(f, ["--no-service"]);
    expect(output).toContain("✓ Downloaded Node 22");
    const command = path.join(f.home, ".local/bin/wisp");
    expect(fs.readFileSync(command, "utf8")).toContain(".bubble-ai/runtime/node/bin/node");
    expect(execFileSync(command, ["doctor"], { encoding: "utf8" }).trim()).toBe('["doctor"]');
    // The existing bundled runtime works on subsequent installs without downloading again.
    f.script("curl", "exit 99");
    expect(run(f, ["--no-service"])).toContain("✓ Downloaded Bubble AI");
  }, 30_000);
  it("rejects a runtime download with a mismatched checksum", () => {
    const f = fixture(true);
    const arch = process.arch === "arm64" ? "arm64" : "x64";
    f.script("curl", `case "$2" in *SHASUMS256.txt) printf '%s\\n' '0000  node-v22.23.4-${process.platform}-${arch}.tar.gz' > "$4" ;; *) printf 'incomplete' > "$4" ;; esac`);
    try { run(f, ["--no-service"]); throw new Error("expected failure"); }
    catch (error) { expect(String((error as { stderr: string }).stderr)).toContain("Node 22 download was incomplete"); }
    expect(fs.existsSync(path.join(f.home, ".bubble-ai/runtime/node"))).toBe(false);
  }, 30_000);
  it("brings its own Git when this computer's doesn't work (a Mac's stub), checked against its hash", () => {
    const f = fixture();
    f.script("git", "exit 1"); // like Apple's stub before the developer tools are installed
    const pkg = path.join(f.dir, "portable-git");
    const core = path.join(pkg, "libexec/git-core");
    fs.mkdirSync(path.join(pkg, "bin"), { recursive: true });
    fs.mkdirSync(path.join(pkg, "share/git-core/templates"), { recursive: true });
    fs.mkdirSync(core, { recursive: true });
    // the real git lives in git-core (bin/git is only a copy the installer swaps for the app's launcher)
    for (const name of ["git-remote-https", "git-http-backend", "git-credential-manager", "git-lfs", "libSkiaSharp.dylib", "scalar"]) fs.writeFileSync(path.join(core, name), "x");
    fs.mkdirSync(path.join(core, "mergetools"));
    fs.writeFileSync(path.join(core, "git"), `#!/bin/sh
[ -n "$GIT_EXEC_PATH" ] || exit 3
if [ "$1" = clone ]; then
  mkdir -p "$3/.git" "$3/bin"
  printf '%s\\n' 'console.log(JSON.stringify(process.argv.slice(2)))' > "$3/bin/bubble-ai.mjs"
fi
`, { mode: 0o755 });
    fs.writeFileSync(path.join(pkg, "bin/git"), "#!/bin/sh\nexit 4\n", { mode: 0o755 });
    fs.writeFileSync(path.join(pkg, "bin/scalar"), "x");
    const archive = path.join(f.dir, "git.tar.gz");
    execFileSync("tar", ["-czf", archive, "-C", pkg, "."]);
    const sha = createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
    f.script("curl", `cp ${quote(archive)} "$4"`);
    Object.assign(f.env, { BUBBLE_GIT_DOWNLOAD: "https://mirror.example/git.tar.gz", BUBBLE_GIT_SHA256: sha });
    const output = run(f, ["--no-service"]);
    expect(output).toContain("✓ Downloaded Git");
    expect(output).toContain("✓ Downloaded Bubble AI");
    const own = path.join(f.home, ".bubble-ai/runtime/git");
    // laid out like the app's copy: its launcher at bin/git, and only what the app keeps in git-core
    expect(fs.readdirSync(path.join(own, "bin"))).toEqual(["git"]);
    // (apps/desktop/test/git-launcher.test.ts checks this text is the app's GIT_LAUNCHER)
    const launcher = /<<'SH'\n([\s\S]*?\n)SH\n/.exec(fs.readFileSync(path.join(root, "install.sh"), "utf8"))![1];
    expect(fs.readFileSync(path.join(own, "bin/git"), "utf8")).toBe(launcher);
    expect(fs.readdirSync(path.join(own, "libexec/git-core")).sort()).toEqual(["git", "git-http-backend", "git-remote-https", "mergetools"]);
    // the next run uses it without downloading again
    f.script("curl", "exit 99");
    expect(run(f, ["--no-service"])).not.toContain("Downloaded Git");
    // and a download that isn't the pinned file is refused
    fs.rmSync(own, { recursive: true });
    f.script("curl", `printf 'incomplete' > "$4"`);
    try { run(f, ["--no-service"]); throw new Error("expected failure"); }
    catch (error) { expect(String((error as { stderr: string }).stderr)).toContain("Git download was incomplete"); }
    expect(fs.existsSync(own)).toBe(false);
  }, 30_000);
  it("keeps the old connection flags working", () => {
    const f = fixture();
    run(f, ["--hub", "http://mac:4747", "--token", "test-device-key", "--name", "Laptop"]);
    expect(fs.readFileSync(path.join(f.home, ".bubble-ai/install.log"), "utf8")).toContain('["service","install","node","--hub","http://mac:4747","--token","test-device-key","--name","Laptop"]');
  }, 30_000);
  it("rejects incomplete legacy flags with an actionable message", () => {
    const f = fixture();
    try { run(f, ["--hub", "http://mac:4747"]); throw new Error("expected failure"); }
    catch (error) { expect(String((error as { stderr: string }).stderr)).toContain("provide both --hub and --token"); }
  }, 30_000);
});
