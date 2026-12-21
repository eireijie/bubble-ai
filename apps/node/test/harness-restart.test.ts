import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessAccounts } from "@bubble-ai/adapters";
import { NodeDaemon } from "../src/daemon.ts";
import type { HarnessLogins } from "../src/harness-login.ts";

let dir: string, daemon: NodeDaemon;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-login-restart-"));
  daemon = new NodeDaemon({ hub: "http://127.0.0.1:1", token: "synthetic", name: "QA", dir, harnessHome: path.join(dir, "home"), noPrepare: true }, () => {}, {});
  vi.spyOn(daemon as any, "refreshSignIns").mockResolvedValue(false);
});
afterEach(async () => { await daemon.stop(0); await fs.rm(dir, { recursive: true, force: true }); });

async function login(exit: number) {
  const accounts = (daemon as any).accounts as HarnessAccounts;
  accounts.markSignedOut("claude-code", "default");
  const logins = (daemon as any).logins as HarnessLogins;
  const started = logins.start("claude-code", "default", { command: process.execPath, args: ["-e", `process.exit(${exit})`], env: accounts.env("claude-code", "default") });
  // Read the login worker directly: never call the daemon's UI login_status operation.
  await vi.waitFor(() => expect(logins.status(started.id).status).not.toBe("running"));
  return new HarnessAccounts(dir, { home: path.join(dir, "home") });
}

describe("keychain-style login completion across restart", () => {
  it("clears a previous rejection even when the UI never polls completion", async () => {
    const restarted = await login(0);
    expect((await restarted.listChecked("claude-code", "synthetic", async () => true))[0].signedIn).toBe(true);
    await expect(fs.stat(path.join(dir, "harness-signin-failed.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("does not clear rejection state after a failed sign-in", async () => {
    const restarted = await login(1);
    expect((await restarted.listChecked("claude-code", "synthetic", async () => true))[0].signedIn).toBe(false);
  });
  it("does not clear another account's rejection when one account signs in", async () => {
    const accounts = (daemon as any).accounts as HarnessAccounts;
    const other = accounts.add("claude-code", "Other");
    accounts.markSignedOut("claude-code", other.id);
    const restarted = await login(0);
    const list = await restarted.listChecked("claude-code", "synthetic", async () => true);
    expect(list.find(a => a.id === "default")?.signedIn).toBe(true);
    expect(list.find(a => a.id === other.id)?.signedIn).toBe(false);
  });
});
