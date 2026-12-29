import { spawn } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { AcpConnection } from "../src/acp.ts";
import { execCommand, execFileTree, killProcessTree, runJsonl, stopProcess } from "../src/index.ts";

/** A child that records what it was asked to do instead of being a real process. */
function fakeChild(pid: number | undefined = 4242) {
  return { pid, exitCode: null as number | null, signalCode: null as NodeJS.Signals | null, kill: vi.fn(() => true) };
}

const HANG = ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"];
/** What a program that was ended says: a signal, so no code; Windows has no signals and says 1. */
const ENDED = process.platform === "win32" ? 1 : null;
/** Stands in for taskkill /T /F, which only Windows has. */
const forceKill = (pid: number): void => {
  process.kill(pid, "SIGKILL");
};

describe("stopping a harness on Windows", () => {
  it("ends the whole process tree, not only the cmd.exe shim", () => {
    const child = fakeChild();
    const killTree = vi.fn();
    stopProcess(child, 5000, { platform: "win32", killTree });
    expect(killTree).toHaveBeenCalledWith(4242);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("leaves a process that already exited alone", () => {
    const child = { ...fakeChild(), exitCode: 0 };
    const killTree = vi.fn();
    stopProcess(child, 5000, { platform: "win32", killTree });
    killProcessTree(child, { platform: "win32", killTree });
    expect(killTree).not.toHaveBeenCalled();
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("falls back to kill() for a process that never got a pid", () => {
    const child = { ...fakeChild(), pid: undefined };
    const killTree = vi.fn();
    killProcessTree(child, { platform: "win32", killTree });
    expect(killTree).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalled();
  });

  it("cancelling a run ends the tree", async () => {
    const ac = new AbortController();
    const killTree = vi.fn(forceKill);
    const proc = runJsonl(process.execPath, HANG, { cwd: process.cwd(), signal: ac.signal, kill: { platform: "win32", killTree } }, () => {});
    setTimeout(() => ac.abort(), 200);
    const res = await proc;
    expect(killTree).toHaveBeenCalledTimes(1);
    expect(res.exitCode).toBe(ENDED);
  }, 10_000);

  it("closing an ACP connection ends the tree once, however often it's closed", async () => {
    const child = spawn(process.execPath, HANG, { stdio: ["pipe", "pipe", "pipe"] });
    const killTree = vi.fn(forceKill);
    const conn = new AcpConnection(child, () => {}, async () => null, { platform: "win32", killTree });
    conn.close();
    conn.close();
    await conn.exited;
    expect(killTree).toHaveBeenCalledTimes(1);
    expect(killTree).toHaveBeenCalledWith(child.pid);
  }, 10_000);

  it("on Windows, ends the tree before closing the agent's input, so an agent that quits on end of input can't slip out first", async () => {
    // quits as soon as its input ends, like an agent whose cmd.exe would then exit before taskkill /T runs
    const child = spawn(process.execPath, ["-e", "process.stdin.on('end', () => process.exit(0)); process.stdin.resume()"], { stdio: ["pipe", "pipe", "pipe"] });
    const order: string[] = [];
    const end = child.stdin.end.bind(child.stdin);
    child.stdin.end = ((...a: unknown[]) => {
      order.push("stdin closed");
      return end(...(a as []));
    }) as typeof child.stdin.end;
    let finish!: () => void;
    const killTree = vi.fn((pid: number) => {
      order.push(`tree ended while running: ${child.exitCode === null}`);
      forceKill(pid);
      return new Promise<void>((r) => (finish = r));
    });
    const conn = new AcpConnection(child, () => {}, async () => null, { platform: "win32", killTree });
    conn.close();
    expect(order).toEqual(["tree ended while running: true"]); // input still open while taskkill works
    finish();
    await conn.stopped;
    await conn.exited;
    expect(order).toEqual(["tree ended while running: true", "stdin closed"]);
  }, 10_000);

  it("a command that runs out of time is ended as a tree and fails as timed out", async () => {
    const killTree = vi.fn(forceKill);
    const started = Date.now();
    const err = await new Promise<any>((resolve) => execFileTree(process.execPath, HANG, { timeout: 300, kill: { platform: "linux", killTree } }, (e) => resolve(e)));
    expect(err?.code).toBe("ETIMEDOUT");
    expect(Date.now() - started).toBeLessThan(5000);
    // off Windows the timeout is a plain SIGKILL; the tree kill is Windows-only
    expect(killTree).not.toHaveBeenCalled();
  }, 10_000);

  it("a --version that hangs on Windows is ended as a tree", async () => {
    const killTree = vi.fn(forceKill);
    await expect(execCommand(process.execPath, HANG, { timeout: 300, kill: { platform: "win32", killTree } })).rejects.toMatchObject({ code: "ETIMEDOUT" });
    expect(killTree).toHaveBeenCalledTimes(1);
  }, 10_000);
});

describe("stopping a harness on Mac and Linux", () => {
  it("asks with SIGTERM, then insists with SIGKILL", () => {
    vi.useFakeTimers();
    try {
      const child = fakeChild();
      const killTree = vi.fn();
      stopProcess(child, 300, { platform: "darwin", killTree });
      expect(child.kill).toHaveBeenCalledWith("SIGTERM");
      vi.advanceTimersByTime(300);
      expect(child.kill).toHaveBeenLastCalledWith("SIGKILL");
      expect(killTree).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't SIGKILL a process that stopped on SIGTERM", () => {
    vi.useFakeTimers();
    try {
      const child = fakeChild();
      stopProcess(child, 300, { platform: "linux" });
      child.signalCode = "SIGTERM";
      vi.advanceTimersByTime(300);
      expect(child.kill).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
