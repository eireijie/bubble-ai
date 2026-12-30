import { describeCron, type TaskPlan } from "@bubble-ai/core";
import { readCron, writeCron } from "../team/ScheduleForm.tsx";

/**
 * When a task runs, in the choices the page offers: every day, every weekday, each week on a day, each
 * month on a date, at a time. A schedule those can't say (one an agent typed) is "other": shown in
 * words and kept as it is until they pick something else.
 */
export type Choice =
  | { every: "day" | "weekday"; hour: number; minute: number }
  | { every: "week"; day: number; hour: number; minute: number }
  | { every: "month"; date: number; hour: number; minute: number }
  | { every: "other"; cron: string };

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;

export function readChoice(cron: string): Choice {
  const weekdays = /^(\d{1,2}) (\d{1,2}) \* \* 1-5$/.exec(cron.trim());
  if (weekdays) return real({ every: "weekday", minute: Number(weekdays[1]), hour: Number(weekdays[2]) }, cron);
  const c = readCron(cron.trim());
  const at = { hour: c.hour, minute: c.minute };
  if (c.repeat === "daily") return real({ every: "day", ...at }, cron);
  if (c.repeat === "weekly") return real({ every: "week", day: c.day, ...at }, cron);
  if (c.repeat === "monthly") return real({ every: "month", date: c.date, ...at }, cron);
  return { every: "other", cron };
}

/** Out of range is nothing the choices can say. */
function real(c: Exclude<Choice, { every: "other" }>, cron: string): Choice {
  const date = c.every !== "month" || (c.date >= 1 && c.date <= 31);
  return c.hour <= 23 && c.minute <= 59 && date ? c : { every: "other", cron };
}

export function writeChoice(c: Choice): string {
  if (c.every === "other") return c.cron;
  const base = { minute: c.minute, hour: c.hour, day: 1, date: 1 };
  switch (c.every) {
    case "weekday":
      return `${c.minute} ${c.hour} * * 1-5`;
    case "day":
      return writeCron({ ...base, repeat: "daily" });
    case "week":
      return writeCron({ ...base, repeat: "weekly", day: c.day });
    case "month":
      return writeCron({ ...base, repeat: "monthly", date: c.date });
  }
}

/**
 * The dates offered for each month: every month has them. A schedule on a later one (an agent typed it)
 * keeps its own, and says what that means.
 */
export const datesFor = (c: Choice): number[] => [...Array.from({ length: 28 }, (_, i) => i + 1), ...(c.every === "month" && c.date > 28 ? [c.date] : [])];
/** Months without that date are skipped, which nobody expects of "the 31st". */
export const skipsMonths = (c: Choice): boolean => c.every === "month" && c.date > 28;

/** One value for the how-often list: "day", "weekday", "week:1", "month:1", "other". */
export function oftenValue(c: Choice): string {
  switch (c.every) {
    case "week":
      return `week:${c.day}`;
    case "month":
      return `month:${c.date}`;
    default:
      return c.every;
  }
}

export function oftenLabel(c: Choice): string {
  switch (c.every) {
    case "day":
      return "Every day";
    case "weekday":
      return "Every weekday";
    case "week":
      return `Every ${WEEKDAYS[c.day]}`;
    case "month":
      return `${ordinal(c.date)} of each month`;
    case "other":
      return describeCron(c.cron);
  }
}

/** The choice with a new how-often, keeping the time. */
export function withOften(c: Choice, value: string): Choice {
  const at = c.every === "other" ? { hour: 8, minute: 0 } : { hour: c.hour, minute: c.minute };
  const [every, n] = value.split(":");
  if (every === "week") return { every, day: Number(n), ...at };
  if (every === "month") return { every, date: Number(n), ...at };
  return every === "weekday" ? { every, ...at } : { every: "day", ...at };
}

/** "8:00 AM", in the clock they picked. */
export function timeWords(hour: number, minute: number, clock: "auto" | "12h" | "24h" = "auto"): string {
  return new Date(2026, 0, 5, hour, minute).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", ...(clock === "24h" ? { hourCycle: "h23" } : {}) });
}

/** "1st of each month, 8:00 AM". */
export function scheduleWords(cron: string, clock: "auto" | "12h" | "24h" = "auto"): string {
  const c = readChoice(cron);
  return c.every === "other" ? describeCron(cron) : `${oftenLabel(c)}, ${timeWords(c.hour, c.minute, clock)}`;
}

/** Where a new schedule starts, from what changes each time: a month's report runs on the 1st. */
export function firstChoice(plan: Pick<TaskPlan, "inputs" | "name">): Choice {
  const words = [plan.name, ...plan.inputs.flatMap((i) => [i.label, i.usual ?? ""])].join(" ").toLowerCase();
  if (/month/.test(words)) return { every: "month", date: 1, hour: 8, minute: 0 };
  if (/week/.test(words)) return { every: "week", day: 1, hour: 8, minute: 0 };
  return { every: "day", hour: 8, minute: 0 };
}

export const myTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
/** "London time", for a schedule set in another time zone than this one. */
export const zoneWords = (zone: string) => (zone === "UTC" ? "UTC" : `${(zone.split("/").pop() ?? zone).replace(/_/g, " ")} time`);
