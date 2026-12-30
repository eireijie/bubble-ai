import { namesSecret, screenUrl, TaughtStep, type PageElement, type Recording, type TaughtTarget } from "@bubble-ai/core";
import type { ScreenSize, TeachStep } from "../views/teachRecorder.ts";

/**
 * What the recorder on an agent's computer keeps (screen pixels, the older kinds of step) as the
 * recording every task is made from: steps on the things they were done to, typing into one box as one
 * step, places as fractions of the screen. The hub does the same for older apps
 * (apps/hub/src/taught-clean.ts, fromRecorded); one table of recordings holds both to it.
 */

/** AltGr on a keyboard: "ctrl+alt+@" is a character typed, not a shortcut. */
const TYPED_KEY = /(^|\+)alt\+.$/i;

function target(screen: ScreenSize | undefined, e?: PageElement, x?: number, y?: number): TaughtTarget | undefined {
  const t: TaughtTarget = {
    ...(e ? { url: screenUrl(e.url), role: e.role, window: e.title, selector: e.selector, path: e.path?.slice(0, 12) } : {}),
    // an older device names a box after what's in it when nothing else names it: a private one keeps only a label
    ...(e?.name && (e.secret || !namesSecret(`${e.selector ?? ""} ${e.role}`) || namesSecret(e.name)) ? { name: e.name } : {}),
    ...(screen && x !== undefined && y !== undefined ? { part: { x: Math.min(1, x / screen.width), y: Math.min(1, y / screen.height), width: 0, height: 0 } } : {}),
  };
  for (const k of Object.keys(t) as (keyof TaughtTarget)[]) if (t[k] === undefined) delete t[k];
  return Object.keys(t).length ? t : undefined;
}

/** A JPEG data URL as its bytes; null when there's nothing in it. */
function jpeg(dataUrl: string): Blob | null {
  try {
    const bytes = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
    return bytes ? new Blob([Uint8Array.from(bytes, (c) => c.charCodeAt(0))], { type: "image/jpeg" }) : null;
  } catch {
    return null;
  }
}

/** The steps, and their pictures by step id. */
export function taughtSteps(steps: TeachStep[], screen?: ScreenSize): { steps: TaughtStep[]; pictures: Record<string, Blob> } {
  const out: TaughtStep[] = [];
  const pictures: Record<string, Blob> = {};
  /** the box last clicked, while typing still goes to it */
  let box: { on?: TaughtTarget; secret: boolean } | null = null;
  const typing = () => (out.at(-1)?.kind === "fill" ? out.at(-1)! : null);
  steps.forEach((s, i) => {
    const id = `s${i + 1}`;
    const on = target(screen, s.element, s.x, s.y);
    const add = (rest: Omit<TaughtStep, "id" | "at">) => {
      out.push({ id, at: s.at, ...rest, ...(s.important ? { important: true } : {}) });
      const picture = s.picture && jpeg(s.picture);
      if (picture) pictures[id] = picture;
    };
    if (s.kind === "type" || (s.kind === "key" && typing() && TYPED_KEY.test(s.keys ?? ""))) {
      const more = s.kind === "type" ? (s.text ?? "") : (s.keys ?? "").slice(-1);
      const last = typing();
      const secret = !!s.secret || !!s.element?.secret || !!box?.secret;
      if (last && !(s.element && last.on && on?.name !== last.on.name)) {
        last.text = (last.text ?? "") + more;
        if (secret) last.secret = true;
        if (s.important) last.important = true;
      } else add({ kind: "fill", text: more, ...((on ?? box?.on) ? { on: on ?? box!.on } : {}), ...(secret ? { secret } : {}) });
    } else if (s.kind === "key" && s.keys === "Backspace" && typing()) typing()!.text = [...(typing()!.text ?? "")].slice(0, -1).join("");
    else if (s.kind === "key") {
      add({ kind: "key", keys: s.keys });
      // Tab and Enter move on to a box nobody looked at
      if (/^(shift\+)?(tab|enter)$/i.test(s.keys ?? "")) box = null;
    } else if (s.kind === "note" || s.kind === "say") add({ kind: s.kind, ...(s.secret ? { secret: true } : { text: s.text }) });
    else if (s.kind === "drag") {
      const to = target(screen, undefined, s.toX, s.toY);
      add({ kind: "drag", ...(on ? { on } : {}), ...(to ? { to } : {}) });
    } else if (s.kind === "scroll") add({ kind: "scroll", direction: s.direction, ...(on ? { on } : {}) });
    else {
      add({ kind: s.kind, ...(on ? { on } : {}) });
      box = s.element ? { on, secret: !!s.element.secret } : null;
    }
  });
  // cleaned the way the hub will: what a private step was told goes, its picture with it
  const clean = out.map((s) => TaughtStep.parse(s));
  for (const s of clean) if (s.secret) delete pictures[s.id];
  return { steps: clean, pictures };
}

/** A finished recording on an agent's computer: what `sendTaught` takes. */
export function fromComputer(o: { computerId: string; steps: TeachStep[]; screen?: ScreenSize; durationMs: number }): { recording: Recording; pictures: Record<string, Blob> } {
  const { steps, pictures } = taughtSteps(o.steps, o.screen);
  return { recording: { name: "", on: { kind: "computer", computerId: o.computerId }, steps, durationMs: Math.max(0, Math.round(o.durationMs)) }, pictures };
}
