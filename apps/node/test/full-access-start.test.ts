import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { fullAccessAtStart } from "../src/daemon.ts";
import { hashCode } from "../src/screen-lock.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "full-access-start-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const file = path.join(dir, "node.json");
const saved = () => JSON.parse(fs.readFileSync(file, "utf8"));
const node = (...args: string[]) => execFileSync(process.execPath, [path.resolve(import.meta.dirname, "../../../bin/bubble-ai.mjs"), "node", ...args, "--dir", dir], { encoding: "utf8", env: { ...process.env, HOME: dir, USERPROFILE: dir, BUBBLE_NODE_DIR: dir } });

it("off, once someone chose it, isn't undone by starting with --allow-full-access; on is", () => {
  // as an older version saved it on every start: nobody's choice, so the flag counts
  fs.writeFileSync(file, JSON.stringify({ hub: "http://x", token: "t", allowFullAccess: false }));
  expect(fullAccessAtStart(true, saved())).toBe(true);
  expect(fullAccessAtStart(undefined, saved())).toBe(false);

  // off is off for everyone: what one agent was given goes with it
  fs.writeFileSync(file, JSON.stringify({ ...saved(), fullAccess: { agt_1: { until: "off", at: new Date().toISOString() } } }));
  expect(node("full-access")).toContain("on for one agent only");
  expect(node("full-access", "off")).toContain("Full access is off");
  expect(saved().fullAccess).toBeUndefined();
  expect(fullAccessAtStart(true, saved())).toBe(false);

  expect(node("full-access", "on")).toContain("Full access is on");
  expect(saved()).toEqual({ hub: "http://x", token: "t", allowFullAccess: true });
  expect(fullAccessAtStart(undefined, saved())).toBe(true);
  // only looking changes nothing
  expect(node("full-access")).toContain("Full access is on");
}, 60_000);

it("the screen commands from before: the code can be taken away, the rest says in a sentence that it's gone", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [path.resolve(import.meta.dirname, "../../../bin/bubble-ai.mjs"), "node", ...args, "--dir", dir], { encoding: "utf8", env: { ...process.env, HOME: dir, USERPROFILE: dir, BUBBLE_NODE_DIR: dir } });
  const mine = { hub: "http://x", token: "t", ownCommands: true };
  fs.writeFileSync(file, JSON.stringify({ ...mine, screenCode: hashCode("pin", "482913"), rustdesk: { id: "482117903" } }));
  const on = run("screen", "on");
  expect([on.stderr, on.status]).toEqual(["", 1]);
  expect(on.stdout).toBe("This computer's own screen can't be watched or used from Bubble AI any more.\nAI apps' setup screens here still ask for your PIN. `bubble-ai node screen code off` to take it away.\n");
  expect(run("screen", "code", "off").stdout).toContain("This computer has no code now");
  // RustDesk's ID too: its page shows it until this
  expect(run("rustdesk", "off").stdout).toContain("doesn't show this computer's RustDesk ID");
  expect(saved()).toEqual(mine);
  const look = run("screen");
  expect([look.stdout, look.stderr, look.status]).toEqual(["This computer's own screen can't be watched or used from Bubble AI any more.\n", "", 0]);
  expect(run("rustdesk")).toMatchObject({ stderr: "", status: 1 });
}, 120_000);
