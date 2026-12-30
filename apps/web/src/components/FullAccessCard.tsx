import { useState } from "react";
import { Check, Laptop, X } from "lucide-react";
import type { Approval } from "@bubble-ai/core";
import { api } from "../api.ts";
import { href } from "../router.ts";
import { useStore } from "../store.ts";
import { useThisComputer } from "../thisComputer.ts";
import { wordFor } from "../views/RemoteApps.tsx";
import { PillButton } from "./kit.tsx";
import { CopyBlock, cx } from "./ui.tsx";

/**
 * An agent asks for full access to the computer it runs on. No is said here, from anywhere. Yes is said
 * at that computer: in Bubble AI there, Allow opens the app's own question; elsewhere the card says where to go.
 */
export function FullAccessCard({ approval: a, className }: { approval: Approval; className?: string }) {
  const ask = a.fullAccess!;
  const me = useStore((s) => s.me?.user.id);
  const agent = useStore((s) => s.agents.find((x) => x.id === a.agentId));
  const owner = useStore((s) => s.members.find((m) => m.id === ask.ownerId)?.name ?? "its owner");
  const here = useThisComputer(ask.nodeId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const answer = (approve: boolean) => run(async () => {
    const done = await api<Approval>("POST", `/api/approvals/${a.id}/decide`, { approve });
    useStore.setState((s) => ({ approvals: { ...s.approvals, [a.id]: done } }));
  });
  const give = here?.giveFullAccess;
  // a small chat window can't say whether it's at that computer, nor ask there: the app's main window can
  const small = typeof window !== "undefined" && window.wispDesktop?.chatWindow?.compact ? window.wispDesktop.chatWindow : null;
  const no = (
    <PillButton disabled={busy} onClick={() => void answer(false)} className={give || ask.anywhere ? undefined : "self-start"}>
      Not now
    </PillButton>
  );
  return (
    <section aria-label={a.summary} className={cx("mt-1 w-full max-w-[420px] rounded-[18px] bg-[var(--bubble-them)] p-[18px]", className)}>
      <div className="flex items-center gap-3">
        <Laptop size={22} strokeWidth={1.7} className="shrink-0" aria-hidden />
        <div className="min-w-0">
          <p className="text-[15px] font-semibold leading-[21px]">Full access to {ask.deviceName}</p>
          {a.details && <p className="break-words text-[13px] leading-[19px] text-muted">{a.details}</p>}
        </div>
      </div>
      {a.status !== "pending" ? (
        <p role="status" className="mt-3 flex items-center gap-1.5 text-[13px] leading-5 text-muted">
          {a.status === "approved" ? <Check size={14} aria-hidden /> : <X size={14} aria-hidden />}
          {a.status !== "approved" ? "Not now" : ask.until === "job" ? "Allowed for this job" : "Allowed until it's turned off"}
        </p>
      ) : (
        <>
          <ul className="mt-3.5 flex flex-col gap-1.5 text-[13px] leading-[19px] text-st-needs">
            <li>Can open and change any file</li>
            <li>Can run any command</li>
          </ul>
          {me !== ask.ownerId ? (
            <p className="mt-4 text-[13px] leading-5 text-muted">Waiting for {owner}.</p>
          ) : ask.anywhere ? (
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              {no}
              <PillButton main disabled={busy} onClick={() => void answer(true)}>
                Allow
              </PillButton>
            </div>
          ) : give ? (
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              {no}
              <PillButton main disabled={busy} onClick={() => void run(() => give({ agentId: a.agentId, name: agent?.name ?? "this agent", approvalId: a.id }))}>
                Allow on this {wordFor(ask.platform ?? undefined)}…
              </PillButton>
            </div>
          ) : (
            <div className="mt-4 flex flex-col gap-3">
              <SayYesAt name={ask.deviceName} platform={ask.platform} handle={agent?.handle} />
              {small?.openRoute ? (
                <div className="flex flex-wrap justify-end gap-2">
                  {no}
                  <PillButton main onClick={() => small.openRoute!(href({ view: "chat", channelId: a.channelId, threadId: a.threadId }))}>
                    Open in the main window
                  </PillButton>
                </div>
              ) : (
                no
              )}
            </div>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-bad">
          {error}
        </p>
      )}
    </section>
  );
}

/** Where a yes is said, when that isn't here. A Linux computer often has no Bubble AI window, so it gets the command too (`cli`: how one starts there). */
export function SayYesAt({ name, platform, handle, cli = "bubble-ai" }: { name: string; platform?: string | null; handle?: string; cli?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="text-[14px] font-semibold leading-5">Say yes at your {name}</p>
      {platform === "linux" && handle && <CopyBlock text={`${cli} node allow @${handle}`} />}
    </div>
  );
}
