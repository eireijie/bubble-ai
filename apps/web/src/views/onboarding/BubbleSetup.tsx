import { useLayoutEffect, useRef, useState } from "react";
import { Check, Copy, Loader2, X } from "lucide-react";
import { copyText } from "../../clipboard.ts";
import { ProviderLogo } from "../../components/HarnessLogo.tsx";
import { cx } from "../../components/ui.tsx";
import { agentInstructions } from "../../onboardingV3.ts";
import { BubbleSlot } from "./Stage.tsx";
import type { GhostAppearance } from "@bubble-ai/core";

/**
 * The first run's pages after "Your agent" (2026-11-26 canvas): How it starts (Simple or Advanced,
 * each shown as a small loop of what it's like), then for Advanced, Introduce yourself (board 16b,
 * was Make it yours: what it should help with in the person's own words, anything it should know
 * about them, how it talks and when it checks in). The picks write the person's first message, shown
 * as they'll send it; Send sends exactly that, and the agent suggests which apps to connect
 * (hub setup-picks.ts); there is no Connect page any more.
 * They sit on the one Stage (Stage.tsx); the bubble above each is the stage's own.
 */

export type SetupPath = "advanced" | "simple";

/** "a, b and c" */
export function andList(xs: readonly string[]): string {
  return xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

// --- How it starts -------------------------------------------------------------------------------

/** Simple or Advanced, each shown, not described: a chat that starts right away, or its setup picked first. */
export function StartStep({ name, path, onPath, onNext, busy }: { name: string; path: SetupPath; onPath: (p: SetupPath) => void; onNext: () => void; busy?: boolean }) {
  return (
    <div className="flex w-full max-w-[600px] flex-col items-center">
      <BubbleSlot size={96} />
      <h1 className="ob-title mt-5">How should {name} start?</h1>
      <div role="radiogroup" aria-label="How it starts" className="mt-7 grid w-full grid-cols-1 gap-3 sm:grid-cols-2">
        <button type="button" role="radio" aria-checked={path === "simple"} onClick={() => onPath("simple")} className="ob-tile flex flex-col gap-3 p-3">
          <div className="ob-demo ob-demo-simple" aria-hidden>
            <span className="msg me m1" />
            <span className="msg m2" />
            <span className="msg m3" />
          </div>
          <span className="px-1 pb-1">
            <span className="block text-[15px] font-semibold">Simple</span>
            <span className="block text-[13px] text-muted">Pick an AI, then chat</span>
          </span>
        </button>
        <button type="button" role="radio" aria-checked={path === "advanced"} onClick={() => onPath("advanced")} className="ob-tile flex flex-col gap-3 p-3">
          <div className="ob-demo ob-demo-set" aria-hidden>
            {[
              ["Works on", "Shared desktop"],
              ["Runs in", "Claude Code"],
              ["Can", "Edit files"],
              ["Away", "Tailscale"],
            ].map(([k, v], i) => (
              <span key={k} className={`row r${i + 1}`}>
                <span className="k">{k}</span>
                <span className="v">{v}</span>
              </span>
            ))}
          </div>
          <span className="px-1 pb-1">
            <span className="block text-[15px] font-semibold">Advanced</span>
            <span className="block text-[13px] text-muted">Choose where it works and what it can do</span>
          </span>
        </button>
      </div>
      <button type="button" onClick={onNext} disabled={busy} className="ob-primary mt-9 w-full max-w-[280px]">
        Continue
      </button>
    </div>
  );
}

// --- This computer ------------------------------------------------------------------------------

/** The hub's names for where an agent works (POST /api/agents/:id/where). Every agent gets the shared desktop now. */
export type SetupWhere = "shared" | "device" | "none";

// --- Introduce yourself -------------------------------------------------------------------------------

export interface SetupGoal {
  id: string;
  /** in the person's own words, as they'd say it */
  label: string;
  /** the same, as it reads after "I'd like help with:" */
  want: string;
  /** a 24×24 line-icon path */
  icon: string;
}

export const SETUP_GOALS: SetupGoal[] = [
  { id: "days", label: "Keep my days on track", want: "keeping my days on track", icon: "M5 5h14v15H5zM5 10h14M9 3v4M15 3v4" },
  { id: "msgs", label: "Stay on top of my messages", want: "staying on top of my messages", icon: "M4 6h16v12H4zM4 7l8 6 8-6" },
  { id: "people", label: "Remember the people I care about", want: "remembering the people I care about", icon: "M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z" },
  { id: "plans", label: "Plan trips and weekends", want: "planning trips and weekends", icon: "M12 21s-6-5.6-6-11a6 6 0 0 1 12 0c0 5.4-6 11-6 11zM12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z" },
  { id: "money", label: "Keep an eye on money and bills", want: "keeping an eye on money and bills", icon: "M3 7h18v12H3zM3 11h18M16 15h2" },
  { id: "health", label: "Help me stay healthy", want: "staying healthy", icon: "M3 12h4l3-7 4 14 3-7h4" },
  { id: "business", label: "Help run my business", want: "running my business", icon: "M4 9l1-5h14l1 5M4 9v11h16V9M4 9h16M9 20v-6h6v6" },
  { id: "learn", label: "Help me learn and build things", want: "learning and building things", icon: "M2 5h6a4 4 0 0 1 4 4v11a3 3 0 0 0-3-3H2zM22 5h-6a4 4 0 0 0-4 4v11a3 3 0 0 1 3-3h7z" },
];

export type Talk = "short" | "friendly" | "thorough";
export type CheckIn = "morning" | "evening" | "needed";
const TALK: { id: Talk; label: string }[] = [
  { id: "short", label: "Short" },
  { id: "friendly", label: "Friendly" },
  { id: "thorough", label: "Thorough" },
];
const WHEN: { id: CheckIn; label: string }[] = [
  { id: "morning", label: "Each morning" },
  { id: "evening", label: "Each evening" },
  { id: "needed", label: "Only when it matters" },
];

/** The person's first name, for their first message. */
export const firstName = (person: string) => person.trim().split(/\s+/)[0] ?? "";

const picked = (goals: readonly string[]) => SETUP_GOALS.filter((g) => goals.includes(g.id));

/** About you, in your words: who you are, what you do, what you want. (A plain string is the older single "About me".) */
export type About = { who: string; work: string; goal: string };
export const NO_ABOUT: About = { who: "", work: "", goal: "" };
const tidy = (t: string) => t.trim().replace(/\s+/g, " ").replace(/[.\s]+$/, "");
/** About you as sentences: "About me: …. What I do: …. What I'm working toward: …." */
export function aboutText(about: About | string): string {
  if (typeof about === "string") return tidy(about) ? `About me: ${tidy(about)}.` : "";
  return [
    tidy(about.who) && `About me: ${tidy(about.who)}.`,
    tidy(about.work) && `What I do: ${tidy(about.work)}.`,
    tidy(about.goal) && `What I'm working toward: ${tidy(about.goal)}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** What you'd like help with and about you, in plain words: the middle of your first message. */
export function picksMessage(goals: readonly string[], about: About | string): string {
  const want = picked(goals).map((g) => g.want);
  return [want.length ? `I'd like help ${andList(want)}.` : "I'm not sure yet what I'd like help with.", aboutText(about)].filter(Boolean).join(" ");
}

const TALK_LINE: Record<Talk, string> = { short: "Keep it short", friendly: "Keep it friendly", thorough: "Be thorough" };
const WHEN_LINE: Record<CheckIn, string> = { morning: "check in each morning", evening: "check in each evening", needed: "only check in when it matters" };

/**
 * Your first message to the agent, written from the picks (board 16b), and exactly what is sent:
 * "Hi Juno, I'm Sam. I'd like help keeping my days on track. About me: … Keep it friendly, and check in each morning."
 */
export function introMessage(name: string, person: string, goals: readonly string[], about: About | string, talk: Talk, when: CheckIn): string {
  const first = firstName(person);
  const hi = `Hi ${name}${first ? `, I'm ${first}` : ""}.`;
  return [hi, picksMessage(goals, about), `${TALK_LINE[talk]}, and ${WHEN_LINE[when]}.`].join(" ").slice(0, 2000);
}

/** The agent's instructions from Introduce yourself: the usual start, what it helps with, about the person, how it talks, when it checks in. */
export function yoursInstructions(name: string, person: string, goals: readonly string[], talk: Talk, when: CheckIn, about: About | string = ""): string {
  const who = firstName(person) || "them";
  const base = agentInstructions(name, person, "", [], picked(goals).map((g) => g.want).join(", "));
  const known = aboutText(about).slice(0, 900);
  const me = known ? `About ${who}, in their words: "${known}"` : "";
  const style = { short: "Keep messages short: one or two lines.", friendly: "Be warm and friendly, with enough detail to act on.", thorough: "Give full detail, and say what you've already done." }[talk];
  const check = { morning: `Each morning, message ${who} with what needs them.`, evening: `Each evening, message ${who} with what happened and what needs them.`, needed: `Only message ${who} when something matters.` }[when];
  return [base, me, style, check].filter(Boolean).join(" ");
}

/** "Hi Larry, I'm Sam." then what you wrote, as one message: exactly what Introduce yourself sends. */
export function helloMessage(name: string, person: string, about: string, broughtIn = false): string {
  const first = firstName(person);
  const said = about.trim();
  const more = broughtIn ? "I also brought in what my other AI knows about me; it's in your memory." : "";
  // they already said who they are ("I'm Maya. I run…"): not twice
  const introduced = !!first && new RegExp(`\\b(i['’]?m|i am|my name is|my name['’]s|it['’]?s|this is|call me)\\s+${first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(said.slice(0, 80));
  return [`Hi ${name}${first && !introduced ? `, I'm ${first}` : ""}.`, said, more].filter(Boolean).join(" ").slice(0, 2000);
}

/** What you ask your old AI for: everything it knows about you, as plain notes, nothing secret. */
export const BRING_IN_ASK =
  "Write down everything you know about me from our chats and your memory: who I am, my work or businesses, my goals and projects, the people in my life, my routines, the apps and tools I use, and how I like answers. Plain bullet points, under 400 words. Leave out passwords, account numbers and anything secret.";
/** Where to ask it: the question goes in for you where the site allows it. */
const BRING_IN_FROM = [
  { id: "openai", name: "ChatGPT", url: (q: string) => `https://chatgpt.com/?q=${encodeURIComponent(q)}` },
  { id: "anthropic", name: "Claude", url: (q: string) => `https://claude.ai/new?q=${encodeURIComponent(q)}` },
  { id: "google", name: "Gemini", url: () => "https://gemini.google.com/app" },
] as const;
/** The most of it kept: one memory note. */
export const BRING_IN_MAX = 4000;

/** Bring in what your AI knows: ask it (the question is copied and opened there), paste its answer back. */
function BringIn({ known, onKnown, onClose }: { known: string; onKnown: (k: string) => void; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = () => void copyText(BRING_IN_ASK).then(() => setCopied(true));
  return (
    <div className="ob-bringin mt-3 w-full rounded-[18px] border border-line p-3.5">
      <div className="flex items-center justify-between">
        <span className="text-[13.5px] font-medium text-ink">Ask your AI</span>
        <button type="button" onClick={onClose} aria-label="Close" className="grid size-7 place-items-center rounded-full text-muted outline-none hover:text-ink focus-visible:bg-ink/[0.06]">
          <X size={15} aria-hidden />
        </button>
      </div>
      <div className="mt-2 grid grid-cols-3 gap-2">
        {BRING_IN_FROM.map((a) => (
          <a key={a.id} href={a.url(BRING_IN_ASK)} target="_blank" rel="noreferrer" onClick={copy} className="flex h-10 items-center justify-center gap-2 rounded-xl bg-ink/[0.05] text-[13.5px] text-ink outline-none hover:bg-ink/[0.09] focus-visible:bg-ink/[0.09]">
            <ProviderLogo provider={a.id} size={16} />
            {a.name}
          </a>
        ))}
      </div>
      <button type="button" onClick={copy} className="mt-2 inline-flex items-center gap-1.5 text-[12.5px] text-muted outline-none hover:text-ink focus-visible:underline">
        {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
        {copied ? "Question copied" : "Copy the question"}
      </button>
      <textarea
        aria-label="Your AI's answer"
        value={known}
        onChange={(e) => onKnown(e.target.value.slice(0, BRING_IN_MAX))}
        rows={4}
        placeholder="Paste its answer here"
        className={cx("ob-answer mt-2.5 block w-full resize-none rounded-[14px] px-3 py-2 text-[13.5px] leading-[1.4] outline-none", known.trim() ? "filled" : "")}
      />
    </div>
  );
}

/** Introduce yourself to {name}: the agent asks about you in one line, you answer in your own words. Nothing else on the page. */
export function YoursStep({ name, about, onAbout, known = "", onKnown, onNext, busy }: { name: string; about: string; onAbout: (a: string) => void; known?: string; onKnown?: (k: string) => void; onNext: () => void; busy?: boolean }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [bringing, setBringing] = useState(!!known.trim());
  // "Not sure what to say?": the agent asks one easy question at a time instead, in the same bubble
  const [easy, setEasy] = useState(-1);
  // the answer grows with what's typed, so the text never runs into its edges; past ~12 lines it scrolls
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
  }, [about, easy]);
  const askEasy = () => {
    setEasy((i) => (i + 1) % EASY.length);
    box.current?.focus();
  };
  return (
    <div className="flex w-full max-w-[480px] flex-col items-center">
      <BubbleSlot size={60} />
      <h1 className="ob-title mt-3">Introduce yourself to {name}</h1>
      <div className="mt-6 w-full">
        <div className="bubble them max-w-[88%]! text-[14.5px] leading-[1.4]!">{easy < 0 ? <>Hi, I'm {name}. Tell me about you: who you are, what you do, and what you want to get done.</> : EASY[easy].ask}</div>
      </div>
      <textarea
        ref={box}
        aria-label={`Your answer to ${name}`}
        value={about}
        onChange={(e) => onAbout(e.target.value)}
        maxLength={1500}
        rows={4}
        placeholder={easy < 0 ? "I'm Sam, a nurse on night shifts in Austin. Training for a half marathon and saving for a trip to Japan." : EASY[easy].example}
        className={cx("ob-answer mt-3 ml-auto block min-h-[86px] w-[88%] resize-none rounded-[18px] px-3.5 py-2.5 text-[14.5px] leading-[1.4] outline-none", about.trim() ? "filled" : "")}
      />
      <div className="mt-2 flex w-full items-center justify-between gap-3">
        {onKnown && !bringing ? (
          <button type="button" onClick={() => setBringing(true)} className="ob-quiet inline-flex items-center gap-1.5 text-[13px] text-muted!">
            <span className="flex -space-x-1" aria-hidden>
              {BRING_IN_FROM.map((a) => (
                <span key={a.id} className="grid size-[18px] place-items-center rounded-full bg-panel ring-2 ring-panel">
                  <ProviderLogo provider={a.id} size={13} />
                </span>
              ))}
            </span>
            Bring in what your AI knows
          </button>
        ) : (
          <span />
        )}
        <button type="button" onClick={askEasy} className="ob-quiet text-[13px] text-muted!">
          {easy < 0 ? "Not sure what to say?" : "Ask me another"}
        </button>
      </div>
      {onKnown && bringing ? <BringIn known={known} onKnown={onKnown} onClose={() => (onKnown(""), setBringing(false))} /> : null}
      <button type="button" onClick={onNext} disabled={busy} className="ob-primary mt-6 w-full max-w-[260px]">
        {busy && <Loader2 size={16} className="animate-spin" aria-hidden />}
        Send to {name}
      </button>
    </div>
  );
}

/** Easy questions the agent asks one at a time when someone doesn't know what to say. */
const EASY = [
  { ask: "Easy one: what does a normal day look like for you?", example: "Classes in the morning, shifts at the café most evenings." },
  { ask: "What's something you keep meaning to do but never get to?", example: "Sorting out my budget, and calling my grandma more." },
  { ask: "Who are the people you'd want me to remember?", example: "My partner Jo, my sister Mia, and my best friend Leo." },
  { ask: "What would make this week go better?", example: "Not forgetting the dentist on Thursday." },
];
