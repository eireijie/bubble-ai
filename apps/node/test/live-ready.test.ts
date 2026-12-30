import { describe, expect, it, vi } from "vitest";
import type { LiveSession, RunInput } from "@bubble-ai/adapters";
import { LiveSessions, READY_IDLE_MS } from "../src/live-sessions.ts";

const input = (over: Partial<RunInput> = {}) => ({ prompt: "", cwd: "/", ...over }) as RunInput;
function session(over: Partial<LiveSession> = {}) {
  const s = { alive: true, busy: false, lastUsed: 0, compatible: vi.fn(() => true), open: vi.fn(async () => {}), turn: vi.fn(async () => ({ finalText: "hi", sessionId: "s" })), close: vi.fn(async () => { s.alive = false; }), ...over };
  return s as typeof s & { alive: boolean };
}

describe("an agent's app brought up when a call starts", () => {
  it("is open before the first message, which goes straight to it once the chat has its name", async () => {
    const pool = new LiveSessions(), s = session(), start = vi.fn(async () => s);
    await pool.ready("next", input(), start);
    expect(s.open).toHaveBeenCalledTimes(1);
    expect(s.turn).not.toHaveBeenCalled();
    await pool.ready("next", input(), start);
    expect(pool.adopt("next", "chat")).toBe(true);
    expect(pool.adopt("next", "chat")).toBe(false);
    expect((await pool.run("chat", input({ prompt: "hello" }), () => {}, "r", start)).finalText).toBe("hi");
    expect(start).toHaveBeenCalledTimes(1);
  });
  it("never takes the place of a chat's own, and closes when nobody says anything", async () => {
    vi.useFakeTimers();
    try {
      const pool = new LiveSessions(), spare = session(), own = session();
      await pool.ready("next", input(), async () => spare);
      await pool.ready("chat", input(), async () => own);
      expect(pool.adopt("next", "chat")).toBe(false);
      await vi.advanceTimersByTimeAsync(READY_IDLE_MS + 1);
      expect(spare.close).toHaveBeenCalled();
      expect(pool.size).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it("leaves nothing behind when it couldn't open, and starts over when what it was started with changed", async () => {
    const pool = new LiveSessions(), broken = session({ open: vi.fn(async () => { throw new Error("no sign-in"); }) });
    await expect(pool.ready("next", input(), async () => broken)).rejects.toThrow("no sign-in");
    expect(broken.close).toHaveBeenCalled();
    expect(pool.size).toBe(0);
    const old = session({ compatible: vi.fn(() => false) }), now = session();
    await pool.ready("next", input(), async () => old);
    await pool.ready("next", input(), async () => now);
    expect(old.close).toHaveBeenCalled();
    expect(pool.has("next")).toBe(true);
  });
});
