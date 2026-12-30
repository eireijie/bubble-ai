/**
 * A pick made in an agent's computer, pictured again as that place is now (the message box's Refresh): a fresh
 * picture of that computer's screen and a fresh look at the thing, the window or the place. Only while the
 * computer is on and that screen is up: nothing is ever started for this.
 */
import { captured, type Inspected, type InspectedWindow, type PageElement, type ScreenPick } from "@bubble-ai/core";
import { getToken } from "../../api.ts";
import { screenState } from "../../computer/state.ts";
import type { PickedThing } from "../../desktop.ts";
import { useStore } from "../../store.ts";
import { captured as capture, mostlyPrivate, regionWords, touches, within } from "./gather.ts";
import { clipTo, patchAt, type Rect, type Size } from "./geometry.ts";
import { inspector } from "./inspect.ts";
import { makePick } from "./picks.ts";
import { snapshotOf } from "./snapshot.ts";

const PATIENCE = 4000;
/** the newest a picture can be asked for */
const FRESH_MS = 1000;
const KINDS = ["element", "region", "window", "display"] as const;
type Kind = (typeof KINDS)[number];

/** The pick's own computer and screen, when it can be seen as they are now. */
function screenNow(p: ScreenPick) {
  if (p.on.kind !== "computer" || !KINDS.includes(p.kind as Kind)) return null;
  const { computerId, agentId } = p.on;
  const computer = useStore.getState().computers.find((c) => c.id === computerId);
  // an agent's own screen that's gone isn't the computer's shared one
  if (!computer || (agentId && !computer.screens) || !screenState(computer, agentId ? { id: agentId, name: "" } : null).shows) return null;
  return { computer, agentId };
}

export const canRefreshComputer = (p: ScreenPick) => !!screenNow(p);

async function freshScreen(computerId: string, agentId: string | undefined) {
  const res = await fetch(`/api/computers/${computerId}/screen?maxAge=${FRESH_MS}${agentId ? `&agent=${encodeURIComponent(agentId)}` : ""}`, { headers: { authorization: `Bearer ${getToken()}` } });
  // when a computer can't be pictured now, its last picture comes instead, however old
  if (!res.ok || Number(res.headers.get("x-frame-age") ?? 0) > FRESH_MS + 500) return null;
  const picture = await createImageBitmap(await res.blob());
  const size = { width: Number(res.headers.get("x-frame-width")) || picture.width, height: Number(res.headers.get("x-frame-height")) || picture.height };
  const snapshot = snapshotOf(picture, size);
  picture.close();
  return snapshot && { size, snapshot };
}

interface Place {
  kind: Kind;
  rect: Rect;
  element: PageElement | null;
  window: InspectedWindow | null;
  sure: number;
}

/** Where what was picked is now, or null when it isn't there. */
async function findAgain(p: ScreenPick, screen: Size, ask: ReturnType<typeof inspector>): Promise<Place | null> {
  const { x, y, width, height } = p.part;
  const before = clipTo({ x: x * screen.width, y: y * screen.height, width: width * screen.width, height: height * screen.height }, screen);
  const bare = { element: null, window: null, sure: p.sure };
  if (p.kind === "display") return { ...bare, kind: "display", rect: { x: 0, y: 0, ...screen } };
  if (p.kind === "region") return { ...bare, kind: "region", rect: before };
  if (p.kind === "window") {
    if (p.window?.id === undefined) return null;
    const window = (await within<Inspected>(PATIENCE, ask.look(before, p.window.id)))?.window;
    return window ? { ...bare, kind: "window", rect: clipTo(window.rect, screen), window } : null;
  }
  // one thing: at its middle, going out until it's the thing with that role and name
  const at = { x: Math.round(before.x + before.width / 2), y: Math.round(before.y + before.height / 2) };
  let last = "";
  for (let up = 0; up <= 20; up++) {
    const found = await within(PATIENCE, ask.at(at, up));
    const el = found?.element;
    if (!el) return null;
    if (captured(60).parse(el.role) === p.element?.role && captured(300).parse(el.name) === p.element.name) {
      if (el.secret) return null;
      const box = el.rect ? clipTo(el.rect, screen) : null;
      return { kind: "element", rect: box?.width && box.height ? box : patchAt(at, screen), element: el, window: found.window ?? null, sure: el.rect ? 1 : 0.6 };
    }
    const is = JSON.stringify([el.role, el.name, el.rect]);
    if (is === last) return null;
    last = is;
  }
  return null;
}

/** The pick as it is now, with new pictures, under the same number and name; null when it isn't there any more. */
export async function refreshComputerPick(p: ScreenPick): Promise<PickedThing | null> {
  const here = screenNow(p);
  if (!here) return null;
  const { computer, agentId } = here;
  const shot = await freshScreen(computer.id, agentId);
  if (!shot) return null;
  const { size } = shot;
  const ask = inspector(computer.id, agentId, () => size);
  const place = await findAgain(p, size, ask);
  if (!place) return null;
  const { kind, rect, element, sure } = place;
  // the first picture was from before its place was found: the next is taken between two looks at what's private there
  const now = async () => {
    const next = await freshScreen(computer.id, agentId);
    return next && next.size.width === size.width && next.size.height === size.height ? next.snapshot : null;
  };
  const { words, secrets, unsure, image, around } = await capture({ look: ask.look, kind, rect, screen: size, window: place.window?.id, patience: PATIENCE, first: null, now, behind: FRESH_MS });
  // a place that was picked by hand can have become a private box since
  if ((kind === "region" || p.drawn) && (mostlyPrivate(rect, secrets) || words?.element?.secret)) return null;
  const said = kind === "region" ? regionWords(words, false) : kind === "element" ? {} : { text: regionWords(words, false).text };
  const window = place.window ?? (kind === "region" ? (words?.window ?? null) : null);
  const pick = makePick({ id: p.id, n: p.n, computer, agentId, screen: size, rect, kind, element, window, ...said, ...(image ? {} : { pictureOnly: false }), drawn: p.drawn, hidden: touches(rect, secrets), unchecked: unsure, sure, at: new Date().toISOString() });
  return { pick: { ...pick, name: p.name }, ...(image ? { image } : {}), ...(around ? { around } : {}) };
}
