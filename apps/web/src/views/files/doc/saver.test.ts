import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { draftKeyFor, readDraft, writeDraft } from "./drafts.ts";
import { Saver, type Draft, type SaveState } from "./saver.ts";

const start = "# Doc\n\nOne.\n\nTwo.\n";

/** A server holding one doc, with the same version rule as the real one. */
function setup(draft: Draft | null = null) {
  const server = { text: start, version: 1 };
  const states: SaveState[] = [];
  const messages: (string | undefined)[] = [];
  const applied: string[] = [];
  let kept: Draft | null = draft;
  let down = false;
  let refuse: number | null = null;
  const fail = (status: number, message = "no") => Object.assign(new Error(message), { status });
  const save = vi.fn(async (text: string, version: number) => {
    if (down) throw fail(0);
    if (refuse) throw fail(refuse, "Not allowed.");
    if (version !== server.version) throw fail(409);
    Object.assign(server, { text, version: version + 1 });
    return { version: server.version };
  });
  const make = () =>
    new Saver(
      {
        save,
        load: async () => {
          if (down) throw fail(0);
          return { ...server };
        },
        keep: (d) => (kept = d),
        apply: (text) => applied.push(text),
        state: (s, m) => (states.push(s), messages.push(m)),
      },
      { text: start, version: 1 },
      draft,
    );
  return {
    server,
    states,
    messages,
    applied,
    save,
    make,
    kept: () => kept,
    offline: (on: boolean) => (down = on),
    refuse: (status: number) => (refuse = status),
    theirs: (text: string) => Object.assign(server, { text, version: server.version + 1 }),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("saving by itself", () => {
  it("writes nothing for a doc that's only been opened", async () => {
    const t = setup();
    const s = t.make();
    await wait(60_000);
    await s.close();
    expect(t.save).not.toHaveBeenCalled();
  });

  it("saves about a second after typing stops, once", async () => {
    const t = setup();
    const s = t.make();
    s.edit(`${start}a`);
    await wait(600);
    s.edit(`${start}ab`);
    await wait(900);
    expect(t.save).not.toHaveBeenCalled();
    await wait(200);
    expect(t.save).toHaveBeenCalledExactlyOnceWith(`${start}ab`, 1);
    expect(s.status).toBe("saved");
    expect(t.kept()).toBeNull();
  });

  it("keeps the text on the device until the server has it", async () => {
    const t = setup();
    const s = t.make();
    s.edit(`${start}typed`);
    expect(t.kept()).toEqual({ text: `${start}typed`, base: start, version: 1 });
  });

  it("saves straight away when you leave", async () => {
    const t = setup();
    const s = t.make();
    s.edit(`${start}bye`);
    await s.close();
    expect(t.server.text).toBe(`${start}bye`);
  });
});

describe("offline", () => {
  it("says so, tries again, and loses nothing", async () => {
    const t = setup();
    const s = t.make();
    t.offline(true);
    s.edit(`${start}x`);
    await wait(1100);
    expect(s.status).toBe("offline");
    s.edit(`${start}xy`);
    expect(t.kept()?.text).toBe(`${start}xy`);
    t.offline(false);
    await wait(31_000);
    expect(t.server.text).toBe(`${start}xy`);
    expect(s.status).toBe("saved");
    expect(t.kept()).toBeNull();
  });

  it("picks up what was typed before the tab closed", async () => {
    const t = setup({ text: `${start}left behind\n`, base: start, version: 1 });
    const s = t.make();
    expect(s.text).toContain("left behind");
    await wait(10);
    expect(t.server.text).toContain("left behind");
  });

  it("merges an old draft with what was saved since", async () => {
    const t = setup({ text: start.replace("One.", "Mine."), base: start, version: 0 });
    t.server.text = start.replace("Two.", "Theirs.");
    const s = new Saver({ save: t.save, load: async () => ({ ...t.server }), keep: () => {}, apply: () => {}, state: () => {} }, { ...t.server }, { text: start.replace("One.", "Mine."), base: start, version: 0 });
    expect(s.text).toBe("# Doc\n\nMine.\n\nTheirs.\n");
  });
});

describe("someone else changed it", () => {
  it("merges other paragraphs and shows theirs", async () => {
    const t = setup();
    const s = t.make();
    s.edit(start.replace("One.", "Mine."));
    t.theirs(start.replace("Two.", "Theirs."));
    await wait(1100);
    expect(t.server.text).toBe("# Doc\n\nMine.\n\nTheirs.\n");
    expect(t.applied).toEqual(["# Doc\n\nMine.\n\nTheirs.\n"]);
    await wait(1100);
    expect(s.status).toBe("saved");
  });

  it("shows their text when you haven't typed", async () => {
    const t = setup();
    const s = t.make();
    t.theirs(start.replace("Two.", "Theirs."));
    await s.remote();
    expect(t.applied).toEqual([start.replace("Two.", "Theirs.")]);
    expect(t.save).not.toHaveBeenCalled();
  });

  async function clash() {
    const t = setup();
    const s = t.make();
    s.edit(start.replace("Two.", "Mine."));
    t.theirs(start.replace("Two.", "Theirs."));
    await wait(1100);
    expect(s.status).toBe("conflict");
    expect(t.server.text).toContain("Theirs.");
    expect(t.kept()?.text).toContain("Mine.");
    return { t, s };
  }

  it("waits for you on the same paragraph, and keeps what you go on typing", async () => {
    const { t, s } = await clash();
    s.edit(start.replace("Two.", "Mine, more."));
    await wait(10_000);
    expect(t.server.text).toContain("Theirs.");
    expect(t.kept()?.text).toContain("Mine, more.");
  });

  it.each([
    ["mine", "# Doc\n\nOne.\n\nMine.\n"],
    ["theirs", "# Doc\n\nOne.\n\nTheirs.\n"],
    ["both", "# Doc\n\nOne.\n\nTheirs.\n\nMine.\n"],
  ] as const)("keep %s", async (choice, result) => {
    const { t, s } = await clash();
    await s.resolve(choice);
    expect(t.server.text).toBe(result);
    expect(s.status).toBe("saved");
    expect(t.kept()).toBeNull();
    // keeping theirs still puts yours in the earlier versions
    if (choice === "theirs") expect(t.save.mock.calls.some(([text]) => text.includes("Mine."))).toBe(true);
  });
});

describe("refused", () => {
  it.each([
    [404, "Trash"],
    [403, "can't change"],
    [400, "Not allowed. Your text is still here."],
  ])("%s says what to do and keeps the text", async (status, words) => {
    const t = setup();
    const s = t.make();
    t.refuse(status);
    s.edit(`${start}x`);
    await wait(1100);
    expect(s.status).toBe("error");
    expect(t.messages.at(-1)).toContain(words);
    expect(t.kept()?.text).toBe(`${start}x`);
  });
});

describe("drafts on this device", () => {
  const store = () => {
    const map = new Map<string, string>();
    return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
  };
  it("are kept per person and doc", () => {
    const s = store();
    writeDraft(draftKeyFor("u1", "d1"), { text: "a", base: "", version: 2 }, s);
    expect(readDraft(draftKeyFor("u1", "d1"), s)).toEqual({ text: "a", base: "", version: 2 });
    expect(readDraft(draftKeyFor("u2", "d1"), s)).toBeNull();
    writeDraft(draftKeyFor("u1", "d1"), null, s);
    expect(readDraft(draftKeyFor("u1", "d1"), s)).toBeNull();
  });
  it("says when the device has no room, and ignores junk", () => {
    const full = { setItem: () => { throw new Error("quota"); }, removeItem: () => {} };
    expect(writeDraft("k", { text: "a", base: "", version: 1 }, full)).toBe(false);
    expect(readDraft("k", { getItem: () => "{oops" })).toBeNull();
    expect(readDraft("k", { getItem: () => '{"text":1}' })).toBeNull();
  });
});
