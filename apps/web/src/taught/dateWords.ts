/**
 * Days as a person says them. "last month", "yesterday", "the 1st" and "next Monday" are kept as the
 * words they typed (the agent reads them as they are, each time it runs); this only says what they
 * mean today, so the field can answer back. Words it can't read are still theirs to use.
 */
export interface DayRange {
  from: Date;
  to: Date;
  unit: "day" | "week" | "month" | "year";
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
/** "nov", "sept" and "november" are all November; -1 when it's no month. */
const monthOf = (word: string) => (word.length < 3 ? -1 : MONTHS.findIndex((m) => m.startsWith(word) || (word === "sept" && m === "september")));
const weekdayOf = (word: string) => (word.length < 3 ? -1 : WEEKDAYS.findIndex((d) => d.startsWith(word)));

const day = (d: Date): DayRange => ({ from: d, to: d, unit: "day" });
const on = (y: number, m: number, d: number) => new Date(y, m, d);
const month = (y: number, m: number): DayRange => ({ from: on(y, m, 1), to: on(y, m + 1, 0), unit: "month" });
/** A week runs Monday to Sunday. */
const week = (d: Date): DayRange => {
  const from = on(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
  return { from, to: on(from.getFullYear(), from.getMonth(), from.getDate() + 6), unit: "week" };
};
const shift = (d: Date, days: number) => on(d.getFullYear(), d.getMonth(), d.getDate() + days);
/** The day of this month, or its last one when the month is shorter. */
const dayOfMonth = (y: number, m: number, d: number) => on(y, m, Math.min(d, on(y, m + 1, 0).getDate()));

export function readDateWords(words: string, today = new Date()): DayRange | null {
  const t = words.toLowerCase().replace(/\s+/g, " ").trim().replace(/^the /, "").replace(/\.$/, "");
  const [y, m] = [today.getFullYear(), today.getMonth()];
  const now = on(y, m, today.getDate());
  if (t === "today" || t === "now") return day(now);
  if (t === "yesterday") return day(shift(now, -1));
  if (t === "tomorrow") return day(shift(now, 1));
  if (t === "day before yesterday") return day(shift(now, -2));
  let r: RegExpExecArray | null;
  if ((r = /^(this|last|previous|next) (week|month|year)$/.exec(t))) {
    const n = r[1] === "this" ? 0 : r[1] === "next" ? 1 : -1;
    if (r[2] === "week") return week(shift(now, 7 * n));
    if (r[2] === "month") return month(y, m + n);
    return { from: on(y + n, 0, 1), to: on(y + n, 11, 31), unit: "year" };
  }
  if ((r = /^(?:(\d{1,3}) (day|week|month)s? ago|in (\d{1,3}) (day|week|month)s?)$/.exec(t))) {
    const n = r[1] ? -Number(r[1]) : Number(r[3]);
    const unit = r[2] ?? r[4];
    return day(unit === "month" ? dayOfMonth(on(y, m + n, 1).getFullYear(), on(y, m + n, 1).getMonth(), now.getDate()) : shift(now, n * (unit === "week" ? 7 : 1)));
  }
  if ((r = /^(?:(next|last|this) )?([a-z]+)$/.exec(t))) {
    const w = weekdayOf(r[2]);
    if (w >= 0) {
      const ahead = (w - now.getDay() + 7) % 7;
      return day(r[1] === "last" ? shift(now, ahead ? ahead - 7 : -7) : shift(now, ahead || (r[1] === "next" ? 7 : 0)));
    }
    const named = monthOf(r[2]);
    // "November" on its own is the last one there was (or this one)
    if (named >= 0 && !r[1]) return month(named > m ? y - 1 : y, named);
    return null;
  }
  if (t === "first of month" || t === "first of the month" || t === "first day of the month") return day(on(y, m, 1));
  if (/^(last day|end) of (the |this )?month$/.test(t)) return day(on(y, m + 1, 0));
  if ((r = /^(\d{1,2})(?:(st|nd|rd|th)(?: of (?:the |this )?month)?| of (?:the |this )?month)$/.exec(t))) {
    const d = Number(r[1]);
    return d >= 1 && d <= 31 ? day(dayOfMonth(y, m, d)) : null;
  }
  if ((r = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t))) return real(Number(r[1]), Number(r[2]) - 1, Number(r[3]));
  if ((r = /^([a-z]+)\.? (\d{4})$/.exec(t)) && monthOf(r[1]) >= 0) return month(Number(r[2]), monthOf(r[1]));
  if ((r = /^([a-z]+)\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?$/.exec(t))) return real(Number(r[3] ?? y), monthOf(r[1]), Number(r[2]));
  if ((r = /^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+)\.?(?:,? (\d{4}))?$/.exec(t))) return real(Number(r[3] ?? y), monthOf(r[2]), Number(r[1]));
  return null;
}

/** That day, or null when there's no such one ("Feb 30", a month that isn't). */
function real(y: number, m: number, d: number): DayRange | null {
  const at = on(y, m, d);
  return m >= 0 && at.getMonth() === m && at.getDate() === d ? day(at) : null;
}

const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-US", o);
const short = (d: Date, year: number) => fmt(d, { month: "short", day: "numeric", ...(d.getFullYear() === year ? {} : { year: "numeric" }) });

/** "Tue, Dec 1", "Dec 14 to 20", "November 2026", "2025". */
export function sayRange(r: DayRange, today = new Date()): string {
  const year = today.getFullYear();
  if (r.unit === "month") return fmt(r.from, { month: "long", year: "numeric" });
  if (r.unit === "year") return String(r.from.getFullYear());
  if (r.unit === "week") return r.from.getMonth() === r.to.getMonth() && r.to.getFullYear() === year ? `${short(r.from, year)} to ${r.to.getDate()}` : `${short(r.from, year)} to ${short(r.to, year)}`;
  return `${fmt(r.from, { weekday: "short" })}, ${short(r.from, year)}`;
}

/** A day picked in the calendar, written as words: "Dec 1, 2026". */
export const dayWords = (d: Date) => fmt(d, { month: "short", day: "numeric", year: "numeric" });

/** The calendar field's own spelling, in this computer's time. */
export const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export function fromIsoDay(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const r = m && real(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return r ? r.from : null;
}

/** When something happened: "today 2:14 PM", "yesterday 9:00 AM", "Dec 3, 2:14 PM". */
export function whenSaid(iso: string, now = new Date(), clock: "auto" | "12h" | "24h" = "auto"): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const time = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", ...(clock === "24h" ? { hourCycle: "h23" } : clock === "12h" ? { hourCycle: "h12" } : {}) });
  const days = Math.round((on(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - on(at.getFullYear(), at.getMonth(), at.getDate()).getTime()) / 86_400_000);
  return days === 0 ? `today ${time}` : days === 1 ? `yesterday ${time}` : `${short(at, now.getFullYear())}, ${time}`;
}
