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
    // beta 7 kept only the last save, as plain text
    expect(readDraft("k", { getItem: () => '{"text":"abc","base":"a","version":1,"sent":"ab"}' })?.sent).toEqual(["ab"]);
    expect(readDraft("k", { getItem: () => '{"text":1}' })).toBeNull();
  });
});

describe("nothing lost or scrambled", () => {
  const draftOf = (t: ReturnType<typeof setup>) => structuredClone(t.kept());
  /** open again on this device, on what the server has now */
  const reopen = (t: ReturnType<typeof setup>, draft: Draft | null, states: SaveState[] = []) => {
    let kept = draft;
    const s = new Saver({ save: t.save, load: async () => ({ ...t.server }), keep: (d) => (kept = d), apply: () => {}, state: (x) => states.push(x) }, { ...t.server }, draft);
    return { s, kept: () => kept };
  };
  const mine = start.replace("Two.", "Mine.");
  const theirs = start.replace("Two.", "Theirs.");

  it("keeps the draft's own version with a waiting choice, so a reload asks again", async () => {
    const t = setup();
    t.theirs(theirs);
    const first = reopen(t, { text: mine, base: start, version: 1 });
    expect(first.s.status).toBe("conflict");
    first.s.edit(`${mine}!`);
    expect(first.kept()).toMatchObject({ base: start, version: 1 });
    const again = reopen(t, structuredClone(first.kept()));
    await wait(5000);
    expect(again.s.status).toBe("conflict");
    expect(t.server.text).toBe(theirs);
  });

  it("notes what's being sent before it goes, and drops the time when it fails", async () => {
    const t = setup();
    const s = t.make();
    let during: Draft | null = null;
    t.save.mockImplementationOnce(async () => {
      during = draftOf(t);
      throw Object.assign(new Error("no"), { status: 0 });
    });
    vi.setSystemTime(5_000_000);
    s.edit(`${start}x`);
    await wait(1100);
    expect(during).toMatchObject({ sent: [`${start}x`], sentAt: expect.any(Number) });
    expect(t.kept()).toMatchObject({ sent: [`${start}x`] });
    expect(t.kept()?.sentAt).toBeUndefined();
  });

  it("knows its own save when the page closed while it was on its way", async () => {
    const t = setup();
    t.server.text = `${start}one two`;
    t.server.version = 2;
    const { s } = reopen(t, { text: `${start}one two three`, base: start, version: 1, sent: [`${start}one two`], sentAt: Date.now() });
    expect(s.status).not.toBe("conflict");
    await wait(10);
    expect(t.server.text).toBe(`${start}one two three`);
  });

  it("drops a draft the server already has all of", async () => {
    const t = setup();
    t.theirs(mine.replace("One.", "Theirs."));
    const { s, kept } = reopen(t, { text: mine, base: start, version: 1 });
    await wait(10);
    expect([s.status, s.dirty, kept()]).toEqual(["saved", false, null]);
    expect(t.save).not.toHaveBeenCalled();
  });

  it("looks once at what changed, however often it hears so meanwhile", async () => {
    const t = setup();
    const load = vi.fn(async () => (await wait(0), { ...t.server }));
    const s = new Saver({ save: t.save, load, keep: () => {}, apply: () => {}, state: () => {} }, { ...t.server });
    t.theirs(theirs);
    const first = s.remote();
    await Promise.resolve();
    for (let i = 0; i < 20; i++) void s.remote();
    await first;
    await s.remote();
    expect(load.mock.calls.length).toBeLessThanOrEqual(3);
    expect(s.text).toBe(theirs);
  });

  it("doesn't write a choice twice when nobody answered the first time", async () => {
    for (const choice of ["both", "mine", "theirs"] as const)
      for (const lost of choice === "theirs" ? [1, 2] : [1]) {
        const t = setup();
        const { s } = reopen(t, { text: mine, base: start, version: 1 });
        t.theirs(theirs);
        await s.remote();
        expect(s.status).toBe("conflict");
        // it gets there, or its first half does, and the answer is lost
        let n = 0;
        const arrives = async (text: string, version: number) => {
          Object.assign(t.server, { text, version: version + 1 });
          if (++n === lost) throw Object.assign(new Error("lost"), { status: 0 });
          return { version: version + 1 };
        };
        t.save.mockImplementationOnce(arrives).mockImplementationOnce(arrives);
        await s.resolve(choice);
        if (lost === 1) t.save.mockReset().mockImplementation(async (text, version) => (Object.assign(t.server, { text, version: version + 1 }), { version: version + 1 }));
        const once = { both: start.replace("Two.", "Theirs.\n\nMine."), mine, theirs }[choice];
        // pressed again at once, or found out by itself
        if (lost === 1) await s.resolve(choice);
        else await wait(3000);
        expect([t.server.text, s.text, s.status], `${choice} ${lost}`).toEqual([once, once, "saved"]);
      }
  });

  it("changes its mind when the first choice got there unheard", async () => {
    const t = setup();
    t.theirs(theirs);
    const { s } = reopen(t, { text: mine, base: start, version: 1 });
    t.save.mockImplementationOnce(async (text) => {
      t.theirs(text);
      throw Object.assign(new Error("lost"), { status: 0 });
    });
    await s.resolve("mine");
    await s.resolve("theirs");
    expect([t.server.text, s.status]).toEqual([theirs, "saved"]);
  });

  it("asks before putting back words that got there and were taken out again, however soon", async () => {
    // a note's version is about its words: taken out, it has its old one, and only the time says it was saved since
    const made = { save: async () => ({ version: 9 }), load: async () => ({ text: start, version: 1, saved: 30 }), keep: () => {}, apply: () => {}, state: () => {} };
    const draft = { text: `${start}hunter2`, base: start, version: 1, saved: 10, sent: [`${start}hunter2`] };
    expect(new Saver(made, { text: start, version: 1, saved: 30 }, draft).status).toBe("conflict");
    // nobody saved since: it never got there, however long ago that was
    expect(new Saver(made, { text: start, version: 1, saved: 10 }, { ...draft, sentAt: 0 }).status).toBe("saving");
    // nor is anything known when the draft doesn't say when it was read
    expect(new Saver(made, { text: start, version: 1, saved: 30 }, { ...draft, saved: undefined }).status).toBe("saving");
    // nothing was sent, so nothing can have been taken out
    expect(new Saver(made, { text: start, version: 1, saved: 30 }, { ...draft, sent: undefined }).status).toBe("saving");
  });

  it("asks before putting back words sent long ago that someone took out", async () => {
    const t = setup();
    t.server.version = 3;
    const draft = { text: `${start}secret`, base: start, version: 1, sent: [`${start}secret`], sentAt: Date.now() - 61_000 };
    const { s, kept } = reopen(t, draft);
    await s.remote();
    await s.retry();
    await wait(5000);
    expect(s.status).toBe("conflict");
    expect(t.server.text).toBe(start);
    // and again after another reload, whatever the versions say
    expect(reopen(t, structuredClone(kept())).s.status).toBe("conflict");
    await s.resolve("mine");
    expect(t.server.text).toBe(`${start}secret`);
  });

  it("just saves words sent a moment ago that haven't arrived", async () => {
    const t = setup();
    const { s } = reopen(t, { text: `${start}x`, base: start, version: 1, sent: [`${start}x`], sentAt: Date.now() - 2000 });
    await wait(10);
    expect([s.status, t.server.text]).toEqual(["saved", `${start}x`]);
  });

  it.each([
    ["the next try gets through", false],
    ["the next try can't get through either", true],
  ])("never asks about your own words after a lost answer, when %s", async (_, down) => {
    const t = setup();
    const s = t.make();
    t.save.mockImplementationOnce(async (text) => {
      t.theirs(text);
      throw Object.assign(new Error("lost"), { status: 0 });
    });
    s.edit(start.replace("Two.", "Two. one"));
    await wait(1100);
    if (down) t.offline(true);
    s.edit(start.replace("Two.", "Two. one two"));
    await wait(3000);
    t.offline(false);
    await wait(61_000);
    expect(t.states).not.toContain("conflict");
    expect(t.server.text).toBe(start.replace("Two.", "Two. one two"));
    expect(t.kept()).toBeNull();
  });

  it("knows its own save when one never left and the next one's answer was lost", async () => {
    const t = setup();
    const s = t.make();
    const words = (n: number) => start.replace("Two.", ["Two.", "one", "two", "three"].slice(0, n + 1).join(" "));
    t.save.mockImplementationOnce(async () => Promise.reject(Object.assign(new Error("down"), { status: 0 })));
    s.edit(words(1));
    await wait(1100);
    t.save.mockImplementationOnce(async (text) => {
      t.theirs(text);
      throw Object.assign(new Error("lost"), { status: 0 });
    });
    s.edit(words(2));
    await wait(1100);
    s.edit(words(3));
    await wait(61_000);
    expect(t.states).not.toContain("conflict");
    expect([t.server.text, t.kept()]).toEqual([words(3), null]);
  });

  it("knows any save nobody answered, not only the last", async () => {
    const t = setup();
    const words = (n: number) => start.replace("Two.", ["Two.", "one", "two", "three"].slice(0, n + 1).join(" "));
    // the first got there after all, so the second was refused, and nobody heard either
    t.theirs(words(1));
    const { s } = reopen(t, { text: words(3), base: start, version: 1, sent: [words(1), words(2)] });
    expect(s.status).not.toBe("conflict");
    await wait(10);
    expect(t.server.text).toBe(words(3));
  });

  it("keeps a word deleted that was sent and taken out again before the answer", async () => {
    const typed = `${start}oops`;
    // as the page closed, and it lands once it's open again
    const t = setup();
    const { s, kept } = reopen(t, { text: start, base: start, version: 1, sent: [typed], sentAt: Date.now() });
    expect([s.status, kept()?.sent]).toEqual(["saved", [typed]]);
    t.theirs(typed);
    await s.remote();
    await wait(2000);
    expect([t.server.text, s.status, kept()]).toEqual([start, "saved", null]);

    // on a page that stays open, with the answer lost
    const u = setup();
    const o = u.make();
    u.save.mockImplementationOnce(async (text) => {
      u.theirs(text);
      throw Object.assign(new Error("lost"), { status: 0 });
    });
    o.edit(typed);
    await wait(1100);
    o.edit(start);
    await wait(61_000);
    expect([u.server.text, o.status, u.kept()]).toEqual([start, "saved", null]);
    expect(u.states).not.toContain("conflict");
  });

  it("asks nothing when nothing of yours is left to save, however long ago", async () => {
    const t = setup();
    t.theirs(theirs);
    const { s, kept } = reopen(t, { text: start, base: start, version: 1, sent: [`${start}oops`], sentAt: Date.now() - 86_400_000 });
    expect([s.status, s.text, kept()]).toEqual(["saved", theirs, null]);
  });

  it("knows the save its closing page sent, though the draft doesn't say one was", async () => {
    const t = setup();
    // it gets there only once the page is open again
    const states: SaveState[] = [];
    const { s } = reopen(t, { text: start.replace("Two.", "Two. one"), base: start, version: 1 }, states);
    t.theirs(start.replace("Two.", "Two. one"));
    s.edit(start.replace("Two.", "Two. one two"));
    await wait(5000);
    expect(states).not.toContain("conflict");
    expect(t.server.text).toBe(start.replace("Two.", "Two. one two"));
  });

  it("keeps every word of three writers through lost answers, failures and reloads, and never asks about nothing", async () => {
    vi.useFakeTimers({ now: 0 });
    for (let seed = 1; seed <= 25; seed++) {
      let n = seed * 7919 + 13;
      const rnd = () => (n = (n * 48271) % 2147483647) / 2147483647;
      const later = (ms: number) => new Promise((r) => setTimeout(r, rnd() * ms));
      const server = { text: "P0:\n\nP1:\n\nP2:\n", version: 1 };
      let faults = true;
      const pages = [0, 1, 2].map((i) => ({ i, words: [] as string[], draft: null as Draft | null, open: null as { s: Saver; closed: boolean } | null }));
      const line = (text: string, i: number) => text.split("\n\n").find((p) => p.startsWith(`P${i}:`))!.trim();
      const never = () => new Promise<never>(() => {});
      const open = (p: (typeof pages)[number]) => {
        const page = { closed: false } as { s: Saver; closed: boolean };
        p.open = page;
        page.s = new Saver(
          {
            delay: 6,
            save: async (text, version) => {
              if (page.closed) await never();
              await later(8);
              const luck = faults ? rnd() : 1;
              if (luck < 0.1) throw new Error("never left");
              if (version !== server.version) throw Object.assign(new Error("old"), { status: 409 });
              Object.assign(server, { text, version: version + 1 });
              const answer = { version: server.version };
              for (const q of pages) setTimeout(() => void q.open?.s.remote(), rnd() * 6);
              if (page.closed) await never();
              if (luck < 0.2) throw new Error("answer lost");
              return answer;
            },
            load: async () => {
              await later(5);
              if (page.closed) await never();
              return { ...server };
            },
            keep: (d) => page.closed || (p.draft = structuredClone(d)),
            apply: () => {},
            state: (s) => page.closed || expect(s, `seed ${seed}`).not.toBe("conflict"),
          },
          { ...server },
          p.draft,
        );
      };
      pages.forEach(open);
      for (let step = 0; step < 50; step++) {
        const p = pages[Math.floor(rnd() * 3)];
        const luck = rnd();
        if (luck < 0.06) {
          if (rnd() < 0.5) void p.open!.s.flush();
          await wait(0);
          p.open!.closed = true;
          open(p);
        } else {
          if (luck < 0.16) p.words.pop();
          else p.words.push(`w${p.i}_${step}`);
          const { s } = p.open!;
          s.edit(s.text.replace(line(s.text, p.i), [`P${p.i}:`, ...p.words].join(" ")));
        }
        await wait(rnd() * 14);
      }
      faults = false;
      await wait(120_000);
      for (const p of pages) expect(line(server.text, p.i), `seed ${seed}`).toBe([`P${p.i}:`, ...p.words].join(" "));
      for (const p of pages) p.open!.closed = true;
    }
  });

  it.each(["mine", "theirs", "both"] as const)("keeps what is typed while 'keep %s' is being saved", async (choice) => {
    const t = setup();
    const s = t.make();
    s.edit(mine);
    t.theirs(theirs);
    await wait(1100);
    t.save.mockImplementationOnce(async (text) => {
      s.edit(`${mine}\nTyped meanwhile.\n`);
      t.theirs(text);
      return { version: t.server.version };
    });
    await s.resolve(choice);
    expect(s.text).toContain("Typed meanwhile.");
    await wait(1100);
    expect(t.server.text).toBe(s.text);
    expect([s.status, t.kept()]).toEqual(["saved", null]);
  });

  it("says note for a note", async () => {
    for (const status of [404, 403]) {
      const messages: (string | undefined)[] = [];
      const s = new Saver({ noun: "note", save: async () => Promise.reject(Object.assign(new Error("no"), { status })), load: async () => ({ text: "", version: 1 }), keep: () => {}, apply: () => {}, state: (_, m) => messages.push(m) }, { text: "", version: 1 });
      s.edit("x");
      await s.flush();
      expect(messages.at(-1)).toContain("note");
      expect(messages.at(-1)).not.toContain("doc");
    }
  });
});
