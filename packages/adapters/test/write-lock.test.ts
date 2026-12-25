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

  it("Windows has none", () => {
    expect(lockCommand({ writable: [] }, "x", [], "win32")).toBeNull();
  });
});
