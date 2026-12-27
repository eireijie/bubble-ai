import { envVar } from "./env.ts";

/**
 * Where problem reports go: a private Sentry project of Bubble AI's developer, by its DSN
 * ("https://<public key>@<host>/<project>"). It can only let a report in, never read one, so it's
 * fine in public code (docs/problem-reports.md). Empty: nothing can be sent, and Bubble AI says so.
 */
export const REPORT_ADDRESS = "";

export interface ReportInbox {
  /** where a report is posted */
  url: string;
  key: string;
}

/** A DSN taken apart, or null when it isn't one. Plain http only on this computer (tests, a try-out inbox). */
export function parseReportAddress(dsn: string): ReportInbox | null {
  let u: URL;
  try {
    u = new URL(dsn.trim());
  } catch {
    return null;
  }
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return null;
  const parts = u.pathname.split("/").filter(Boolean);
  const project = parts.pop();
  if (!u.username || !project || !/^\d+$/.test(project)) return null;
  return { url: `${u.protocol}//${u.host}/${[...parts, "api", project, "envelope"].join("/")}/`, key: u.username };
}

/** The inbox this Bubble AI sends to. BUBBLE_REPORTS=<DSN> sends to another one; BUBBLE_REPORTS=off sends none. */
export function reportInbox(address: string | undefined = envVar("REPORTS")): ReportInbox | null {
  const at = address?.trim();
  if (at === "off" || at === "none") return null;
  return parseReportAddress(at || REPORT_ADDRESS);
}
