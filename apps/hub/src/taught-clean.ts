import { cleanStep, holdsSecret, looksPrivate, namesSecret, screenUrl, type PageElement, type RecordedStep, type TaughtStep, type TaughtTarget } from "@bubble-ai/core";

/**
 * A recording is checked again when it arrives. Recorders ask what box is being typed in before they
 * keep anything, but apps from before (and the iPhone) send every word typed, and a recording ends in
 * a skill, in the model's prompt and in what people read. So the hub works out where typing went from
 * what was clicked, and leaves out whatever went in a private box or can't be told from a password.
 */

type Step = TaughtStep;
/** The words that say what a box is, not what's in it. */
const says = (t?: TaughtTarget) => [t?.name, t?.selector, t?.role].filter(Boolean).join(" ");
const privateBox = (t?: TaughtTarget) => !!t && namesSecret(says(t));
/** AltGr on a keyboard: "ctrl+alt+@" is a character typed, not a shortcut. */
const TYPED_KEY = /(^|\+)alt\+.$/i;
const ONE_WORD = /^\S+$/;
const HIDDEN = "(private)";

/** Steps as apps from before record them, as steps on the things they were done to. `screen`: how big the screen was, in the steps' own pixels. */
export function fromRecorded(steps: RecordedStep[], screen?: { width: number; height: number }): Step[] {
  const place = (x?: number, y?: number) => (screen && x !== undefined && y !== undefined ? { part: { x: Math.min(1, x / screen.width), y: Math.min(1, y / screen.height), width: 0, height: 0 } } : {});
  const target = (e?: PageElement, x?: number, y?: number): TaughtTarget | undefined => {
    const t: TaughtTarget = {
      ...(e ? { url: screenUrl(e.url), role: e.role, window: e.title, selector: e.selector, path: e.path?.slice(0, 12) } : {}),
      // an older device names a box after what's in it when nothing else names it: a private one keeps only a label
      ...(e?.name && (e.secret || !namesSecret(`${e.selector ?? ""} ${e.role}`) || namesSecret(e.name)) ? { name: e.name } : {}),
      ...place(x, y),
    };
    for (const k of Object.keys(t) as (keyof TaughtTarget)[]) if (t[k] === undefined) delete t[k];
    return Object.keys(t).length ? t : undefined;
  };
  const out: Step[] = [];
  /** the box last clicked, while typing still goes to it */
  let box: { on?: TaughtTarget; secret: boolean } | null = null;
  const typing = () => (out.at(-1)?.kind === "fill" ? out.at(-1)! : null);
  steps.forEach((s, i) => {
    const step = (rest: Omit<Step, "id" | "at">): Step => ({ id: `s${i + 1}`, at: s.at, ...rest, ...(s.imageFileId ? { imageFileId: s.imageFileId } : {}) });
    const on = target(s.element, s.x, s.y);
    if (s.kind === "type" || (s.kind === "key" && typing() && TYPED_KEY.test(s.keys ?? ""))) {
      const more = s.kind === "type" ? (s.text ?? "") : (s.keys ?? "").slice(-1);
      const last = typing();
      const secret = !!s.secret || !!s.element?.secret || !!box?.secret;
      if (last && !(s.element && last.on && on?.name !== last.on.name)) {
        last.text = (last.text ?? "") + more;
        if (secret) last.secret = true;
      } else out.push(step({ kind: "fill", text: more, ...((on ?? box?.on) ? { on: on ?? box!.on } : {}), ...(secret ? { secret } : {}) }));
    } else if (s.kind === "key" && s.keys === "Backspace" && typing()) typing()!.text = [...(typing()!.text ?? "")].slice(0, -1).join("");
    else if (s.kind === "key") {
      out.push(step({ kind: "key", keys: s.keys }));
      // Tab and Enter move on to a box nobody looked at
      if (/^(shift\+)?(tab|enter)$/i.test(s.keys ?? "")) box = null;
    } else if (s.kind === "note") out.push(step({ kind: "note", text: s.text }));
    else if (s.kind === "drag") out.push(step({ kind: "drag", ...(on ? { on } : {}), ...(target(undefined, s.toX, s.toY) ? { to: target(undefined, s.toX, s.toY) } : {}) }));
    else if (s.kind === "scroll") out.push(step({ kind: "scroll", direction: s.direction, ...(on ? { on } : {}) }));
    else {
      out.push(step({ kind: s.kind, ...(on ? { on } : {}) }));
      box = s.element ? { on, secret: !!s.element.secret } : null;
    }
  });
  return out;
}

export interface CleanOptions {
  /** hides what the Vault holds, wherever it turns up */
  redact?: (text: string) => string;
  /** the pictures come with private boxes blanked (the Mac app's recorder does that as it takes them) */
  ownPictures?: boolean;
}

/** The steps with nothing private left in them: what a password, code or card box was told, and every trace of it elsewhere. */
export function cleanRecording(steps: Step[], o: CleanOptions = {}): Step[] {
  const gone = new Set<string>();
  const marked = steps.map((s, i): Step => {
    if (s.kind === "say" || s.kind === "note") return s.text && holdsSecret(s.text) ? { ...s, secret: true } : s;
    if (s.kind !== "fill") return s;
    // a named box says for itself; one nobody could name is judged by what went in, and what came before and after
    const named = !!s.on && !!(s.on.name || s.on.selector);
    const text = s.text ?? "";
    const signingIn = steps[i - 1]?.kind === "key" && /tab$/i.test(steps[i - 1].keys ?? "") && ONE_WORD.test(text) && steps[i + 1]?.kind === "key" && /enter$/i.test(steps[i + 1].keys ?? "");
    const secret = s.secret || privateBox(s.on) || holdsSecret(text) || (!named && (looksPrivate(text) || signingIn));
    if (!secret) return s;
    if (text.trim().length >= 4) gone.add(text.trim());
    return { ...s, secret: true };
  });
  const hide = (text: string) => {
    let t = o.redact ? o.redact(text) : text;
    for (const g of gone) t = t.replaceAll(g, HIDDEN);
    return t;
  };
  const words = <T>(v: T): T =>
    typeof v === "string" ? (hide(v) as T) : Array.isArray(v) ? (v.map(words) as T) : v && typeof v === "object" ? (Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "id" || k === "imageFileId" ? x : words(x)])) as T) : v;
  // a code or a card stays readable in its box, so pictures are left out until it's on another page
  // (where there are no addresses to go by, only the next one is)
  let shown: { url?: string } | null = null;
  return marked.map((s) => {
    if (shown && !s.secret) {
      const url = s.on?.url;
      if (shown.url && url && url !== shown.url) shown = null;
      else {
        if (!shown.url && s.imageFileId) shown = null;
        s = without(s);
      }
    }
    if (s.secret && s.kind === "fill" && !o.ownPictures) shown = { url: s.on?.url };
    return cleanStep(words(s));
  });
}

const without = ({ imageFileId: _picture, ...s }: Step): Step => s;
