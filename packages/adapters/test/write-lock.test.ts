import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bwrapArgs, lockCommand, macProfile, writeLockWorks } from "../src/write-lock.ts";

let dir: string;
beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lock-test-")));
  for (const d of ["own/bin", "person", "sockets"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.writeFileSync(path.join(dir, "secret"), "token");
  fs.symlinkSync(path.join(dir, "person"), path.join(dir, "own", "way-out"));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const to = () => ({ writable: [path.join(dir, "own")], keep: [path.join(dir, "own", "bin")], hidden: [path.join(dir, "secret")], sockets: [path.join(dir, "sockets")] });
const run = (script: string) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    const l = lockCommand(to(), "/bin/sh", ["-c", script, "sh", dir])!;
    execFile(l.command, l.args, { timeout: 20_000 }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, out: `${stdout}${stderr}` }));
  });

// only what stays in the scratch folder is tried for real; the rest of the profile is read
describe.skipIf(process.platform !== "darwin")("the write lock on a Mac", () => {
  it("works here, and holds a program to its folder", async () => {
    expect(await writeLockWorks()).toBe(true);
    expect((await run('echo hi > "$1/own/a" && cat "$1/own/a"')).out).toBe("hi\n");
    for (const out of ["person/a", "own/way-out/a", "own/bin/a", "sockets/a"]) expect((await run(`echo hi > "$1/${out}"`)).code, out).toBe(1);
    expect(fs.readdirSync(path.join(dir, "person"))).toEqual([]);
    // reading is open, but for what's hidden
    fs.writeFileSync(path.join(dir, "person", "note"), "theirs");
    expect((await run('cat "$1/person/note"')).out).toBe("theirs");
    expect((await run('cat "$1/secret"')).code).toBe(1);
    // what it starts is held too
    expect((await run('/bin/sh -c "echo hi > $1/person/b"')).code).toBe(1);
  });

  it("lets an app save its place in its own folder, and nothing a later run would load there", async () => {
    const app = path.join(dir, "app.d (1)");
    for (const d of ["sessions", "skills"]) fs.mkdirSync(path.join(app, d), { recursive: true });
    fs.mkdirSync(path.join(dir, "elsewhere"));
    fs.writeFileSync(path.join(app, "config.yaml"), "theirs");
    fs.symlinkSync(path.join(dir, "elsewhere"), path.join(app, "linked"));
    const open = path.join(dir, "open");
    const held = { writable: [open], parts: [{ dir: app, names: ["state.db*", "sessions", ".*_cache_*.tmp"] }] };
    const tries = (script: string) => new Promise<boolean>((resolve) => {
      const l = lockCommand(held, "/bin/sh", ["-c", `cd "$1" && ${script}`, "sh", app])!;
      execFile(l.command, l.args, { timeout: 20_000 }, (err) => resolve(!err));
    });
    for (const ok of ["echo hi > state.db", "echo hi > state.db-wal && rm state.db-wal", "echo hi > sessions/a", "echo hi > .models_cache_x1.tmp", "test -w ."]) expect(await tries(ok), ok).toBe(true);
    for (const no of [
      "echo hi > config.yaml", "echo hi > CONFIG.yaml", "rm config.yaml", "echo hi > new.yaml", "mkdir plugins", "echo hi > skills/a", "echo hi > my-state.db", "echo hi > sessions-2",
      "echo hi > sessions/new && mv sessions/new config.yaml", "rm linked", "echo hi > linked/a", 'mv "$1" "$1-old"', `mv "$1" "${open}/moved"`, "mv skills sessions/skills",
      // another name for the same file
      "ln config.yaml sessions/link && echo hi >> sessions/link", "ln -s ../config.yaml sessions/soft && echo hi >> sessions/soft",
      // a link a later run would write through: left there, brought in, or inside a folder that takes the place of one
      `ln -s "${dir}/person/rc" sessions/soft`, `ln -s "${dir}/person/rc" "${open}/l" && mv "${open}/l" sessions/log`, `mkdir "${open}/d" && ln -s "${dir}/person/rc" "${open}/d/log" && mv "${open}/d" sessions/d`,
      `mv sessions "${open}/s" && mkdir "${open}/n" && ln -s "${dir}/person/rc" "${open}/n/a" && mv "${open}/n" sessions`,
    ]) expect(await tries(no), no).toBe(false);
    expect(fs.readFileSync(path.join(app, "config.yaml"), "utf8")).toBe("theirs");
  });

  it("keeps a setting that is a link, or isn't there yet, from being put in its place", async () => {
    fs.writeFileSync(path.join(dir, "person", "settings"), "theirs");
    fs.symlinkSync(path.join(dir, "person", "settings"), path.join(dir, "own", "settings.json"));
    const l = (script: string) => new Promise<boolean>((resolve) => {
      const c = lockCommand({ writable: [path.join(dir, "own")], keep: ["settings.json", "mcp.json"].map((n) => path.join(dir, "own", n)) }, "/bin/sh", ["-c", `cd "$1/own" && ${script}`, "sh", dir])!;
      execFile(c.command, c.args, { timeout: 20_000 }, (err) => resolve(!err));
    });
    for (const no of ["rm settings.json", "echo hi > settings.json", "echo hi > mcp.json", "echo hi > MCP.json"]) expect(await l(no), no).toBe(false);
    expect(await l("echo hi > mcp.json.log")).toBe(true);
    // its own folder holds no links to write through later
    const own = path.join(dir, "own"), c = lockCommand({ writable: [own], noLinks: [own] }, "/bin/sh", ["-c", `cd "$1/own" && mkdir -p tmp && echo hi > tmp/a && ! ln -s "$1/person/rc" tmp/log`, "sh", dir])!;
    expect(await new Promise<boolean>((resolve) => execFile(c.command, c.args, { timeout: 20_000 }, (err) => resolve(!err)))).toBe(true);
  });
});

describe("what the lock leaves out", () => {
  it("a Mac's: everything not listed is refused, and nothing listed opens or drives apps, starts jobs or reaches Docker", () => {
    const p = macProfile(to());
    expect(p.split("\n")[1]).toBe("(deny default)");
    expect(p).not.toMatch(/appleevent|job-creation|lsopen|launchservices|coreservices|smd|no-sandbox|allow default|docker/i);
    // local sockets: only the run's own folder and looking names up
    expect(p.match(/network-outbound[^\n]*/g)).toEqual([
      'network-outbound (remote ip) (literal "/private/var/run/mDNSResponder"))',
      `network-outbound network-inbound network-bind (subpath "${path.join(dir, "sockets")}"))`,
    ]);
    // what it may not do comes after what it may: the last rule wins
    expect(p.indexOf("(deny file-write*")).toBeGreaterThan(p.indexOf(`(allow file-write* (subpath "${path.join(dir, "own")}")`));
  });

  it("a folder's name can't add rules of its own", () => {
    expect(macProfile({ writable: ['/tmp/a") (allow file-write* (subpath "/'] })).toContain('a\\") (allow file-write* (subpath \\""))');
  });

  it("Linux's: read-only but for its folders, with other programs' sockets gone", () => {
    const own = path.join(dir, "own");
    const args = bwrapArgs(to(), (p) => (p === "/run" || p.startsWith(dir) ? (p.endsWith("secret") ? "file" : "dir") : null)).join(" ");
    expect(args).toMatch(/--ro-bind \/ \/ .*--tmpfs \/run/);
    expect(args.indexOf(`--bind ${own} ${own}`)).toBeLessThan(args.indexOf(`--ro-bind ${own}/bin ${own}/bin`));
    expect(args).toContain(`--ro-bind /dev/null ${dir}/secret`);
    expect(args.endsWith(" --")).toBe(true);
  });

  it("Linux's, for an app's own folder: open, but for what's there and isn't its to change", () => {
    const app = path.join(dir, "linux-app");
    const args = bwrapArgs({ writable: [], parts: [{ dir: app, names: ["state.db*", "sessions"] }] }, (p) => (p.startsWith(app) ? "dir" : null), () => ["state.db", "state.db-wal", "sessions", "config.yaml", "skills"]).join(" ");
    expect(args).toContain(`--bind ${app} ${app}`);
    expect(args.match(/--ro-bind \S+\/linux-app\/\S+/g)).toEqual([`--ro-bind ${app}/config.yaml`, `--ro-bind ${app}/skills`]);
  });

  it("Windows has none", () => {
    expect(lockCommand({ writable: [] }, "x", [], "win32")).toBeNull();
  });
});
