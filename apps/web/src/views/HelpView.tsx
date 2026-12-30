import { useState } from "react";
import { GITHUB_URL } from "@bubble-ai/core";
import { AlertTriangle, Check, ChevronLeft, ChevronRight, CircleHelp, ExternalLink } from "lucide-react";
import { startTour } from "../components/tour/tourRun.ts";
import { helperChecklist, pickHelper, type HelperCheck } from "../onboarding.ts";
import { useDevices } from "../devices.ts";
import { go, href } from "../router.ts";
import { openDm } from "../openDm.ts";
import { useStore } from "../store.ts";
import { AgentAvatar, cx } from "../components/ui.tsx";
import { useStandingFailures } from "../components/FailedNeed.tsx";
import { ReportProblem, useCanReport, type ReportAbout } from "../components/ReportProblem.tsx";
import { withLastFailure } from "../components/helpChecks.ts";

const ISSUES_URL = `${GITHUB_URL}/issues`;

const linkClass = "text-accent-text hover:underline rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/40";
const rowClass = "w-full min-h-14 px-4 flex items-center gap-3 text-left text-[14px] font-medium text-ink hover:bg-hover outline-none focus-visible:bg-hover";

/** Help, short: ask your agent first, then why it might not be answering, Show me around, the welcome again, and where to report a problem. */
export function HelpView({ onBack }: { onBack?: () => void }) {
  const agents = useStore((s) => s.agents);
  const devices = useDevices();
  const helper = pickHelper(agents, devices);
  const guest = useStore((s) => s.me?.role === "guest");
  const [failures] = useStandingFailures(!guest);
  // what the device lists can be out of date: its last failed reply says what's really wrong
  const lastFailure = helper ? (failures.find((f) => f.agentId === helper.id)?.part ?? null) : null;
  const canReport = useCanReport();
  const [report, setReport] = useState<{ about: ReportAbout | null } | null>(null);
  // the newest reply that failed goes with it: it's most likely why they came here
  const newest = failures.reduce<(typeof failures)[number] | null>((a, f) => (a && a.at >= f.at ? a : f), null);
  const aboutNewest = newest && { runId: newest.runId, name: agents.find((a) => a.id === newest.agentId)?.name ?? "an agent", at: newest.at };
  const checks = helper ? withLastFailure(helperChecklist(agents, devices), lastFailure, helper) : helperChecklist(agents, devices);
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <header className="mx-auto w-full max-w-xl h-15 shrink-0 px-4 md:px-7 md:mt-4 flex items-center gap-2 safe-top">
        {onBack && (
          <button className="circle shrink-0 md:hidden" onClick={onBack} aria-label="Back">
            <ChevronLeft size={22} />
          </button>
        )}
        <h1 className="t-title flex-1 truncate">Help and fixes</h1>
      </header>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-xl px-4 md:px-7 pt-2 pb-[max(2rem,env(safe-area-inset-bottom))] space-y-6">
          <div className="rounded-[12px] bg-card overflow-hidden">
            <button type="button" className={rowClass} onClick={() => (helper ? void openDm(helper.id) : go({ view: "welcome" }))}>
              {helper && <AgentAvatar agent={helper} size={34} />}
              <span className="flex-1 min-w-0 truncate">{helper ? `Ask ${helper.name}` : "Make your agent"}</span>
              <ChevronRight size={15} className="text-muted" aria-hidden />
            </button>
          </div>

          <section aria-labelledby="help-quiet" className="space-y-2">
            <h2 id="help-quiet" className="px-1 text-[13px] font-medium text-muted">
              My agent isn't answering
            </h2>
            <ul className="rounded-[12px] bg-card divide-y divide-line overflow-hidden" aria-busy={devices === null}>
              {checks.map((c) => (
                <CheckRow key={c.id} check={c} />
              ))}
            </ul>
          </section>

          <div className="rounded-[12px] bg-card divide-y divide-line overflow-hidden">
            <button type="button" className={rowClass} onClick={() => startTour()}>
              <span className="flex-1">Show me around</span>
              <ChevronRight size={15} className="text-muted" aria-hidden />
            </button>
            <a className={rowClass} href={href({ view: "welcome", intro: true })}>
              <span className="flex-1">See the welcome again</span>
              <ChevronRight size={15} className="text-muted" aria-hidden />
            </a>
            {canReport ? (
              <button type="button" className={rowClass} onClick={() => setReport({ about: aboutNewest })}>
                <span className="flex-1">Report a problem</span>
                <ChevronRight size={15} className="text-muted" aria-hidden />
              </button>
            ) : (
              <a className={rowClass} href={ISSUES_URL} target="_blank" rel="noreferrer">
                <span className="flex-1">Report a problem</span>
                <ExternalLink size={14} className="text-muted" aria-hidden />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            )}
          </div>
          {report && <ReportProblem about={report.about} onClose={() => setReport(null)} />}
        </div>
      </div>
    </div>
  );
}

const STATUS = {
  ok: { Icon: Check, tone: "text-ok", word: "Working" },
  bad: { Icon: AlertTriangle, tone: "text-warn", word: "Needs fixing" },
  unknown: { Icon: CircleHelp, tone: "text-faint", word: "Can't tell yet" },
} as const;

function CheckRow({ check }: { check: HelperCheck }) {
  const { Icon, tone, word } = STATUS[check.status];
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <Icon size={16} className={cx("mt-0.5 shrink-0", tone)} aria-hidden />
      <div className="min-w-0 flex-1 text-sm">
        <div className={check.status === "unknown" ? "text-muted" : undefined}>
          {check.status !== "unknown" && <span className="sr-only">{word}: </span>}
          {check.label}
          {check.status === "unknown" && <span className="text-faint"> · can't tell yet</span>}
        </div>
        {check.status === "bad" && check.fix && <p className="mt-0.5 text-muted">{check.fix}</p>}
        {check.status === "bad" && check.to && (
          <a className={cx("mt-1 inline-block", linkClass)} href={href(check.to)}>
            Fix this
          </a>
        )}
      </div>
    </li>
  );
}
