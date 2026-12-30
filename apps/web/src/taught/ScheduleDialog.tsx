import { useState } from "react";
import { scheduleReview, type TaskPlan, type TaughtTaskView } from "@bubble-ai/core";
import { AppWindow, CalendarClock, Check, ChevronDown, Flag, Hand, History, Table2, X, Zap } from "lucide-react";
import { WEEKDAYS, datesFor, firstChoice, myTimezone, oftenLabel, oftenValue, ordinal, readChoice, skipsMonths, timeWords, withOften, writeChoice, zoneWords, type Choice } from "./scheduleChoice.ts";
import { Sheet } from "./Sheet.tsx";
import { lastTryWords, olderRuns, scheduleBlock } from "./status.ts";
import { ValueField } from "./ValueField.tsx";

/** "Safari and Numbers", "A, B and C". */
export const andList = (list: string[]) => (list.length < 2 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);

/**
 * "Look it over first": what it opens, changes and stops to ask about, how the last try went, and when
 * it runs. Turning it on schedules exactly the version on the page.
 */
export function ScheduleDialog({ view, plan, draft, clock, onTurnOn, onTurnOff, onClose }: {
  view: TaughtTaskView;
  plan: TaskPlan;
  draft: TaskPlan | null;
  clock: "auto" | "12h" | "24h";
  /** null when it's done; else why not */
  onTurnOn(schedule: string, timezone: string, inputs: Record<string, string>): Promise<string | null>;
  onTurnOff(): Promise<string | null>;
  onClose(): void;
}) {
  const now = view.schedule;
  const [choice, setChoice] = useState<Choice>(() => (now ? readChoice(now.schedule) : firstChoice(plan)));
  const [zone, setZone] = useState(() => now?.timezone ?? myTimezone());
  const [values, setValues] = useState<Record<string, string>>(() => ({ ...now?.inputs }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cron = writeChoice(choice);
  const review = scheduleReview(plan, cron, zone);
  const block = scheduleBlock(view, plan);
  const missing = plan.inputs.filter((i) => !i.usual?.trim());
  const last = lastTryWords(view, draft, new Date(), clock);
  const on = !!now?.enabled;
  const older = olderRuns(view, draft);
  const differs = !on || older || cron !== now!.schedule || zone !== now!.timezone || missing.some((i) => (values[i.key] ?? "").trim() !== (now!.inputs[i.key] ?? ""));
  const ready = !block && missing.every((i) => values[i.key]?.trim()) && !busy;

  // picking a time or a day means their own time zone
  const pick = (next: Choice) => {
    setChoice(next);
    setZone(myTimezone());
  };
  const at = choice.every === "other" ? 0 : choice.hour * 60 + choice.minute;
  const times = [...new Set([...Array.from({ length: 48 }, (_, i) => i * 30), at])].sort((a, b) => a - b);

  const run = async (action: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    const why = await action();
    setBusy(false);
    if (why === null) onClose();
    else setError(why);
  };
  const turnOn = () => {
    const given = Object.fromEntries(missing.map((i) => [i.key, values[i.key].trim()]));
    void run(() => onTurnOn(cron, zone, given));
  };

  const fact = (icon: React.ReactNode, name: string, value: React.ReactNode, tone?: "ok" | "bad") => (
    <li className="tt-fact">
      <span className={tone ? `tt-ic is-${tone}` : "tt-ic"}>{icon}</span>
      <span className="tt-k">{name}</span>
      <span className="tt-fv">{value}</span>
    </li>
  );
  return (
    <Sheet title="Look it over first" width="wide" onClose={onClose}>
      <ul className="tt-facts">
        {fact(<AppWindow size={17} strokeWidth={1.8} aria-hidden />, "Opens", andList(review.opens) || "Nothing else")}
        {fact(<Table2 size={17} strokeWidth={1.8} aria-hidden />, "Changes", review.changes.length ? review.changes.join("; ") : "Nothing that can't be undone")}
        {fact(<Hand size={17} strokeWidth={1.8} aria-hidden />, "Asks you", review.asks.length ? review.asks.map((a) => <span key={a} className="block">{a}</span>) : "Never")}
        {review.faster.length > 0 && fact(<Zap size={17} strokeWidth={1.8} aria-hidden />, "Faster", review.faster.map((f) => <span key={f} className="block">{f}</span>))}
        {review.atEnd && fact(<Flag size={17} strokeWidth={1.8} aria-hidden />, "At the end", review.atEnd)}
        {fact(
          last.tone === "ok" ? <Check size={17} strokeWidth={2.4} aria-hidden /> : last.tone === "bad" ? <X size={17} strokeWidth={2.4} aria-hidden /> : <History size={17} strokeWidth={1.8} aria-hidden />,
          "Last try",
          last.text,
          last.tone,
        )}
      </ul>
      <ul className="tt-facts">
        <li className="tt-fact" style={{ minHeight: 52 }}>
          <span className="tt-ic">
            <CalendarClock size={17} strokeWidth={1.8} aria-hidden />
          </span>
          <span className="tt-k">Runs</span>
          <div className="tt-runs">
            <span className="tt-select">
              <select
                className="tt-sel"
                aria-label="How often"
                value={oftenValue(choice)}
                onChange={(e) => {
                  if (e.target.value === "other" && now) {
                    setChoice(readChoice(now.schedule));
                    setZone(now.timezone);
                  } else pick(withOften(choice, e.target.value));
                }}
              >
                {now && readChoice(now.schedule).every === "other" && <option value="other">{oftenLabel(readChoice(now.schedule))}</option>}
                <option value="day">Every day</option>
                <option value="weekday">Every weekday</option>
                <optgroup label="Each week on">
                  {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                    <option key={d} value={`week:${d}`}>
                      Every {WEEKDAYS[d]}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Each month on the">
                  {datesFor(now ? (choice.every === "month" ? choice : readChoice(now.schedule)) : choice).map((d) => (
                    <option key={d} value={`month:${d}`}>
                      {ordinal(d)} of each month
                    </option>
                  ))}
                </optgroup>
              </select>
              <ChevronDown size={13} strokeWidth={2} aria-hidden />
            </span>
            {choice.every !== "other" && (
              <span className="tt-select">
                <select className="tt-sel" aria-label="Time" value={at} onChange={(e) => pick({ ...choice, hour: Math.floor(Number(e.target.value) / 60), minute: Number(e.target.value) % 60 })}>
                  {times.map((t) => (
                    <option key={t} value={t}>
                      {timeWords(Math.floor(t / 60), t % 60, clock)}
                    </option>
                  ))}
                </select>
                <ChevronDown size={13} strokeWidth={2} aria-hidden />
              </span>
            )}
            {zone !== myTimezone() && <span className="tt-quiet">{zoneWords(zone)}</span>}
          </div>
        </li>
      </ul>
      {missing.length > 0 && (
        <div className="tt-fields mt-3">
          {missing.map((i) => (
            <ValueField key={i.key} input={i} label={`${i.label} each time`} value={values[i.key] ?? ""} onChange={(v) => setValues((s) => ({ ...s, [i.key]: v }))} />
          ))}
        </div>
      )}
      {older && <p className="tt-quiet mt-3">It still runs the version from before your changes. Press Update to use this one.</p>}
      {choice.every === "month" && skipsMonths(choice) && <p className="tt-quiet mt-3">Months without a {ordinal(choice.date)} are skipped.</p>}
      {block && <p className="tt-quiet mt-3">{block}</p>}
      {error && (
        <p className="tt-error mt-3" role="alert">
          {error}
        </p>
      )}
      <div className="tt-foot is-apart">
        {on && (
          <button type="button" className="kit-pill tt-outline tt-start" disabled={busy} onClick={() => void run(onTurnOff)}>
            Turn off
          </button>
        )}
        {on && !differs ? (
          <button type="button" className="kit-pill is-main" onClick={onClose}>
            Done
          </button>
        ) : (
          <>
            <button type="button" className="kit-pill" onClick={onClose}>
              Not now
            </button>
            <button type="button" className="kit-pill is-main" disabled={!ready} onClick={turnOn}>
              {on ? "Update" : "Turn on"}
            </button>
          </>
        )}
      </div>
    </Sheet>
  );
}
