/**
 * Control of an agent's computer, for every view that shows it: a card in a chat, the floating window,
 * the full view, the computer's own page. The hub says who has it; this decides when a view that closes
 * gives it back. A view gives back only what it took, and never while another view of that computer
 * still shows you in control: that one takes over giving it back. Views in the app's other windows
 * count too, and hear of each other over a channel between the windows. Only a view that can be seen
 * counts: not a card that's scrolled away, nor anything in a window that's hidden.
 *
 * No React and no DOM: what it needs is handed in (useControl.ts), so it can be tested as it is.
 */

/** One screen: the computer's, or on the shared computer the one of that agent. */
export interface ScreenId {
  computerId: string;
  agentId: string | null;
}

/** What windows tell each other. `here`: the computers it shows (a card in a chat doesn't count: it steps back for a bigger view, not for another card), and those it shows you in control of. */
export type WindowWord =
  | { from: string; say: "who" }
  | { from: string; say: "here"; shows: string[]; controls: string[] }
  | { from: string; say: "gone" }
  | { from: string; say: "yours"; to: string; screen: ScreenId }
  | { from: string; say: "handed"; computerId: string };

export interface ControlDeps {
  /** this window's name, one no other window has */
  self: string;
  /** Take or hand back. `still`: you're using what you have, which takes nothing back. `closed`: it goes back because its view closed, not by pressing Hand back; `leaving`: with the page itself, so it has to be sent without waiting for an answer. Answers whether you have control of that screen after it (when the hub says). */
  request(screen: ScreenId, take: boolean, how?: "still" | "closed" | "leaving"): Promise<unknown>;
  /** Whether you have control of that screen, as the hub last said. */
  mine(screen: ScreenId): boolean;
  /** Tell the other windows. */
  tell(word: WindowWord): void;
  now(): number;
  /** Run something a little later; answers how to call it off. */
  later(fn: () => void, ms: number): () => void;
  /** which computers other windows show changed */
  changed?(): void;
  /** this window can be seen, as far as anyone can tell */
  visible(): boolean;
  /** the desktop app says it was put away, or nobody is at the computer (seen.ts); one that's only covered isn't */
  away(): boolean;
}

/** One view of one screen, from when it shows until it closes. */
export interface ControlView {
  take(): Promise<void>;
  handBack(): Promise<void>;
  /** You did something on it: the hub hears now and then, as typing on the screen itself skips it. */
  used(): void;
  /** Whether it's scrolled into view (a card in a chat). */
  inView(on: boolean): void;
  leave(): void;
}

interface Held {
  screen: ScreenId;
  /** this view took control, so it's the one that gives it back */
  took: boolean;
  had: boolean;
  left: boolean;
  /** a card in a chat */
  card: boolean;
  /** scrolled into view; anything but a card always is */
  inView: boolean;
  /** when the hub last heard that you're using it here */
  usedAt: number;
}

/** Control you got here that no view has to give back yet: the next one that shows it does. */
interface Owed {
  screen: ScreenId;
  /** taken outside a view, it's for one that opens right after */
  until: number;
  /** the hub has said it's yours: from then on, when it goes it's gone */
  had: boolean;
  /** `signin`: taken to sign an app in, which happens on a page still to open, not on a card in the chat it started from. `kept`: a view gave it back, but the hub kept it for another picture of that computer you have open. */
  why?: "signin" | "kept";
}

/** How long control taken outside a view waits for a view to show it. */
export const ADOPT = 10_000;
/** How long a closed view waits before it gives control back: a view built in its place (a card opened full) keeps it. */
export const GRACE = 600;
/** A window out of sight this long lets go of a computer's picture; one put away this long, of control of it too (seen.ts). */
export const UNSEEN = 5000;
/** How often the hub hears that you're still using it. */
export const USED_EVERY = 15_000;
/** Windows say again what they show this often, and one not heard from for this long is gone. */
export const SAY_EVERY = 45_000;
export const FORGET_AFTER = 150_000;

export function createControl(d: ControlDeps) {
  const views = new Set<Held>();
  /** the other windows: what each shows, and when it last said so */
  const others = new Map<string, { shows: string[]; controls: string[]; at: number }>();
  const owed = new Map<string, Owed>();
  /** screens whose last view closed a moment ago */
  const waiting = new Map<Held, () => void>();
  let said = "";
  let stopSaying: (() => void) | null = null;
  let stopWaiting: (() => void) | null = null;

  const showing = (v: Held) => d.mine(v.screen);
  const seen = (v: Held) => v.inView && d.visible();
  const heir = (computerId: string) => [...views].find((v) => v.screen.computerId === computerId && showing(v) && seen(v));
  const awake = () => [...others].filter(([, o]) => d.now() - o.at < FORGET_AFTER);
  const elsewhere = (computerId: string) => awake().find(([, o]) => o.controls.includes(computerId))?.[0];

  function say(again = false) {
    const of = (list: Held[]) => [...new Set(list.map((v) => v.screen.computerId))].sort();
    const shows = of([...views].filter((v) => !v.card && seen(v))), controls = of([...views].filter((v) => showing(v) && seen(v)));
    const now = JSON.stringify([shows, controls]);
    const news = now !== said || again;
    // before it's told: another window may answer at once
    said = now;
    if (news) d.tell({ from: d.self, say: "here", shows, controls });
    // counted from when it was last told: news that changes nothing mustn't put the next one off
    if (news || !views.size) {
      stopSaying?.();
      stopSaying = null;
    }
    if (views.size) stopSaying ??= d.later(() => say(true), SAY_EVERY);
  }

  /** Whoever still shows you in control gives it back later. False when nobody does. */
  function handOn(v: Held, leaving = false): boolean {
    const { computerId } = v.screen;
    const here = leaving ? undefined : heir(computerId);
    const there = here ? undefined : elsewhere(computerId);
    if (here) here.took = true;
    else if (there) d.tell({ from: d.self, say: "yours", to: there, screen: v.screen });
    return !!(here || there);
  }

  const owe = (screen: ScreenId, until: number, why?: Owed["why"]) => void owed.set(screen.computerId, { screen, until, had: d.mine(screen), why });

  /** What nobody has to give back is this view's to, when it shows it. */
  function adopt(v: Held) {
    const o = owed.get(v.screen.computerId);
    if (!o || !showing(v) || d.now() >= o.until || (o.why === "signin" && v.card)) return;
    owed.delete(v.screen.computerId);
    v.took = true;
  }

  /** Its view is gone: someone else has it to give back, or it goes back now. */
  function settle(v: Held, leaving = false) {
    waiting.get(v)?.();
    waiting.delete(v);
    if (!showing(v) || handOn(v, leaving)) return;
    // still yours: the hub kept it for another picture of it you have open (on another device, or a task being shown here)
    void d.request(v.screen, false, leaving ? "leaving" : "closed").then((still) => still === true && owe(v.screen, Infinity, "kept")).catch(() => {});
  }

  /**
   * What's seen changed, here or in another window. A view nobody can see leaves giving back to one that can
   * be; with none, a card scrolled away keeps it (new messages push it out of view, and it's one scroll away),
   * but a window that's hidden lets go after a while.
   */
  function look() {
    for (const v of views) if (!v.took && seen(v)) adopt(v);
    say();
    for (const v of views) if (v.took && showing(v) && !seen(v) && handOn(v)) v.took = false;
    if (!d.away()) {
      stopWaiting?.();
      stopWaiting = null;
    }
    // once, from when it was hidden: news of the computer comes every few seconds and mustn't start it over
    else if (!stopWaiting && [...views].some((v) => v.took))
      stopWaiting = d.later(() => {
        stopWaiting = null;
        for (const v of views) {
          if (!v.took) continue;
          v.took = false;
          settle(v);
        }
      }, UNSEEN);
  }

  function join(screen: ScreenId, card = false): ControlView {
    const v: Held = { screen, took: false, had: false, left: false, card, inView: true, usedAt: -Infinity };
    views.add(v);
    v.had = showing(v);
    adopt(v);
    say();
    return {
      async take() {
        await d.request(screen, true);
        v.took = true;
        v.had = showing(v);
        v.usedAt = d.now();
        // it closed while the answer was on its way
        if (v.left) settle(v);
        else look();
      },
      async handBack() {
        await d.request(screen, false);
        v.took = false;
        v.had = showing(v);
        d.tell({ from: d.self, say: "handed", computerId: screen.computerId });
        say();
      },
      used() {
        if (!showing(v) || d.now() - v.usedAt < USED_EVERY) return;
        v.usedAt = d.now();
        void d.request(screen, true, "still").catch(() => {});
      },
      inView(on) {
        if (v.left || v.inView === on) return;
        v.inView = on;
        look();
      },
      leave() {
        if (v.left) return;
        v.left = true;
        views.delete(v);
        // the picture the hub kept your control for may have been this one: asked again
        const kept = owed.get(screen.computerId);
        const last = v.took && showing(v) ? v : kept?.why === "kept" && d.mine(kept.screen) ? { ...v, screen: kept.screen } : null;
        if (last) waiting.set(last, d.later(() => settle(last), GRACE));
        say();
      },
    };
  }

  return {
    join,
    /** Take control outside a view (a computer's page, the recording bar): the view that shows it, now or next, gives it back. */
    async take(screen: ScreenId) {
      await d.request(screen, true);
      const has = (v: Held) => v.screen.computerId === screen.computerId && showing(v);
      const v = heir(screen.computerId) ?? [...views].find(has);
      if (!v) return owe(screen, d.now() + ADOPT);
      v.took = true;
      v.had = true;
      look();
    },
    /** The hub gave you control to sign an agent's app in: the page you finish it on gives it back, whenever you open it. */
    signingIn: (screen: ScreenId) => owe(screen, Infinity, "signin"),
    /** Who has control changed: a view that lost it no longer gives it back. */
    refresh() {
      for (const [id, o] of owed) {
        const has = d.mine(o.screen);
        if (o.had && !has) owed.delete(id);
        o.had = has;
      }
      for (const v of views) {
        const has = showing(v);
        if (v.had && !has) v.took = false;
        v.had = has;
      }
      look();
    },
    /** This window was hidden, or can be seen again. */
    look,
    /** Another window said something. True when you handed that computer back there. */
    heard(word: WindowWord): string | null {
      if (word.from === d.self) return null;
      if (word.say === "who") say(true);
      else if (word.say === "gone") others.delete(word.from);
      else if (word.say === "here") others.set(word.from, { shows: word.shows, controls: word.controls, at: d.now() });
      else if (word.say === "yours" && word.to === d.self) {
        const v = heir(word.screen.computerId) ?? [...views].find((x) => x.screen.computerId === word.screen.computerId && showing(x));
        if (v) {
          v.took = true;
          look();
        }
        // what showed it closed meanwhile: it goes back from here
        else if (d.mine(word.screen)) void d.request(word.screen, false, "closed").catch(() => {});
      }
      if (word.say === "here") look();
      if (word.say === "here" || word.say === "gone") d.changed?.();
      return word.say === "handed" ? word.computerId : null;
    },
    /** Say hello, and ask the other windows what they show. */
    hello() {
      d.tell({ from: d.self, say: "who" });
      say(true);
    },
    /** The page is going: what its views took goes back at once, or to another window that shows it. (`hello` again if it comes back.) */
    gone() {
      for (const v of [...waiting.keys(), ...[...views].filter((x) => x.took)]) {
        settle(v, true);
        v.took = false;
      }
      stopSaying?.();
      stopWaiting?.();
      said = "";
      d.tell({ from: d.self, say: "gone" });
    },
    /** Whether another window that can be seen shows this computer now; `control`: with you in control. */
    elsewhere: (computerId: string, control = false) => awake().some(([, o]) => (control ? o.controls : o.shows).includes(computerId)),
  };
}

export type Control = ReturnType<typeof createControl>;
