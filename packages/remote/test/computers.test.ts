import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ComputerStore, type NewComputer } from "../src/computers.ts";
import { tmp } from "./util.ts";

const good: NewComputer[] = [
  { kind: "kvm", name: "Plugged in" },
  { kind: "rustdesk", name: "r", address: "123 456 789" },
  { kind: "rustdesk", name: "r2", address: "office_pc-1" },
  { kind: "rustdesk", name: "r3", address: "192.168.1.5:21118" },
  { kind: "rustdesk", name: "r4", address: "desk.example.com:21118" },
  { kind: "teamviewer", name: "t", address: "1 234 567 890" },
  { kind: "anydesk", name: "a", address: "987654321" },
  { kind: "anydesk", name: "a2", address: "front.desk@shop" },
  { kind: "rdp", name: "d", host: "office-pc" },
  { kind: "vnc", name: "v", host: "fe80::1" },
  { kind: "chrome-remote-desktop", name: "c" },
  { kind: "jetkvm", name: "j", host: "192.168.1.9" },
  { kind: "nanokvm", name: "n", host: "kvm-1a2b.local", port: 8080 },
  { kind: "pikvm", name: "p", host: "pikvm" },
];

describe("the saved list", () => {
  it("keeps every kind, in a file only this person can read", () => {
    const dir = tmp();
    const store = new ComputerStore(dir);
    for (const c of good) store.add(c);
    const file = path.join(dir, "computers.json");
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).version).toBe(1);
    expect(fs.readdirSync(dir)).toEqual(["computers.json"]);
    const again = new ComputerStore(dir);
    expect(again.list()).toEqual(store.list());
    expect(again.notice).toBeNull();
    expect(again.list()[1]).toMatchObject({ address: "123456789" });
    expect(again.list().find((c) => c.kind === "pikvm")).toMatchObject({ https: true });
  });

  it("updates and removes", () => {
    const store = new ComputerStore(tmp());
    const c = store.add({ kind: "rdp", name: "old", host: "a" });
    expect(store.update(c.id, { kind: "rdp", name: "new", host: "b", port: 3390 })).toMatchObject({ id: c.id, name: "new", port: 3390 });
    expect(() => store.update("c_000000000000", { kind: "rdp", name: "x", host: "a" })).toThrow();
    expect(store.remove(c.id)).toBe(true);
    expect(store.remove(c.id)).toBe(false);
    expect(store.list()).toEqual([]);
  });

  it("never takes a password", () => {
    const store = new ComputerStore(tmp());
    for (const extra of [{ password: "x" }, { pin: "1234" }, { username: "me" }])
      expect(() => store.add({ kind: "rdp", name: "d", host: "a", ...extra } as never)).toThrow(/Unrecognized key/);
    expect(store.list()).toEqual([]);
  });

  it("refuses anything that could turn into an option, another link, a path or a command", () => {
    const store = new ComputerStore(tmp());
    const nasty = [
      "-x", "--password", "/etc/passwd", "../x", "C:\\x", "a b", "a;rm -rf /", "a&calc", "a|b", "$(id)", "`id`", "a\nb", "a\0b", '"a"', "a'b",
      "%windir%", "a?password=x", "a#b", "a&username=s:me", "file://x", "javascript:alert(1)", "user@host", "host/path", "[::1]", "fe80::1%en0", "1.2.3", "999.1.1.1", "",
    ];
    for (const bad of nasty) {
      for (const kind of ["rdp", "vnc", "jetkvm", "nanokvm", "pikvm"] as const) expect(() => store.add({ kind, name: "x", host: bad }), `${kind} ${bad}`).toThrow();
      for (const kind of ["rustdesk", "teamviewer", "anydesk"] as const)
        if (!(kind === "anydesk" && bad === "user@host")) expect(() => store.add({ kind, name: "x", address: bad }), `${kind} ${bad}`).toThrow();
    }
    for (const bad of ["123456789@evil.example?key=abc", "123456789/r", "123456789?password=x", "abc", "host:99999"]) expect(() => store.add({ kind: "rustdesk", name: "x", address: bad }), bad).toThrow();
    for (const bad of [0, 65536, 1.5, "22 -o" as never]) expect(() => store.add({ kind: "rdp", name: "x", host: "a", port: bad })).toThrow();
    for (const bad of ["", "a\nb", "a\u202eb", "x".repeat(61)]) expect(() => store.add({ kind: "kvm", name: bad })).toThrow();
    expect(store.list()).toEqual([]);
  });

  it("sets a damaged file aside, starts empty and says so", () => {
    for (const bad of ["{not json", JSON.stringify({ version: 2, computers: [] }), JSON.stringify({ version: 1, computers: [{ id: "c_000000000000", name: "x", kind: "rdp", host: "-x" }] })]) {
      const dir = tmp();
      fs.writeFileSync(path.join(dir, "computers.json"), bad);
      const store = new ComputerStore(dir);
      expect(store.list()).toEqual([]);
      expect(store.notice).toMatch(/couldn't be read/);
      const kept = fs.readdirSync(dir).find((f) => f.startsWith("computers.json.unreadable-"))!;
      expect(fs.readFileSync(path.join(dir, kept), "utf8")).toBe(bad);
      store.add({ kind: "kvm", name: "new" });
      expect(fs.existsSync(path.join(dir, kept))).toBe(true);
    }
  });

  it("doesn't mistake a file it may not open for a damaged one", () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, "computers.json"));
    expect(() => new ComputerStore(dir)).toThrow();
    expect(fs.readdirSync(dir)).toEqual(["computers.json"]);
  });
});
