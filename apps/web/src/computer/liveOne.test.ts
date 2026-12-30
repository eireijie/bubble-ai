import { describe, expect, it } from "vitest";
import { createLiveOne } from "./liveOne.ts";

/** Cards down a chat, `n` the later the newer; what's live after each thing that happens. */
function chat() {
  const one = createLiveOne();
  interface Shown { here: boolean; wants: boolean; held: boolean; live: boolean; off(): void }
  const cards: Record<number, Shown> = {};
  let most = 0;
  const count = () => Object.values(cards).filter((c) => c.live).length;
  const add = (n: number, wants = true) => {
    const card: Shown = (cards[n] = { here: true, wants, held: false, live: false, off: () => {} });
    const self: any = { n, here: () => card.here, wants: () => card.wants, held: () => card.held, after: (o: any) => n > o.n, live: (on: boolean) => { card.live = on; most = Math.max(most, count()); } };
    card.off = one.add(self);
  };
  return { one, cards, add, live: () => Object.keys(cards).filter((n) => cards[+n].live).map(Number), most: () => most };
}

describe("one live picture in a chat", () => {
  it("is the newest one in view whose agent is using its computer", () => {
    const c = chat();
    for (let n = 1; n <= 40; n++) c.add(n);
    expect(c.live()).toEqual([40]);
    // scrolled up: the newest ones left the view
    for (let n = 30; n <= 40; n++) c.cards[n].wants = false;
    c.one.changed();
    expect(c.live()).toEqual([29]);
    expect(c.most()).toBe(1);
  });

  it("is none when nobody is working, or none is in view", () => {
    const c = chat();
    c.add(1, false);
    c.add(2, false);
    expect(c.live()).toEqual([]);
  });

  it("is the one you have control of or point at, though a newer one works", () => {
    const c = chat();
    c.add(1);
    c.add(2);
    c.cards[1].held = true;
    c.one.changed();
    expect(c.live()).toEqual([1]);
    c.cards[1].held = false;
    c.one.changed();
    expect(c.live()).toEqual([2]);
    expect(c.most()).toBe(1);
  });

  it("never asks where a card is that's already out of the page", () => {
    const c = chat();
    for (const n of [1, 2, 3]) c.add(n);
    for (const n of [1, 2, 3]) c.cards[n].here = false;
    for (const n of [1, 2, 3]) c.cards[n].off();
    expect(c.most()).toBe(1);
    expect(c.live()).toEqual([]);
  });

  it("goes to the next one when its card goes", () => {
    const c = chat();
    c.add(1);
    c.add(2);
    c.cards[2].off();
    expect(c.cards[1].live).toBe(true);
  });

  it("is none while a bigger view is open, and back after", () => {
    const c = chat();
    c.add(1);
    const close = c.one.big(), other = c.one.big();
    expect(c.live()).toEqual([]);
    close();
    close();
    expect(c.live()).toEqual([]);
    other();
    expect(c.live()).toEqual([1]);
  });
});
