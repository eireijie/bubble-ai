import { useState } from "react";
import { AlertTriangle, Check, CircleMinus, CreditCard, Info, LoaderCircle, Megaphone, PenLine, Send, Share2, Trash2, UserPlus, X } from "lucide-react";
import { actionHeadline, type ActionCategory, type Approval } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useStore } from "../store.ts";
import { cx, clockTime } from "./ui.tsx";

const ICON: Record<ActionCategory, typeof Send> = { send: Send, spend: CreditCard, delete: Trash2, post: Megaphone, signup: UserPlus, share: Share2, change: PenLine };
const PAST: Record<string, string> = { Send: "sent", Pay: "paid", Delete: "deleted", Post: "posted", "Sign up": "signed up", Share: "shared", Save: "saved", Refund: "refunded" };
const pastOf = (verb: string) => {
  const v = verb.toLowerCase();
  return PAST[verb] ?? (v.endsWith("e") ? `${v}d` : /[^aeiou]y$/.test(v) ? `${v.slice(0, -1)}ied` : `${v}ed`);
};

const BUTTON = "m-press h-9 rounded-[8px] px-4 text-[14px] disabled:opacity-50";

/**
 * A send, post, payment or delete the action gate held because nobody's words asked for it: what
 * happens and to whom, the saved details, the text (editable before a send), why it asked, and the
 * verb or Not now. A yes runs exactly this once. Answered, it shrinks to one line that follows the
 * call: running, done, failed, or "may have" when the app stopped answering mid-call.
 */
export function ActionApprovalCard({ approval, className }: { approval: Approval; className?: string }) {
  const a = approval.action!;
  const me = useStore((s) => s.me);
  const asker = useStore((s) => (a.requestedBy ? (s.members.find((m) => m.id === a.requestedBy)?.name ?? null) : null));
  const decider = useStore((s) => (approval.decidedBy ? (approval.decidedBy === s.me?.user.id ? "you" : (s.members.find((m) => m.id === approval.decidedBy)?.name ?? null)) : null));
  const [text, setText] = useState(a.body?.text ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { title, source } = actionHeadline(a);
  const Icon = ICON[a.category] ?? PenLine;
  const pending = approval.status === "pending";
  // the person it was for answers; an owner may too (the hub checks the same)
  const mine = !a.requestedBy || a.requestedBy === me?.user.id || me?.role === "owner";

  const decide = async (approve: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const edited = approve && a.body && text !== a.body.text ? { text } : {};
      const done = await api<Approval>("POST", `/api/approvals/${approval.id}/decide`, { approve, ...edited });
      useStore.setState((s) => ({ approvals: { ...s.approvals, [approval.id]: done } }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!pending) return <ActionOutcome approval={approval} title={title} decider={decider} className={className} />;

  return (
    <section aria-label={title} className={cx("mt-1 w-full max-w-[460px] overflow-hidden rounded-[12px] border border-line2 bg-[var(--bubble-them)]", className)}>
      <div className="flex items-start gap-3 px-4 pt-3.5 pb-3">
        <Icon size={17} strokeWidth={1.8} className="mt-0.5 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="break-words text-[15px] font-semibold leading-snug">{title}</div>
          <div className="truncate text-[13px] text-muted">{source}</div>
        </div>
        <span className="shrink-0 rounded-[4px] border border-warn/40 px-2 py-0.5 text-[12px] text-warn">Waiting</span>
      </div>
      {a.fields.length > 0 && (
        <dl className="grid grid-cols-[72px_minmax(0,1fr)] gap-x-3 gap-y-1 px-4 pb-3 text-[13px]">
          {a.fields.map((f) => (
            <div key={f.label} className="contents">
              <dt className="text-muted">{f.label}</dt>
              <dd className="m-0 break-words">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {a.body && (
        <div className="px-4 pb-3">
          <label htmlFor={`action-${approval.id}`} className="mb-1.5 block text-[12px] text-muted">
            {mine ? "Message · you can edit it" : "Message"}
          </label>
          <textarea
            id={`action-${approval.id}`}
            value={text}
            readOnly={!mine}
            onChange={(e) => setText(e.target.value)}
            rows={Math.min(8, Math.max(3, text.split("\n").length))}
            className="w-full resize-y rounded-[6px] border border-line2 bg-panel px-3 py-2 text-[14px] leading-[1.45] text-ink outline-none focus:border-ink/40"
          />
        </div>
      )}
      <div className="mx-4 mb-3 flex gap-2 rounded-[6px] bg-hover px-3 py-2 text-[13px]">
        <Info size={15} className="mt-px shrink-0 text-muted" aria-hidden />
        <p className="m-0">
          <span className="text-muted">Why it asks:</span> {a.why.charAt(0).toUpperCase() + a.why.slice(1)}
        </p>
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
        {mine ? (
          <>
            <button type="button" disabled={busy} onClick={() => decide(false)} className={cx(BUTTON, "border border-line2 font-medium hover:bg-hover")}>
              Not now
            </button>
            <button type="button" disabled={busy || (!!a.body && !text.trim())} onClick={() => decide(true)} className={cx(BUTTON, "bg-ink font-semibold text-panel hover:brightness-[0.94]")}>
              {a.verb}
            </button>
          </>
        ) : (
          <p className="m-0 mr-auto text-[13px] text-muted">Waiting for {asker ?? "an owner"}</p>
        )}
      </div>
      {error && <p className="px-4 pb-3 text-[12px] text-bad">{error}</p>}
    </section>
  );
}

/** An answered action, as one line: what it's doing now, or how it ended, and who allowed it. */
function ActionOutcome({ approval, title, decider, className }: { approval: Approval; title: string; decider: string | null; className?: string }) {
  const a = approval.action!;
  const past = pastOf(a.verb);
  const when = approval.decidedAt ? clockTime(approval.decidedAt) : null;
  const by = [decider ? `Allowed by ${decider}` : "Allowed", when].filter(Boolean).join(" · ");
  const o = a.outcome;
  // the title stays as the card said it; the icon and the line under it say how it went
  const Past = `${past.charAt(0).toUpperCase()}${past.slice(1)}`;
  const line =
    approval.status === "denied"
      ? { icon: <CircleMinus size={16} className="text-muted" aria-hidden />, sub: [`Not ${past}`, decider ? `${decider === "you" ? "You" : decider} said not now` : "Not now"].join(" · "), tone: "quiet" as const }
      : !o || o.state === "running"
        ? { icon: <LoaderCircle size={16} className="animate-spin" aria-hidden />, sub: `Working on it · ${by}`, tone: "plain" as const }
        : o.state === "done"
          ? { icon: <Check size={16} className="text-ok" aria-hidden />, sub: `${Past} · ${by}`, tone: "plain" as const }
          : o.state === "failed"
            ? { icon: <X size={16} className="text-bad" aria-hidden />, sub: `Didn't go through${o.text ? ` · ${o.text}` : ""}`, tone: "plain" as const }
            : { icon: <AlertTriangle size={16} className="text-warn" aria-hidden />, sub: `May have ${past} · ${o.text || `${a.connectorName} stopped answering. Check there before trying again.`}`, tone: "warn" as const };
  const head = title;
  return (
    <div
      role="status"
      className={cx(
        "mt-1 flex w-full max-w-[460px] items-center gap-3 rounded-[12px] px-3.5 py-2.5",
        line.tone === "quiet" ? "border border-dashed border-line2" : line.tone === "warn" ? "border border-warn/40 bg-[var(--bubble-them)]" : "border border-line bg-[var(--bubble-them)]",
        className,
      )}
    >
      <span className="grid shrink-0 place-items-center">{line.icon}</span>
      <div className="min-w-0 flex-1">
        <div className={cx("truncate text-[14px] font-medium", line.tone === "quiet" && "text-muted")}>{head}</div>
        <div className="line-clamp-2 text-[13px] text-muted">{line.sub}</div>
      </div>
    </div>
  );
}
