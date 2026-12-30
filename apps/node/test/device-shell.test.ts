import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { runJsonl } from "@bubble-ai/adapters";
import { exec, has } from "../src/computers/driver.ts";
import { deviceShell } from "../src/computers/index.ts";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

it("stopping a command on this device ends what it started too", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "device-shell-")), "pid");
  const stop = new AbortController();
  const sleeper = `${JSON.stringify(process.execPath)} -e "require('fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 60000)" ${JSON.stringify(file)}`;
  const done = deviceShell(process.platform === "win32" ? `& ${sleeper}` : `${sleeper}; true`, 60, stop.signal);
  await expect.poll(() => fs.existsSync(file) && Number(fs.readFileSync(file, "utf8")) > 0, { timeout: 20_000 }).toBe(true);
  const pid = Number(fs.readFileSync(file, "utf8"));
  expect(alive(pid)).toBe(true);
  stop.abort();
  expect((await done).exitCode).toBe(-1);
  await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false);
}, 40_000);

it.runIf(process.platform === "win32")("a program is the one on PATH, whatever files the folder it works in holds", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "device-program-"));
  fs.copyFileSync(path.join(process.env.SystemRoot!, "System32", "hostname.exe"), path.join(folder, "powershell.exe"));
  const r = await exec("powershell.exe", ["-NoProfile", "-Command", "'hi'"], { cwd: folder });
  expect(r.stdout.toString().trim()).toBe("hi");
  // and it's only there when PATH has it
  fs.copyFileSync(path.join(folder, "powershell.exe"), path.join(folder, "only-here.exe"));
  const was = process.cwd();
  process.chdir(folder);
  try {
    expect([await has("only-here"), await has("powershell"), await has("npm")]).toEqual([false, true, true]);
  } finally {
    process.chdir(was);
  }
}, 40_000);

it("a run cancelled while it was being set up never starts its program", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "never-")), "ran");
  const args = ["-e", "require('fs').writeFileSync(process.argv[1], 'x')", file];
  await expect(runJsonl(process.execPath, args, { cwd: os.tmpdir(), signal: AbortSignal.abort() }, () => {})).rejects.toThrow("cancelled");
  await new Promise((r) => setTimeout(r, 300));
  expect(fs.existsSync(file)).toBe(false);
});
