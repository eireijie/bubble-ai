import { describe, expect, it, vi } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../theme.ts", () => ({ motionReduced: () => false }));
const { ReportProblem, aboutLine, reportText } = await import("./ReportProblem.tsx");
const { reportable } = await import("./RunFailed.tsx");

const time = (d: Date) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
const at = (daysAgo: number) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(5, 12, 0, 0);
  return d.toISOString();
};

describe("Report a problem", () => {
  it("says whose error goes with it, and when", () => {
    expect(aboutLine({ name: "Scout", at: at(0) }, time)).toBe("With Scout's error from 5:12");
    expect(aboutLine({ name: "Scout", at: at(1) }, time)).toBe("With Scout's error from yesterday 5:12");
    expect(aboutLine({ name: "Scout", at: at(9) }, time)).toMatch(/^With Scout's error from .+, 5:12$/);
  });

  it("shows all of what's sent, its title once", () => {
    expect(reportText({ title: "It broke.", text: "It broke. Then it stopped.\n\nBubble AI 1" })).toBe("It broke. Then it stopped.\n\nBubble AI 1");
    expect(reportText({ title: "It broke", text: "Bubble AI 1" })).toBe("It broke\n\nBubble AI 1");
    expect(reportText({ title: "", text: "Bubble AI 1" })).toBe("…\n\nBubble AI 1");
  });

  it("can be sent without a word only when an error goes with it", () => {
    const send = (html: string) => html.match(/<button[^>]*type="submit"[^>]*>/)![0];
    expect(send(renderToStaticMarkup(h(ReportProblem, { onClose: () => {} })))).toContain('disabled=""');
    const html = renderToStaticMarkup(h(ReportProblem, { about: { runId: "r1", name: "Scout", at: at(0) }, onClose: () => {} }));
    expect(send(html)).not.toContain("disabled=");
    expect(html).toContain("With Scout&#x27;s error from");
    expect(html).toContain("Hide what&#x27;s sent");
  });

  it("is offered on a failure nobody can fix themselves, not on a sign-in, a missing app or a limit", () => {
    expect(reportable({ reason: "error" })).toBe(true);
    expect(reportable({})).toBe(true);
    for (const part of [{ reason: "not_installed", fix: "install" }, { reason: "not_installed" }, { reason: "signed_out", fix: "signin" }, { reason: "no_device", fix: "device" }, { reason: "limit" }] as const) expect(reportable(part), part.reason).toBe(false);
  });
});
