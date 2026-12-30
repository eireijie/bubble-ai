import { appendFileSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const { createPrivacy, describeApp } = createRequire(import.meta.url)("../src/privacy.cjs");

const DAY = 24 * 60 * 60_000;
const settle = () => new Promise((resolve) => setImmediate(resolve));
const newFile = () => join(mkdtempSync(join(tmpdir(), "seen-")), "seen.jsonl");

/** Made-up apps on a made-up Mac: path → what describeApp reads from it. */
const APPS: Record<string, { id: string; name: string }> = {
  "/Applications/Messages.app": { id: "com.apple.MobileSMS", name: "Messages" },
  "/Applications/Photos.app": { id: "com.apple.Photos", name: "Photos" },
  "/Applications/Bubble AI.app": { id: "ai.bubbleai.desktop", name: "Bubble AI" },
  "/Applications/Bubble Beta.app": { id: "ai.bubblebeta.desktop", name: "Bubble Beta" },
};

function fixture(o: { config?: Record<string, any>; platform?: string; file?: string; chosen?: string[]; now?: () => number } = {}) {
  const config = o.config ?? {};
  const file = o.file ?? newFile();
  let time = Date.now();
  const d = {
    config,
    file,
    platform: o.platform ?? "darwin",
    save: vi.fn(),
    own: vi.fn(() => [101, 102]),
    hosts: vi.fn(() => ["http://localhost:4747", "192.168.1.5:4747", "https://Home.example/#/x", "http://[::1]:4747", "", 7]),
    chooseApps: vi.fn(async () => o.chosen ?? Object.keys(APPS)),
    describeApp: vi.fn(async (path: string) => {
      if (!APPS[path]) throw new Error("no Info.plist");
      return APPS[path];
    }),
    appIcon: vi.fn(async (path: string) => ({ toDataURL: () => `data:image/png;base64,${path.length}`, isEmpty: () => false })),
    now: o.now ?? (() => time),
    log: vi.fn(),
  };
  const privacy = createPrivacy(d);
  const heard: string[] = [];
  privacy.onChange((what: string) => heard.push(what));
  return { privacy, d, config, file, heard, later: (ms: number) => (time += ms) };
}

describe("the rules for what reads the screen", () => {
  it("says what's private, which pids are ours, which addresses are Bubble AI and whether to send pictures", () => {
    const f = fixture({ config: { privateApps: [{ id: "com.apple.Photos", name: "Photos", path: "/Applications/Photos.app" }] } });
    expect(f.privacy.rules()).toEqual({
      op: "rules",
      private: ["com.apple.Photos"],
      own: [101, 102],
      avoid: ["localhost:4747", "192.168.1.5:4747", "home.example", "::1:4747"],
      pictures: "send",
    });
  });

  it("sends pictures when nothing is set, and only words when the file can't be understood", () => {
    expect(fixture().privacy.rules().pictures).toBe("send");
    expect(fixture({ config: { pictures: "send" } }).privacy.rules().pictures).toBe("send");
    for (const config of [{ pictures: "words" }, { pictures: "none" }, { pictures: true }, { privateApps: "Messages" }, { privateApps: [{ name: "no id" }] }, { privateApps: [{ id: "two words" }] }])
      expect(fixture({ config }).privacy.rules().pictures, JSON.stringify(config)).toBe("words");
    // what can be understood in a broken list is still kept private
    expect(fixture({ config: { privateApps: [{ id: "com.apple.Photos" }, null] } }).privacy.rules().private).toEqual(["com.apple.Photos"]);
  });

  it("never loosens pictures just by writing the list, and takes a choice to send", async () => {
    const f = fixture({ config: { privateApps: [{ id: "com.apple.Photos" }, null] }, chosen: ["/Applications/Messages.app"] });
    await f.privacy.addApp();
    expect(f.privacy.rules()).toMatchObject({ pictures: "words", private: ["com.apple.Photos", "com.apple.MobileSMS"] });
    const g = fixture({ config: { privateApps: [null] } });
    g.privacy.setPictures("send");
    expect(g.privacy.rules().pictures).toBe("send");
    g.privacy.setPictures("loud");
    expect(g.config.pictures).toBe("send");
    g.privacy.setPictures("words");
    expect(g.privacy.rules().pictures).toBe("words");
    expect(g.d.save).toHaveBeenCalledTimes(2);
    expect(g.heard).toEqual(["settings", "settings"]);
  });
});

describe("apps Bubble AI never looks at", () => {
  it("adds what's picked in the system's chooser, without doubles, unreadable ones or Bubble AI itself", async () => {
    const window = {};
    const f = fixture({ chosen: [...Object.keys(APPS), "/Applications/Messages.app", "/Applications/Broken.app"] });
    await f.privacy.addApp(window);
    expect(f.d.chooseApps).toHaveBeenCalledWith(window);
    expect(f.config.privateApps).toEqual([
      { id: "com.apple.MobileSMS", name: "Messages", path: "/Applications/Messages.app" },
      { id: "com.apple.Photos", name: "Photos", path: "/Applications/Photos.app" },
    ]);
    expect(f.d.save).toHaveBeenCalledTimes(2);
    f.privacy.removeApp("com.apple.Photos");
    f.privacy.removeApp("not.there");
    expect(f.config.privateApps.map((a: any) => a.name)).toEqual(["Messages"]);
    expect(f.d.save).toHaveBeenCalledTimes(3);
  });

  it("opens one chooser at a time and keeps at most 100", async () => {
    const many = Array.from({ length: 99 }, (_, i) => ({ id: `app.number${i}` }));
    const f = fixture({ config: { privateApps: many }, chosen: ["/Applications/Messages.app", "/Applications/Photos.app"] });
    await Promise.all([f.privacy.addApp(), f.privacy.addApp()]);
    expect(f.d.chooseApps).toHaveBeenCalledOnce();
    expect(f.config.privateApps).toHaveLength(100);
    expect(f.privacy.rules().private).not.toContain("com.apple.Photos");
  });

  it("is a Mac's: elsewhere there's no list and no chooser", async () => {
    const f = fixture({ platform: "win32" });
    await f.privacy.addApp();
    expect(f.d.chooseApps).not.toHaveBeenCalled();
    expect(f.privacy.state()).toEqual({ apps: null, pictures: "send" });
  });

  it("gives each app's icon once it's made, and makes it once", async () => {
    const f = fixture({ config: { privateApps: [{ id: "com.apple.Photos", name: "Photos", path: "/Applications/Photos.app" }, { id: "no.path" }] } });
    expect(f.privacy.state().apps).toEqual([
      { id: "com.apple.Photos", name: "Photos", icon: null },
      { id: "no.path", name: "no.path", icon: null },
    ]);
    await settle();
    expect(f.heard).toEqual(["icons"]);
    expect(f.privacy.state().apps[0].icon).toBe(`data:image/png;base64,${"/Applications/Photos.app".length}`);
    expect(f.d.appIcon).toHaveBeenCalledOnce();
  });

  it("reads a Mac app's id with plutil and its name as Finder shows it", async () => {
    const exec = vi.fn(async (program: string) => (program === "plutil" ? "com.apple.MobileSMS" : "Messages.app"));
    expect(await describeApp("/Applications/Messages.app", exec)).toEqual({ id: "com.apple.MobileSMS", name: "Messages" });
    expect(exec).toHaveBeenCalledWith("plutil", ["-extract", "CFBundleIdentifier", "raw", join("/Applications/Messages.app/Contents/Info.plist")]);
    // the name falls back to the app's file name
    const noName = vi.fn(async (program: string) => {
      if (program === "plutil") return "x.y";
      throw new Error("no osascript");
    });
    expect(await describeApp("/Applications/My Tool.app", noName)).toEqual({ id: "x.y", name: "My Tool" });
    await expect(describeApp("/Applications/Broken.app", async () => { throw new Error("no plist"); })).rejects.toThrow("no plist");
  });
});

describe("what Bubble saw and did", () => {
  const read = (file: string) => readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));

  it("writes one cleaned line for each, readable only by its person, and lists the newest first", () => {
    const f = fixture();
    f.privacy.note({ agent: "Scout", what: "saw", app: "Safari", text: "Read Monthly\nsales\u202e in Safari", how: "Point and Chat" });
    f.later(1000);
    f.privacy.note({ agent: "Scout", what: "did", text: "x".repeat(300) });
    if (process.platform !== "win32") expect(statSync(f.file).mode & 0o777).toBe(0o600);
    const [first, second] = f.privacy.entries();
    expect(first).toMatchObject({ what: "did", app: "", how: "" });
    expect([...first.text]).toHaveLength(160);
    expect(second).toMatchObject({ agent: "Scout", what: "saw", app: "Safari", text: "Read Monthly sales in Safari", how: "Point and Chat" });
    expect(second.at).toBeTypeOf("number");
    expect(new Set([first.id, second.id]).size).toBe(2);
    expect(f.heard).toEqual(["seen", "seen"]);
  });

  it("drops anything that isn't a note", () => {
    const f = fixture();
    for (const bad of [undefined, null, "Read", { what: "saw", text: "x" }, { agent: "a", text: "x" }, { agent: "a", what: "stole", text: "x" }, { agent: "a", what: "saw", text: 5 }, { agent: "a", what: "saw", text: "  " }, { agent: "a", what: "saw", text: "x", app: {} }])
      f.privacy.note(bad);
    expect(existsSync(f.file)).toBe(false);
    f.privacy.note({ agent: "a", what: "saw", text: "x", app: null });
    expect(f.privacy.entries()).toHaveLength(1);
  });

  it("doesn't write the same thing twice within 10 s", () => {
    const f = fixture();
    const sales = { agent: "Scout", what: "saw", app: "Safari", text: "Read Monthly sales in Safari", how: "Live session" };
    f.privacy.note(sales);
    f.later(5000);
    f.privacy.note(sales);
    f.privacy.note({ ...sales, what: "did" });
    f.later(4999);
    f.privacy.note(sales);
    expect(read(f.file)).toHaveLength(2);
    f.later(1);
    f.privacy.note(sales);
    expect(read(f.file)).toHaveLength(3);
  });

  it("skips a broken line, and shows at most 2000", () => {
    const file = newFile();
    const at = Date.now();
    const line = (i: number) => JSON.stringify({ at: at - 3000 + i, agent: "a", what: "saw", app: "", text: `n${i}`, how: "" });
    writeFileSync(file, `${Array.from({ length: 2500 }, (_, i) => line(i)).join("\n")}\n{"at":1,"agent":\nnull\n"text"\n`);
    const f = fixture({ file });
    const entries = f.privacy.entries();
    expect(entries).toHaveLength(2000);
    expect(entries[0].text).toBe("n2499");
  });

  it("forgets what's over 30 days old, at start and in the list", () => {
    const file = newFile();
    const now = Date.now();
    const line = (days: number, text: string) => `${JSON.stringify({ at: now - days * DAY, agent: "a", what: "saw", app: "", text, how: "" })}\n`;
    writeFileSync(file, line(31, "old") + "broken\n" + line(29, "kept"));
    let time = now;
    const f = fixture({ file, now: () => time });
    expect(read(file).map((e) => e.text)).toEqual(["kept"]);
    expect(f.privacy.entries().map((e: any) => e.text)).toEqual(["kept"]);
    // still running two days later
    time = now + 2 * DAY;
    expect(f.privacy.entries()).toEqual([]);
  });

  it("stays at most about 1 MB, dropping the oldest, at start and as it grows", () => {
    const file = newFile();
    const now = Date.now();
    const line = (i: number) => `${JSON.stringify({ at: now - 100_000 + i, agent: "a", what: "saw", app: "", text: `n${i} ${"x".repeat(150)}`, how: "" })}\n`;
    writeFileSync(file, Array.from({ length: 6000 }, (_, i) => line(i)).join(""));
    expect(statSync(file).size).toBeGreaterThan(1_000_000);
    const f = fixture({ file, now: () => now });
    expect(statSync(file).size).toBeLessThanOrEqual(1_000_000);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(existsSync(`${file}.tmp`)).toBe(false);
    expect(f.privacy.entries()[0].text.startsWith("n5999 ")).toBe(true);
    expect(read(file)[0].text.startsWith("n0 ")).toBe(false);
    // grow it past the limit again: the next note trims it
    appendFileSync(file, Array.from({ length: 1500 }, (_, i) => line(i + 6000)).join(""));
    const g = fixture({ file, now: () => now });
    for (let i = 0; i < 2000; i++) {
      g.privacy.note({ agent: "a", what: "did", text: `later ${i} ${"y".repeat(150)}` });
      if (statSync(file).size > 1_000_000) throw new Error("grew past the limit");
    }
    expect(g.privacy.entries()[0].text.startsWith("later 1999 ")).toBe(true);
  });

  it("is emptied by clear", () => {
    const f = fixture();
    f.privacy.note({ agent: "a", what: "saw", text: "x" });
    f.privacy.clear();
    expect(f.privacy.entries()).toEqual([]);
    f.privacy.note({ agent: "a", what: "saw", text: "x" });
    expect(f.privacy.entries()).toHaveLength(1);
    expect(f.heard).toEqual(["seen", "seen", "seen"]);
  });
});
