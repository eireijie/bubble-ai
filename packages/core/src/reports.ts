import { envVar } from "./env.ts";

/**
 * Where problem reports go: a private Google Form of Bubble AI's developer, by its pre-filled link
 * ("https://docs.google.com/forms/d/e/<form>/viewform?usp=pp_url&entry.<question>=report"). It can only
 * take a report in, never show one, so it's fine in public code (docs/problem-reports.md). Empty:
 * nothing can be sent, and Bubble AI says so.
 */
export const REPORT_ADDRESS = "https://docs.google.com/forms/d/e/1FAIpQLScPr6eLnjMSnCz4XvqvIj0FbOensIouX6ddMM7wNHxZwUxPJg/viewform?usp=pp_url&entry.806821764=report";

export interface ReportInbox {
  /** where a report is posted */
  url: string;
  /** the question it answers: "entry.<number>" */
  field: string;
}

/** A form's pre-filled link taken apart, or null when it isn't one. Another host only on this computer (tests, a try-out inbox). */
export function parseReportAddress(link: string): ReportInbox | null {
  let u: URL;
  try {
    u = new URL(link.trim());
  } catch {
    return null;
  }
  const local = u.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
  if (!local && u.origin !== "https://docs.google.com") return null;
  const form = /^\/forms\/d\/e\/([\w-]+)\/(?:viewform|formResponse)$/.exec(u.pathname)?.[1];
  const field = [...u.searchParams.keys()].find((k) => /^entry\.\d+$/.test(k));
  return form && field ? { url: `${u.origin}/forms/d/e/${form}/formResponse`, field } : null;
}

/** The inbox this Bubble AI sends to. BUBBLE_REPORTS=<pre-filled link> sends to another one; BUBBLE_REPORTS=off sends none. */
export function reportInbox(address: string | undefined = envVar("REPORTS")): ReportInbox | null {
  const at = address?.trim();
  if (at === "off" || at === "none") return null;
  return parseReportAddress(at || REPORT_ADDRESS);
}
