import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Desk, Refusal } from "../src/agents.ts";
import { ComputerStore } from "../src/computers.ts";
import { stillPicture } from "../src/fake.ts";
import { MOD } from "../src/layout.ts";
import { started, tmp } from "./util.ts";

async function setup(opts: { paceMs?: number; maxLog?: number } = {}) {
  const dir = tmp();
  const computers = new ComputerStore(dir);
  const pc = computers.add({ kind: "kvm", name: "Office PC" });
  const clock = { t: 1_000_000 };
  const desk = new Desk({ dir, computers, now: () => clock.t, paceMs: 1, ...opts });
  const { box, kvm } = await started();
  const size = { width: 1280, height: 720 };
  const picture = { grab: async () => ({ ...(await stillPicture().grab()), ...size }), size: () => size };
  const detach = desk.attach(pc.id, { kvm, picture });
  const scout = desk.addAgent("Scout");
  const luna = desk.addAgent("Luna");
  return { dir, computers, pc, desk, box, kvm, clock, size, detach, scout: scout.agent, luna: luna.agent, key: scout.key };
}
type S = Awaited<ReturnType<typeof setup>>;
const control = async (s: S) => {
  s.desk.grant(s.pc.id, s.scout.id, "control");
  await s.desk.look(s.scout.id);
};
const refused = async (p: Promise<unknown>, message: RegExp) => {
  const e = await p.then(() => null, (e: unknown) => e);
  expect(e).toBeInstanceOf(Refusal);
  expect((e as Error).message).toMatch(message);
};
const until = (ok: () => boolean) => vi.waitFor(() => expect(ok()).toBe(true), { interval: 1, timeout: 2000 });

describe("keys", () => {
  it("shows a key once and keeps only its hash", async () => {
    const s = await setup();
    expect(s.key).toMatch(/^br_[A-Za-z0-9_-]{43}$/);
    const file = path.join(s.dir, "agents.json");
    expect(fs.readFileSync(file, "utf8")).not.toContain(s.key.slice(3));
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(s.desk.authenticate(s.key)).toEqual(s.scout);
    expect(s.desk.authenticate(`${s.key}x`)).toBeNull();
    expect(s.desk.authenticate("")).toBeNull();
    expect(JSON.stringify(s.desk.agents())).not.toContain("keyHash");
    s.desk.removeAgent(s.scout.id);
    expect(s.desk.authenticate(s.key)).toBeNull();
  });
});

describe("grants", () => {
  it("is off until the person allows it", async () => {
    const s = await setup();
    const a = s.scout.id;
    expect(s.desk.computersFor(a)).toEqual([]);
    for (const p of [s.desk.look(a), s.desk.look(a, "Office PC"), s.desk.click(a, s.pc.id, { x: 1, y: 1 }), s.desk.type(a, "office pc", "x"), s.desk.key(a, "Office PC", "enter"), s.desk.wait(a, undefined, 1)])
      await refused(p, /Ask the person/);
    expect(s.box.frames).toEqual([]);
  });

  it("look means look", async () => {
    const s = await setup();
    s.desk.grant(s.pc.id, s.scout.id, "look");
    expect(await s.desk.look(s.scout.id)).toMatchObject({ width: 1280, height: 720, note: "Ready." });
    await refused(s.desk.click(s.scout.id, undefined, { x: 1, y: 1 }), /look at Office PC but not control/);
    await refused(s.desk.type(s.scout.id, undefined, "x"), /not control/);
    await refused(s.desk.drag(s.scout.id, undefined, { fromX: 0, fromY: 0, toX: 1, toY: 1 }), /not control/);
    expect(s.box.frames).toEqual([]);
  });

  it("ends control after an hour unless told otherwise, and survives a restart", async () => {
    const s = await setup();
    await control(s);
    s.clock.t += 59 * 60_000;
    expect(s.desk.level(s.scout.id, s.pc.id)).toBe("control");
    const again = new Desk({ dir: s.dir, computers: s.computers, now: () => s.clock.t });
    expect(again.level(s.scout.id, s.pc.id)).toBe("control");
    s.clock.t += 60_001;
    expect(s.desk.level(s.scout.id, s.pc.id)).toBe("off");
    await refused(s.desk.key(s.scout.id, "Office PC", "enter"), /don't have access/);
    s.desk.grant(s.pc.id, s.scout.id, "control", { until: null });
    s.clock.t += 365 * 86_400_000;
    expect(s.desk.level(s.scout.id, s.pc.id)).toBe("control");
    expect(() => s.desk.grant(s.pc.id, s.scout.id, "look", { until: s.clock.t - 1 })).toThrow(/still to come/);
  });

  it("lets one agent control at a time", async () => {
    const s = await setup();
    await control(s);
    s.desk.grant(s.pc.id, s.luna.id, "control");
    expect(s.desk.level(s.scout.id, s.pc.id)).toBe("look");
    await refused(s.desk.key(s.scout.id, undefined, "enter"), /not control/);
    expect(await s.desk.key(s.luna.id, undefined, "enter")).toBe("Pressed enter.");
  });

  it("finds the one it was let into when names repeat", async () => {
    const s = await setup();
    s.computers.add({ kind: "rustdesk", name: "Twin", address: "123456789" });
    s.computers.add({ kind: "kvm", name: "Twin" });
    const allowed = s.computers.add({ kind: "kvm", name: "Twin" });
    s.desk.grant(allowed.id, s.scout.id, "look");
    await refused(s.desk.look(s.scout.id, "twin"), /Twin isn't open/);
    await refused(s.desk.look(s.luna.id, "Twin"), /don't have access/);
  });

  it("is only for the plugged-in box", async () => {
    const s = await setup();
    const rd = s.computers.add({ kind: "rustdesk", name: "Home", address: "123456789" });
    expect(() => s.desk.grant(rd.id, s.scout.id, "look")).toThrow(/plugged in/);
    await refused(s.desk.look(s.scout.id, "Home"), /only opens RustDesk for the person; agents can't see or drive it/);
    expect(s.desk.computersFor(s.scout.id)).toEqual([]);
  });
});

describe("clicking", () => {
  it("maps the corners of the picture to the corners of the screen, whatever its shape", async () => {
    for (const [width, height] of [[1280, 720], [1024, 768], [1200, 1920]]) {
      const s = await setup();
      Object.assign(s.size, { width, height });
      await control(s);
      const corners = [[0, 0, 0, 0], [width - 1, 0, 4095, 0], [0, height - 1, 0, 4095], [width - 1, height - 1, 4095, 4095]];
      for (const [x, y, ax, ay] of corners) {
        await s.desk.click(s.scout.id, undefined, { x, y });
        expect([s.box.x, s.box.y]).toEqual([ax, ay]);
      }
      expect(s.box.clicks).toHaveLength(4);
      for (const [x, y] of [[width, 0], [0, height], [-1, 0], [NaN, 0]]) await refused(s.desk.click(s.scout.id, undefined, { x, y }), /outside the picture/);
      expect(s.box.anythingDown()).toBe(false);
    }
  });

  it("uses the size of the picture the agent saw, and asks it to look again if the screen changed shape", async () => {
    const s = await setup();
    await control(s);
    // same shape, another size: the agent's pixels still mean the same places
    Object.assign(s.size, { width: 1920, height: 1080 });
    await s.desk.click(s.scout.id, undefined, { x: 1279, y: 719 });
    expect([s.box.x, s.box.y]).toEqual([4095, 4095]);
    Object.assign(s.size, { width: 1024, height: 768 });
    await refused(s.desk.click(s.scout.id, undefined, { x: 5, y: 5 }), /changed shape/);
    await s.desk.look(s.scout.id);
    await s.desk.click(s.scout.id, undefined, { x: 1023, y: 767 });
  });

  it("needs a look first", async () => {
    const s = await setup();
    s.desk.grant(s.pc.id, s.scout.id, "control");
    await refused(s.desk.click(s.scout.id, undefined, { x: 1, y: 1 }), /Look at the screen first/);
  });

  it("double clicks, scrolls and drags", async () => {
    const s = await setup();
    await control(s);
    await s.desk.click(s.scout.id, undefined, { x: 10, y: 10, button: "right", double: true });
    expect(s.box.clicks.map((c) => c.button)).toEqual([2, 2]);
    await s.desk.scroll(s.scout.id, undefined, { direction: "down", notches: 3, x: 0, y: 0 });
    expect(s.box.wheel).toBe(-3);
    s.box.clicks.length = 0;
    await s.desk.drag(s.scout.id, undefined, { fromX: 0, fromY: 0, toX: 1279, toY: 719 });
    expect(s.box.clicks).toEqual([{ button: 1, x: 0, y: 0 }]);
    expect([s.box.x, s.box.y]).toEqual([4095, 4095]);
    expect(s.box.anythingDown()).toBe(false);
  });
});

describe("the person comes first", () => {
  it("stops an agent's typing at once, then pauses it until 10 quiet seconds", async () => {
    const s = await setup({ paceMs: 20 });
    await control(s);
    const typing = s.desk.type(s.scout.id, undefined, "abcdefghij");
    await until(() => s.box.presses.length >= 2);
    const theirs = s.desk.person(s.pc.id).keyDown(0x1d);
    await refused(typing, /Stopped after typing \d+ of 10 characters\. The person is using this computer/);
    await theirs;
    // the person's own key is still down: stopping the agent didn't let go of it
    expect(s.box.keys).toEqual([0x1d]);
    expect(s.box.presses.length).toBeLessThan(10);
    await s.desk.person(s.pc.id).keyUp(0x1d);
    expect(s.box.anythingDown()).toBe(false);

    await refused(s.desk.key(s.scout.id, undefined, "enter"), /person is using Office PC.*10 seconds/);
    s.clock.t += 9_000;
    await refused(s.desk.key(s.scout.id, undefined, "enter"), /1 seconds/);
    s.clock.t += 1_001;
    await refused(s.desk.click(s.scout.id, undefined, { x: 1, y: 1 }), /Look at the screen first/);
    await s.desk.key(s.scout.id, undefined, "enter");
  });

  it("keeps several of the person's keys held after interrupting", async () => {
    const s = await setup({ paceMs: 20 });
    await control(s);
    const typing = s.desk.type(s.scout.id, undefined, "abcdefghij");
    await until(() => s.box.presses.length >= 1);
    const me = s.desk.person(s.pc.id);
    const keys = [me.keyDown(0xe1), me.keyDown(0x1d)];
    await refused(typing, /person is using/);
    await Promise.all(keys);
    expect([s.box.modifiers, s.box.keys]).toEqual([MOD.shift, [0x1d]]);
    // still holding: not quiet, however long it has been
    s.clock.t += 60_000;
    await refused(s.desk.key(s.scout.id, undefined, "enter"), /person is using/);
    await me.releaseAll();
    await s.desk.key(s.scout.id, undefined, "enter");
  });

  it("lets go of an agent's drag when the person takes over, and can hand back at once", async () => {
    const s = await setup({ paceMs: 20 });
    await control(s);
    const drag = s.desk.drag(s.scout.id, undefined, { fromX: 0, fromY: 0, toX: 1279, toY: 719 });
    await until(() => s.box.absButtons === 1);
    s.desk.personInput(s.pc.id);
    await refused(drag, /person is using/);
    await until(() => !s.box.anythingDown());
    expect(s.box.x).toBeLessThan(4095);
    await s.desk.handBack(s.pc.id);
    await s.desk.key(s.scout.id, undefined, "enter");
  });

  it("Stop ends control at once and releases everything", async () => {
    const s = await setup({ paceMs: 20 });
    await control(s);
    const drag = s.desk.drag(s.scout.id, undefined, { fromX: 0, fromY: 0, toX: 1279, toY: 719 });
    await until(() => s.box.absButtons === 1);
    const ended = refused(drag, /pressed Stop/);
    expect(await s.desk.stop(s.pc.id)).toBe(true);
    await ended;
    expect(s.box.anythingDown()).toBe(false);
    expect(s.desk.level(s.scout.id, s.pc.id)).toBe("look");
    await refused(s.desk.key(s.scout.id, undefined, "enter"), /not control/);
  });

  it("taking the grant away ends a running action, as does the grant running out", async () => {
    for (const how of ["off", "expiry"] as const) {
      const s = await setup({ paceMs: 20 });
      await control(s);
      const typing = s.desk.type(s.scout.id, undefined, "abcdefghij");
      await until(() => s.box.presses.length >= 2);
      if (how === "off") s.desk.grant(s.pc.id, s.scout.id, "off");
      else s.clock.t += 3_600_001;
      await refused(typing, how === "off" ? /took back control/ : /don't have access/);
      expect(s.box.presses.length).toBeLessThan(10);
      expect(s.box.anythingDown()).toBe(false);
    }
  });

  it("a cancelled call stops too", async () => {
    const s = await setup({ paceMs: 20 });
    await control(s);
    const cancel = new AbortController();
    const typing = s.desk.type(s.scout.id, undefined, "abcdefghij", cancel.signal);
    await until(() => s.box.presses.length >= 2);
    cancel.abort();
    await refused(typing, /cancelled/);
    expect(s.box.anythingDown()).toBe(false);
  });
});

describe("hands off and missing box", () => {
  it("doesn't claim a release it couldn't send once the box is gone", async () => {
    const s = await setup();
    await s.desk.person(s.pc.id).keyDown(0xe0);
    const writes = s.box.write.bind(s.box);
    s.box.write = () => {
      s.box.write = writes;
      throw new Error("gone");
    };
    await expect(s.kvm.keyDown(0x04)).rejects.toThrow(/unplugged/);
    expect(await s.kvm.releaseAll()).toBe(false);
    // losing focus with no box open is not an error
    expect(await s.desk.person(s.pc.id).releaseAll()).toBe(true);
  });

  it("every control tool fails plainly with the switch on; looking still works", async () => {
    const s = await setup();
    await control(s);
    s.box.seen = false;
    const a = s.scout.id;
    for (const p of [
      () => s.desk.click(a, undefined, { x: 1, y: 1 }),
      () => s.desk.type(a, undefined, "x"),
      () => s.desk.key(a, undefined, "enter"),
      () => s.desk.scroll(a, undefined, { direction: "up" }),
      () => s.desk.drag(a, undefined, { fromX: 0, fromY: 0, toX: 1, toY: 1 }),
    ])
      await refused(p(), /hands-off switch is on/);
    expect(s.box.frames.every((f) => f === "57 ab 00 01 00 03")).toBe(true);
    expect((await s.desk.look(a)).note).toMatch(/Hands off/);
  });

  it("says when the box doesn't answer, isn't open, or gives no picture", async () => {
    const s = await setup();
    await control(s);
    s.box.silent = true;
    await refused(s.desk.key(s.scout.id, undefined, "enter"), /box isn't answering/);
    s.box.unplug();
    await refused(s.desk.key(s.scout.id, undefined, "enter"), /isn't open/);
    await refused(s.desk.look(s.scout.id), /isn't open/);
    const { kvm } = await started();
    s.desk.attach(s.pc.id, { kvm, picture: { grab: () => Promise.reject(new Error("x")) } });
    await refused(s.desk.look(s.scout.id), /no picture/);
  });

  it("types nothing it can't type, and nothing with Caps Lock on", async () => {
    const s = await setup();
    await control(s);
    await expect(s.desk.type(s.scout.id, undefined, "hi ✓")).rejects.toThrow(/Nothing was typed.*U\+2713/);
    await refused(s.desk.type(s.scout.id, undefined, "x".repeat(2001)), /at most 2000/);
    s.box.capsLock = true;
    await expect(s.desk.type(s.scout.id, undefined, "Hi")).rejects.toThrow(/Caps Lock/);
    expect(s.box.presses).toEqual([]);
  });
});

describe("the log", () => {
  it("records what agents did and were refused, capped and private", async () => {
    const s = await setup({ maxLog: 5 });
    await refused(s.desk.look(s.scout.id, "Office PC"), /access/);
    expect(s.desk.log()).toEqual([expect.objectContaining({ agent: "Scout", computer: "Office PC", action: "look", ok: false })]);
    await control(s);
    await s.desk.type(s.scout.id, undefined, "p".repeat(100));
    expect(s.desk.log().at(-1)).toMatchObject({ action: "type", ok: true, computer: "Office PC" });
    expect(s.desk.log().at(-1)!.detail).toBe("100 characters");
    for (let i = 0; i < 6; i++) await s.desk.key(s.scout.id, undefined, "enter");
    expect(s.desk.log()).toHaveLength(5);
    const file = path.join(s.dir, "activity.json");
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(new Desk({ dir: s.dir, computers: s.computers }).log()).toHaveLength(5);
  });
});
