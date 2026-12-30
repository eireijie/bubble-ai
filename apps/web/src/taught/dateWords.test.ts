import { describe, expect, it } from "vitest";
import { dayWords, fromIsoDay, isoDay, readDateWords, sayRange, whenSaid } from "./dateWords.ts";

/** Thursday 24 December 2026. */
const today = new Date(2026, 11, 24, 10);
const said = (words: string) => {
  const r = readDateWords(words, today);
  return r && sayRange(r, today);
};

describe("days as people say them", () => {
  it.each([
    ["today", "Thu, Dec 24"],
    ["yesterday", "Wed, Dec 23"],
    ["Tomorrow", "Fri, Dec 25"],
    ["last month", "November 2026"],
    ["this month", "December 2026"],
    ["next month", "January 2027"],
    ["last week", "Dec 14 to 20"],
    ["this week", "Dec 21 to 27"],
    ["last year", "2025"],
    ["the 1st", "Tue, Dec 1"],
    ["1st of the month", "Tue, Dec 1"],
    ["last day of the month", "Thu, Dec 31"],
    ["next Monday", "Mon, Dec 28"],
    ["last Thursday", "Thu, Dec 17"],
    ["Thursday", "Thu, Dec 24"],
    ["next Thursday", "Thu, Dec 31"],
    ["3 days ago", "Mon, Dec 21"],
    ["in 2 weeks", "Thu, Jan 7, 2027"],
    ["November", "November 2026"],
    ["January", "January 2026"],
    ["March 2025", "March 2025"],
    ["Mar 3", "Tue, Mar 3"],
    ["3 March 2027", "Wed, Mar 3, 2027"],
    ["2026-01-09", "Fri, Jan 9"],
    ["Dec 1, 2026", "Tue, Dec 1"],
  ])("reads %s", (words, day) => {
    expect(said(words)).toBe(day);
  });

  it.each(["", "Maple Street", "12", "next", "Feb 30", "2026-13-01", "the 45th", "last banana"])("leaves %j to the agent", (words) => {
    expect(readDateWords(words, today)).toBeNull();
  });

  it("writes a picked day as words it reads back", () => {
    const picked = fromIsoDay("2026-12-01")!;
    expect(dayWords(picked)).toBe("Dec 1, 2026");
    expect(isoDay(readDateWords(dayWords(picked), today)!.from)).toBe("2026-12-01");
    expect(fromIsoDay("2026-02-30")).toBeNull();
    expect(fromIsoDay("")).toBeNull();
  });

  it("says when something happened", () => {
    const now = new Date(2026, 11, 24, 15, 0);
    expect(whenSaid(new Date(2026, 11, 24, 14, 14).toISOString(), now, "12h")).toBe("today 2:14 PM");
    expect(whenSaid(new Date(2026, 11, 23, 9, 0).toISOString(), now, "12h")).toBe("yesterday 9:00 AM");
    expect(whenSaid(new Date(2026, 11, 3, 14, 14).toISOString(), now, "12h")).toBe("Dec 3, 2:14 PM");
    expect(whenSaid(new Date(2025, 0, 3, 14, 14).toISOString(), now, "24h")).toBe("Jan 3, 2025, 14:14");
    expect(whenSaid("nonsense", now)).toBe("");
  });
});
