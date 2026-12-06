import { useEffect, useState, type ReactNode } from "react";
import { Check, Loader2 } from "lucide-react";
import type { MacPermission } from "../../desktop.ts";
import { useMacPermissions } from "./DeviceSteps.tsx";
import { BubbleSlot } from "./Stage.tsx";
import { cx } from "../../components/ui.tsx";
import "./access.css";

/**
 * After Allow in the Mac app: macOS's own permissions, one page each with a little working picture of
 * what it's for (2026-12-06, owner, after a checklist: "make each of these settings its own page, and
 * do some sort of animation for it"). Allow asks macOS itself (its prompt, else the real System
 * Settings pane); the page moves on by itself once macOS says yes. Ones already on are skipped.
 * Each is its own slide in the Stage (WelcomeView keeps which), so the bubble travels between them.
 */

const Pointer = () => (
  <svg className="pa-ptr" viewBox="0 0 14 20" aria-hidden>
    <path d="M1 1v15l4-3.6 2.6 6 2.4-1-2.5-5.8H13z" fill="#111" stroke="#fff" strokeWidth="1.3" strokeLinejoin="round" />
  </svg>
);

const PAGES: { id: MacPermission; title: (n: string) => string; words: (n: string) => string; art: (n: string) => ReactNode }[] = [
  {
    id: "screen",
    title: (n) => `Let ${n} see your screen`,
    words: () => "So it can read pages and apps for you.",
    art: (n) => (
      <span className="pa-mon">
        <span className="pa-scr">
          <span className="pa-rec" />
          <span className="pa-ln l1" />
          <span className="pa-ln l2" />
          <span className="pa-ln l3" />
          <span className="pa-ln l4" />
          <span className="pa-scan" />
        </span>
        <span className="pa-stand" />
      </span>
    ),
  },
  {
    id: "accessibility",
    title: (n) => `Let ${n} click and type`,
    words: () => "So it can do tasks in your apps.",
    art: (n) => (
      <span className="pa-card">
        <span className="pa-input">
          <span className="pa-typed">Book a table for two</span>
        </span>
        <span className="pa-go">
          <span className="pa-go-t">Send</span>
          <Check className="pa-go-ok" size={13} strokeWidth={3} aria-hidden />
        </span>
        <span className="pa-move">
          <Pointer />
        </span>
      </span>
    ),
  },
  {
    id: "microphone",
    title: () => "Turn on your microphone",
    words: (n) => `So you can call ${n} and talk.`,
    art: (n) => (
      <span className="pa-mic">
        <span className="pa-ring r1" />
        <span className="pa-ring r2" />
        <svg viewBox="0 0 24 24" className="pa-mic-i" aria-hidden>
          <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
          <path d="M6 11a6 6 0 0012 0M12 17v4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
        <span className="pa-bars">
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <i key={i} style={{ animationDelay: `${[0.1, 0.45, 0.2, 0.6, 0.05, 0.35, 0.25][i]}s`, animationDuration: `${[0.7, 0.9, 0.6, 0.8, 0.75, 0.65, 0.85][i]}s` }} />
          ))}
        </span>
      </span>
    ),
  },
  {
    id: "notifications",
    title: () => "Get notified",
    words: (n) => `When ${n} finishes something or needs you.`,
    art: (n) => (
      <span className="pa-notes">
        <span className="pa-note n1">
          <img src="/icon-192.png" alt="" />
          <span>
            <b>{n}</b>
            Your table is booked for 7pm
          </span>
        </span>
        <span className="pa-note n2">
          <img src="/icon-192.png" alt="" />
          <span>
            <b>{n}</b>
            The report is ready to read
          </span>
        </span>
      </span>
    ),
  },
];

export function MacAccessStep({ name, id, onPage, onDone, busy }: { name: string; id: MacPermission | null; onPage: (id: MacPermission) => void; onDone: () => void; busy?: boolean }) {
  const mac = useMacPermissions(true);
  const granted = (p: MacPermission) => mac?.state?.statuses[p] === "granted";
  const [asking, setAsking] = useState(false);
  /** The next page still off after this one (each is its own slide, so the bubble travels), else done. */
  const next = () => {
    const from = id ? PAGES.findIndex((p) => p.id === id) + 1 : 0;
    const n = PAGES.slice(from).find((p) => !granted(p.id));
    if (n) onPage(n.id);
    else onDone();
  };
  // first: straight to the first one still off (none: on to the next step)
  useEffect(() => {
    if (!id && mac?.state) next();
  }, [id, mac?.state]);
  const ok = !!id && granted(id);
  // macOS said yes: a moment to see the tick, then on
  useEffect(() => {
    if (!ok) return;
    const t = setTimeout(next, 700);
    return () => clearTimeout(t);
  }, [ok, id]);
  const page = PAGES.find((p) => p.id === id);
  if (!page)
    return (
      <div className="flex flex-col items-center">
        <BubbleSlot size={64} />
        <Loader2 size={18} className="mt-10 animate-spin text-muted" aria-hidden />
      </div>
    );
  const allow = async () => {
    setAsking(true);
    await mac?.ask(page.id);
    setAsking(false);
  };
  return (
    <div className="flex w-full max-w-[400px] flex-col items-center">
      <BubbleSlot size={64} />
      <div className={`pa-art mt-4 pa-${page.id}`} aria-hidden>
        {page.art(name)}
        {ok ? (
          <span className="pa-done">
            <Check size={18} strokeWidth={3} />
          </span>
        ) : null}
      </div>
      <h1 className="ob-title mt-8 text-center">{page.title(name)}</h1>
      <p className="mt-2 text-center text-[15px] text-muted">{page.words(name)}</p>
      <span className="mt-6 flex items-center gap-1.5" aria-hidden>
        {PAGES.map((p) => (
          <i key={p.id} className={cx("h-1.5 rounded-full transition-all duration-200", p.id === page.id ? "w-4 bg-ink" : cx("w-1.5", granted(p.id) ? "bg-wisp" : "bg-line2"))} />
        ))}
      </span>
      <button type="button" onClick={() => void allow()} disabled={busy || asking || ok || !mac} data-testid="ob-access-allow" className="ob-primary mt-8 w-full max-w-[280px]">
        {asking ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
        Allow
      </button>
      <button type="button" onClick={next} disabled={busy} data-testid="ob-access-skip" className="mt-3 h-9 px-4 text-[14px] text-muted outline-none hover:text-ink focus-visible:underline">
        Not now
      </button>
    </div>
  );
}

/** For tests: every page's words, in order. */
export const MAC_ACCESS_PAGES = PAGES.map((p) => ({ id: p.id, title: p.title, words: p.words }));
