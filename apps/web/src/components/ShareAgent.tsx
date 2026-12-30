/**
 * "Share <agent>" (the profile's More menu): what goes with it and what stays, a link that works
 * for a week, or a file. The adding side is views/SharedAgentView.tsx, which uses the same rows.
 */
import { useEffect, useState, type ReactNode } from "react";
import { BrainCircuit, CircleSlash, Download, KeyRound, LayoutGrid, Link2, Palette, Puzzle, Repeat, Sparkles, X } from "lucide-react";
import type { Agent, AgentPackage, AgentShareCode, AgentShareReport } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useAccess, shareOrigin } from "../access.ts";
import { extrasLeftOut, hiddenLine, LINK_DAYS, plainText, reachLine, shareLink, warningLine } from "../agentShare.ts";
import { copyText } from "../clipboard.ts";
import { saveBlob } from "../save.ts";
import { AgentAvatar, Modal, cx } from "./ui.tsx";

// ---------- rows, shared with the adding side ----------

export function RowCard({ title, quiet, children }: { title: string; quiet?: boolean; children: ReactNode }) {
  return (
    <section className="mt-[18px] first:mt-0">
      <h3 className="mb-2 text-xs font-medium text-muted">{title}</h3>
      <ul className={cx("overflow-hidden rounded-[12px] bg-card", quiet && "text-muted")}>{children}</ul>
    </section>
  );
}

/** One line: icon, words, what's on the right. With `more`, the line opens to show it. */
export function CardRow({ icon, label, value, more, children }: { icon?: ReactNode; label: ReactNode; value?: ReactNode; more?: ReactNode; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const line = (
    <>
      {icon && (
        <span className="grid size-4 shrink-0 place-items-center text-muted" aria-hidden>
          {icon}
        </span>
      )}
      <span className="min-w-0 flex-1 break-words text-left">{label}</span>
      {value !== undefined && <span className="max-w-[55%] shrink-0 truncate text-[13px] text-faint">{value}</span>}
    </>
  );
  const cls = "flex min-h-[46px] w-full items-center gap-3 px-3.5 py-1.5";
  return (
    <li className="border-t border-line first:border-t-0">
      {more !== undefined ? (
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className={cx(cls, "outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring")}>
          {line}
        </button>
      ) : (
        <div className={cls}>
          {line}
          {children}
        </div>
      )}
      {open && more}
    </li>
  );
}

/** Someone's words as they are: text only, so nothing in them is a link, a picture or a command. */
export function PlainWords({ title, text }: { title?: string; text: string }) {
  return (
    <div className="border-t border-line px-3.5 py-2.5">
      {title && <h4 className="mb-1 text-xs font-medium text-muted">{title}</h4>}
      <div dir="auto" tabIndex={0} className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words text-[13px] leading-5 text-ink [unicode-bidi:plaintext]">
        {plainText(text)}
      </div>
    </div>
  );
}

export function SheetHead({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <header className="flex items-center gap-3">
      <h2 className="t-title min-w-0 flex-1 truncate">{title}</h2>
      <button type="button" onClick={onClose} className="ibtn -mr-1 max-md:size-11!" aria-label="Close" title="Close (Esc)">
        <X size={17} strokeWidth={1.8} aria-hidden />
      </button>
    </header>
  );
}

export function AgentHead({ agent, line }: { agent: Parameters<typeof AgentAvatar>[0]["agent"] & { name: string }; line: string }) {
  return (
    <div className="flex flex-col items-center pb-5 pt-[18px] text-center">
      <AgentAvatar agent={agent} size={90} interactive={false} />
      <strong className="mt-3 max-w-full truncate text-[18px] font-semibold">{plainText(agent.name)}</strong>
      {line && <span className="max-w-full truncate text-muted">{plainText(line)}</span>}
    </div>
  );
}

// ---------- the pop-up ----------

export interface SharePreview {
  package: AgentPackage;
  report: AgentShareReport;
  filename: string;
}

export interface ShareSheetProps {
  agent: Pick<Agent, "name" | "harness" | "handle" | "settings">;
  /** null while it's being put together */
  preview: SharePreview | null;
  codes: AgentShareCode[];
  /** the link just made */
  link: string | null;
  copied: boolean;
  saved: string | null;
  busy: boolean;
  error: string | null;
  /** a line when the link wouldn't open everywhere */
  reach: string | null;
  dates: (iso: string) => string;
  onCopy: () => void;
  onSave: () => void;
  onTurnOff: (id: string) => void;
}

const count = (n: number) => (n ? String(n) : "None");

export function ShareSheet(p: ShareSheetProps) {
  const pkg = p.preview?.package;
  const report = p.preview?.report;
  const words = pkg ? [pkg.instructions && (["Instructions", pkg.instructions] as const), pkg.soul && (["Personality", pkg.soul] as const), pkg.roleNotes && (["About its role", pkg.roleNotes] as const)].filter((x) => !!x) : [];
  const save = (
    <button type="button" key="save" onClick={p.onSave} disabled={!pkg} className={cx("btn btn-lg max-md:h-11!", p.reach ? "btn-primary" : "btn-secondary bg-card!")}>
      <Download size={16} strokeWidth={1.8} aria-hidden /> Save file
    </button>
  );
  const copy = (
    <button type="button" key="copy" onClick={p.onCopy} disabled={!pkg || p.busy} className={cx("btn btn-lg max-md:h-11!", p.reach ? "btn-secondary bg-card!" : "btn-primary")}>
      <Link2 size={16} strokeWidth={1.8} aria-hidden /> {p.copied ? "Link copied" : `Copy link for ${LINK_DAYS} days`}
    </button>
  );
  return (
    <>
      <AgentHead agent={p.agent} line={p.agent.settings?.role ?? ""} />
      {!pkg && !p.error && (
        <p role="status" className="sr-only">
          Loading
        </p>
      )}
      {pkg && report && (
        <>
          <RowCard title="Goes with it">
            <CardRow
              icon={<Palette size={16} strokeWidth={1.8} />}
              label="Look, role and instructions"
              // something to check in the words: they're here to be read
              value={report.warnings.length && words.length ? "Read" : undefined}
              more={report.warnings.length && words.length ? words.map(([t, text]) => <PlainWords key={t} title={t} text={text} />) : undefined}
            />
            <CardRow icon={<Sparkles size={16} strokeWidth={1.8} />} label="Skills" value={count(pkg.skills.length)} />
            <CardRow icon={<Repeat size={16} strokeWidth={1.8} />} label="Routines, switched off" value={count(pkg.routines.length)} />
            <CardRow icon={<LayoutGrid size={16} strokeWidth={1.8} />} label="Apps it asks for" value={pkg.apps.length ? plainText(pkg.apps.join(", ")) : "None"} />
            {pkg.mods.length > 0 && <CardRow icon={<Puzzle size={16} strokeWidth={1.8} />} label="Add-ons (code)" value={String(pkg.mods.length)} />}
          </RowCard>
          {report.hidden.length > 0 && (
            <RowCard title="Private text removed">
              {report.hidden.map((h, i) => (
                <CardRow key={i} label={<span className="text-[13px]">{plainText(hiddenLine(h))}</span>} />
              ))}
            </RowCard>
          )}
          {report.warnings.length > 0 && (
            <RowCard title="Check before you share">
              {report.warnings.map((w, i) => (
                <CardRow key={i} label={<span className="text-[13px] text-st-needs">{plainText(warningLine(w))}</span>} />
              ))}
            </RowCard>
          )}
          <RowCard title="Stays with you" quiet>
            <CardRow icon={<BrainCircuit size={16} strokeWidth={1.8} />} label="Memory and chats" />
            <CardRow icon={<KeyRound size={16} strokeWidth={1.8} />} label="Passwords and sign-ins" />
            {extrasLeftOut(report).map((l) => (
              <CardRow key={l} icon={<CircleSlash size={16} strokeWidth={1.8} />} label={plainText(l)} />
            ))}
          </RowCard>
        </>
      )}
      {p.codes.length > 0 && (
        <RowCard title="Links that work now">
          {p.codes.map((c) => (
            <CardRow key={c.id} label={<span className="text-[13px]">{`Until ${p.dates(c.expiresAt)} · ${c.uses ? `used ${c.uses} ${c.uses === 1 ? "time" : "times"}` : "not used yet"}`}</span>}>
              <button type="button" onClick={() => p.onTurnOff(c.id)} aria-label={`Turn off the link made ${p.dates(c.createdAt)}`} className="btn btn-sm btn-secondary shrink-0 max-md:h-11!">
                Turn off
              </button>
            </CardRow>
          ))}
        </RowCard>
      )}
      {p.error && (
        <p role="alert" className="mt-4 text-[13px] text-bad">
          {p.error}
        </p>
      )}
      <div className="mt-[22px] flex flex-wrap items-center justify-between gap-2.5">{p.reach ? [save, copy] : [copy, save]}</div>
      {p.link && (
        <label className="mt-3 block">
          <span className="sr-only">Link to {p.agent.name}</span>
          <input readOnly value={p.link} onFocus={(e) => e.currentTarget.select()} className="h-9 w-full rounded-[8px] border border-input bg-transparent px-3 text-[13px] outline-none focus:border-ring max-md:h-11 max-md:text-[16px]" />
        </label>
      )}
      <p role="status" className="mt-2.5 text-[13px] text-muted empty:hidden">
        {p.saved ?? (pkg ? (p.reach ?? "The link is for people on this Bubble AI. Send anyone else the file.") : "")}
      </p>
    </>
  );
}

export function ShareAgent({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const access = useAccess();
  const [preview, setPreview] = useState<SharePreview | null>(null);
  const [codes, setCodes] = useState<AgentShareCode[]>([]);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const base = `/api/agents/${agent.id}/share`;
  const loadPreview = () => api<SharePreview>("GET", base);
  const loadCodes = () =>
    api<AgentShareCode[]>("GET", `${base}/codes`).then(setCodes, () => {
      /* the preview says what's wrong */
    });
  useEffect(() => {
    let on = true;
    loadPreview().then(
      (p) => on && setPreview(p),
      (e) => on && setError((e as Error).message),
    );
    void loadCodes();
    return () => {
      on = false;
    };
  }, [agent.id]);
  const origin = shareOrigin(access);
  const dates = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

  const copy = async () => {
    setBusy(true);
    setError(null);
    try {
      let url = link;
      if (!url) {
        // the warnings are on the page above the button: pressing it is the yes
        const made = await api<{ code: string }>("POST", `${base}/code`, { days: LINK_DAYS, acceptWarnings: !!preview?.report.warnings.length });
        url = shareLink(origin, made.code);
        setLink(url);
        void loadCodes();
      }
      await copyText(url).then(
        () => setCopied(true),
        () => setError("Couldn't copy. Select the link below and copy it."),
      );
    } catch (e) {
      if ((e as { status?: number }).status === 409 && !preview?.report.warnings.length) {
        // it changed since it was shown: show what there is to check before anything is shared
        const fresh = await loadPreview().catch(() => null);
        if (fresh) setPreview(fresh);
        setError(fresh?.report.warnings.length ? "There's something new to check above. Press again to copy the link." : (e as Error).message);
      } else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!preview) return;
    setError(null);
    try {
      const how = await saveBlob(new Blob([JSON.stringify(preview.package, null, 2)], { type: "application/json" }), preview.filename);
      setSaved(how === "saved" ? `Saved ${preview.filename}` : `Downloading ${preview.filename}`);
    } catch (e) {
      setError(`Couldn't save the file. ${(e as Error).message}`);
    }
  };
  const turnOff = async (id: string) => {
    setError(null);
    try {
      await api("DELETE", `${base}/codes/${id}`);
      // the link shown may be the one just turned off
      setLink(null);
      setCopied(false);
    } catch (e) {
      setError((e as Error).message);
    }
    await loadCodes();
  };

  return (
    <Modal title={`Share ${agent.name}`} label={`Share ${agent.name}`} onClose={onClose} headerless still className="sm:max-w-[520px]!" contentClassName="p-6!">
      <SheetHead title={`Share ${agent.name}`} onClose={onClose} />
      <ShareSheet
        agent={agent}
        preview={preview}
        codes={codes}
        link={link}
        copied={copied}
        saved={saved}
        busy={busy}
        error={error}
        reach={reachLine(origin, access)}
        dates={dates}
        onCopy={() => void copy()}
        onSave={() => void save()}
        onTurnOff={(id) => void turnOff(id)}
      />
    </Modal>
  );
}
