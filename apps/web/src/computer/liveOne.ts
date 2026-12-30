/**
 * One live picture among the cards in a chat, however many there are: the newest one in view whose agent
 * is using its computer. One you have control of, or are pointing at, comes first; while a bigger view is
 * open (the full view, the computer's page), no card is live.
 */

export interface Card {
  /** it's in the page. React lets go of every card's element before any of them says it's gone, so one being taken away can still be asked. */
  here(): boolean;
  /** in view, and its agent is using the computer */
  wants(): boolean;
  /** you have control of it, or are pointing at something on it */
  held(): boolean;
  /** Whether this card comes after another in the page: the newer one. */
  after(other: Card): boolean;
  /** it's live now, or not any more */
  live(on: boolean): void;
}

export function createLiveOne() {
  const cards = new Set<Card>();
  let bigger = 0;
  let now: Card | null = null;
  function choose() {
    const able = bigger ? [] : [...cards].filter((c) => c.here() && (c.held() || c.wants()));
    const next = able.reduce<Card | null>((best, c) => (!best || Number(c.held()) > Number(best.held()) || (c.held() === best.held() && c.after(best)) ? c : best), null);
    if (next === now) return;
    const was = now;
    now = next;
    // the old one stops before the new one starts: never two
    if (was && cards.has(was)) was.live(false);
    next?.live(true);
  }
  return {
    /** A card is on the page; answers how to take it off. Say `changed` when what it answers changes. */
    add(card: Card): () => void {
      cards.add(card);
      choose();
      return () => {
        cards.delete(card);
        choose();
      };
    },
    changed: choose,
    /** A bigger view is open; answers how to say it closed. */
    big(): () => void {
      bigger++;
      choose();
      let open = true;
      return () => {
        if (!open) return;
        open = false;
        bigger--;
        choose();
      };
    },
  };
}

/** This window's. */
export const liveOne = createLiveOne();
