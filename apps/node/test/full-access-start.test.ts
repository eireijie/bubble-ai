import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { fullAccessAtStart } from "../src/daemon.ts";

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
