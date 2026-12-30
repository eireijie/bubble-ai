import { describe, expect, it, vi } from "vitest";
import { nextRun } from "@bubble-ai/core";
import { firstChoice, oftenLabel, oftenValue, ordinal, readChoice, scheduleWords, withOften, writeChoice, zoneWords, datesFor, skipsMonths } from "./scheduleChoice.ts";
import { sales } from "./testTask.ts";

// team/ScheduleForm.tsx, whose cron reading this shares, draws with the app's theme
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

describe("when it runs", () => {
  it.each([
    ["0 8 * * *", "Every day, 8:00 AM", "day"],
    ["30 17 * * 1-5", "Every weekday, 5:30 PM", "weekday"],
    ["0 9 * * 1", "Every Monday, 9:00 AM", "week:1"],
    ["0 9 * * 7", "Every Sunday, 9:00 AM", "week:0"],
    ["0 8 1 * *", "1st of each month, 8:00 AM", "month:1"],
    ["15 0 23 * *", "23rd of each month, 12:15 AM", "month:23"],
  ])("reads %s", (cron, words, often) => {
    const c = readChoice(cron);
    expect(scheduleWords(cron)).toBe(words);
    expect(oftenValue(c)).toBe(often);
  });
  it.each(["0 8 * * *", "30 17 * * 1-5", "0 9 * * 1", "0 8 1 * *", "5 23 31 * *"])("writes %s back as it was read", (cron) => {
    expect(writeChoice(readChoice(cron))).toBe(cron);
    expect(() => nextRun(cron, "UTC")).not.toThrow();
  });
  it.each(["*/15 * * * *", "0 * * * *", "0 8 * * 1,3", "0 8 1,15 * *", "0 8 1 1 *", "99 8 * * *"])("keeps what it can't say in words, unchanged: %s", (cron) => {
    const c = readChoice(cron);
    expect(c.every).toBe("other");
    expect(writeChoice(c)).toBe(cron);
  });
  it("keeps the time when how often changes", () => {
    const monthly = readChoice("30 17 1 * *");
    expect(writeChoice(withOften(monthly, "week:3"))).toBe("30 17 * * 3");
    expect(writeChoice(withOften(monthly, "day"))).toBe("30 17 * * *");
    expect(writeChoice(withOften(monthly, "weekday"))).toBe("30 17 * * 1-5");
    expect(writeChoice(withOften(readChoice("*/15 * * * *"), "month:15"))).toBe("0 8 15 * *");
    expect(oftenLabel(withOften(monthly, "month:22"))).toBe("22nd of each month");
    expect([1, 2, 3, 4, 11, 12, 13, 21].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st"]);
  });
  it("offers only dates every month has, and keeps a later one an agent typed", () => {
    expect(datesFor(readChoice("0 8 1 * *"))).toHaveLength(28);
    expect(datesFor(readChoice("0 8 * * *")).at(-1)).toBe(28);
    expect(datesFor(readChoice("0 8 31 * *")).at(-1)).toBe(31);
    expect([1, 28, 29, 31].map((date) => skipsMonths({ every: "month", date, hour: 8, minute: 0 }))).toEqual([false, false, true, true]);
  });
  it("starts a month's report on the 1st", () => {
    expect(firstChoice(sales())).toEqual({ every: "month", date: 1, hour: 8, minute: 0 });
    expect(firstChoice({ name: "Weekly stock", inputs: [] })).toEqual({ every: "week", day: 1, hour: 8, minute: 0 });
    expect(firstChoice({ name: "Check the till", inputs: [] })).toEqual({ every: "day", hour: 8, minute: 0 });
    expect(zoneWords("America/New_York")).toBe("New York time");
  });
});
