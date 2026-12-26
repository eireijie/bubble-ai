import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import type { Duplex } from "node:stream";
import os from "node:os";
import path from "node:path";
import { FULL_ACCESS_HOW, type ComputerAction, type ComputerSpec, type DeviceCapabilities, type DeviceConfig } from "@bubble-ai/core";
import { ActionError, exec, has, perform, type Driver } from "./driver.ts";
import { DockerVm, ENGINE_LABEL, detectEngine, ensureImage, imageExists, recipeTag, LOCAL_IMAGE, type Engine } from "./docker.ts";
import { MacDesktop } from "./macos.ts";
import { AgentScreen } from "./agent-screens.ts";
import { WindowsDesktop } from "./windows.ts";
import { X11Driver } from "./x11.ts";
import { localClipboard, localFiles } from "./transfer.ts";
import { deviceFiles } from "./device-files.ts";
import { signedInVnc, type RemoteDesktopConfig } from "./remote-desktop.ts";

export { DockerVm, detectEngine } from "./docker.ts";
export { perform, jpegSize, type Driver } from "./driver.ts";

/** A box for live view: sharper than what agents get, still light enough to stream. */
const LIVE_BOX = { width: 1600, height: 1000 };

export interface HostOptions {
  /** the node's state folder (VM shared folders live under it) */
  dir: string;
  /** "container" (Apple), "docker" or "podman"; default: whichever is installed and running */
  vmEngine?: string;
  /** may shell commands from Bubble AI run on this device's own screen computer? (read on every command: someone at the device can switch it) */
  allowDeviceShell?: () => boolean;
  log?: (m: string) => void;
  /** Remote Desktop on this device's own screen, as set at the device (read on every use) */
  remoteDesktop?: () => RemoteDesktopConfig | undefined;
  /** a VM here is starting (saying what it's doing), came up, or couldn't, whatever started it */
  onVmStatus?: (computerId: string, status: "starting" | "ready" | "stopped" | "error", text: string) => void;
  /** which agents have a screen of their own up on a shared computer here (`supported`: it gives agents their own screens) */
  onAgentScreens?: (computerId: string, supported: boolean, agents: string[]) => void;
}

export interface Tunnel {
  write(data: Uint8Array): void;
  close(): void;
}

/**
 * Runs the computers this device offers: its own screen, and the VMs it hosts. Drivers are
 * created on first use and kept, so a VM's state (and a screen's cached size) carries over.
 */
export class ComputerHost {
  private drivers = new Map<string, Driver>();
  /** commands running on this device's own computer right now */
  private shells = new Set<AbortController>();
  private engine: Promise<{ engine: Engine | null; detail: string }> | null = null;
  private watches = new Map<string, { stop: () => void }>();
  /** getting the VM image ready ahead of the first VM, so it starts in seconds */
  private preparing: Promise<void> | null = null;
  private imageState: { state: "ready" | "preparing" | "missing" | "failed"; detail: string } | null = null;

  private screenSweep: ReturnType<typeof setInterval> | null = null;

  constructor(private opts: HostOptions) {}

  /** Stop agents' screens that have been left alone, now and then. */
  private sweepScreensSoon() {
    this.screenSweep ??= setInterval(() => {
      for (const d of this.drivers.values()) if (d instanceof DockerVm && d.shared) void d.sweepScreens().catch(() => {});
    }, 60_000);
    this.screenSweep.unref?.();
  }

  private detect() {
    this.engine ??= detectEngine(this.opts.vmEngine).then((r) => {
      // look again next time if nothing was ready (someone may be installing one right now)
      if (!r.engine) this.engine = null;
      return r;
    });
    return this.engine;
  }

  private async vmEngine(): Promise<Engine | null> {
    return (await this.detect()).engine;
  }

  /** What this device can offer. Cheap enough to run at every connect. */
  async capabilities(): Promise<DeviceCapabilities> {
    const { engine, detail } = await this.detect();
    let vm: DeviceCapabilities["vm"] = { ok: false, detail };
    if (engine) {
      if (!this.imageState || this.imageState.state === "missing") this.imageState = (await imageExists(engine, `${LOCAL_IMAGE}:${recipeTag()}`)) ? { state: "ready", detail: "" } : { state: "missing", detail: "" };
      const image = this.imageState;
      vm = {
        ok: true,
        engine: ENGINE_LABEL[engine.kind],
        image: image.state,
        detail: image.state === "ready" ? `${ENGINE_LABEL[engine.kind]} is running and the VM image is ready` : image.state === "preparing" ? image.detail || "Getting the VM image ready…" : image.state === "failed" ? `Couldn't get the VM image ready: ${image.detail}` : `${ENGINE_LABEL[engine.kind]} is running; the first VM gets its image (a few minutes)`,
      };
    }
    return { platform: process.platform, arch: process.arch, memoryGb: Math.round((os.totalmem() / 2 ** 30) * 10) / 10, screen: await screenSupport(), vm };
  }

  /**
   * Get the VM image onto this device now, so the first VM doesn't wait for it. `onChange` hears
   * each step (to tell the hub). Does nothing without an engine or once the image is here.
   */
  prepareImage(onChange: () => void = () => {}): Promise<void> {
    this.preparing ??= (async () => {
      const engine = await this.vmEngine();
      if (!engine) return;
      if (await imageExists(engine, `${LOCAL_IMAGE}:${recipeTag()}`)) {
        this.imageState = { state: "ready", detail: "" };
        return;
      }
      this.imageState = { state: "preparing", detail: "" };
      onChange();
      try {
        await ensureImage(engine, (text) => {
          this.imageState = { state: "preparing", detail: text };
          onChange();
        });
        this.imageState = { state: "ready", detail: "" };
      } catch (err) {
        this.imageState = { state: "failed", detail: (err as Error).message.slice(0, 300) };
      }
      onChange();
    })().finally(() => (this.preparing = null));
    return this.preparing;
  }

  async driver(spec: ComputerSpec): Promise<Driver> {
    const known = this.drivers.get(spec.id);
    if (known) return known;
    let d: Driver;
    if (spec.kind === "vm") {
      const engine = await this.engineFor(spec);
      if (!engine) throw new Error("this device can't run VMs yet: run `bubble-ai setup`, then restart `bubble-ai node`");
      const vm = new DockerVm(spec, this.opts.dir, engine, (status, text) => this.opts.onVmStatus?.(spec.id, status, text));
      vm.onScreens = (supported, agents) => this.opts.onAgentScreens?.(spec.id, supported, agents);
      if (vm.shared) this.sweepScreensSoon();
      d = vm;
    } else {
      d = desktopDriver(this.opts.dir, this.shells, this.opts.allowDeviceShell);
      const vncPort = (spec.config as DeviceConfig).vncPort;
      const remote = this.opts.remoteDesktop;
      // Remote Desktop set up here wins over a VNC port typed in Bubble AI
      if (remote || vncPort)
        d.vnc = () => {
          const rd = remote?.();
          if (rd) return signedInVnc(rd);
          if (vncPort) return connect(vncPort);
          throw new Error("this screen has no VNC server; live view uses screenshots");
        };
    }
    this.drivers.set(spec.id, d);
    return d;
  }

  /**
   * The engine a VM lives in: the one it was made with (so a device with both Docker and Apple's
   * container keeps each VM where it is), else the one this device uses now, remembered from then on.
   */
  private async engineFor(spec: ComputerSpec): Promise<Engine | null> {
    const file = path.join(this.opts.dir, "computers", spec.id.replace(/[^a-zA-Z0-9_.-]/g, "-"), "engine.json");
    let saved: Engine | null = null;
    try {
      saved = JSON.parse(fs.readFileSync(file, "utf8")) as Engine;
    } catch {}
    if (saved?.bin) {
      if ((await detectEngine(saved.bin)).engine?.bin === saved.bin) return saved;
      throw new ActionError(`${spec.name} lives in ${ENGINE_LABEL[saved.kind] ?? saved.bin}, which isn't running on this device right now. Start it, then try again.`);
    }
    const engine = await this.vmEngine();
    if (engine) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(engine));
    }
    return engine;
  }

  /** The VM behind a spec, when this device runs it in a container. */
  async vm(spec: ComputerSpec): Promise<DockerVm | null> {
    if (spec.kind !== "vm") return null;
    const d = await this.driver(spec);
    return d instanceof DockerVm ? d : null;
  }

  /** The shared folder of a VM this device hosts (the agents' working folder), creating it if needed. */
  vmFiles(spec: ComputerSpec): string | null {
    if (spec.kind !== "vm") return null;
    const d = this.drivers.get(spec.id);
    if (d instanceof DockerVm) return d.filesDir;
    return new DockerVm(spec, this.opts.dir, { bin: "docker", kind: "docker" }).filesDir;
  }

  /**
   * The driver for an action: on the shared computer, the agent's own screen when `screen` names an
   * agent (and its image has them); otherwise the computer's one screen.
   */
  private async driverFor(spec: ComputerSpec, screen?: string): Promise<Driver> {
    const d = await this.driver(spec);
    return screen && d instanceof DockerVm ? d.forAgent(screen) : d;
  }

  async act(spec: ComputerSpec, action: ComputerAction, screen?: string): Promise<unknown> {
    // starting, stopping and removing are the computer's, whoever's screen asked
    const whole = ["start", "stop", "destroy", "status"].includes(action.action);
    const d = whole ? await this.driver(spec) : await this.driverFor(spec, screen);
    const result = await perform(d, action);
    if (action.action === "destroy") {
      this.unwatch(spec.id);
      this.drivers.delete(spec.id);
    }
    return result;
  }

  /** Stream the screen at `fps` until stopped; unchanged frames are skipped (with a keepalive every 5s). */
  watch(spec: ComputerSpec, fps: number, onFrame: (f: { image: string; width: number; height: number }) => void, onError: (msg: string) => void) {
    this.unwatch(spec.id);
    let stopped = false;
    let lastHash = "";
    let lastSent = 0;
    const loop = async () => {
      while (!stopped) {
        const started = Date.now();
        try {
          const d = await this.driver(spec);
          const shot = await d.screenshot(LIVE_BOX);
          const hash = crypto.createHash("sha1").update(shot.jpeg).digest("hex");
          if (hash !== lastHash || Date.now() - lastSent > 5000) {
            lastHash = hash;
            lastSent = Date.now();
            onFrame({ image: shot.jpeg.toString("base64"), width: shot.width, height: shot.height });
          }
        } catch (err) {
          onError((err as Error).message);
          await new Promise((r) => setTimeout(r, 3000));
        }
        await new Promise((r) => setTimeout(r, Math.max(50, 1000 / fps - (Date.now() - started))));
      }
    };
    void loop();
    this.watches.set(spec.id, { stop: () => (stopped = true) });
  }

  unwatch(computerId: string) {
    this.watches.get(computerId)?.stop();
    this.watches.delete(computerId);
  }

  /** Connect to the computer's VNC server and relay bytes both ways. */
  async tunnel(spec: ComputerSpec, onData: (b: Buffer) => void, onClose: (err?: string) => void, screen?: string): Promise<Tunnel> {
    const d = await this.driverFor(spec, screen);
    if (!d.vnc) throw new Error("this computer has no VNC server; live view uses screenshots");
    const stream = await d.vnc();
    // an agent's screen stays up while someone watches it
    const vm = d instanceof AgentScreen ? ((await this.driver(spec)) as DockerVm) : null;
    vm?.watching((d as AgentScreen).agentId, +1);
    let done = false;
    const finish = (err?: string) => {
      if (done) return;
      done = true;
      vm?.watching((d as AgentScreen).agentId, -1);
      onClose(err);
    };
    stream.on("data", onData);
    stream.on("close", () => finish());
    stream.on("error", (e) => finish(e.message));
    return { write: (b) => stream.write(b), close: () => stream.destroy() };
  }

  /** Which agents have their own screen up on a computer here (none on a computer with one screen). */
  async agentScreens(spec: ComputerSpec): Promise<{ supported: boolean; agents: string[] }> {
    const vm = await this.vm(spec);
    if (!vm?.shared || !(await vm.isRunning())) return { supported: false, agents: [] };
    const supported = await vm.agentScreens();
    return { supported, agents: supported ? vm.screenAgents() : [] };
  }

  /**
   * Tell the hub again which agents have their own screen on each shared computer that's running
   * here (it forgets on a restart or when this device reconnects, and would make agents take turns).
   */
  async resendAgentScreens(): Promise<void> {
    for (const [id, d] of this.drivers) {
      if (!(d instanceof DockerVm) || !d.shared || !(await d.isRunning().catch(() => false))) continue;
      const supported = await d.agentScreens().catch(() => false);
      this.opts.onAgentScreens?.(id, supported, supported ? d.screenAgents() : []);
    }
  }

  /** Full access was turned off here: end the commands running with it, and what they started. */
  stopShells() {
    for (const s of this.shells) s.abort();
  }

  stopAll() {
    if (this.screenSweep) clearInterval(this.screenSweep);
    this.screenSweep = null;
    for (const id of [...this.watches.keys()]) this.unwatch(id);
  }
}

function connect(port: number): Promise<Duplex> {
  const sock = net.connect(port, "127.0.0.1");
  return new Promise((resolve, reject) => {
    sock.once("connect", () => resolve(sock));
    sock.once("error", reject);
  });
}

/** The driver for this device's own screen. */
function desktopDriver(dir: string, shells: Set<AbortController>, allowShell?: () => boolean): Driver {
  let d: Driver;
  if (process.platform === "darwin") d = new MacDesktop();
  else if (process.platform === "win32") d = new WindowsDesktop();
  else {
    const env = { DISPLAY: process.env.DISPLAY ?? ":0" };
    d = new X11Driver("this computer", (argv, opts) => exec(argv[0], argv.slice(1), { ...opts, env }));
  }
  // its owner moves files and clipboard text between here and the device they're on
  d.clipboard = localClipboard();
  d.files = localFiles();
  // agents using this device from elsewhere: its files always (the hub checks each agent's access), commands only with full access here
  d.deviceFiles = deviceFiles(os.homedir(), { dir });
  d.run = async (command, timeoutSec) => {
    if (!allowShell?.()) throw new ActionError(`this device doesn't take commands from Bubble AI: full access is off here. ${FULL_ACCESS_HOW}`);
    const stop = new AbortController();
    shells.add(stop);
    try {
      return await deviceShell(command, timeoutSec, stop.signal);
    } finally {
      shells.delete(stop);
    }
  };
  return d;
}

/** A command in this device's own shell (PowerShell on Windows), from the home folder; the output's last 50,000 characters. */
export async function deviceShell(command: string, timeoutSec: number, signal?: AbortSignal): Promise<{ exitCode: number; output: string }> {
  const shell = process.platform === "win32" ? ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command]] : [process.env.SHELL || "/bin/sh", ["-lc", command]];
  const r = await exec(shell[0] as string, shell[1] as string[], { timeoutMs: timeoutSec * 1000, cwd: os.homedir(), signal, tree: true });
  const output = (r.stdout.toString() + (r.stderr ? `\n${r.stderr}` : "")).trim();
  return { exitCode: r.code, output: output.length > 50_000 ? `…(${output.length - 50_000} characters cut)\n${output.slice(-50_000)}` : output };
}

/**
 * macOS grants screen and input access to the app that started `bubble-ai node`: the terminal when
 * it runs in one, or the Node binary itself when launchd starts it. Node's real path changes when
 * Node is upgraded, and the permission has to be given again then.
 */
function macPermissionTarget(): string {
  if (process.versions.electron) return "Bubble AI (the desktop app runs this device)";
  const node = fs.realpathSync(process.execPath);
  const term = process.env.TERM_PROGRAM;
  const app = term === "Apple_Terminal" ? "Terminal" : term === "iTerm.app" ? "iTerm" : term === "vscode" ? "your editor (VS Code, Cursor…)" : term ?? "your terminal app";
  return `${app} if you run \`bubble-ai node\` there, or to ${node} (add it with + and ⌘⇧G) if it runs in the background as a LaunchAgent`;
}

/** Can agents use this device's own screen, and if not, why. */
async function screenSupport(): Promise<{ ok: boolean; detail: string }> {
  if (process.platform === "darwin") {
    const trusted = await exec("osascript", ["-l", "JavaScript", "-e", 'ObjC.import("ApplicationServices"); $.AXIsProcessTrusted()'], { timeoutMs: 10_000 }).catch(() => null);
    const ok = trusted?.stdout.toString().trim() === "true";
    return ok
      ? { ok: true, detail: "macOS desktop (needs Screen Recording permission too)" }
      : { ok: true, detail: `macOS desktop. In System Settings → Privacy & Security, give Accessibility and Screen Recording permission to ${macPermissionTarget()}.` };
  }
  if (process.platform === "win32") return { ok: true, detail: "Windows desktop" };
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return { ok: false, detail: "No display here (a server without a desktop). Use a VM on this device instead." };
  if (process.env.WAYLAND_DISPLAY && !process.env.DISPLAY) return { ok: false, detail: "Wayland isn't supported yet; log in with an X11 session, or use a VM." };
  const missing = [];
  if (!(await has("xdotool"))) missing.push("xdotool");
  if (!(await has("import"))) missing.push("imagemagick");
  return missing.length ? { ok: false, detail: `Install ${missing.join(" and ")} to let agents use this screen.` } : { ok: true, detail: "Linux desktop (X11)" };
}
