/**
 * Pointing at things on an agent's screen: what's outlined under the pointer, what's picked, and what
 * comes of it. A click picks the thing there (its picture as it was at that moment, its words filled in once
 * the computer says what it is); Up and Down (or the wheel) go out to what holds it, the window and the whole
 * screen, and Shift is the whole window; a drag picks a region, or, drawing, a circle or an underline does.
 * Done hands them over. No React, no page: the layer feeds it pointer places in the screen's own pixels and
 * draws what `view()` says.
 */
import type { InspectedWindow, PageElement } from "@bubble-ai/core";
import type { PickedThing } from "../../desktop.ts";
import { createAsker, type Found } from "./asker.ts";
import { mainThing, numberOn, recognise, type Drawn, type Shape } from "./drawing.ts";
import { captured, mostlyPrivate, regionWords, saysMore, touches, within, type Look } from "./gather.ts";
import { clipTo, contains, patchAt, spanning, type Point, type Rect, type Size } from "./geometry.ts";
import { makePick, pickId, tagText } from "./picks.ts";

/** One message points at nine things at most (the message box counts the same). */
export const MAX_SCREEN_PICKS = 9;
/** A click this soon after pointing opens is the one that opened it, still landing: ignored. Keys never are. */
const SETTLE_MS = 500;
/** A press that moves this far, in the page's pixels, is a drag. */
const DRAG_PX = 5;
/** At the window or the whole screen, the pointer may wander this far (the page's pixels) before it starts narrow again. */
const JITTER = 8;
const PRIVATE = "Private, can't be picked";

/** The screen as it was at one moment, to cut pictures from. */
export interface Snapshot {
  /** `hide`: private boxes on the screen, blacked out of the picture */
  cut(rect: Rect, longest: number, hide?: Rect[]): Uint8Array | undefined;
  /** whether this place looked the same then */
  same(other: Snapshot, rect: Rect): boolean;
}

/** Where the pointer is. */
export interface Spot {
  /** in the screen's pixels, kept on the picture */
  at: Point;
  /** on the picture, not beside it */
  inside: boolean;
  /** in the page's CSS pixels */
  client: Point;
  /** Shift is held: the whole window */
  shift?: boolean;
}

export interface PointingView {
  /** what's picked, numbered; a rect is null until the computer has said what's there. `ink`: the line drawn for it */
  picks: { n: number; at: Point; rect: Rect | null; name: string; ink?: Point[] }[];
  /** the line being drawn now */
  ink: Point[] | null;
  hover: { rect: Rect; tag: string; secret: boolean } | null;
  drag: Rect | null;
  finishing: boolean;
  full: boolean;
  /** the last thing that happened, for screen readers */
  said: string;
}

export interface PointingOptions {
  computer: { id: string; name: string };
  /** on a computer with a screen for each agent, whose screen this is */
  agentId?: string;
  /** by drawing round or under things, not clicking them */
  drawing?(): boolean;
  /** the screen's own size */
  screen(): Size | null;
  inspect(at: Point, up: number): Promise<Found>;
  look: Look;
  snapshot(): Snapshot | null;
  change(): void;
  /** `typed`: what they had begun to type when that was how they finished */
  done(things: PickedThing[], typed: string): void;
  cancel(): void;
  timing?: { rest?: number; patience?: number; settle?: number; behind?: number };
}

/** How far out from the thing under the pointer. */
type Level = "thing" | "window" | "screen";

/** What would be picked at a place, going by an answer. */
interface Aim {
  kind: "element" | "region" | "window" | "display";
  rect: Rect;
  tag: string;
  element: PageElement | null;
  window: InspectedWindow | null;
  secret: boolean;
  sure: number;
}

function aimAt(found: Found, want: Level, at: Point, screen: Size): Aim {
  // an older computer says only the element: there's no window or screen to go out to
  const win = found?.window;
  const bare = { element: null, window: win ?? null, secret: false, sure: 1 };
  if (win !== undefined && want !== "thing") {
    if (want === "window" && win) return { ...bare, kind: "window", rect: clipTo(win.rect, screen), tag: `Window · ${win.title || win.app}` };
    return { ...bare, kind: "display", rect: { x: 0, y: 0, ...screen }, window: null, tag: "Screen" };
  }
  const el = thingOf(found);
  if (!el) return { ...bare, kind: "region", rect: patchAt(at, screen), tag: win ? `Picture · ${win.app}` : tagText(null), sure: 0.3 };
  const box = el.rect ? clipTo(el.rect, screen) : null;
  const sized = !!box && box.width > 0 && box.height > 0;
  return { kind: "element", rect: sized ? box : patchAt(at, screen), tag: tagText(el), element: el, window: win ?? null, secret: !!el.secret, sure: sized ? 1 : 0.6 };
}

/** The thing an answer names; a window alone isn't one. */
const thingOf = (found: Found): PageElement | null => (found?.element && !(found.window !== undefined && found.element.role === "window") ? found.element : null);

const sameThing = (a: PageElement | null, b: PageElement | null) => !!a && !!b && a.role === b.role && a.name === b.name && JSON.stringify(a.rect) === JSON.stringify(b.rect);

interface Entry {
  id: string;
  at: Point;
  stamp: string;
  time: number;
  screen: Size;
  kind: Aim["kind"];
  rect: Rect | null;
  element: PageElement | null;
  window: InspectedWindow | null;
  text?: string;
  pictureOnly?: boolean;
  hidden?: boolean;
  unchecked?: boolean;
  changed?: boolean;
  drawn?: "circle" | "underline";
  ink?: Point[];
  sure: number;
  pending: boolean;
  image?: Uint8Array;
  around?: Uint8Array;
}

export type Pointing = ReturnType<typeof createPointing>;

export function createPointing(o: PointingOptions) {
  const picks: Entry[] = [];
  let cursor: Point | null = null;
  /** how many steps out from the thing under the pointer */
  let up = 0;
  let level: Level = "thing";
  /** where the pointer was, in the page's pixels, and was when it went out past the things */
  let client: Point = { x: 0, y: 0 };
  let anchor: Point = { x: 0, y: 0 };
  let shift = false;
  let shown: { at: Point; up: number; found: Found } | null = null;
  let press: { from: Point; client: Point; dragged: boolean; stroke: Drawn[] } | null = null;
  let drag: Rect | null = null;
  let finishing = false;
  let over = false;
  let typed = "";
  const opened = Date.now();
  const settled = () => Date.now() - opened >= (o.timing?.settle ?? SETTLE_MS);
  const patience = o.timing?.patience ?? 4000;
  const drawing = () => !!o.drawing?.();
  let said = "";

  const near = (a: Point, b: Point) => Math.abs(a.x - b.x) <= 6 && Math.abs(a.y - b.y) <= 6;
  const covers = (answer: NonNullable<typeof shown>, p: Point) => (answer.found?.element?.rect ? contains(answer.found.element.rect, p) : near(answer.at, p));
  const say = (what: string) => {
    said = what;
    o.change();
  };
  const label = (e: Entry) => (e.element ? tagText(e.element) : e.kind === "window" ? "a window" : e.kind === "display" ? "the whole screen" : "part of the screen");

  const asker = createAsker(
    (at, steps) => o.inspect(at, steps),
    (at, steps, found) => {
      // late for where the pointer was: not for where it is
      if (over || !cursor || steps !== up || !covers({ at, up: steps, found }, cursor)) return;
      // wider came back the same, or with no thing at all: there's none further out, so the window is next
      const was = shown && shown.up === steps - 1 ? thingOf(shown.found) : null;
      const same = sameThing(was, thingOf(found));
      if (steps > 0 && was && (same || (found?.window !== undefined && !thingOf(found)))) {
        up = steps - 1;
        if (found?.window !== undefined) {
          level = found.window ? "window" : "screen";
          anchor = client;
        }
        if (!same) return o.change();
      }
      shown = { at, up, found };
      o.change();
    },
    o.timing,
  );

  const maybeDone = () => {
    if (over || !finishing) return;
    if (!picks.length) return void ((finishing = false), (typed = ""));
    if (picks.some((e) => e.pending)) return;
    over = true;
    asker.stop();
    o.done(
      picks.map((e, i) => ({
        pick: makePick({ id: e.id, n: i + 1, computer: o.computer, agentId: o.agentId, screen: e.screen, rect: e.rect!, kind: e.kind, element: e.element, window: e.window, text: e.text, drawn: e.drawn, pictureOnly: e.pictureOnly, hidden: e.hidden, unchecked: e.unchecked, changed: e.changed, sure: e.sure, at: e.stamp }),
        ...(e.image ? { image: e.image } : {}),
        ...(e.around ? { around: e.around } : {}),
      })),
      typed,
    );
  };

  /** Done: hand over what's picked, once the computer has said what each one is. */
  const finish = () => {
    if (over || finishing || !picks.length) return;
    finishing = true;
    o.change();
    maybeDone();
  };

  const add = (at: Point, screen: Size): Entry => {
    const entry: Entry = { id: pickId(), at, stamp: new Date().toISOString(), time: Date.now(), screen, kind: "region", rect: null, element: null, window: null, sure: 0.3, pending: true };
    picks.push(entry);
    return entry;
  };
  const drop = (entry: Entry) => void picks.splice(picks.indexOf(entry), 1);
  const refuse = (entry: Entry) => {
    drop(entry);
    say(PRIVATE);
    maybeDone();
  };

  /**
   * A pick whose place is settled: ask for its words and the private boxes around it, then cut its pictures
   * (from the screen as it was when it was made, if it still looks that way). `known`: what was already answered about this very place.
   */
  const capture = async (entry: Entry, snap: Snapshot | null, known?: Found, told = false) => {
    const rect = entry.rect!;
    const { words, secrets, unsure, changed, image, around } = await captured({ look: o.look, kind: entry.kind, rect, screen: entry.screen, window: entry.window?.id, known, patience, first: snap, now: o.snapshot, behind: o.timing?.behind });
    if (over || !picks.includes(entry)) return;
    // one thing that's private said so itself; a place picked by hand only shows it now
    if ((entry.kind === "region" || entry.drawn) && (mostlyPrivate(rect, secrets) || words?.element?.secret)) return refuse(entry);
    if (entry.kind === "region") {
      const said = regionWords(words, told);
      Object.assign(entry, { text: said.text, pictureOnly: said.pictureOnly && !!image });
      entry.window ??= words?.window ?? null;
    } else if (entry.kind !== "element") {
      entry.text = regionWords(words, told).text;
    }
    entry.hidden = touches(rect, secrets);
    entry.unchecked = unsure;
    entry.changed = changed;
    Object.assign(entry, { image, around, pending: false });
    say(`Picked ${picks.indexOf(entry) + 1}: ${label(entry)}`);
    maybeDone();
  };

  /** The computer said what's where a click landed (or nothing did): the pick is that, or a patch around it. */
  const settle = (entry: Entry, found: Found, want: Level, snap: Snapshot | null) => {
    if (over || !picks.includes(entry)) return;
    const aim = aimAt(found, want, entry.at, entry.screen);
    if (aim.secret) {
      if (cursor && near(cursor, entry.at)) shown = { at: entry.at, up: 0, found };
      return refuse(entry);
    }
    // the same thing twice (a double click, or two points on it) is one pick
    if (aim.kind !== "region" && picks.some((e) => e !== entry && e.kind === aim.kind && JSON.stringify(e.rect) === JSON.stringify(aim.rect) && e.element?.role === aim.element?.role && e.element?.name === aim.element?.name)) {
      drop(entry);
      o.change();
      return maybeDone();
    }
    Object.assign(entry, { kind: aim.kind, rect: aim.rect, element: aim.element, window: aim.window, sure: aim.sure });
    void capture(entry, snap, undefined, saysMore(found));
  };

  const full = () => picks.length >= MAX_SCREEN_PICKS;
  const tooMany = () => say(`Up to ${MAX_SCREEN_PICKS} at a time`);

  const click = (at: Point) => {
    const screen = o.screen();
    if (!screen) return;
    if (shown && thingOf(shown.found)?.secret && covers(shown, at)) return say(PRIVATE);
    if (full()) return tooMany();
    // a double click is one pick
    if (picks.some((e) => near(e.at, at) && Date.now() - e.time < 500)) return;
    const snap = o.snapshot();
    const entry = add(at, screen);
    const want: Level = shift ? "window" : level;
    // past the things, what's outlined is what's picked: it has been said already
    const said = want !== "thing" && shown?.found?.window !== undefined && (level !== "thing" || near(shown.at, at)) ? shown.found : null;
    const steps = up;
    up = 0;
    level = "thing";
    o.change();
    if (said) return settle(entry, said, want, snap);
    void asker.answer(at, steps).then((found) => settle(entry, found, want, snap));
  };

  const region = (from: Point, rect: Rect) => {
    const screen = o.screen();
    if (!screen) return;
    if (rect.width < 8 || rect.height < 8) return click(from);
    if (full()) return tooMany();
    const entry = add({ x: rect.x, y: rect.y }, screen);
    Object.assign(entry, { rect, sure: 1 });
    o.change();
    void capture(entry, o.snapshot());
  };

  /** A circle or an underline: the one thing that makes up most of what's in it, else the place and its words. */
  const drawn = async (shape: Exclude<Shape, { kind: "tap" }>, stroke: Drawn[]) => {
    const screen = o.screen();
    if (!screen || !shape.rect.width || !shape.rect.height) return;
    if (full()) return tooMany();
    const ink = stroke.map((p) => p.at);
    const snap = o.snapshot();
    const entry = add(numberOn(ink), screen);
    Object.assign(entry, { drawn: shape.kind, ink, sure: 1 });
    o.change();
    const found = await within(patience, o.look(shape.rect));
    if (over || !picks.includes(entry)) return;
    if (mostlyPrivate(shape.rect, found?.secrets ?? [])) return refuse(entry);
    const thing = mainThing(found, shape.rect);
    Object.assign(entry, thing ? { kind: "element", element: thing, rect: clipTo(thing.rect!, screen) } : { kind: "region", rect: shape.rect }, { window: found?.window ?? null });
    void capture(entry, snap, found, saysMore(found));
  };

  return {
    settled,
    move(spot: Spot | null) {
      if (over) return;
      if (press && spot) {
        press.dragged ||= Math.hypot(spot.client.x - press.client.x, spot.client.y - press.client.y) > DRAG_PX;
        if (drawing()) press.stroke.push({ client: spot.client, at: spot.at });
        else if (press.dragged) drag = spanning(press.from, spot.at);
        return o.change();
      }
      cursor = spot?.inside ? spot.at : null;
      if (spot) {
        client = spot.client;
        shift = !!spot.shift;
      }
      if (cursor && !drawing()) {
        // wider is about the thing that was under the pointer: off it, start over
        const off = level === "thing" ? up > 0 && !(shown?.found?.element?.rect && contains(shown.found.element.rect, cursor)) : Math.hypot(client.x - anchor.x, client.y - anchor.y) > JITTER;
        if (off) {
          up = 0;
          level = "thing";
        }
        if (level === "thing") asker.hover(cursor, up);
      }
      o.change();
    },
    down(spot: Spot) {
      // after Done, nothing more is added while the last answers come in
      if (over || finishing || !spot.inside || !settled()) return;
      cursor = spot.at;
      client = spot.client;
      shift = !!spot.shift;
      press = { from: spot.at, client: spot.client, dragged: false, stroke: [{ client: spot.client, at: spot.at }] };
    },
    release(spot: Spot) {
      if (over || !press) return;
      const { from, client: began, dragged, stroke } = press;
      press = null;
      drag = null;
      shift = !!spot.shift;
      const screen = o.screen();
      if (drawing() && screen) {
        const shape = recognise([...stroke, { client: spot.client, at: spot.at }], screen);
        if (shape.kind === "tap") click(shape.at);
        else void drawn(shape, [...stroke, { client: spot.client, at: spot.at }]);
      } else if (dragged || Math.hypot(spot.client.x - began.x, spot.client.y - began.y) > DRAG_PX) region(from, spanning(from, spot.at));
      else click(from);
      o.change();
    },
    /** A press the browser took away (a touch that scrolled, a window switched). */
    abort() {
      press = null;
      drag = null;
      o.change();
    },
    /** Shift went down or up, with the pointer where it was. */
    shift(held: boolean) {
      if (over || shift === held) return;
      shift = held;
      o.change();
    },
    /** Up/Down or the wheel: what holds this, out to its window and the whole screen, or back in. */
    widen(step: 1 | -1) {
      if (over || !cursor || shift || drawing()) return;
      const more = shown?.found?.window !== undefined;
      const out = (to: Level) => {
        level = to;
        anchor = client;
        o.change();
      };
      if (level !== "thing") {
        if (step > 0) return level === "window" ? out("screen") : undefined;
        if (level === "screen" && shown?.found?.window) return out("window");
        level = "thing";
        return o.change();
      }
      // only the window is known here: past it at once
      if (step > 0 && more && !thingOf(shown!.found)) return out(shown!.found!.window ? "window" : "screen");
      const next = Math.max(0, Math.min(20, up + step));
      if (next === up) return;
      up = next;
      asker.hover(cursor, up);
    },
    removeLast() {
      // once they're typing, Backspace takes back a letter
      if (typed) return void (typed = typed.slice(0, -1));
      if (over || !picks.pop()) return;
      say(`Removed ${picks.length + 1}`);
      maybeDone();
    },
    finish,
    /** Beginning to type is Done too: what they type goes to the message box with what they picked. */
    type(key: string) {
      if (over || !picks.length || (!typed && !key.trim())) return;
      typed += key;
      finish();
    },
    cancel() {
      if (over) return;
      over = true;
      asker.stop();
      o.cancel();
    },
    /** Gone without a word: the view closed. */
    stop() {
      over = true;
      asker.stop();
    },
    view(): PointingView {
      const screen = o.screen();
      let hover: PointingView["hover"] = null;
      if (!over && cursor && screen && !press && !drawing() && shown) {
        const found = shown.found;
        const aim = aimAt(found, shift ? "window" : level, cursor, screen);
        // an outline stays while the pointer is still where it's true
        const holds =
          aim.kind === "element" ? (aim.element!.rect ? contains(aim.element!.rect, cursor) : near(shown.at, cursor))
          : aim.kind === "window" ? contains(aim.rect, cursor)
          : aim.kind === "display" || !found?.window || contains(found.window.rect, cursor);
        if (holds) hover = { rect: aim.rect, tag: aim.tag, secret: aim.secret };
      }
      return {
        picks: picks.map((e, i) => ({ n: i + 1, at: e.ink ? e.at : e.rect ? { x: e.rect.x, y: e.rect.y } : e.at, rect: e.pending ? null : e.rect, name: e.pending ? "" : label(e), ...(e.ink ? { ink: e.ink } : {}) })),
        ink: press && press.dragged && drawing() ? press.stroke.map((p) => p.at) : null,
        hover,
        drag,
        finishing,
        full: full(),
        said,
      };
    },
  };
}
