import fs from "node:fs";
import path from "node:path";

/**
 * Full access, given to one agent at a time by someone at this device: a click in Bubble AI's own
 * question there, or `bubble-ai node allow @agent`. It's kept in this device's node.json, never on the
 * hub, which can only take it back.
 */
export interface FullAccessGiven {
  /** for the job it asked for, or until it's turned off */
  until: "job" | "off";
  at: string;
  /** "job": the card it was asked on; the run that answers that card is the job */
  approvalId?: string;
  /** "job": the run using it, once it began */
  runId?: string;
}

/** Full access for a job that never began, or never ended, is over by then. */
export const JOB_MAX_MS = 2 * 60 * 60_000;

/** What a node.json says, leaving out what isn't in this shape and jobs that ran out. */
export function givenIn(raw: unknown, now = Date.now()): Record<string, FullAccessGiven> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, FullAccessGiven> = {};
  for (const [agentId, g] of Object.entries(raw as Record<string, Partial<FullAccessGiven> | null>)) {
    if (!g || typeof g.at !== "string") continue;
    if (g.until === "off") out[agentId] = { until: "off", at: g.at };
    if (g.until !== "job" || typeof g.approvalId !== "string") continue;
    const at = Date.parse(g.at);
    // a time ahead of now would never run out
    if (at <= now + 60_000 && now - at <= JOB_MAX_MS) out[agentId] = { until: "job", at: g.at, approvalId: g.approvalId, ...(typeof g.runId === "string" ? { runId: g.runId } : {}) };
  }
  return out;
}

/** Change the full access in a node.json, leaving the rest of the file as it is. */
export function changeGiven(configFile: string, change: (given: Record<string, FullAccessGiven>) => void) {
  let file: Record<string, unknown> = {};
  try {
    file = JSON.parse(fs.readFileSync(configFile, "utf8"));
  } catch (err) {
    // a file that's there but can't be read isn't ours to replace
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const given = givenIn(file.fullAccess);
  change(given);
  if (Object.keys(given).length) file.fullAccess = given;
  else delete file.fullAccess;
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  const temp = `${configFile}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(file, null, 2), { mode: 0o600 });
  fs.renameSync(temp, configFile);
}
