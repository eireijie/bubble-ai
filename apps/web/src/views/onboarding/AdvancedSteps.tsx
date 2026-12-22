import type { ReactNode } from "react";
import { Check, CircleAlert, Loader2, TriangleAlert } from "lucide-react";
import type { AccessLevel } from "@bubble-ai/core";
import { cx } from "../../components/ui.tsx";
import { BubbleSlot } from "./Stage.tsx";
import type { SetupWhere } from "./BubbleSetup.tsx";

/**
 * Advanced's own pages (2026-12-20 canvas "Advanced onboarding"): where the agent works, and what it
 * may do without asking. Simple skips both and keeps the defaults (shared desktop, edit files).
 */

/** One choice: a small picture of it on the left, its name and one line on the right. */
function Choice({ on, onClick, title, sub, art, disabled }: { on: boolean; onClick: () => void; title: string; sub: string; art: ReactNode; disabled?: boolean }) {
  return (
    <button type="button" role="radio" aria-checked={on} disabled={disabled} onClick={onClick} className={cx("ob-tile flex w-full items-center gap-3.5 p-2.5 pr-4", disabled && "opacity-45")}>
      <span className="adv-art" aria-hidden>
        {art}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold">{title}</span>
        <span className="mt-0.5 block text-[13px] leading-[17px] text-muted">{sub}</span>
      </span>
    </button>
  );
}

/** The shared-desktop, my-computer and no-screen loops from the old "Where" tiles, drawn small. */
const SHARED = (
  <span className="ob-demo ob-demo-shared">
    <span className="box" />
    {[1, 2, 3].map((i) => (
      <span key={i} className={`scr s${i}`}>
        <i className="l1" />
        <i className="l2" />
        <i className="l3" />
      </span>
    ))}
    {[1, 2, 3].map((i) => (
      <span key={i} className={`ag a${i}`} />
    ))}
  </span>
);
const MINE = (
  <span className="ob-demo ob-demo-mine">
    <span className="mon">
      <span className="bar" />
      <span className="win" />
      <svg className="cur" viewBox="0 0 14 18">
        <path d="M1 1l11 9H7l3 6-2 1-3-6-4 4z" fill="var(--ink)" stroke="var(--panel)" strokeWidth="1" />
      </svg>
    </span>
  </span>
);
const NONE = (
  <span className="ob-demo ob-demo-none">
    <span className="msg m1" />
    <span className="msg me m2" />
    <span className="sh">
      <i />
      <i />
    </span>
  </span>
);

/** "Where should it work?": its own screen on the shared desktop, this computer, or none. */
export function WhereStep({ name, where, onWhere, device, onNext, busy }: { name: string; where: SetupWhere; onWhere: (w: SetupWhere) => void; /** the computer the person is on, when agents can run on it */ device: string | null; onNext: () => void; busy?: boolean }) {
  return (
    <div className="flex w-full max-w-[460px] flex-col items-center">
      <BubbleSlot size={64} />
      <h1 className="ob-title mt-4">Where should {name} work?</h1>
      <p className="ob-sub">You can move it later.</p>
      <div role="radiogroup" aria-label="Where it works" className="mt-7 flex w-full flex-col gap-2.5">
        <Choice on={where === "shared"} onClick={() => onWhere("shared")} title="Shared desktop" sub="Its own screen on one computer your agents share. Starts when needed." art={SHARED} />
        {device ? <Choice on={where === "device"} onClick={() => onWhere("device")} title={device} sub="Works right on this computer, with your apps and files. Only while it's on." art={MINE} /> : null}
        <Choice on={where === "none"} onClick={() => onWhere("none")} title="No screen" sub="Chat, files and connected apps only." art={NONE} />
      </div>
      <button type="button" onClick={onNext} disabled={busy} className="ob-primary mt-9 w-full max-w-[280px]">
        {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
        Continue
      </button>
    </div>
  );
}

const LEVELS: { id: AccessLevel; label: string }[] = [
  { id: "read-only", label: "Look only" },
  { id: "edit", label: "Edit files" },
  { id: "full", label: "Full Access" },
];

/** What each level does on its own (yes) and what it still asks about (no). */
const DOES: Record<AccessLevel, { yes: string[]; no: string[] }> = {
  "read-only": { yes: ["Reads files, browses, uses your connected apps"], no: ["Asks before changing any file", "Asks before running commands"] },
  edit: { yes: ["Reads files, browses, uses your connected apps", "Writes and edits files in its own folder"], no: ["Asks before installing or deleting"] },
  full: { yes: ["Reads files, browses, uses your connected apps", "Changes any file, runs any command"], no: ["Only where the computer allows full access"] },
};

/** "What can it do alone?": its access level, each shown as what it does and what asking looks like. */
export function CanStep({ name, access, onAccess, onNext, busy }: { name: string; access: AccessLevel; onAccess: (a: AccessLevel) => void; onNext: () => void; busy?: boolean }) {
  const does = DOES[access];
  return (
    <div className="flex w-full max-w-[440px] flex-col items-center">
      <BubbleSlot size={64} />
      <h1 className="ob-title mt-4">What can {name} do alone?</h1>
      <p className="ob-sub">Anything past this, it asks you first.</p>
      <div role="radiogroup" aria-label={`What ${name} can do alone`} className="adv-seg mt-7 grid w-full grid-cols-3 gap-0.5 p-[3px]">
        {LEVELS.map((l) => (
          <button key={l.id} type="button" role="radio" aria-checked={access === l.id} onClick={() => onAccess(l.id)} className={l.id === "full" ? "adv-seg-full" : undefined}>
            {l.label}
          </button>
        ))}
      </div>
      <ul className="adv-does mt-3 flex w-full flex-col gap-2 px-4 py-3.5 text-[13.5px] leading-[18px]">
        {does.yes.map((t) => (
          <li key={t} className="flex items-center gap-2.5">
            <Check size={15} strokeWidth={2.4} className="shrink-0 text-wisp" aria-hidden />
            {t}
          </li>
        ))}
        {does.no.map((t) => (
          <li key={t} className="flex items-center gap-2.5 text-muted">
            <CircleAlert size={15} strokeWidth={1.8} className="shrink-0 text-faint" aria-hidden />
            {t}
          </li>
        ))}
      </ul>
      {access === "full" ? (
        <div role="alert" className="adv-warn mt-5 flex w-full gap-3 px-4 py-3.5">
          <TriangleAlert size={18} strokeWidth={2} className="mt-px shrink-0" aria-hidden />
          <div>
            <p className="text-[14px] font-semibold">Full Access</p>
            <p className="mt-1 text-[13px] leading-[18px]">{name} can change or delete any file and run any command without asking you first. What it does can't always be undone.</p>
          </div>
        </div>
      ) : (
        <>
          <p className="mt-5 mb-2 self-start text-[12px] text-muted">When it asks</p>
          <div className="adv-ask w-full px-3.5 py-3" aria-hidden>
            <p className="text-[13.5px]">{name} wants to run</p>
            <code className="mt-1.5 block rounded-[6px] px-2.5 py-[7px] text-[12.5px]">{access === "read-only" ? "mkdir trip-plans" : "brew install ffmpeg"}</code>
            <span className="mt-2.5 flex gap-2">
              <span className="adv-ask-yes">Allow</span>
              <span className="adv-ask-no">Not now</span>
            </span>
          </div>
        </>
      )}
      <button type="button" onClick={onNext} disabled={busy} className="ob-primary mt-8 w-full max-w-[280px]">
        {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
        {access === "full" ? "Continue with Full Access" : "Continue"}
      </button>
    </div>
  );
}
