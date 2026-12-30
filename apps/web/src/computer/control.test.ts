import { beforeEach, describe, expect, it } from "vitest";
import { ADOPT, createControl, FORGET_AFTER, GRACE, UNSEEN, USED_EVERY, type Control, type ScreenId, type WindowWord } from "./control.ts";

// One hub, one person, several windows: who gives a computer back, and when.
let clock = 0;
let timers: { at: number; fn: () => void }[] = [];
/** what the hub says: who has which computer, and which of its screens */
const hub = new Map<string, { id: string; agentId: string | null }>();
let asked: { window: string; take: boolean; computerId: string; agentId: string | null; leaving?: true }[] = [];
let hows: (string | undefined)[] = [];
/** windows the app says are hidden, and ones only something else is in front of (a browser's other tab) */
const hidden = new Set<string>(), covered = new Set<string>();
const put = (where: Set<string>, name: string, on: boolean) => {
  where[on ? "add" : "delete"](name);
  windows.find((w) => w.name === name)!.keeper.look();
};
let refuse: string | null = null;
/** you have another picture of it open, so the hub keeps control when a view that closed gives it back */
let watching = false;
let windows: { name: string; keeper: Control }[] = [];

const pass = (ms: number) => {
  const until = clock + ms;
  for (;;) {
    const next = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
    if (!next) break;
    timers = timers.filter((t) => t !== next);
    clock = next.at;
    next.fn();
  }
  clock = until;
};
const news = () => windows.forEach((w) => w.keeper.refresh());

function open(name: string): Control {
  const keeper = createControl({
    self: name,
    async request(screen, take, how) {
      asked.push({ window: name, take, ...screen, ...(how === "leaving" ? { leaving: true as const } : {}) });
      hows.push(how);
      if (refuse) throw new Error(refuse);
      if (take) hub.set(screen.computerId, { id: "me", agentId: screen.agentId });
      else if (!how || !watching) hub.delete(screen.computerId);
      news();
      return hub.get(screen.computerId)?.id === "me" && hub.get(screen.computerId)!.agentId === screen.agentId;
    },
    mine: (s) => hub.get(s.computerId)?.id === "me" && hub.get(s.computerId)!.agentId === s.agentId,
    tell: (word: WindowWord) => windows.filter((w) => w.name !== name).forEach((w) => w.keeper.heard(word)),
    now: () => clock,
    later(fn, ms) {
      const t = { at: clock + ms, fn };
      timers.push(t);
      return () => void (timers = timers.filter((x) => x !== t));
    },
    visible: () => !hidden.has(name) && !covered.has(name),
    away: () => hidden.has(name),
  });
  windows.push({ name, keeper });
  keeper.hello();
  return keeper;
}
const close = (name: string) => {
  windows.find((w) => w.name === name)!.keeper.gone();
  windows = windows.filter((w) => w.name !== name);
};
const desk: ScreenId = { computerId: "desk", agentId: null };
const releases = () => asked.filter((a) => !a.take);

beforeEach(() => {
  clock = 0;
  timers = [];
  asked = [];
  hows = [];
  windows = [];
  refuse = null;
  watching = false;
  hub.clear();
  hidden.clear();
  covered.clear();
});

describe("a view that closes", () => {
  it("gives back what it took, a moment later", async () => {
    const main = open("main");
    const card = main.join(desk);
    await card.take();
    card.leave();
    expect(releases()).toEqual([]);
    pass(GRACE);
    expect(releases()).toEqual([{ window: "main", take: false, ...desk }]);
    expect(hub.has("desk")).toBe(false);
  });

  it("doesn't say it's done, as pressing Hand back does", async () => {
    const view = open("main").join(desk);
    await view.take();
    await view.handBack();
    await view.take();
    view.leave();
    pass(GRACE);
    expect(hows).toEqual([undefined, undefined, undefined, "closed"]);
  });

  it("leaves alone what it didn't take: you have it from your phone", () => {
    hub.set("desk", { id: "me", agentId: null });
    const view = open("main").join(desk);
    view.leave();
    pass(GRACE * 2);
    expect(asked).toEqual([]);
  });

  it("keeps it while another view still shows you in control, and that one gives it back", async () => {
    const main = open("main");
    const card = main.join(desk), full = main.join(desk);
    await card.take();
    card.leave();
    pass(GRACE * 2);
    expect(releases()).toEqual([]);
    full.leave();
    pass(GRACE);
    expect(releases()).toHaveLength(1);
  });

  it("keeps it for a view opened in its place at once", async () => {
    const main = open("main");
    const card = main.join(desk);
    await card.take();
    card.leave();
    const full = main.join(desk);
    pass(GRACE * 2);
    expect(releases()).toEqual([]);
    full.leave();
    pass(GRACE);
    expect(releases()).toHaveLength(1);
  });

  it("isn't kept by a view of another agent's screen, or of another computer", async () => {
    const main = open("main");
    const atlas = main.join({ computerId: "desk", agentId: "atlas" });
    main.join({ computerId: "desk", agentId: "bex" });
    main.join({ computerId: "other", agentId: null });
    await atlas.take();
    atlas.leave();
    pass(GRACE);
    expect(releases()).toEqual([{ window: "main", take: false, computerId: "desk", agentId: "atlas" }]);
  });

  it("gives back a take that was still on its way", async () => {
    const main = open("main");
    const card = main.join(desk);
    const taking = card.take();
    card.leave();
    await taking;
    expect(releases()).toHaveLength(1);
  });

  it("says nothing once someone else has it", async () => {
    const main = open("main");
    const card = main.join(desk);
    await card.take();
    hub.set("desk", { id: "sam", agentId: null });
    news();
    card.leave();
    pass(GRACE);
    expect(releases()).toEqual([]);
    // nor when you have it again, from somewhere else
    hub.set("desk", { id: "me", agentId: null });
    news();
    pass(GRACE);
    expect(releases()).toEqual([]);
  });
});

describe("two windows", () => {
  it("the floating window closing leaves it to the card that still shows you in control", async () => {
    const main = open("main"), float = open("float");
    const card = main.join(desk);
    const small = float.join(desk);
    await small.take();
    close("float");
    expect(releases()).toEqual([]);
    card.leave();
    pass(GRACE);
    expect(releases()).toEqual([{ window: "main", take: false, ...desk }]);
  });

  it("the last window to show it gives it back as it goes, without waiting", async () => {
    const float = open("float");
    await float.join(desk).take();
    close("float");
    expect(asked.at(-1)).toEqual({ window: "float", take: false, ...desk, leaving: true });
  });

  it("a view that closed just before its window did gives it back too", async () => {
    const main = open("main");
    const card = main.join(desk);
    await card.take();
    card.leave();
    close("main");
    expect(releases()).toEqual([{ window: "main", take: false, ...desk, leaving: true }]);
    pass(GRACE * 2);
    expect(releases()).toHaveLength(1);
  });

  it("know what the other shows, whichever opened first", () => {
    const main = open("main");
    main.join(desk);
    const float = open("float");
    expect(float.elsewhere("desk")).toBe(true);
    expect(float.elsewhere("desk", true)).toBe(false);
    expect(main.elsewhere("desk")).toBe(false);
    const small = float.join(desk);
    expect(main.elsewhere("desk")).toBe(true);
    small.leave();
    expect(main.elsewhere("desk")).toBe(false);
  });

  it("two of them on the same chat don't put each other's live picture away: a card isn't a bigger view", async () => {
    const main = open("main"), small = open("small");
    const a = main.join(desk, true);
    small.join(desk, true);
    expect([main.elsewhere("desk"), small.elsewhere("desk")]).toEqual([false, false]);
    // but the card still keeps your control for the other
    await a.take();
    a.leave();
    pass(GRACE);
    expect(releases()).toEqual([]);
    expect(main.elsewhere("desk", true)).toBe(true);
  });

  it("don't count on a window that went without a word", async () => {
    const main = open("main"), float = open("float");
    const card = main.join(desk);
    float.join(desk);
    await card.take();
    // it crashed: nothing more is heard from it
    windows = windows.filter((w) => w.name !== "float");
    timers = [];
    clock += FORGET_AFTER;
    card.leave();
    pass(GRACE);
    expect(releases()).toHaveLength(1);
  });

  it("a long-open window still counts: it says so again", async () => {
    const main = open("main"), float = open("float");
    const card = main.join(desk);
    float.join(desk);
    await card.take();
    pass(FORGET_AFTER * 4);
    card.leave();
    pass(GRACE);
    expect(releases()).toEqual([]);
  });

  /** An agent at work, or your own typing: news of the computer every few seconds, none of it anything to tell. */
  const busy = (ms: number) => {
    for (let at = 0; at < ms; at += 5000) {
      pass(5000);
      news();
    }
  };

  it("count each other however often there's news of the computer: saying so again isn't put off", async () => {
    const main = open("main"), float = open("float");
    const card = main.join(desk, true);
    float.join(desk);
    await card.take();
    busy(FORGET_AFTER * 2);
    expect(main.elsewhere("desk")).toBe(true);
    expect(float.elsewhere("desk", true)).toBe(true);
  });

  it("closing the main window hands control to the floating one after all that, and nothing is given back", async () => {
    const main = open("main");
    const card = main.join(desk, true);
    await card.take();
    open("float").join(desk);
    busy(FORGET_AFTER * 2);
    put(hidden, "main", true);
    pass(UNSEEN * 2);
    expect(releases()).toEqual([]);
    // it's the floating window's to give back now
    close("float");
    expect(releases()).toEqual([{ window: "float", take: false, ...desk, leaving: true }]);
  });

  it("hear when it was handed back in the other one", async () => {
    const main = open("main"), float = open("float");
    main.join(desk);
    const small = float.join(desk);
    await small.take();
    const heard: (string | null)[] = [];
    const was = main.heard;
    windows[0].keeper = { ...main, heard: (w) => (heard.push(was(w)), null) };
    await small.handBack();
    expect(heard).toContain("desk");
  });
});

describe("a view nobody can see", () => {
  /** The chat's card in the main window, and the floating window you took control in. */
  async function floating() {
    const main = open("main"), float = open("float");
    const card = main.join(desk, true), small = float.join(desk);
    await small.take();
    return { main, float, card, small };
  }

  it("doesn't keep control when the floating window closes: the card is in a hidden window", async () => {
    await floating();
    put(hidden, "main", true);
    close("float");
    pass(UNSEEN * 2);
    expect(releases()).toEqual([{ window: "float", take: false, ...desk, leaving: true }]);
    expect(hows.at(-1)).toBe("leaving");
  });

  it("nor when the card is scrolled away", async () => {
    const { card } = await floating();
    card.inView(false);
    close("float");
    pass(UNSEEN * 2);
    expect(releases()).toHaveLength(1);
  });

  it("hidden all together (Command-H), they let go once, after a while, and say so to the agent", async () => {
    await floating();
    put(hidden, "main", true);
    put(hidden, "float", true);
    pass(UNSEEN - 1);
    expect(releases()).toEqual([]);
    pass(1);
    expect(releases()).toEqual([{ window: "float", take: false, ...desk }]);
    expect(hows.at(-1)).toBe("closed");
    pass(UNSEEN * 4);
    expect(releases()).toHaveLength(1);
  });

  it("lets go in time however much is going on there meanwhile", async () => {
    const view = open("main").join(desk);
    await view.take();
    put(hidden, "main", true);
    for (let s = 0; s < UNSEEN / 1000; s++) {
      expect(releases()).toEqual([]);
      news();
      pass(1000);
    }
    expect(releases()).toHaveLength(1);
  });

  it("hidden for a moment, nothing changes", async () => {
    await floating();
    put(hidden, "main", true);
    put(hidden, "float", true);
    pass(UNSEEN - 500);
    put(hidden, "float", false);
    pass(UNSEEN * 4);
    expect(releases()).toEqual([]);
  });

  it("leaves giving it back to the one that can be seen, wherever it was taken", async () => {
    const main = open("main"), float = open("float");
    const card = main.join(desk, true);
    float.join(desk);
    await card.take();
    // the big window is closed to the menu bar; the floating one goes on
    put(hidden, "main", true);
    pass(UNSEEN * 4);
    expect(releases()).toEqual([]);
    close("float");
    expect(releases()).toEqual([{ window: "float", take: false, ...desk, leaving: true }]);
  });

  it("a card scrolled away while its window is there keeps it: new messages push it out while you type", async () => {
    const card = open("main").join(desk, true);
    await card.take();
    card.inView(false);
    pass(UNSEEN * 10);
    expect(releases()).toEqual([]);
    card.leave();
    pass(GRACE);
    expect(releases()).toHaveLength(1);
  });

  it("another tab in front keeps it too: that's where the password is looked up", async () => {
    const view = open("tab").join(desk);
    await view.take();
    put(covered, "tab", true);
    pass(UNSEEN * 100);
    expect(releases()).toEqual([]);
  });

  it("isn't a bigger view for a card's live picture either", async () => {
    const { main } = await floating();
    expect(main.elsewhere("desk")).toBe(true);
    put(hidden, "float", true);
    expect(main.elsewhere("desk")).toBe(false);
  });
});

describe("control taken outside a view: a computer's page, the recording bar", () => {
  it("is given back by the view that shows it next", async () => {
    const main = open("main");
    await main.take(desk);
    const full = main.join(desk);
    full.leave();
    pass(GRACE);
    expect(releases()).toEqual([{ window: "main", take: false, ...desk }]);
  });

  it("is given back by a view already showing it", async () => {
    const main = open("main");
    const card = main.join(desk);
    await main.take(desk);
    card.leave();
    pass(GRACE);
    expect(releases()).toHaveLength(1);
  });

  it("isn't owed to a view that comes much later, or after it was handed back", async () => {
    const main = open("main");
    await main.take(desk);
    pass(ADOPT);
    main.join(desk).leave();
    await main.take(desk);
    hub.delete("desk");
    news();
    // yours again, from somewhere else
    hub.set("desk", { id: "me", agentId: null });
    main.join(desk).leave();
    pass(GRACE);
    expect(releases()).toEqual([]);
  });
});

describe("control the hub kept, as another picture of that computer was open", () => {
  it("goes back once that one closes too: another agent's screen", async () => {
    const main = open("main");
    const atlas = main.join({ computerId: "desk", agentId: "atlas" }), bex = main.join({ computerId: "desk", agentId: "bex" });
    await atlas.take();
    watching = true;
    atlas.leave();
    pass(GRACE);
    await Promise.resolve();
    expect(hub.has("desk")).toBe(true);
    watching = false;
    bex.leave();
    pass(GRACE);
    expect(releases()).toHaveLength(2);
    expect(releases().at(-1)).toEqual({ window: "main", take: false, computerId: "desk", agentId: "atlas" });
    expect(hub.has("desk")).toBe(false);
  });

  it("is given back by the same view when it closes, after its window was put away and came back", async () => {
    const view = open("main").join(desk);
    await view.take();
    watching = true;
    put(hidden, "main", true);
    pass(UNSEEN);
    await Promise.resolve();
    // asked once, not over and over while it's away
    pass(UNSEEN * 4);
    expect(releases()).toHaveLength(1);
    put(hidden, "main", false);
    watching = false;
    view.leave();
    pass(GRACE);
    expect(releases()).toHaveLength(2);
    expect(hub.has("desk")).toBe(false);
  });
});

describe("control you were given to sign an agent's app in", () => {
  it("goes back when the page you do it on closes, however late that opened; not with the card in the chat it started from", async () => {
    const main = open("main");
    const card = main.join(desk, true);
    main.signingIn(desk);
    // the hub's word that it's yours comes after
    news();
    hub.set("desk", { id: "me", agentId: null });
    news();
    card.leave();
    pass(ADOPT * 3);
    expect(releases()).toEqual([]);
    const live = main.join(desk);
    live.leave();
    pass(GRACE);
    expect(releases()).toEqual([{ window: "main", take: false, ...desk }]);
  });

  it("isn't anyone's to give back once it was handed back", () => {
    const main = open("main");
    hub.set("desk", { id: "me", agentId: null });
    main.signingIn(desk);
    hub.delete("desk");
    news();
    hub.set("desk", { id: "me", agentId: null });
    news();
    main.join(desk).leave();
    pass(GRACE);
    expect(releases()).toEqual([]);
  });
});

describe("using it", () => {
  it("tells the hub now and then, and only while it's yours", async () => {
    const view = open("main").join(desk);
    view.used();
    expect(asked).toEqual([]);
    await view.take();
    view.used();
    expect(asked).toHaveLength(1);
    pass(USED_EVERY);
    view.used();
    view.used();
    expect(asked.map((a) => a.take)).toEqual([true, true]);
    // which never takes back what was handed back or ran out
    expect(hows.at(-1)).toBe("still");
    // someone else has it: moving over the picture doesn't take it back
    hub.set("desk", { id: "sam", agentId: null });
    news();
    pass(USED_EVERY);
    view.used();
    expect(asked).toHaveLength(2);
  });

  it("a take that's refused leaves nothing to give back", async () => {
    const view = open("main").join(desk);
    refuse = "Sam is using it right now";
    await expect(view.take()).rejects.toThrow("Sam is using it right now");
    refuse = null;
    view.leave();
    pass(GRACE);
    expect(releases()).toEqual([]);
  });
});
