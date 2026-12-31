import { spawn as realSpawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const SOURCE = fileURLToPath(new URL("../src/win-script.cjs", import.meta.url));
const { startScript, ps } = createRequire(import.meta.url)(SOURCE);
const roots: string[] = [];
afterEach(async () => { for (const r of roots.splice(0)) await fs.promises.rm(r, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
/** A folder named like the worst user name there could be. */
const folder = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "win-script-"));
  roots.push(root);
  const dir = path.join(root, "O'Neil & José 100% ’x [1] $y");
  fs.mkdirSync(dir);
  return dir;
};

describe("a script that goes on after Bubble AI has quit", () => {
  const starter = () => {
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    return { child, spawn: vi.fn((_cmd: string, _args: string[], _options: object) => child) };
  };

  it("isn't under way before the script says so, whatever became of what started it", async () => {
    const file = path.join(folder(), "a.ps1"), s = starter();
    let running = false;
    const started = startScript(file, "Say 'hello'", { spawn: s.spawn }).then(() => { running = true; });
    s.child.emit("spawn");
    s.child.emit("exit", 0);
    await new Promise((r) => setTimeout(r, 250));
    expect(running).toBe(false);
    // Windows PowerShell only reads it as UTF-8 with the mark in front
    expect([...fs.readFileSync(file).subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    fs.renameSync(`${file}.go`, `${file}.runs`);
    await started;
    expect(fs.readdirSync(path.dirname(file))).toEqual(["a.ps1"]);
    expect(s.spawn.mock.calls[0][2]).toEqual({ stdio: "ignore", windowsHide: true });
  });

  it("can't start any more once it was given up on", async () => {
    const file = path.join(folder(), "a.ps1"), s = starter();
    await expect(startScript(file, "Say 'hello'", { spawn: s.spawn, patience: 150 })).rejects.toThrow("Windows didn't start it");
    expect(fs.readdirSync(path.dirname(file))).toEqual([]);
  });

  it.each([["error", new Error("ENOENT"), "ENOENT"], ["exit", 5, "PowerShell ended with 5"]])("says so at once when what starts it fails (%s)", async (event, value, message) => {
    const file = path.join(folder(), "a.ps1"), s = starter();
    const started = startScript(file, "", { spawn: s.spawn });
    s.child.emit(event as string, value);
    await expect(started).rejects.toThrow(message as string);
  });

  it("quotes for PowerShell, to which a curly quote is a quote too", () => {
    expect(ps("O'Neil ’x")).toBe("'O''Neil ’’x'");
  });
});

describe.runIf(process.platform === "win32")("on a real Windows computer", () => {
  it("runs to its end after the program that started it has ended", { timeout: 120_000 }, async () => {
    const dir = folder(), file = path.join(dir, "a.ps1"), out = path.join(dir, "out é.txt");
    // as the updater does: wait for the one that started it, then do the work
    const program = `
      const { startScript, ps } = require(${JSON.stringify(SOURCE)});
      const out = ${JSON.stringify(out)};
      startScript(${JSON.stringify(file)}, [
        "Wait-Process -Id " + process.pid + " -Timeout 60 -ErrorAction SilentlyContinue",
        "Start-Sleep -Seconds 2",
        "Set-Content -LiteralPath " + ps(out) + " -Encoding UTF8 -Value (" + ps("José ran it, ") + " + [bool](Get-Process -Id " + process.pid + " -ErrorAction SilentlyContinue))",
      ].join("\\r\\n")).then(() => process.exit(7), (e) => { console.error(e); process.exit(1); });`;
    const code = await new Promise((r) => realSpawn(process.execPath, ["-e", program], { stdio: "inherit" }).once("exit", r));
    expect(code).toBe(7);
    expect(fs.existsSync(out)).toBe(false);
    await vi.waitFor(() => expect(fs.readFileSync(out, "utf8").replace("\ufeff", "").trim()).toBe("José ran it, False"), { timeout: 60_000, interval: 500 });
  });
});
