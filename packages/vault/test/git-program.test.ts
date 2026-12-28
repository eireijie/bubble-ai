import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { programPath } from "@bubble-ai/core/src/programs.ts";
import { Vault } from "../src/index.ts";

// Which Git keeps the notes. A file of its own, so CI runs it on Windows too, where finding a program works differently.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const win = process.platform === "win32";
let root: string, notes: string, PATH: string | undefined;
beforeEach(() => {
  PATH = process.env.PATH;
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "bubble-vault-git-")));
  notes = path.join(root, "notes");
  fs.mkdirSync(notes);
  // files called git in the notes folder: programs, but not Git
  for (const name of ["git", "git.exe", "git.com", "git.cmd", "git.bat"])
    if (win) fs.copyFileSync(path.join(process.env.SystemRoot!, "System32", "hostname.exe"), path.join(notes, name));
    else fs.writeFileSync(path.join(notes, name), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
});
afterEach(() => {
  process.env.PATH = PATH;
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});
const open = async () => {
  const vault = new Vault(notes, new Database(":memory:"));
  await vault.init();
  return vault;
};

it("notes are kept with the Git on PATH, whatever files the folder holds", async () => {
  const vault = await open();
  await vault.write("shared/a.md", "# A\n", { name: "Tester", email: "t@example.com" });
  expect((await vault.history("shared/a.md")).map((h) => h.author)).toEqual(["Tester"]);
});

it("Git is missing when only the folder has files by that name, and found once it's installed", async () => {
  const git = win ? programPath("git") : execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const installed = path.join(root, "Git");
  process.env.PATH = path.join(installed, path.basename(path.dirname(git)));
  await expect(open()).rejects.toThrow("Bubble AI needs Git to keep its notes. Install it from git-scm.com");
  // no restart, and no other PATH
  fs.symlinkSync(path.dirname(path.dirname(git)), installed, "junction");
  await expect(open()).resolves.toBeInstanceOf(Vault);
});
