import { useEffect, useState } from "react";
import { CircleAlert } from "lucide-react";
import { api, ApiError } from "../api.ts";
import { stampLabel } from "../chatFormat.ts";
import { useStore } from "../store.ts";
import { Button, clockTime, Modal, Textarea } from "./ui.tsx";

/** The failed reply a report is about: whose it was, and when. */
export interface ReportAbout {
  runId: string;
  name: string;
  at: string;
}

/** What the hub says would be sent (POST /api/reports/preview). `look`: what still reads as private in it. */
export interface ReportDraft {
  title: string;
  text: string;
  look: string[];
}

let asked: Promise<boolean> | null = null;
/** Can this Bubble AI send reports? Asked once; a hub from before reports says no. */
const canReport = () =>
  (asked ??= api<{ on?: boolean }>("GET", "/api/reports").then(
    (r) => r?.on === true,
    (e) => {
      if (!(e instanceof ApiError)) asked = null;
      return false;
    },
  ));

/** Whether to offer Report here. Guests can't send one. */
export function useCanReport(wanted = true): boolean {
  const guest = useStore((s) => s.me?.role === "guest");
  const [on, setOn] = useState(false);
  const ask = wanted && !guest;
  useEffect(() => {
    if (!ask) return;
    let off = false;
    void canReport().then((v) => !off && setOn(v));
    return () => {
      off = true;
    };
  }, [ask]);
  return ask && on;
}

/** "With Scout's error from 5:12 AM"; an older one says its day. */
export function aboutLine(about: Pick<ReportAbout, "name" | "at">, time: (d: Date) => string): string {
  return `With ${about.name}'s error from ${stampLabel(about.at, time).replace(/^Today /, "").replace(/^Yesterday/, "yesterday")}`;
}

/** All of a report as one text. Its title is usually its first words already, so it isn't said twice. */
export function reportText(d: Pick<ReportDraft, "title" | "text">): string {
  if (!d.title) return `…\n\n${d.text}`;
  return d.text.startsWith(d.title) ? d.text : `${d.title}\n\n${d.text}`;
}

/** Tell Bubble AI's developer about a problem: what went wrong, all of what's sent, and Send. */
export function ReportProblem({ about, onClose }: { about?: ReportAbout | null; onClose: () => void }) {
  const clock = useStore((s) => s.me?.prefs?.clock);
  const [what, setWhat] = useState("");
  const [look, setLook] = useState(true);
  const [draft, setDraft] = useState<ReportDraft | null>(null);
  const [state, setState] = useState<"writing" | "sending" | "sent">("writing");
  const [unseen, setUnseen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const runId = about?.runId;
  const words = what.trim();

  useEffect(() => {
    let off = false;
    const read = () =>
      api<ReportDraft>("POST", "/api/reports/preview", { what: words, runId }).then(
        (d) => !off && (setDraft(d), setUnseen(null)),
        (e) => !off && setUnseen((e as Error).message),
      );
    // not on every key
    const t = setTimeout(() => void read(), words ? 250 : 0);
    return () => {
      off = true;
      clearTimeout(t);
    };
  }, [words, runId]);

  const send = async () => {
    setState("sending");
    setError(null);
    try {
      await api("POST", "/api/reports", { what: words, runId });
      setState("sent");
    } catch (e) {
      setError((e as Error).message);
      setState("writing");
    }
  };

  // one Modal throughout, so closing it puts the focus back where it was opened from
  return (
    <Modal title="Report a problem" headerless={state === "sent"} still onClose={onClose} contentClassName={state === "sent" ? "pt-5 sm:pt-7" : undefined}>
      {state === "sent" ? (
        <div className="flex items-center justify-between gap-4">
          <h2 role="status" className="t-title">
            Sent. Thank you.
          </h2>
          <Button className="h-9 rounded-full px-[18px] font-semibold" autoFocus onClick={onClose}>
            Done
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <Textarea value={what} onChange={(e) => setWhat(e.target.value)} maxLength={4000} placeholder="What went wrong?" aria-label="What went wrong?" className="block h-26 resize-none bg-card!" />
          {about && (
            <p className="flex items-center gap-2.5 text-[13px] text-muted">
              <CircleAlert size={15} strokeWidth={1.8} className="shrink-0" aria-hidden />
              {aboutLine(about, (d) => clockTime(d, clock))}
            </p>
          )}
          {look && (
            <pre tabIndex={0} aria-label="What's sent" className="min-h-14 max-h-60 overflow-y-auto rounded-[10px] bg-card px-3.5 py-3 font-mono text-xs leading-[18px] whitespace-pre-wrap break-words text-muted outline-none focus-visible:ring-3 focus-visible:ring-ring/40">
              {unseen ?? (draft ? reportText(draft) : "")}
            </pre>
          )}
          {!!draft?.look.length && <p className="text-[13px] text-warn">Look it over first: it {draft.look.join(", and ")}.</p>}
          {error && (
            <p role="alert" className="text-[13px] text-bad">
              {error}
            </p>
          )}
          <div className="flex items-center justify-between gap-4">
            <button type="button" aria-expanded={look} onClick={() => setLook(!look)} className="rounded-sm py-2 text-[13px] text-muted outline-none hover:text-ink focus-visible:ring-3 focus-visible:ring-ring/40">
              {look ? "Hide what's sent" : "See what's sent"}
            </button>
            <Button type="submit" variant="primary" className="h-9 rounded-full px-5 font-semibold" disabled={state === "sending" || (!words && !about)}>
              {state === "sending" ? "Sending…" : "Send"}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
