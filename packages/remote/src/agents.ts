/**
 * What agents may do, and the one place they do it. A person grants look or control per computer;
 * agents only ever reach the box plugged in here (other services are just opened for the person).
 *
 * The person always wins: their own input pauses agents at once, Stop ends control and releases every
 * key, and the box's hands-off switch stops all input. Everything an agent tries is logged.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { ABS_MAX, KvmError, type Button, type Kvm, type KvmInput } from "./ch9329.ts";
import type { Computer, ComputerStore } from "./computers.ts";
import { readPrivateJson, writePrivateJson } from "./files.ts";
import { parseCombo, pasteText, sleep, type PasteOptions } from "./layout.ts";
import type { PictureSource } from "./video.ts";

export type Level = "off" | "look" | "control";

export interface LiveBox {
  kvm: Kvm;
  picture: PictureSource;
}

export interface Agent {
  id: string;
  name: string;
}

export interface Grant {
  computerId: string;
  agentId: string;
  level: "look" | "control";
  /** epoch ms, or null for no end */
  until: number | null;
}

export interface Entry {
  at: string;
  agentId: string;
  agent: string;
  computerId: string | null;
  computer: string | null;
  action: string;
  detail: string;
  ok: boolean;
}

/** A plain "no", written for the agent to pass on to the person. */
export class Refusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Refusal";
  }
}

const CONTROL_MS = 60 * 60_000;
export const MAX_TYPE = 2000;
const MAX_PICTURE_BYTES = 3 * 1024 * 1024;

const AgentsFile = z.object({
  version: z.literal(1),
  agents: z.array(z.object({ id: z.string(), name: z.string(), keyHash: z.string().length(64) })).max(100),
  grants: z.array(z.object({ computerId: z.string(), agentId: z.string(), level: z.enum(["look", "control"]), until: z.number().nullable() })).max(5000),
});
const LogFile = z.object({
  version: z.literal(1),
  entries: z.array(z.object({ at: z.string(), agentId: z.string(), agent: z.string(), computerId: z.string().nullable(), computer: z.string().nullable(), action: z.string(), detail: z.string(), ok: z.boolean() })),
});

const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");
const onlyKvm = (kind: string) => `Bubble Remote only opens ${SERVICE_NAMES[kind] ?? "that app"} for the person; agents can't see or drive it. Only a computer plugged in here with the USB box works for agents.`;
const SERVICE_NAMES: Record<string, string> = { rustdesk: "RustDesk", teamviewer: "TeamViewer", anydesk: "AnyDesk", rdp: "Remote Desktop", vnc: "Screen Sharing", "chrome-remote-desktop": "Chrome Remote Desktop", jetkvm: "JetKVM's own page", nanokvm: "NanoKVM's own page", pikvm: "PiKVM's own page" };

interface Acting {
  agentId: string;
  abort: AbortController;
  /** why it was aborted, in words for the agent */
  why: string;
}

interface Step {
  input: KvmInput;
  computer: Computer;
  signal: AbortSignal;
  /** throws if the agent may no longer act */
  check(): void;
}

export class Desk {
  /** set when a saved file had to be set aside; show it to the person */
  readonly notice: string | null;
  private readonly now: () => number;
  private readonly quietMs: number;
  private readonly paceMs: number;
  private readonly maxLog: number;
  private readonly agentsFile: string;
  private readonly logFile: string;
  private readonly computers: ComputerStore;
  private saved: z.infer<typeof AgentsFile>;
  private entries: Entry[];

  private readonly open = new Map<string, LiveBox>();
  private readonly detachers = new Map<string, () => void>();
  private readonly acting = new Map<string, Acting>();
  private readonly lastPerson = new Map<string, number>();
  private readonly seen = new Map<string, { width: number; height: number }>();
  private readonly turns = new Map<string, Promise<unknown>>();
  private readonly waits = new Set<{ agentId: string; computerId: string; abort: AbortController }>();
  private readonly listeners = new Set<() => void>();

  constructor(opts: { dir: string; computers: ComputerStore; now?: () => number; quietMs?: number; paceMs?: number; maxLog?: number }) {
    this.computers = opts.computers;
    this.now = opts.now ?? Date.now;
    this.quietMs = opts.quietMs ?? 10_000;
    this.paceMs = opts.paceMs ?? 12;
    this.maxLog = opts.maxLog ?? 200;
    this.agentsFile = path.join(opts.dir, "agents.json");
    this.logFile = path.join(opts.dir, "activity.json");
    const agents = readPrivateJson(this.agentsFile, AgentsFile, "list of agents and what they may do");
    const log = readPrivateJson(this.logFile, LogFile, "activity log");
    this.notice = [agents.notice, log.notice].filter(Boolean).join(" ") || null;
    this.saved = agents.value ?? { version: 1, agents: [], grants: [] };
    this.entries = log.value?.entries ?? [];
  }

  /** Something a screen shows may have changed. */
  onChange(cb: () => void) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  private changed() {
    for (const cb of this.listeners) cb();
  }

  // --- the person's side -----------------------------------------------------------------------

  agents(): Agent[] {
    return this.saved.agents.map(({ id, name }) => ({ id, name }));
  }

  /** The key is returned here once and never again: only its hash is kept. */
  addAgent(name: string): { agent: Agent; key: string } {
    const clean = z.string().trim().min(1, "Give the agent a name.").max(60).parse(name).replace(/[\p{Cc}\p{Cf}]/gu, "");
    const key = `br_${randomBytes(32).toString("base64url")}`;
    const agent = { id: `a_${randomBytes(6).toString("hex")}`, name: clean };
    this.save({ ...this.saved, agents: [...this.saved.agents, { ...agent, keyHash: hashKey(key) }] });
    return { agent, key };
  }

  removeAgent(agentId: string) {
    for (const [computerId, a] of this.acting) if (a.agentId === agentId) this.interrupt(computerId, "The person removed you from Bubble Remote.");
    this.endWaits((w) => w.agentId === agentId);
    this.save({ ...this.saved, agents: this.saved.agents.filter((a) => a.id !== agentId), grants: this.saved.grants.filter((g) => g.agentId !== agentId) });
  }

  authenticate(key: string): Agent | null {
    const given = Buffer.from(hashKey(key), "hex");
    const found = this.saved.agents.find((a) => timingSafeEqual(Buffer.from(a.keyHash, "hex"), given));
    return found ? { id: found.id, name: found.name } : null;
  }

  grants(): Grant[] {
    return this.saved.grants.filter((g) => g.until === null || g.until > this.now()).map((g) => ({ ...g }));
  }

  level(agentId: string, computerId: string): Level {
    return this.grants().find((g) => g.agentId === agentId && g.computerId === computerId)?.level ?? "off";
  }

  /**
   * Only the person calls this. Control ends after an hour unless told otherwise (null: no end), and
   * one agent controls a computer at a time: the one before drops to look.
   */
  grant(computerId: string, agentId: string, level: Level, opts: { until?: number | null } = {}) {
    const computer = this.computers.get(computerId);
    if (!computer) throw new Error("That computer isn't in the list any more.");
    if (computer.kind !== "kvm" && level !== "off") throw new Error(`Agents can only see and drive a computer plugged in with the USB box. ${computer.name} opens in another app.`);
    if (!this.saved.agents.some((a) => a.id === agentId)) throw new Error("That agent isn't in the list any more.");
    const until = opts.until !== undefined ? opts.until : level === "control" ? this.now() + CONTROL_MS : null;
    if (level !== "off" && until !== null && !(until > this.now())) throw new Error("Choose an end time that is still to come.");
    const others = this.grants()
      .filter((g) => !(g.computerId === computerId && g.agentId === agentId))
      .map((g) => (level === "control" && g.computerId === computerId && g.level === "control" ? { ...g, level: "look" as const } : g));
    this.save({ ...this.saved, grants: level === "off" ? others : [...others, { computerId, agentId, level, until }] });
    const a = this.acting.get(computerId);
    if (a && this.level(a.agentId, computerId) !== "control") this.interrupt(computerId, "The person took back control.");
    this.endWaits((w) => w.computerId === computerId && this.level(w.agentId, computerId) === "off");
  }

  /** The box for this computer is open in the app. Returns the way to close it for agents. */
  attach(computerId: string, box: LiveBox): () => void {
    this.detach(computerId);
    this.open.set(computerId, box);
    const off = box.kvm.onClose(() => this.detach(computerId));
    this.detachers.set(computerId, off);
    this.changed();
    return () => {
      if (this.open.get(computerId) === box) this.detach(computerId);
    };
  }

  detach(computerId: string) {
    if (!this.open.has(computerId)) return;
    this.interrupt(computerId, "The box was closed or unplugged.");
    this.detachers.get(computerId)?.();
    this.detachers.delete(computerId);
    this.open.delete(computerId);
    this.forget(computerId);
    this.changed();
  }

  /** The person moved the mouse or pressed a key. Agents stop now and wait for quiet. */
  personInput(computerId: string) {
    this.lastPerson.set(computerId, this.now());
    // what an agent saw before is out of date once the person has been working
    this.forget(computerId);
    if (this.acting.has(computerId)) this.interrupt(computerId, "The person is using this computer.");
    this.changed();
  }

  /** The person's keyboard and mouse: always through here, so agents notice. */
  person(computerId: string): KvmInput & { paste(text: string, opts?: Omit<PasteOptions, "layout" | "capsLock">): ReturnType<typeof pasteText>; releaseAll(): Promise<boolean> } {
    const box = () => {
      const s = this.open.get(computerId);
      if (!s) throw new Error("The box isn't open. Plug it in and try again.");
      return s;
    };
    const by = <A extends unknown[]>(fn: (kvm: Kvm, ...a: A) => Promise<void>) => (...a: A) => {
      this.personInput(computerId);
      return fn(box().kvm, ...a);
    };
    return {
      keyDown: by((k, u: number) => k.keyDown(u)),
      keyUp: by((k, u: number) => k.keyUp(u)),
      tap: by((k, m: number, u?: readonly number[]) => k.tap(m, u)),
      move: by((k, x: number, y: number) => k.move(x, y)),
      moveBy: by((k, x: number, y: number) => k.moveBy(x, y)),
      buttonDown: by((k, b: Button) => k.buttonDown(b)),
      buttonUp: by((k, b: Button) => k.buttonUp(b)),
      click: by((k, b?: Button) => k.click(b)),
      wheel: by((k, n: number) => k.wheel(n)),
      // letting go (the window lost focus) isn't the person using the computer
      releaseAll: () => this.open.get(computerId)?.kvm.releaseAll() ?? Promise.resolve(true),
      paste: (text, opts = {}) => {
        this.personInput(computerId);
        const computer = this.computers.get(computerId);
        const { kvm } = box();
        return pasteText(kvm.session(), text, {
          paceMs: this.paceMs,
          ...opts,
          layout: computer?.kind === "kvm" ? computer.layout : "us",
          capsLock: kvm.lastStatus.capsLock,
          beforeEach: async (i) => {
            this.personInput(computerId);
            await opts.beforeEach?.(i);
          },
        });
      },
    };
  }

  /** The person is done: agents may carry on without waiting. */
  async handBack(computerId: string) {
    await this.open.get(computerId)?.kvm.releaseAll();
    this.lastPerson.delete(computerId);
    this.changed();
  }

  /** Stop: control ends now (they can still look) and every key is released. False if the box didn't confirm. */
  async stop(computerId: string): Promise<boolean> {
    this.interrupt(computerId, "The person pressed Stop.");
    const released = this.open.get(computerId)?.kvm.releaseAll() ?? Promise.resolve(true);
    this.save({ ...this.saved, grants: this.grants().map((g) => (g.computerId === computerId && g.level === "control" ? { ...g, level: "look" } : g)) });
    this.endWaits((w) => w.computerId === computerId);
    return released;
  }

  removeComputer(computerId: string) {
    this.detach(computerId);
    this.save({ ...this.saved, grants: this.saved.grants.filter((g) => g.computerId !== computerId) });
    this.computers.remove(computerId);
    this.changed();
  }

  /** What the screen shows for one computer. */
  state(computerId: string) {
    const box = this.open.get(computerId);
    return {
      open: !!box,
      status: box?.kvm.lastStatus ?? null,
      pausedMs: this.pausedMs(computerId),
      controller: this.grants().find((g) => g.computerId === computerId && g.level === "control") ?? null,
      acting: this.acting.get(computerId)?.agentId ?? null,
    };
  }

  log(): Entry[] {
    return this.entries.map((e) => ({ ...e }));
  }

  // --- the agent's side ------------------------------------------------------------------------

  /** Plugged-in computers this agent has been let into; others aren't named. */
  computersFor(agentId: string) {
    return this.computers
      .list()
      .filter((c) => c.kind === "kvm" && this.level(agentId, c.id) !== "off")
      .map((c) => ({ id: c.id, name: c.name, access: this.level(agentId, c.id), now: this.note(c.id) }));
  }

  async look(agentId: string, ref?: string): Promise<{ jpeg: Uint8Array; width: number; height: number; note: string }> {
    return this.logged(agentId, ref, "look", "", async (find) => {
      const c = find();
      const box = this.box(c);
      let shot: Awaited<ReturnType<PictureSource["grab"]>>;
      try {
        shot = await box.picture.grab();
      } catch {
        throw new Refusal("There's no picture from the box. Ask the person to check that the other computer is on and the cable is in.");
      }
      if (shot.jpeg.length > MAX_PICTURE_BYTES) throw new Refusal("The picture is too large to send. Ask the person to lower the picture size in Bubble Remote.");
      // the grant may have gone while the picture was being taken
      if (this.level(agentId, c.id) === "off" || this.open.get(c.id) !== box) throw new Refusal(this.noAccess(c.name));
      this.seen.set(`${agentId}|${c.id}`, { width: shot.width, height: shot.height });
      return { ...shot, note: this.note(c.id) };
    });
  }

  click(agentId: string, ref: string | undefined, at: { x: number; y: number; button?: Button; double?: boolean }, signal?: AbortSignal) {
    const { x, y, button = "left", double = false } = at;
    return this.control(agentId, ref, "click", `${double ? "double " : ""}${button} at ${x},${y}`, signal, async (s, point) => {
      const [ax, ay] = point(x, y);
      await s.input.move(ax, ay);
      await sleep(this.paceMs, s.signal);
      await s.input.click(button);
      if (double) {
        await sleep(this.paceMs * 4, s.signal);
        await s.input.click(button);
      }
      return `Clicked at ${x},${y}.`;
    });
  }

  type(agentId: string, ref: string | undefined, text: string, signal?: AbortSignal) {
    // the log is a file on disk and this could be a password: how much was typed, not what
    return this.control(agentId, ref, "type", `${text.length} character${text.length === 1 ? "" : "s"}`, signal, async (s) => {
      if (text.length > MAX_TYPE) throw new Refusal(`That's too much to type at once. Send at most ${MAX_TYPE} characters.`);
      const kvm = this.open.get(s.computer.id)!.kvm;
      let done = 0;
      try {
        await pasteText(s.input, text, {
          layout: s.computer.kind === "kvm" ? s.computer.layout : "us",
          capsLock: kvm.lastStatus.capsLock,
          paceMs: this.paceMs,
          signal: s.signal,
          beforeEach: async (i) => {
            s.check();
            // the hands-off switch can be flipped halfway through
            if (i && i % 25 === 0) this.mustBeLive(await kvm.status());
          },
          onProgress: (typed) => (done = typed),
        });
        s.check();
      } catch (e) {
        if (!done) throw e;
        const why = this.acting.get(s.computer.id)?.why || (e as Error).message;
        throw new Refusal(`Stopped after typing ${done} of ${text.length} characters. ${why} Look again before you carry on.`);
      }
      return `Typed ${done} characters.`;
    });
  }

  key(agentId: string, ref: string | undefined, combo: string, signal?: AbortSignal) {
    return this.control(agentId, ref, "key", combo.slice(0, 60), signal, async (s) => {
      const { modifiers, usages } = parseCombo(combo);
      await s.input.tap(modifiers, usages);
      return `Pressed ${combo}.`;
    });
  }

  scroll(agentId: string, ref: string | undefined, to: { direction: "up" | "down"; notches?: number; x?: number; y?: number }, signal?: AbortSignal) {
    const notches = Math.min(20, Math.max(1, Math.round(to.notches ?? 3)));
    const where = to.x !== undefined && to.y !== undefined ? ` at ${to.x},${to.y}` : "";
    return this.control(agentId, ref, "scroll", `${to.direction} ${notches}${where}`, signal, async (s, point) => {
      if ((to.x === undefined) !== (to.y === undefined)) throw new Refusal("Give both x and y, or neither.");
      if (to.x !== undefined) await s.input.move(...point(to.x, to.y!));
      for (let i = 0; i < notches; i++) {
        await sleep(this.paceMs, s.signal);
        await s.input.wheel(to.direction === "up" ? 1 : -1);
      }
      return `Scrolled ${to.direction} ${notches}.`;
    });
  }

  drag(agentId: string, ref: string | undefined, path: { fromX: number; fromY: number; toX: number; toY: number }, signal?: AbortSignal) {
    const { fromX, fromY, toX, toY } = path;
    return this.control(agentId, ref, "drag", `${fromX},${fromY} to ${toX},${toY}`, signal, async (s, point) => {
      const [ax, ay] = point(fromX, fromY);
      const [bx, by] = point(toX, toY);
      await s.input.move(ax, ay);
      await s.input.buttonDown("left");
      // computers only see a drag if the pointer travels
      for (let i = 1; i <= 12; i++) {
        await sleep(this.paceMs, s.signal);
        await s.input.move(Math.round(ax + ((bx - ax) * i) / 12), Math.round(ay + ((by - ay) * i) / 12));
      }
      await s.input.buttonUp("left");
      return `Dragged from ${fromX},${fromY} to ${toX},${toY}.`;
    });
  }

  async wait(agentId: string, ref: string | undefined, seconds: number, signal?: AbortSignal): Promise<string> {
    const s = Math.min(30, Math.max(0, seconds));
    return this.logged(agentId, ref, "wait", `${s} s`, async (find) => {
      const c = find();
      const wait = { agentId, computerId: c.id, abort: new AbortController() };
      this.waits.add(wait);
      try {
        await sleep(s * 1000, signal ? AbortSignal.any([signal, wait.abort.signal]) : wait.abort.signal);
      } finally {
        this.waits.delete(wait);
      }
      if (wait.abort.signal.aborted) throw new Refusal("The wait was ended by the person. Check what you may still do with remote_computers.");
      return `Waited ${s} seconds.`;
    });
  }

  // --- shared ----------------------------------------------------------------------------------

  private noAccess(name: string) {
    return `You don't have access to a computer called "${name.slice(0, 60)}". Ask the person to allow it in Bubble Remote.`;
  }

  private find(agentId: string, ref: string | undefined): Computer {
    const all = this.computers.list();
    if (ref === undefined) {
      const mine = all.filter((c) => c.kind === "kvm" && this.level(agentId, c.id) !== "off");
      if (mine.length === 1) return mine[0];
      if (!mine.length) throw new Refusal("You haven't been let into any computer. Ask the person to allow it in Bubble Remote.");
      throw new Refusal(`Say which computer: ${mine.map((c) => c.name).join(", ")}.`);
    }
    // names can repeat: prefer the one this agent was let into
    const named = all.filter((c) => c.id === ref || c.name.toLowerCase() === ref.trim().toLowerCase());
    const mine = named.find((c) => c.kind === "kvm" && this.level(agentId, c.id) !== "off");
    if (mine) return mine;
    if (named.length && named.every((c) => c.kind !== "kvm")) throw new Refusal(onlyKvm(named[0].kind));
    throw new Refusal(this.noAccess(ref));
  }

  private box(c: Computer): LiveBox {
    const box = this.open.get(c.id);
    if (!box) throw new Refusal(`${c.name} isn't open in Bubble Remote. Ask the person to plug in the box and open it.`);
    return box;
  }

  private pausedMs(computerId: string): number {
    const quiet = (this.lastPerson.get(computerId) ?? -Infinity) + this.quietMs - this.now();
    // a key or button the person is still holding isn't quiet
    const holding = !this.acting.has(computerId) && this.open.get(computerId)?.kvm.held();
    return holding ? this.quietMs : Math.max(0, quiet);
  }

  private note(computerId: string): string {
    const box = this.open.get(computerId);
    if (!box) return "Not open in Bubble Remote.";
    const s = box.kvm.lastStatus;
    const paused = this.pausedMs(computerId);
    const parts = [
      !s.connected ? "The box isn't answering." : !s.keyboardSeen ? "Hands off: the switch is on, or the other computer doesn't see the box's keyboard." : "",
      paused ? "The person is using it." : "",
      s.capsLock ? "Caps Lock is on." : "",
    ];
    return parts.filter(Boolean).join(" ") || "Ready.";
  }

  private mustBeLive(status: { connected: boolean; keyboardSeen: boolean }) {
    if (!status.connected) throw new Refusal("The box isn't answering. Ask the person to unplug it and plug it in again.");
    if (!status.keyboardSeen) throw new Refusal("Nothing can be typed or clicked: the box's hands-off switch is on, or the other computer doesn't see its keyboard. Ask the person to check the switch and the cable.");
  }

  private mayControl(agentId: string, c: Computer) {
    const level = this.level(agentId, c.id);
    if (level === "off") throw new Refusal(this.noAccess(c.name));
    if (level !== "control") throw new Refusal(`You can look at ${c.name} but not control it. Ask the person to allow control in Bubble Remote.`);
    const paused = this.pausedMs(c.id);
    if (paused) throw new Refusal(`The person is using ${c.name}. Wait until they're done (about ${Math.ceil(paused / 1000)} seconds of quiet) or until they hand it back, then look again.`);
  }

  /** One control action: allowed, live, alone on this computer, and stoppable at every step. */
  private control(
    agentId: string,
    ref: string | undefined,
    action: string,
    detail: string,
    signal: AbortSignal | undefined,
    fn: (step: Step, point: (x: number, y: number) => [number, number]) => Promise<string>,
  ): Promise<string> {
    return this.logged(agentId, ref, action, detail, async (find) => {
      const computer = find();
      return this.turn(computer.id, async () => {
        this.mayControl(agentId, computer);
        const box = this.box(computer);
        const status = await box.kvm.status();
        // things may have changed while asking
        this.mayControl(agentId, computer);
        this.mustBeLive(status);
        if (this.open.get(computer.id) !== box) throw new Refusal("The box was closed or unplugged.");
        const acting: Acting = { agentId, abort: new AbortController(), why: "" };
        const cancelled = () => {
          acting.why ||= "The call was cancelled.";
          acting.abort.abort();
        };
        signal?.addEventListener("abort", cancelled);
        if (signal?.aborted) cancelled();
        this.acting.set(computer.id, acting);
        this.changed();
        const session = box.kvm.session();
        const check = () => {
          if (acting.abort.signal.aborted) throw new Refusal(acting.why);
          this.mayControl(agentId, computer);
        };
        const guarded = Object.fromEntries(
          (Object.keys(session) as (keyof KvmInput)[]).map((k) => [
            k,
            (...args: unknown[]) => {
              check();
              return (session[k] as (...a: unknown[]) => Promise<void>)(...args);
            },
          ]),
        ) as unknown as KvmInput;
        const point = (x: number, y: number): [number, number] => {
          const seen = this.seen.get(`${agentId}|${computer.id}`);
          if (!seen) throw new Refusal("Look at the screen first (remote_look), then use the pixels of that picture.");
          const now = box.picture.size?.();
          if (now && Math.abs(now.width / now.height - seen.width / seen.height) > 0.01) throw new Refusal("The screen changed shape since you looked. Look again.");
          if (!(x >= 0 && y >= 0 && x <= seen.width - 1 && y <= seen.height - 1)) throw new Refusal(`That's outside the picture, which is ${seen.width}×${seen.height} pixels.`);
          const scale = (v: number, size: number) => (size > 1 ? Math.round((v * ABS_MAX) / (size - 1)) : 0);
          return [scale(x, seen.width), scale(y, seen.height)];
        };
        try {
          check();
          const result = await fn({ input: guarded, computer, signal: acting.abort.signal, check }, point);
          // stopped during the last step: say so rather than claim it all happened
          check();
          return result;
        } catch (e) {
          if (e instanceof KvmError) throw new Refusal(acting.why || `${e.message[0].toUpperCase()}${e.message.slice(1)}. Look again before you carry on.`);
          throw e;
        } finally {
          signal?.removeEventListener("abort", cancelled);
          this.acting.delete(computer.id);
          // never leave an agent's key or button down (the person's own are theirs)
          if (box.kvm.held() && !this.pausedByInput(computer.id)) await box.kvm.releaseAll();
          this.changed();
        }
      });
    });
  }

  private pausedByInput(computerId: string) {
    return (this.lastPerson.get(computerId) ?? -Infinity) + this.quietMs > this.now();
  }

  private turn<T>(computerId: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.turns.get(computerId) ?? Promise.resolve()).then(fn, fn);
    this.turns.set(computerId, next.catch(() => {}));
    return next;
  }

  private interrupt(computerId: string, why: string) {
    const a = this.acting.get(computerId);
    // once is enough: releasing again would let go of the keys the person has pressed since
    if (!a || a.abort.signal.aborted) return;
    a.why = why;
    a.abort.abort();
    // ahead of whatever the person or anyone does next
    void this.open.get(computerId)?.kvm.releaseAll();
  }

  private endWaits(match: (w: { agentId: string; computerId: string }) => boolean) {
    for (const w of this.waits) if (match(w)) w.abort.abort();
  }

  private forget(computerId: string) {
    for (const k of this.seen.keys()) if (k.endsWith(`|${computerId}`)) this.seen.delete(k);
  }

  private async logged<T>(agentId: string, ref: string | undefined, action: string, detail: string, fn: (find: () => Computer) => Promise<T>): Promise<T> {
    let computer: Computer | null = null;
    const record = (ok: boolean, note: string) => {
      const agent = this.saved.agents.find((a) => a.id === agentId)?.name ?? "a removed agent";
      const entry: Entry = { at: new Date(this.now()).toISOString(), agentId, agent, computerId: computer?.id ?? null, computer: computer?.name ?? ref?.slice(0, 60) ?? null, action, detail: note.slice(0, 300), ok };
      this.entries = [...this.entries, entry].slice(-this.maxLog);
      try {
        writePrivateJson(this.logFile, { version: 1, entries: this.entries });
      } catch {
        // a full disk must not turn a finished click into an error the agent would repeat
      }
      this.changed();
    };
    try {
      const result = await fn(() => (computer = this.find(agentId, ref)));
      record(true, detail);
      return result;
    } catch (e) {
      record(false, [detail, (e as Error).message].filter(Boolean).join(" — "));
      throw e;
    }
  }

  private save(next: z.infer<typeof AgentsFile>) {
    const checked = AgentsFile.parse(next);
    writePrivateJson(this.agentsFile, checked);
    this.saved = checked;
    this.changed();
  }
}
