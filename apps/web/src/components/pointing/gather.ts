/**
 * What a pick needs from the computer before its pictures are cut: the words in the place (a window, the whole
 * screen, a region), and the password, code and card boxes anywhere in the pictures, which are blacked out of
 * them. The answer is about the screen a moment after the pick, so the pictures are only cut from one that is
 * known to have looked the same then. When something there couldn't be checked, there are none. From a computer
 * that never can (an older one, a cloud one), or beside a window it can't look into, there's only what they
 * outlined themselves, not what's around it: a private box beside it would be seen by nobody but the one it goes
 * to. The iPhone app does the same.
 */
import { MAX_PICK_TEXT, type Inspected, type ScreenPick } from "@bubble-ai/core";
import { around, contains, overlap, type Rect, type Size } from "./geometry.ts";
import type { Snapshot } from "./pointer.ts";

/** Everything in a place on the screen; `window`: its words are that window's alone. */
export type Look = (rect: Rect, window?: number) => Promise<Inspected | null>;

/** A computer that says more than the element under a point. */
export const saysMore = (found: Inspected | null | undefined) => !!found && (found.window !== undefined || found.secrets !== undefined);

/** The place of the second picture, of what's around; null when that's hardly more than the pick. */
export function wider(rect: Rect, screen: Size): Rect | null {
  const wide = around(rect, screen);
  return wide.width > rect.width + 8 || wide.height > rect.height + 8 ? wide : null;
}

export const within = <T>(ms: number, answer: Promise<T>): Promise<T | null> =>
  new Promise((resolve) => {
    const late = setTimeout(() => resolve(null), ms);
    const settle = (value: T | null) => (clearTimeout(late), resolve(value));
    answer.then(settle, () => settle(null));
  });

/**
 * One question about a pick's place: its words (`words`: none for one thing, which has said its own) and every private box in its
 * pictures. `known`: what has already been answered about this very place.
 */
interface Around {
  look: Look;
  kind: ScreenPick["kind"];
  rect: Rect;
  screen: Size;
  window?: number;
  known?: Inspected | null;
  patience: number;
}

async function ask(o: Around) {
  const wide = wider(o.rect, o.screen);
  const words = o.known !== undefined ? Promise.resolve(o.known) : o.kind === "element" ? null : within(o.patience, o.look(o.rect, o.kind === "window" ? o.window : undefined));
  const about = wide ? within(o.patience, o.look(wide)) : (words ?? within(o.patience, o.look(o.rect)));
  const [here, all] = await Promise.all([words, about]);
  // no answer at all is one that took too long: it can't be told from "nothing private there"
  // a computer that never says where its private boxes are leaves them out of its answer; one with a window it can't look into says so
  const told = !!all && all.secrets !== undefined && !all.blind;
  return { words: here, told, secrets: [...(here?.secrets ?? []), ...(all?.secrets ?? [])], unsure: !all || !!all.unsure || (!!words && (!here || !!here.unsure)), again: !!(all?.unsure || here?.unsure) };
}

/** Once more when the computer says something there was too busy to answer: it often does then. One that never answered isn't waited for twice. */
async function surroundings(o: Around) {
  const first = await ask(o);
  return first.again ? ask({ ...o, known: undefined }) : first;
}

/** The live picture may be this far behind the computer it shows. */
export const BEHIND_MS = 250;

/**
 * A pick's words, the private boxes in and around it, and its pictures. `first`: the screen as it was when it
 * was picked; `now`: as it is. If it still looks the same once the boxes are known, they're the boxes of that
 * picture. If not, the picture is one from between two questions, without the boxes of either.
 */
export async function captured(o: Around & { first: Snapshot | null; now(): Snapshot | null | Promise<Snapshot | null>; behind?: number }): Promise<{ words: Inspected | null; secrets: Rect[]; unsure: boolean; /** the pictures aren't of what was picked, but of the same place just after */ changed?: boolean; image?: Uint8Array; around?: Uint8Array }> {
  const before = await surroundings(o);
  if (before.unsure) return before;
  const wide = wider(o.rect, o.screen) ?? o.rect;
  const behind = o.behind ?? BEHIND_MS;
  if (behind) await new Promise((r) => setTimeout(r, behind));
  const later = await o.now();
  if (o.first && later?.same(o.first, wide)) return { ...before, ...pictures(o.first, o.rect, o.screen, before.secrets, before.told) };
  const after = later && (await surroundings({ ...o, known: undefined }));
  const secrets = [...before.secrets, ...(after?.secrets ?? [])];
  const unsure = !after || after.unsure;
  const changed = !unsure && !!o.first && !later?.same(o.first, o.rect);
  return { words: before.words, secrets, unsure, changed, ...(unsure ? {} : pictures(later, o.rect, o.screen, secrets, before.told && !!after?.told)) };
}

export const touches = (rect: Rect, secrets: Rect[]) => secrets.some((s) => overlap(rect, s) > 0);

/** Its middle is on a private box, and most of it is that box: it isn't a pick at all. */
export const mostlyPrivate = (rect: Rect, secrets: Rect[]) => secrets.some((s) => contains(s, { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }) && overlap(rect, s) >= (rect.width * rect.height) / 2);

/** A pick's own picture and the one of what's around it, the private boxes blacked out of both; `told`: whether the computer says where they all are. */
function pictures(snapshot: Snapshot | null, rect: Rect, screen: Size, secrets: Rect[], told: boolean): { image?: Uint8Array; around?: Uint8Array } {
  if (!snapshot) return {};
  const wide = told ? wider(rect, screen) : null;
  return { image: snapshot.cut(rect, 1600, secrets), ...(wide ? { around: snapshot.cut(wide, 1280, secrets) } : {}) };
}

/** What a region pick says of its words; `told`: the computer is one that would say if anything was there. */
export function regionWords(found: Inspected | null, told: boolean): { text?: string; pictureOnly?: boolean } {
  const text = found?.text?.trim().slice(0, MAX_PICK_TEXT);
  if (text) return { text };
  return (told || saysMore(found)) && !found?.things?.length ? { pictureOnly: true } : {};
}
