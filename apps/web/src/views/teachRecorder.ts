import { holdsSecret, looksPrivate, MAX_TAUGHT_STEPS, namesSecret, screenUrl, type FocusedBox, type PageElement, type RecordedStep } from "@bubble-ai/core";

/**
 * Records what a person does on a screen, to teach an agent a task. What goes into a password, code
 * or card box is never kept and never leaves the page: the recorder asks which box typing goes to,
 * holds the words in memory only until it knows, and where it can't know, judges by the words.
 * Pictures that could still show a private box are left out. Paused, or full, nothing more is kept,
 * but private boxes are still watched so a later picture can't show one. No React here: what it needs
 * from the computer and the clock is handed in.
 */

/** What was done on the screen, in its own pixels: what LiveScreen's onInput reports. */
export type ScreenInput = Omit<RecordedStep, "at" | "imageFileId">;
export type ScreenSize = { width: number; height: number };

export interface TeachSources {
  /** which box typing goes to on the computer now; null: it can't tell */
  focused(): Promise<FocusedBox | null>;
  /** what's at a point of the screen; left out for a computer with no pages to look in */
  inspect?(x: number, y: number): Promise<PageElement | null>;
  /** the screen as it looks now, as a JPEG data URL */
  picture(): string | null | undefined;
  /** the size of the screen the points are in */
  size(): ScreenSize | null | undefined;
  now?(): number;
}

/** A step as it's sent, with its picture still to upload. `say`: words said while showing it. */
export type TeachStep = Omit<RecordedStep, "imageFileId" | "kind"> & { kind: RecordedStep["kind"] | "say"; picture?: string; important?: boolean };

/** What the bar shows of a recording now. */
export interface TeachState {
  steps: number;
  /** the last step as it can be shown; `typing`: what goes into it isn't known to be private or not yet */
  last: { step: TeachStep; typing: boolean } | null;
  /** something was done that can be marked: a step that isn't a note or something said */
  markable: boolean;
  /** the last thing done is marked as the part that matters */
  marked: boolean;
  /** it holds the most it can: nothing more is kept until a step is taken back */
  full: boolean;
  paused: boolean;
}

export interface TeachRecorder {
  /** something done on the screen (LiveScreen's onInput) */
  input(i: ScreenInput): void;
  /** typing began: called at its first character, without it */
  typing(): void;
  /** a pointer button went down: typing may go somewhere else from here */
  press(): void;
  /** stop keeping what's done, with the time standing still, until resumed */
  pause(): void;
  resume(): void;
  /** take the last step back, however often */
  undo(): void;
  /** mark the last thing done as the part that matters; again to take the mark off */
  important(): void;
  /** a note for the agent; false when it isn't added: empty, full, or it holds a secret */
  note(text: string): boolean;
  /** words said while showing it */
  say(text: string): void;
  state(): TeachState;
  /** how long it has been recording, pauses left out */
  elapsed(): number;
  /** the recording as it's to be sent, once everything asked has been answered; can be asked again */
  finish(): Promise<{ steps: TeachStep[]; screen?: ScreenSize }>;
  /** leaving: forget everything */
  stop(): void;
}

const MAX_PICTURES = 40;
/** what the server takes in one step */
const MAX_TEXT = 5000;
/** typing that stops this long is asked about again: the focus may have moved by itself */
const PAUSE_MS = 600;
/** the server gives up on an answer after 10 s */
const ANSWER_MS = 12_000;

const BOXES = /^(textbox|searchbox|combobox|spinbutton)$/;
/** things that say "password" without being where one is typed */
const NOT_BOXES = /^(button|link|checkbox|radio|menuitem|tab)$/;
const LOCK_KEYS = /^(CapsLock|NumLock|ScrollLock|Unidentified|Process)$/;
/** keys that edit or move inside a box, leaving the focus where it was (so what's private stays private) */
const EDITING = /^((shift|ctrl|alt|cmd)\+)*(Backspace|Delete|Insert|Left|Right|Up|Down|Home|End|PageUp|PageDown)$|^(ctrl|cmd)\+[acxvzy]$/i;
/** a paste fills a box too; what was pasted is never read */
const PASTE = /^((ctrl|cmd)\+v|shift\+Insert)$/i;

/** The box typing goes to, until the focus moves on. */
interface Box {
  /** a password, a code or a card: nothing typed into it is kept */
  secret: boolean;
  /** how the focus got here */
  by?: "tab" | "click" | "other";
  /** the click that got here */
  click?: TeachStep;
  /** what's known of the box, from inspect or from asking; never what's in it */
  element?: PageElement;
  /** inspect is still looking */
  looking?: boolean;
}

/**
 * What went into one box: typed, and then it's one step. Without a step, only pictures care: a paste, or a
 * private box clicked into, where the browser may offer what it saved.
 */
interface Run {
  step?: TeachStep;
  private?: boolean;
  box: Box;
  /** only held while it isn't known whether it may be kept */
  text: string;
  /** the part of it typed while recording, which is what a step keeps; all of `text` unless paused */
  kept: string;
  /** more may come: the focus hasn't moved */
  open: boolean;
  enter?: boolean;
  answers: { box: FocusedBox; stale: boolean }[];
  pending: number;
  /** when its last characters came and when it was last asked about, in the order things happened */
  typedAt: number;
  askedAt: number;
  /** the page's address before it began */
  before?: string;
  done: boolean;
}

const privateBox = (b: FocusedBox) => b.secret || namesSecret(b.name ?? "");
/** A box inspect found that's private by what it is or what it says. */
const privateElement = (e: PageElement) => !!e.secret || (!NOT_BOXES.test(e.role) && (namesSecret(e.name) || namesSecret(e.selector ?? "")));
/** A name, unless it holds a secret. */
const safeName = (name: string) => (holdsSecret(name) || /^\d{6}$/.test(name.trim()) ? "" : name.slice(0, 200));
const fromBox = (b: FocusedBox): PageElement => ({ url: screenUrl(b.url) ?? "", ...(b.title && !holdsSecret(b.title) ? { title: b.title.slice(0, 300) } : {}), role: b.role.slice(0, 40), name: safeName(b.name ?? "") });
/**
 * What inspect found, without anything that could be what's in a box: a computer names a box after
 * its content when nothing else names it, so a box keeps its name only when the name says it's
 * private. Its label comes from asking once something is typed into it.
 */
const fromElement = (e: PageElement): PageElement => ({
  url: screenUrl(e.url) ?? "",
  ...(e.title && !holdsSecret(e.title) ? { title: e.title.slice(0, 300) } : {}),
  role: e.role.slice(0, 40),
  name: BOXES.test(e.role) && !namesSecret(e.name) ? "" : safeName(e.name),
  ...(e.selector ? { selector: e.selector.slice(0, 300) } : {}),
});

/** The answer, or a failure when none comes: one that's lost mustn't keep the recording waiting. */
function within<T>(ask: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no answer")), ANSWER_MS);
    ask().then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export function teachRecorder(sources: TeachSources, onCount?: (steps: number) => void, onChange?: () => void): TeachRecorder {
  const now = sources.now ?? (() => Date.now());
  const start = now();
  const steps: TeachStep[] = [];
  const runs: Run[] = [];
  /** everything asked, to wait for */
  const waiting: Promise<void>[] = [];
  /** when each step's picture was taken, or would have been */
  const shots = new Map<TeachStep, number>();
  /** the addresses answers have shown: when each was asked for and when it was known */
  const seen: { asked: number; known: number; url: string }[] = [];
  /** orders what was typed, pictured, asked and answered */
  let order = 0;
  /** counts whatever may have moved the focus: an answer asked before one may be about another box */
  let moves = 0;
  let box: Box = { secret: false };
  let run: Run | null = null;
  let pause: ReturnType<typeof setTimeout> | undefined;
  /** when typing last began: text that arrives long after has already paused */
  let typingAt = 0;
  /** false once a computer didn't answer: it isn't asked again */
  let asking = true;
  let pictures = 0;
  let screen: ScreenSize | undefined;
  let stopped = false;
  /** when it was paused (null: it isn't), and how long pauses have taken */
  let pausedAt: number | null = null;
  let away = 0;

  const elapsed = () => (pausedAt ?? now()) - start - away;
  const full = () => steps.length >= MAX_TAUGHT_STEPS;
  /** whether what's done now becomes a step */
  const recording = () => pausedAt === null && !full();
  const changed = () => {
    if (!stopped) onChange?.();
  };
  const push = (step: TeachStep) => {
    steps.push(step);
    onCount?.(steps.length);
    changed();
  };
  const saw = (asked: number, address: string) => {
    const url = screenUrl(address);
    if (url) seen.push({ asked, known: ++order, url });
  };

  /** The address of the page a private box was on, when the computer gives any. */
  const addressOf = (r: Run) => {
    const own = r.answers.filter((a) => !a.stale);
    const url = (own.find((a) => privateBox(a.box)) ?? own[0])?.box.url ?? r.box.element?.url ?? r.before ?? r.answers[0]?.box.url;
    return url ? screenUrl(url) : undefined;
  };

  /**
   * Whether the picture taken at `at` may still show what went into a private box: until the page is
   * another one, or, where there are no addresses to go by, in the next picture after it.
   */
  const shows = (at: number) =>
    runs.some((r) => {
      if (!r.private || r.typedAt > at) return false;
      const url = addressOf(r);
      if (url) return !seen.some((s) => s.asked > r.typedAt && s.known < at && s.url !== url);
      return [...shots.values()].find((t) => t > r.typedAt) === at;
    });

  const snap = (step: TeachStep) => {
    const at = ++order;
    shots.set(step, at);
    if (pictures >= MAX_PICTURES || shows(at)) return;
    const picture = sources.picture();
    if (!picture) return;
    step.picture = picture;
    pictures++;
  };

  const keepPrivate = (r: Run) => {
    r.done = r.private = true;
    r.text = r.kept = "";
    if (r.step) r.step.secret = true;
    r.box.secret = true;
    changed();
  };
  const keep = (r: Run) => {
    r.done = true;
    if (r.step) r.step.text = r.kept;
    r.text = r.kept = "";
    changed();
  };

  /** Decides what to keep of a run, as soon as enough is known. */
  const settle = (r: Run) => {
    if (r.done || stopped) return;
    // a late answer that names a private box counts against the typing too
    if (r.box.secret || r.answers.some((a) => privateBox(a.box)) || holdsSecret(r.text) || holdsSecret(r.kept)) return keepPrivate(r);
    if (r.open || r.pending || r.box.looking) return;
    const known = [...r.answers].reverse().find((a) => !a.stale && a.box.role !== "document")?.box;
    // a box with a label speaks for itself; otherwise the words do, and one word after Tab, then Enter, is a sign-in
    if (known?.name) return keep(r);
    const oneWord = (t: string) => /^\S+$/.test(t);
    if (looksPrivate(r.text) || looksPrivate(r.kept) || (r.box.by === "tab" && r.enter && (oneWord(r.text) || oneWord(r.kept)))) return keepPrivate(r);
    keep(r);
  };

  const ask = (r: Run) => {
    if (!asking) return;
    const asked = ++order;
    const before = moves;
    r.askedAt = asked;
    r.pending++;
    waiting.push(
      within(() => sources.focused())
        .then(
          (found) => {
            if (!found || stopped) return;
            const stale = moves !== before;
            r.answers.push({ box: found, stale });
            if (!stale && privateBox(found)) r.box.element = fromBox(found);
            saw(asked, found.url);
          },
          () => void (asking = false),
        )
        .then(() => {
          r.pending--;
          settle(r);
        }),
    );
  };

  /** Something going into `into` from `at` on. */
  const fill = (into: Box, at: number, step?: TeachStep, open = !!step): Run => {
    const r: Run = { step, box: into, text: "", kept: "", open, answers: [], pending: 0, typedAt: at, askedAt: 0, before: seen.at(-1)?.url, done: false };
    runs.push(r);
    if (into.secret) keepPrivate(r);
    return r;
  };

  const begin = (at: number): Run => {
    // not recording: it's still followed, so a private box shows no later picture
    const step: TeachStep | undefined = recording() ? { at, kind: "type" } : undefined;
    const r = fill(box, ++order, step, true);
    run = r;
    if (step) push(step);
    // even where it's already private: the answer has the box's label, never what's in it
    ask(r);
    return r;
  };

  /** Closes a run while the focus hasn't moved from it, so where it went can be asked once more. */
  const close = (r: Run) => {
    if (!r.done && r.askedAt < r.typedAt) ask(r);
    r.open = false;
    settle(r);
  };

  /** What was typed so far is one step, and answers still on their way may be about another box. */
  const leave = (enter?: boolean) => {
    moves++;
    clearTimeout(pause);
    const r = run;
    run = null;
    if (!r) return;
    r.open = false;
    r.enter = enter;
    settle(r);
  };

  const typed = (text: string, at: number) => {
    clearTimeout(pause);
    const r = run ?? begin(at);
    r.typedAt = ++order;
    if (!r.done) {
      r.text += text;
      if (r.step && pausedAt === null) r.kept += text;
    }
    settle(r);
    if (r.done) return;
    const again = () => {
      if (!r.done && r.askedAt < r.typedAt) ask(r);
    };
    // a live screen holds what's typed until it's quiet: then there's nothing to wait for
    if (now() - typingAt >= PAUSE_MS) again();
    else pause = setTimeout(again, PAUSE_MS);
  };

  const key = (keys: string, at: number) => {
    if (LOCK_KEYS.test(keys)) return;
    // Backspace takes back the last character of what's kept
    if (/^(shift\+)?Backspace$/.test(keys) && run) {
      if (!run.done) {
        run.text = [...run.text].slice(0, -1).join("");
        if (pausedAt === null) run.kept = [...run.kept].slice(0, -1).join("");
      }
      typingAt = now();
      return typed("", at);
    }
    const step: TeachStep | undefined = recording() ? { at, kind: "key", keys } : undefined;
    if (step && keys === "Enter") snap(step);
    leave(/(^|\+)Enter$/.test(keys));
    if (step) push(step);
    if (!EDITING.test(keys)) box = { secret: false, by: /(^|\+)Tab$/.test(keys) ? "tab" : "other" };
    if (!PASTE.test(keys)) return;
    const r = fill(box, ++order);
    if (r.done) return;
    ask(r);
    settle(r);
  };

  const pointer = (i: ScreenInput, at: number) => {
    leave();
    const here: Box = (box = { secret: false, by: "click" });
    const step: TeachStep | undefined = recording() ? { ...i, at } : undefined;
    if (step) {
      snap(step);
      push(step);
    }
    if (i.kind === "drag" || i.x === undefined || i.y === undefined || !sources.inspect) return;
    const { x, y } = i;
    const asked = ++order;
    here.click = step;
    here.looking = true;
    waiting.push(
      within(() => sources.inspect!(x, y))
        .then(
          (found) => {
            if (!found || stopped) return;
            const element = fromElement(found);
            if (step) step.element = element;
            here.element ??= element;
            saw(asked, found.url);
            if (!privateElement(found)) return;
            here.secret = true;
            fill(here, asked);
          },
          () => {},
        )
        .then(() => {
          here.looking = false;
          runs.filter((r) => r.box === here).forEach(settle);
          changed();
        }),
    );
  };

  /** The box a run went into, as far as it's known. */
  const elementOf = (r: Run): PageElement | undefined => {
    const own = r.answers.filter((a) => !a.stale && a.box.role !== "document").reverse();
    const found = (r.private && own.find((a) => privateBox(a.box))) || own[0];
    return found ? fromBox(found.box) : r.private ? r.box.element : undefined;
  };

  /** The box each step went into, and the label of a box clicked into and then typed in. */
  const label = (r: Run) => {
    if (!r.step) return;
    const element = elementOf(r);
    if (element) r.step.element = element;
    const clicked = r.box.click?.element;
    if (clicked && !clicked.name && BOXES.test(clicked.role) && element?.name && runs.find((o) => o.box === r.box && o.step && steps.includes(o.step)) === r) r.box.click!.element = { ...clicked, name: element.name };
  };

  return {
    input(i) {
      if (stopped) return;
      const at = elapsed();
      if (i.x !== undefined) screen = sources.size() ?? screen;
      if (i.kind === "type") typed(i.text ?? "", at);
      else if (i.kind === "key") key(i.keys ?? "", at);
      else if (i.kind === "scroll" || i.kind === "note") {
        // turning the wheel on is one step, not one for every notch
        const last = steps.at(-1);
        if (recording() && !(i.kind === "scroll" && last?.kind === "scroll" && last.direction === i.direction)) push({ ...i, at });
      } else pointer(i, at);
    },
    typing() {
      if (stopped) return;
      clearTimeout(pause);
      typingAt = now();
      if (!run) begin(elapsed());
    },
    press() {
      if (stopped) return;
      leave();
      box = { secret: false, by: "other" };
    },
    pause() {
      if (stopped || pausedAt !== null) return;
      pausedAt = now();
      changed();
    },
    resume() {
      if (stopped || pausedAt === null) return;
      // a box begun while paused starts a step of its own from here
      if (run && !run.step) {
        const r = run;
        run = null;
        close(r);
      }
      away += now() - pausedAt;
      pausedAt = null;
      changed();
    },
    undo() {
      const step = stopped ? undefined : steps.pop();
      if (!step) return;
      if (step.picture) pictures--;
      // typing still going into it: its words are forgotten, but whether its box was private isn't
      const r = run;
      if (r && r.step === step) {
        clearTimeout(pause);
        run = null;
        close(r);
      }
      onCount?.(steps.length);
      changed();
    },
    important() {
      const step = [...steps].reverse().find((s) => s.kind !== "note" && s.kind !== "say");
      if (stopped || !step) return;
      if (step.important) delete step.important;
      else step.important = true;
      changed();
    },
    note(text) {
      const words = text.trim();
      if (stopped || !words || full() || holdsSecret(words)) return false;
      push({ at: elapsed(), kind: "note", text: words });
      return true;
    },
    say(text) {
      const words = text.trim();
      if (stopped || !words || !recording()) return;
      push({ at: elapsed(), kind: "say", ...(holdsSecret(words) ? { secret: true } : { text: words }) });
    },
    elapsed,
    state() {
      const step = steps.at(-1);
      let last: TeachState["last"] = null;
      if (step) {
        const r = step.kind === "type" ? runs.find((o) => o.step === step) : undefined;
        // what's typed is never shown before it's known whether it may be kept
        const element = r?.done ? elementOf(r) : undefined;
        last = r && !r.done ? { step: { at: step.at, kind: "type" }, typing: true } : { step: element ? { ...step, element } : { ...step }, typing: false };
      }
      const mark = [...steps].reverse().find((s) => s.kind !== "note" && s.kind !== "say");
      return { steps: steps.length, last, markable: !!mark, marked: !!mark?.important, full: full(), paused: pausedAt !== null };
    },
    async finish() {
      clearTimeout(pause);
      const r = run;
      if (r && !stopped) {
        run = null;
        close(r);
      }
      await Promise.all(waiting);
      runs.forEach(label);
      const out = steps.flatMap((s): TeachStep[] => {
        const { picture, ...step } = s;
        const at = shots.get(s);
        const sent: TeachStep = picture && at !== undefined && !shows(at) ? { ...step, picture } : step;
        if (sent.kind !== "type" || sent.secret) return [sent];
        const text = sent.text ?? "";
        return Array.from({ length: Math.ceil(text.length / MAX_TEXT) }, (_, n) => ({ ...sent, text: text.slice(n * MAX_TEXT, (n + 1) * MAX_TEXT) }));
      });
      return { steps: out, ...(screen ? { screen } : {}) };
    },
    stop() {
      stopped = true;
      clearTimeout(pause);
      run = null;
      for (const r of runs) r.text = r.kept = "";
      steps.length = runs.length = waiting.length = seen.length = 0;
      shots.clear();
    },
  };
}
