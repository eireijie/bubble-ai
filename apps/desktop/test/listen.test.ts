import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildListen, needsNewerSdk, sources, toolchain } from "../scripts/build-listen.mjs";

const require = createRequire(import.meta.url);
const { createListenBridge, helperPath, earFiles, MAX_CHUNK } = require("../src/listen.cjs");
const { copyListenHelper } = require("../scripts/after-pack.cjs");

class Child extends EventEmitter {
  written: Buffer[] = [];
  held: ((error?: Error) => void)[] = [];
  holdWrites = false;
  stdout = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  stderr = new EventEmitter();
  stdin = Object.assign(new EventEmitter(), {
    write: vi.fn((data: Buffer, done: (error?: Error) => void) => {
      this.written.push(data);
      if (this.holdWrites) this.held.push(done); else done();
      return !this.holdWrites;
    }),
    end: vi.fn(),
  });
  kill = vi.fn();
  say(event: object) { this.stdout.emit("data", JSON.stringify(event) + "\n"); }
}
function bridge(ear?: () => { lib: string; model: string } | null) {
  const children: Child[] = [];
  const spawn = vi.fn((_bin: string, _args: string[]) => { const c = new Child(); children.push(c); return c; });
  const sent: any[] = [];
  return { listen: createListenBridge({ helper: "/app/bubble-listen", ear, spawn, send: (e: object) => sent.push(e) }), children, spawn, sent };
}
const pcm = (n = 3200) => new Uint8Array(n).buffer;
afterEach(() => vi.useRealTimers());

describe("the listen bridge", () => {
  it("starts one helper per call and passes its events on, marked with the call", () => {
    const { listen, spawn, children, sent } = bridge();
    expect(listen.start({ language: "fr-FR" })).toEqual({ id: 1 });
    expect(spawn.mock.calls[0].slice(0, 2)).toEqual(["/app/bubble-listen", ["--language", "fr-FR", "--pause-ms", "200", "--control"]]);
    children[0].stdout.emit("data", '{"type":"ready"}\n{"type":"par');
    children[0].stdout.emit("data", 'tial","text":"hi"}\nnot json\n{"type":"made-up"}\n');
    expect(sent).toEqual([{ type: "ready", id: 1 }, { type: "partial", text: "hi", id: 1 }]);
    // a second call replaces the first, whose words are dropped from then on
    expect(listen.start({})).toEqual({ id: 2 });
    expect(children[0].stdin.end).toHaveBeenCalled();
    children[0].say({ type: "final", text: "late" });
    expect(sent).toHaveLength(2);
    expect(spawn.mock.calls[1][1]).toEqual(["--pause-ms", "200", "--control"]);
  });

  it("asks for whole turns only, with nothing a call needs, when it's to write down what's said", () => {
    const spawn = vi.fn((_bin: string, _args: string[], _options: { stdio: string[] }) => new Child());
    const listen = createListenBridge({ helper: "/h", pauses: false, ear: () => ({ lib: "/l", model: "/m" }), spawn, send: () => {} });
    const { id } = listen.start({ language: "en-US" });
    expect(spawn.mock.calls[0].slice(1)).toEqual([["--language", "en-US"], { stdio: ["pipe", "pipe", "pipe"] }]);
    listen.sent(id); // nobody there to tell
  });

  it("gives the helper a second ear when there is one, and leaves it out once a helper died", () => {
    let files: { lib: string; model: string } | null = null;
    const { listen, spawn, children } = bridge(() => files);
    listen.start({});
    expect(spawn.mock.calls[0][1]).toEqual(["--pause-ms", "200", "--control"]);
    files = { lib: "/ear/libtranscribe.dylib", model: "/ear/m.gguf" };
    listen.start({ language: "en-US" });
    expect(spawn.mock.calls[1][1]).toEqual(["--language", "en-US", "--pause-ms", "200", "--control", "--ear-lib", "/ear/libtranscribe.dylib", "--ear-model", "/ear/m.gguf"]);
    children[1].emit("exit", null, "SIGABRT");
    expect(spawn.mock.calls[2][1]).toEqual(["--language", "en-US", "--pause-ms", "200", "--control"]);
  });

  it("only takes a language tag, never another argument", () => {
    const { listen, spawn } = bridge();
    listen.start({ language: "--engine" });
    listen.start({ language: "en-US; rm -rf /" });
    expect(spawn.mock.calls.map((c) => c[1])).toEqual([["--pause-ms", "200", "--control"], ["--pause-ms", "200", "--control"]]);
  });

  it("holds the sender back until the helper has taken the sound, and refuses junk", async () => {
    const { listen, children } = bridge();
    const { id } = listen.start({});
    children[0].holdWrites = true;
    const taken = vi.fn();
    const write = listen.audio(id, pcm()).then(taken);
    await Promise.resolve();
    expect(taken).not.toHaveBeenCalled();
    children[0].held[0]();
    await write;
    expect(taken).toHaveBeenCalledWith(true);
    expect(children[0].written[0]).toHaveLength(3200);
    expect(await listen.audio(id + 1, pcm())).toBe(false);
    expect(await listen.audio(id, pcm(MAX_CHUNK + 2))).toBe(false);
    expect(await listen.audio(id, pcm(0))).toBe(false);
    expect(await listen.audio(id, "text")).toBe(false);
    listen.stop(id);
    expect(await listen.audio(id, pcm())).toBe(false);
  });

  it("restarts a helper that dies, once, and then says so", () => {
    const { listen, children, sent } = bridge();
    const { id } = listen.start({});
    children[0].emit("exit", 1, null);
    expect(children).toHaveLength(2);
    expect(sent).toEqual([]);
    void listen.audio(id, pcm());
    expect(children[1].written).toHaveLength(1);
    children[1].emit("exit", null, "SIGSEGV");
    expect(children).toHaveLength(2);
    expect(sent).toEqual([{ type: "error", code: "died", message: expect.stringContaining("stopped unexpectedly"), id }]);
  });

  it("counts a helper that won't start as a death, without looping", () => {
    const sent: any[] = [];
    const spawn = vi.fn(() => { throw new Error("ENOENT"); });
    createListenBridge({ helper: "/gone", spawn, send: (e: object) => sent.push(e) }).start({});
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(sent).toEqual([expect.objectContaining({ type: "error", code: "died" })]);
  });

  it("doesn't restart a helper that said why it can't go on", () => {
    const { listen, children, sent } = bridge();
    listen.start({});
    children[0].say({ type: "needs-language", language: "fr-FR" });
    children[0].emit("exit", 0, null);
    expect(children).toHaveLength(1);
    expect(sent).toEqual([{ type: "needs-language", language: "fr-FR", id: 1 }]);
  });

  it("ends the helper on stop and kills one that hangs", () => {
    vi.useFakeTimers();
    const { listen, children, sent } = bridge();
    const { id } = listen.start({});
    listen.stop(id);
    expect(children[0].stdin.end).toHaveBeenCalled();
    expect(children[0].kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(children[0].kill).toHaveBeenCalledWith("SIGKILL");
    children[0].emit("exit", null, "SIGKILL");
    expect(children).toHaveLength(1);
    expect(sent).toEqual([]);
  });

  it("passes on that what was heard has been sent, for the call that's on", () => {
    const { listen, children } = bridge();
    const { id } = listen.start({});
    const control = Object.assign(new EventEmitter(), { write: vi.fn() });
    Object.assign(children[0], { stdio: [null, null, null, control] });
    listen.sent(id + 1);
    expect(control.write).not.toHaveBeenCalled();
    listen.sent(id);
    expect(control.write.mock.calls).toEqual([["\n"]]);
    listen.stop(id);
    listen.sent(id);
    expect(control.write).toHaveBeenCalledTimes(1);
  });

  it("tells a page that is still there why listening stopped", () => {
    const { listen, sent } = bridge();
    const { id } = listen.start({});
    listen.stopAll("The window was closed.");
    listen.stopAll("again");
    expect(sent).toEqual([{ type: "error", code: "closed", message: "The window was closed.", id }]);
  });

  it("is absent without a helper: other systems, and builds made without Swift", () => {
    expect(helperPath({ platform: "win32", exists: () => true })).toBeNull();
    expect(helperPath({ platform: "linux", exists: () => true })).toBeNull();
    expect(helperPath({ platform: "darwin", exists: () => false })).toBeNull();
    expect(helperPath({ platform: "darwin", packaged: true, resourcesPath: "/R", exists: () => true })).toBe(path.join("/R", "listen", "bubble-listen"));
    const listen = createListenBridge({ helper: null, send: vi.fn() });
    expect(listen.available()).toBe(false);
    expect(listen.start({})).toBeNull();
  });

  it("works over real pipes", async () => {
    const spawn = () => {
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
      child.stdin.on("data", (d: Buffer) => child.stdout.write(JSON.stringify({ type: "final", text: `${d.length} bytes` }) + "\n"));
      return child;
    };
    const sent: any[] = [];
    const listen = createListenBridge({ helper: "/h", spawn, send: (e: object) => sent.push(e) });
    const { id } = listen.start({});
    expect(await listen.audio(id, new Uint8Array(640))).toBe(true);
    await vi.waitFor(() => expect(sent).toEqual([{ type: "final", text: "640 bytes", id }]));
    listen.stop();
  });
});

describe("building and packing the helper", () => {
  it("does nothing off the Mac", () => {
    expect(buildListen({ platform: "win32" })).toBeNull();
    expect(buildListen({ platform: "linux" })).toBeNull();
  });

  it("is built from its whole folder, without the checks under it", () => {
    const names = sources().map((f: string) => path.relative(path.join(__dirname, "..", "native", "listen"), f));
    expect(names).toEqual(expect.arrayContaining(["main.swift", "engines.swift", "gate.swift", "words.swift", "wake.swift", "turns.swift", "microphone.swift"]));
    expect(names.every((n: string) => n.endsWith(".swift") && !n.includes("check"))).toBe(true);
  });

  it("looks for an Xcode with the newer speech engine when the selected one is older", () => {
    const run = (_cmd: string, args: string[], env: Record<string, string>) =>
      args[0] === "--find" ? "/usr/bin/swiftc" : env.DEVELOPER_DIR?.includes("Xcode_26.1") ? "26.1" : env.DEVELOPER_DIR ? "15.2" : "15.5";
    const found = toolchain({ env: {}, run, list: () => ["Safari.app", "Xcode_16.4.app", "Xcode_26.1.app"] });
    expect(found).toEqual({ env: { DEVELOPER_DIR: "/Applications/Xcode_26.1.app/Contents/Developer" }, sdk: "26.1" });
    expect(toolchain({ env: {}, run, list: () => [] })).toEqual({ env: {}, sdk: "15.5" });
    expect(toolchain({ env: {}, run: () => null })).toBeNull();
    expect([needsNewerSdk("15.5"), needsNewerSdk("26.0"), needsNewerSdk(null)]).toEqual([true, false, true]);
  });

  it("copies the helper into the Mac app, and only there", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "listen-pack-"));
    const resources = path.join(dir, "Resources");
    try {
      expect(copyListenHelper(dir, "darwin", resources)).toBe(false);
      fs.mkdirSync(path.join(dir, "build", "listen"), { recursive: true });
      fs.writeFileSync(path.join(dir, "build", "listen", "bubble-listen"), "bin");
      expect(copyListenHelper(dir, "win32", resources)).toBe(false);
      expect(copyListenHelper(dir, "darwin", resources)).toBe(true);
      const packed = path.join(resources, "listen", "bubble-listen");
      if (process.platform !== "win32") expect(fs.statSync(packed).mode & 0o111).not.toBe(0);
      // and the app looks for it exactly there
      expect(helperPath({ platform: "darwin", packaged: true, resourcesPath: resources })).toBe(packed);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it("is part of the desktop build, with the text macOS shows for speech", () => {
    const pkg = require("../package.json");
    expect(pkg.scripts.bundle).toContain("build-listen.mjs");
    expect(pkg.build.mac.extendInfo.NSSpeechRecognitionUsageDescription).toContain("stays on this Mac");
  });
});

describe("the second ear's files", () => {
  const env = { LIVE_LISTEN_FILES: "/ear" };
  const from = (o: object) => earFiles({ platform: "darwin", arch: "arm64", env, exists: () => true, ...o });
  it("come from the folder named when run from source, on Apple silicon", () => {
    expect(from({})).toEqual({ lib: path.resolve("/ear/libtranscribe.dylib"), model: path.resolve("/ear/cohere-transcribe-2.0-nano-Q4_K_M.gguf") });
    expect(from({ env: {} })).toBeNull();
    expect(from({ arch: "x64" })).toBeNull();
    expect(from({ platform: "win32" })).toBeNull();
    expect(from({ exists: (f: string) => f.endsWith(".dylib") })).toBeNull();
  });
  it("never from the environment in the real app", () => expect(from({ packaged: true })).toBeNull());
});
