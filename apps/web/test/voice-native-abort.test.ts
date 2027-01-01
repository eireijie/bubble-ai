import { afterEach, describe, expect, it, vi } from "vitest";
import { listenOnMac, type ListenBridge, type ListenEvent } from "../src/voice/native.ts";

function fakeBridge(startNow = true) {
  let onEvent: ((e: ListenEvent) => void) | undefined;
  let release!: (v: { id: number } | null) => void;
  const unsubscribe = vi.fn();
  const bridge: ListenBridge = {
    start: vi.fn(() => (startNow ? Promise.resolve({ id: 7 }) : new Promise<{ id: number } | null>((r) => { release = r; }))),
    audio: vi.fn(async () => true),
    stop: vi.fn(),
    onEvent: vi.fn((fn) => { onEvent = fn; return unsubscribe; }),
  };
  return { bridge, unsubscribe, release: (v: { id: number } | null) => release(v), emit: (e: ListenEvent) => onEvent?.(e) };
}
const options = (bridge: ListenBridge, extra: Record<string, unknown> = {}) => ({
  bridge, stream: {} as MediaStream, language: "en-US", alive: () => true,
  partial: vi.fn(), final: vi.fn(), fail: vi.fn(), ...extra,
}) as Parameters<typeof listenOnMac>[0];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("listenOnMac hung up while the Mac isn't ready yet", () => {
  it("stops a session whose start() was still pending when aborted, as soon as it resolves", async () => {
    vi.useFakeTimers();
    const fake = fakeBridge(false);
    const abort = new AbortController();
    const fail = vi.fn();
    const result = listenOnMac(options(fake.bridge, { signal: abort.signal, fail }));
    await vi.advanceTimersByTimeAsync(0);
    abort.abort();
    expect(fake.unsubscribe).toHaveBeenCalled();
    fake.release({ id: 9 });
    await result;
    expect(fake.bridge.stop).toHaveBeenCalledWith(9);
    expect(fake.bridge.audio).not.toHaveBeenCalled();
    expect(fail).not.toHaveBeenCalled();
  });

  it("stops at once and settles quietly when aborted after start() but before 'ready'", async () => {
    vi.useFakeTimers();
    const fake = fakeBridge();
    const abort = new AbortController();
    const fail = vi.fn();
    let done = false;
    const result = listenOnMac(options(fake.bridge, { signal: abort.signal, fail })).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    expect(fake.bridge.stop).not.toHaveBeenCalled();
    abort.abort();
    expect(fake.bridge.stop).toHaveBeenCalledWith(7);
    expect(fake.unsubscribe).toHaveBeenCalled();
    await result; // no waiting for the 15 s timeout
    expect(done).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fail).not.toHaveBeenCalled();
    expect(fake.bridge.stop).toHaveBeenCalledTimes(1);
  });

  it("does nothing at all when the signal is already aborted", async () => {
    vi.useFakeTimers();
    const fake = fakeBridge();
    const abort = new AbortController();
    abort.abort();
    await listenOnMac(options(fake.bridge, { signal: abort.signal }));
    expect(fake.bridge.stop).toHaveBeenCalledWith(7); // start() still ran; its session is stopped at once
    expect(fake.bridge.audio).not.toHaveBeenCalled();
  });

  it("still works without a signal", async () => {
    vi.useFakeTimers();
    const fake = fakeBridge();
    const fail = vi.fn();
    const result = listenOnMac(options(fake.bridge, { fail, alive: () => false }));
    await vi.advanceTimersByTimeAsync(0);
    await result;
    expect(fake.bridge.stop).toHaveBeenCalledWith(7);
    expect(fail).not.toHaveBeenCalled();
  });
});

describe("listenOnMac failing while the microphone is still being tapped", () => {
  it("reports an error that arrives after 'ready' but before the tap is up", async () => {
    vi.useFakeTimers();
    const fake = fakeBridge();
    let releaseModule!: () => void;
    const addModule = vi.fn(() => new Promise<void>((r) => { releaseModule = r; }));
    vi.stubGlobal("AudioContext", class {
      audioWorklet = { addModule };
      destination = {};
      resume = async () => {}; close = async () => {};
      createMediaStreamSource = () => ({ connect: vi.fn() });
    });
    vi.stubGlobal("AudioWorkletNode", class { port: { onmessage: unknown } = { onmessage: null }; connect = vi.fn(); });
    vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:x"), revokeObjectURL: vi.fn() });
    const fail = vi.fn();
    const result = listenOnMac(options(fake.bridge, { fail }));
    await vi.advanceTimersByTimeAsync(0);
    fake.emit({ id: 7, type: "ready" });
    await vi.advanceTimersByTimeAsync(0);
    expect(addModule).toHaveBeenCalled();
    fake.emit({ id: 7, type: "error", message: "boom" });
    releaseModule();
    await vi.advanceTimersByTimeAsync(0);
    await result;
    expect(fail).toHaveBeenCalledTimes(1);
    expect(fail.mock.calls[0][0]).toContain("boom");
    expect(fake.bridge.stop).toHaveBeenCalledWith(7);
    expect(fake.bridge.audio).not.toHaveBeenCalled();
  });
});
