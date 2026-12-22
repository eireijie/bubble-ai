/**
 * A PDF, open to fill in, mark up, sign and put in order. The pages come from PDF.js; what's changed
 * is drawn over them and saved a few changes at a time (session.ts), so nothing waits for a button.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Check, Download, Eraser, Files, History, Highlighter, MousePointer2, Redo2, Send, Signature as SignatureIcon, Type, Undo2, X } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { DriveEntry, PdfFieldInfo, PdfPageInfo } from "@bubble-ai/core/src/drive.ts";
import { api } from "../../../api.ts";
import { ConfirmDialog } from "../../../components/InboxParts.tsx";
import { Button, cx, Modal } from "../../../components/ui.tsx";
import { useStore } from "../../../store.ts";
import { useIsPhone } from "../../memory/parts.tsx";
import { AskAgent } from "../AskAgent.tsx";
import { drive, driveBlob } from "../driveApi.ts";
import { useDriveVersion, useWho } from "../hooks.ts";
import { fail, notify } from "../notice.tsx";
import { Bar, Blank, PointMenu, Quiet, ToolButton, under, type MenuAt, type MenuItem } from "../parts.tsx";
import { crumbs } from "../paths.ts";
import { SendToChat } from "../SendToChat.tsx";
import { AddPagesDialog, type Added } from "./AddPages.tsx";
import { radioOption, type Flash } from "./Fields.tsx";
import { between, clampZoom, inside, round, turnOf, zoomStep, type Rect } from "./geometry.ts";
import { newKey, placeOf, textBoxes, type Edit, type FieldValue, type Mark, type Sheet, type Step, type Values } from "./model.ts";
import { pageData, pageWords, textRuns, widgetRect } from "./pagedata.ts";
import { signatureRect, type Board, type Point, type Tool } from "./PageView.tsx";
import { Pages } from "./Pages.tsx";
import { openPdf, pdfjs, type PdfJs } from "./pdfjs.ts";
import { pendingKey, release, sessionFor, type Server } from "./session.ts";
import { SignDialog } from "./SignDialog.tsx";
import type { Signature } from "./signature.ts";
import { reordered, Thumbs } from "./Thumbs.tsx";
import { VersionsDialog } from "./Versions.tsx";
import "./pdf.css";

interface Info {
  entry: DriveEntry;
  pages: PdfPageInfo[];
  fields: PdfFieldInfo[];
}

/** One loading of the file. */
interface Doc {
  /** which screen loaded it: another one's may already be thrown away */
  owner: symbol;
  pdf: PDFDocumentProxy;
  lib: PdfJs;
  info: Info;
  n: number;
}

const TOOLS: { id: Tool; label: string; icon: typeof Type }[] = [
  { id: "select", label: "Select", icon: MousePointer2 },
  { id: "text", label: "Text", icon: Type },
  { id: "check", label: "Check", icon: Check },
  { id: "highlight", label: "Highlight", icon: Highlighter },
  { id: "whiteout", label: "White out", icon: Eraser },
  { id: "sign", label: "Sign", icon: SignatureIcon },
];

/** The warning said once in each file white out is used in. */
export const WHITEOUT_NOTE = "White out only covers. Covered text is still in the file, so don’t use it to hide secrets.";
const whiteoutKey = (fileId: string) => `wisp.pdf.whiteout.${fileId}`;

const same = (a: FieldValue | undefined, b: FieldValue | undefined) => JSON.stringify(a ?? "") === JSON.stringify(b ?? "");

/** A drag straight along a line still covers a line's height. */
export function atLeast(r: Rect, height = 12): Rect {
  return r.height >= height ? r : { ...r, y: r.y - (height - r.height) / 2, height };
}

function measurer(): (s: string) => number {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return (s) => s.length;
  ctx.font = "100px Helvetica, Arial, sans-serif";
  return (s) => ctx.measureText(s).width;
}

export default function Editor({ entry, onBack }: { entry: DriveEntry; onBack: () => void }) {
  const ref = entry.id ?? entry.path;
  const me = useStore((s) => s.me);
  const userId = me?.user.id ?? "";
  const who = useWho();
  const phone = useIsPhone();
  const [meta, setMeta] = useState(entry);
  const [instance] = useState(() => Symbol("pdf"));

  const key = pendingKey(userId, ref);
  const [session] = useState(() => {
    const server: Server = {
      edit: (ops, ifVersion) => api<DriveEntry>("POST", "/api/drive/pdf/edit", { path: ref, ops, ifVersion }),
      restore: (version, ifVersion) => drive.restoreVersion(ref, version, ifVersion),
      madeByMe: async (version) => (await drive.versions(ref)).some((v) => v.version === version && v.by.kind !== "agent" && v.by.id === userId),
    };
    return sessionFor(key, server);
  });
  useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  const handle = session.handle as Doc | null;
  const doc = handle?.owner === instance ? handle : null;

  const [problem, setProblem] = useState<{ text: string; retry?: boolean } | null>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [zoom, setZoom] = useState(1);
  const [draft, setDraftState] = useState<Mark[] | null>(null);
  const draftRef = useRef<Mark[] | null>(null);
  const setDraft = (d: Mark[] | null) => setDraftState((draftRef.current = d));
  const [current, setCurrent] = useState(0);
  const [goto, setGoto] = useState<{ key: string; n: number } | null>(null);
  const [focus, setFocus] = useState<Board["focus"]>(null);
  const [signature, setSignature] = useState<Signature | null>(null);
  /** the signature box the dialog was opened from */
  const [signing, setSigning] = useState<{ page: string; rect: Rect } | "tool" | null>(null);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [dialog, setDialog] = useState<"versions" | "send" | "pages" | "add" | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [theirs, setTheirs] = useState<string | null>(null);
  const [whiteoutNote, setWhiteoutNote] = useState(false);

  const sheets = doc ? session.sheets : [];
  const readOnly = meta.access === "read";

  // --- loading, and loading again when the file changes ---------------------------------------------

  const alive = useRef(true);
  const busy = useRef(false);
  const again = useRef(false);
  const count = useRef(0);
  /** set when the next loading shows someone else's change */
  const external = useRef<DriveEntry | null>(null);

  const loadOnce = async () => {
    const info = await api<Info>("GET", `/api/drive/pdf?path=${encodeURIComponent(ref)}`);
    const [blob, lib] = await Promise.all([driveBlob(ref, info.entry.version!), pdfjs()]);
    const pdf = await openPdf(await blob.arrayBuffer());
    if (!alive.current) return void pdf.loadingTask.destroy();
    const before: Values | null = session.handle ? session.shownValues : null;
    const loaded: Doc = { owner: instance, pdf, lib, info, n: ++count.current };
    await session.load({
      version: info.entry.version!,
      sheets: info.pages.map((p) => ({ key: newKey("p"), src: p.page, turn: turnOf(p.rotation), width: p.width, height: p.height })),
      values: Object.fromEntries(info.fields.map((f) => [f.name, f.value])),
      words: (src) => pageWords(pdf, src),
      handle: loaded,
    });
    setMeta(info.entry);
    setProblem(null);
    const by = external.current?.updatedBy;
    external.current = null;
    if (!by || (by.kind !== "agent" && by.id === userId)) return;
    const name = by.kind === "agent" ? (who.agents.find((a) => a.id === by.id)?.name ?? "An agent") : (who.members.find((m) => m.id === by.id)?.name ?? "Someone");
    setTheirs(`${name} changed this file.`);
    const names = new Set(info.fields.filter((f) => before && !same(before[f.name], f.value)).map((f) => f.name));
    if (names.size) setFlash({ names, by: name });
  };

  const load = async () => {
    if (busy.current) return void (again.current = true);
    busy.current = true;
    do {
      again.current = false;
      try {
        await loadOnce();
      } catch (e) {
        if (!alive.current) break;
        const status = (e as { status?: number }).status;
        setProblem(
          status === undefined && !(e as Error).name.endsWith("Exception")
            ? { text: "Couldn’t open this PDF. Check your connection.", retry: true }
            : status === 404
              ? { text: "This file isn’t here any more." }
              : entry.size === 0
                ? { text: "This file is empty." }
                : status === undefined
                  ? { text: "This PDF can’t be shown here. Download it to open it." }
                  : { text: (e as Error).message, retry: status >= 500 },
        );
      }
    } while (again.current && alive.current);
    busy.current = false;
  };

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
      commitRef.current();
      release(key);
    };
  }, []);
  useEffect(() => () => void doc?.pdf.loadingTask.destroy(), [doc?.pdf]);
  useEffect(() => {
    if (session.stale) void load();
  }, [session.stale]);
  useEffect(() => {
    if (session.note) notify({ text: session.note, bad: true }), (session.note = "");
  }, [session.note]);

  const changes = useDriveVersion();
  useEffect(() => {
    if (!changes) return;
    if (!doc || session.stale) return void load();
    void (async () => {
      // our own save says so too: wait until we know the version it made
      await session.settle();
      const now = await drive.info(ref);
      if (!alive.current) return;
      setMeta(now);
      if ((now.version ?? 0) > session.version) {
        external.current = now;
        await load();
      }
    })().catch((e: { status?: number }) => e.status === 404 && alive.current && setProblem({ text: "This file isn’t here any more." }));
  }, [changes]);

  useEffect(() => {
    if (!flash && !theirs) return;
    const t = setTimeout(() => (setFlash(null), setTheirs(null)), 4000);
    return () => clearTimeout(t);
  }, [flash, theirs]);

  // --- changing things ------------------------------------------------------------------------------

  const step = (...edits: Edit[]) => session.add({ id: newKey("s"), edits });

  /** Put what's being typed or placed onto its page. */
  const commit = () => {
    const d = draftRef.current;
    if (!d) return;
    setDraft(null);
    const marks = d.filter((m) => m.type !== "text" || m.text?.trim());
    if (marks.length) step(...marks.map((mark): Edit => ({ kind: "mark", mark: mark.type === "text" ? { ...mark, text: mark.text!.replace(/\s+$/, "") } : mark })));
  };
  const commitRef = useRef(commit);
  commitRef.current = commit;

  const words = async (sheet: Sheet) => (doc && sheet.src !== null ? await pageWords(doc.pdf, sheet.src).catch(() => "") : "");

  const mark = async (sheet: Sheet, type: Mark["type"], box: Rect, rest: Partial<Mark> = {}): Promise<Mark> => {
    const r = inside(box, sheet);
    return { id: newKey("m"), type, page: sheet.key, turn: sheet.turn, x: round(r.x), y: round(r.y), width: r.width, height: r.height, print: await words(sheet), ...rest };
  };

  const placeSignature = async (sheet: Sheet, s: Signature, at: Point, into: Rect | null) => {
    const room = into ?? { width: Math.min(160, sheet.width * 0.5), height: 80 };
    const width = Math.min(room.width, (room.height * s.width) / s.height);
    const height = (width * s.height) / s.width;
    const x = into ? into.x + (into.width - width) / 2 : at.x - width / 2;
    const y = into ? into.y + (into.height - height) / 2 : at.y - height / 2;
    commit();
    // one at a time: the next click sets this one down rather than signing again
    setTool("select");
    setDraft([await mark(sheet, "image", { x, y, width, height }, { data: s.data })]);
  };

  /** the form field under a point, if there's one that can be filled */
  const fieldAt = async (sheet: Sheet, at: Point) => {
    if (!doc || sheet.src === null) return null;
    const data = await pageData(doc.pdf, sheet.src, doc.lib.OPS as unknown as Record<string, number>);
    const widget = data.widgets.find((w) => {
      const r = widgetRect(w, sheet.turn);
      const info = doc.info.fields.find((f) => f.name === w.name);
      return info && !info.readOnly && !w.readOnly && at.x >= r.x && at.x <= r.x + r.width && at.y >= r.y && at.y <= r.y + r.height;
    });
    return widget ? { widget, data, info: doc.info.fields.find((f) => f.name === widget.name)! } : null;
  };

  const onPoint = async (sheet: Sheet, at: Point) => {
    commit();
    const field = tool === "text" || tool === "check" ? await fieldAt(sheet, at) : null;
    // a click on the form's own box fills it, rather than drawing over it
    if (field && tool === "text" && field.widget.kind === "text") {
      setTool("select");
      requestAnimationFrame(() => [...document.querySelectorAll<HTMLElement>(`[data-page="${sheet.key}"] [data-field]`)].find((e) => e.dataset.field === field.widget.name)?.focus());
      return;
    }
    if (field && tool === "check" && (field.widget.kind === "checkbox" || field.widget.kind === "radio")) {
      const before = session.shownValues[field.widget.name] ?? null;
      const value = field.widget.kind === "radio" ? radioOption(field.widget, field.info.options) : before !== true;
      return onFill(field.widget.name, value, before, false, field.widget.label);
    }
    if (tool === "text") {
      setDraft([await mark(sheet, "text", { x: at.x, y: at.y - 8, width: Math.max(40, Math.min(220, sheet.width - at.x)), height: 15 }, { text: "", size: 12 })]);
    } else if (tool === "check") {
      step({ kind: "mark", mark: await mark(sheet, "check", { x: at.x - 7, y: at.y - 7, width: 14, height: 14 }) });
    } else if (tool === "sign") {
      const data = doc && sheet.src !== null ? await pageData(doc.pdf, sheet.src, doc.lib.OPS as unknown as Record<string, number>) : null;
      const into = data ? signatureRect(data, sheet, at) : null;
      if (signature) await placeSignature(sheet, signature, at, into);
      else setSigning(into ? { page: sheet.key, rect: into } : "tool");
    } else if (tool === "highlight" || tool === "whiteout") {
      // from the keyboard: a box to move and size
      setDraft([await mark(sheet, tool, { x: at.x - 60, y: at.y - 8, width: 120, height: 16 })]);
      if (tool === "whiteout") warnWhiteout();
    }
  };

  const warnWhiteout = () => {
    try {
      if (localStorage.getItem(whiteoutKey(ref))) return;
      localStorage.setItem(whiteoutKey(ref), "1");
    } catch {}
    setWhiteoutNote(true);
  };

  const onDrag = async (sheet: Sheet, from: Point, to: Point) => {
    commit();
    let boxes: Rect[] = [];
    if (tool === "highlight" && doc && sheet.src !== null) boxes = textBoxes(await textRuns(doc.pdf, sheet.src, sheet.turn).catch(() => []), from, to, measurer());
    if (!boxes.length) boxes = [atLeast(between(from, to))];
    const type = tool === "whiteout" ? "whiteout" : "highlight";
    const marks = await Promise.all(boxes.map((b) => mark(sheet, type, b)));
    step(...marks.map((m): Edit => ({ kind: "mark", mark: m })));
    if (type === "whiteout") warnWhiteout();
  };

  const pick = (stepId: string) => {
    commit();
    const taken = session.take(stepId);
    if (!taken) return;
    const marks = taken.edits.flatMap((e) => (e.kind === "mark" ? [e.mark] : []));
    const sheet = session.sheets.find((s) => s.key === marks[0]?.page);
    if (sheet) setDraft(marks.map((m) => ({ ...m, ...placeOf(m, sheet), turn: sheet.turn })));
  };

  const onFill = (name: string, value: FieldValue, before: FieldValue, merge: boolean, label: string) => {
    const type = doc?.info.fields.find((f) => f.name === name)?.type;
    const choice = type === "radio" || type === "dropdown" || type === "list";
    session.add({ id: newKey("s"), edits: [{ kind: "fill", name, value, before, ...(choice ? { label: "choice" } : { label }) }] }, merge);
  };

  const useSignature = (s: Signature) => {
    const target = signing;
    setSignature(s);
    setSigning(null);
    setTool("sign");
    if (target && target !== "tool") {
      const sheet = session.sheets.find((x) => x.key === target.page);
      if (sheet) void placeSignature(sheet, s, { x: 0, y: 0 }, target.rect);
    }
  };

  /** Which of the document's pages have a field to Tab to: read quietly once it's open. */
  const fieldPages = useRef(new Set<number>());
  useEffect(() => {
    const found = new Set<number>();
    fieldPages.current = found;
    if (!doc || !doc.info.fields.some((f) => !f.readOnly && f.type !== "button")) return;
    let off = false;
    const writable = new Set(doc.info.fields.filter((f) => !f.readOnly).map((f) => f.name));
    void (async () => {
      for (let src = 1; src <= doc.pdf.numPages && !off; src++) {
        const data = await pageData(doc.pdf, src, doc.lib.OPS as unknown as Record<string, number>);
        if (data.widgets.some((w) => !w.readOnly && writable.has(w.name) && !(w.kind === "signature" && data.signed.has(w.id)))) found.add(src);
      }
    })().catch(() => {});
    return () => void (off = true);
  }, [doc?.pdf]);

  const onLeave = (index: number, dir: 1 | -1): boolean => {
    for (let i = index + dir; i >= 0 && i < sheets.length; i += dir) {
      const sheet = sheets[i]!;
      if (sheet.src === null || !fieldPages.current.has(sheet.src)) continue;
      setGoto({ key: sheet.key, n: Date.now() });
      setFocus({ page: sheet.key, end: dir });
      return true;
    }
    return false;
  };

  // --- pages ------------------------------------------------------------------------------------------

  const go = (pageKey: string) => setGoto({ key: pageKey, n: Date.now() });

  const move = (from: number, to: number) => {
    commit();
    const before = session.sheets.map((s) => s.key);
    step({ kind: "order", order: reordered(before, from, to), before });
  };

  const addBlank = (after: number) => {
    commit();
    const like = session.sheets[after]!;
    const pageKey = newKey("p");
    step({ kind: "add", key: pageKey, at: after + 2, width: like.width, height: like.height });
    requestAnimationFrame(() => go(pageKey));
  };

  const addPdf = (added: Added) => {
    commit();
    setDialog(null);
    step({ kind: "insert", from: added.from, data: added.data, at: current + 2, pages: added.pages.map((p) => ({ ...p, key: newKey("p") })) });
  };

  const pageMenu = (i: number): MenuItem[] => [
    { label: `Rotate page ${i + 1}`, onSelect: () => (commit(), step({ kind: "rotate", page: session.sheets[i]!.key, degrees: 90 })) },
    ...(i > 0 ? [{ label: "Move up", onSelect: () => move(i, i - 1) }] : []),
    ...(i < sheets.length - 1 ? [{ label: "Move down", onSelect: () => move(i, i + 2) }] : []),
    ...(sheets.length > 1 ? [{ label: `Delete page ${i + 1}…`, danger: true, onSelect: () => setDeleting(i) }] : []),
    "divider",
    { label: "Add a blank page", onSelect: () => addBlank(i) },
    { label: "Add pages from a PDF…", onSelect: () => (setCurrent(i), setDialog("add")) },
  ];

  // --- undo, zoom, keys -------------------------------------------------------------------------------

  const undo = () => {
    if (draftRef.current) return setDraft(null);
    void session.undo();
  };
  const redo = () => (commit(), session.redo());

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (!doc || document.querySelector('[aria-modal="true"], [role="menu"]')) return;
    const mod = e.metaKey || e.ctrlKey;
    const typing = (e.target as HTMLElement).matches?.('input:not([type="checkbox"]):not([type="radio"]), textarea, [contenteditable="true"]');
    const k = e.key.toLowerCase();
    if (mod && (e.key === "=" || e.key === "+")) (e.preventDefault(), setZoom((z) => zoomStep(z, 1)));
    else if (mod && (e.key === "-" || e.key === "_")) (e.preventDefault(), setZoom((z) => zoomStep(z, -1)));
    else if (mod && e.key === "0") (e.preventDefault(), setZoom(1));
    else if (mod && !typing && !readOnly && (k === "z" || k === "y")) (e.preventDefault(), k === "y" || e.shiftKey ? redo() : undo());
    else if (e.key === "Escape") {
      if (draftRef.current) commit();
      else if (tool !== "select") setTool("select");
    } else if (draftRef.current && !typing && (e.target as HTMLElement).closest?.("[data-draft]") && !(e.target as HTMLElement).closest('[role="toolbar"]')) {
      const d = draftRef.current;
      const sheet = session.sheets.find((s) => s.key === d[0]!.page)!;
      const by = e.shiftKey ? 10 : 1;
      const dx = e.key === "ArrowLeft" ? -by : e.key === "ArrowRight" ? by : 0;
      const dy = e.key === "ArrowUp" ? -by : e.key === "ArrowDown" ? by : 0;
      if (dx || dy) (e.preventDefault(), setDraft(d.map((m) => ({ ...m, ...inside({ ...m, x: m.x + dx, y: m.y + dy }, sheet) }))));
      else if (e.key === "Delete" || e.key === "Backspace") (e.preventDefault(), setDraft(null));
      else if (e.key === "Enter") (e.preventDefault(), commit());
    }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    const leaving = () => commitRef.current();
    window.addEventListener("keydown", on);
    window.addEventListener("pagehide", leaving);
    return () => {
      window.removeEventListener("keydown", on);
      window.removeEventListener("pagehide", leaving);
    };
  }, []);

  const choose = (id: Tool) => {
    commit();
    setTool(id);
    if (id === "sign") setSigning("tool");
  };

  // --- out of this screen -----------------------------------------------------------------------------

  const flush = async () => {
    commit();
    return session.flush();
  };

  const download = async () => {
    try {
      const saved = !doc || (await flush());
      const blob = await driveBlob(ref);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = meta.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
      if (!saved) notify({ text: "Your last changes aren’t saved yet, so they aren’t in this download.", bad: true });
    } catch (e) {
      fail(e);
    }
  };

  const restore = async (version: number) => {
    if (!(await flush())) throw new Error("Your last changes aren’t saved yet. Try again once they are.");
    await drive.restoreVersion(ref, version, session.version);
    await load();
  };

  // --- the screen -------------------------------------------------------------------------------------

  const unsent = new Map(session.queue.flatMap((s) => s.edits.flatMap((e) => (e.kind === "mark" ? [[e.mark.id, s.id] as const] : []))));
  const marks = session.steps.flatMap((s) => s.edits.flatMap((e) => (e.kind === "mark" ? [{ mark: e.mark, step: unsent.get(e.mark.id) ?? null }] : [])));

  const board: Board | null = doc && {
    lib: doc.lib,
    pdf: doc.pdf,
    load: doc.n,
    readOnly,
    tool,
    values: session.shownValues,
    known: new Map(doc.info.fields.map((f) => [f.name, f])),
    marks,
    draft,
    flash,
    focus,
    onFocused: () => setFocus(null),
    onFill,
    onSign: (sheet, rect) => {
      commit();
      if (signature) void placeSignature(sheet, signature, { x: 0, y: 0 }, rect);
      else setSigning({ page: sheet.key, rect });
    },
    onPoint: (sheet, at) => void onPoint(sheet, at),
    onDrag: (sheet, from, to) => void onDrag(sheet, from, to),
    onPick: pick,
    onDraft: setDraft,
    onDone: commit,
    onDelete: () => setDraft(null),
    onLeave,
  };

  const unsaved = session.queue.length > 0;
  const status = !doc || readOnly ? "" : session.state === "error" ? "Couldn’t save" : session.state === "saving" || unsaved ? "Saving…" : session.state === "saved" ? "Saved" : "";

  const note = (text: string, action?: ReactNode, bad?: boolean) => (
    <div role={bad ? "alert" : "status"} className="shrink-0 flex items-center justify-center gap-3 min-h-9 px-4 py-1 border-b border-line text-sm">
      <span className={cx("min-w-0", bad ? "text-bad" : "text-muted")}>{text}</span>
      {action}
    </div>
  );
  const link = "btn btn-ghost max-md:h-11 shrink-0";

  const toolbar = doc && !readOnly && (
    <div role="toolbar" aria-label="PDF" className="shrink-0 flex items-center md:justify-center gap-0.5 h-[46px] max-md:h-[52px] px-2 overflow-x-auto border-b border-line max-md:border-b-0 max-md:border-t [scrollbar-width:none]">
      {TOOLS.map(({ id, label, icon: Icon }) => (
        <button key={id} type="button" aria-pressed={tool === id} onClick={() => choose(id)} className={cx("flex shrink-0 items-center gap-[7px] h-8 max-md:h-11 pointer-coarse:h-11 px-[11px] rounded-[8px] text-[13px] font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring", tool === id ? "bg-(--selected) text-ink" : "text-muted hover:bg-hover hover:text-ink")}>
          <Icon size={16} strokeWidth={1.75} aria-hidden />
          {label}
        </button>
      ))}
      <span aria-hidden className="shrink-0 w-px h-[18px] mx-1.5 bg-line" />
      <button
        type="button"
        aria-haspopup={phone ? "dialog" : "menu"}
        onClick={(e) => (commit(), phone ? setDialog("pages") : setMenu({ ...under(e.currentTarget, pageMenu(current)), right: false, x: e.currentTarget.getBoundingClientRect().left }))}
        className="flex shrink-0 items-center gap-[7px] h-8 max-md:h-11 pointer-coarse:h-11 px-[11px] rounded-[8px] text-[13px] font-medium text-muted hover:bg-hover hover:text-ink outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Files size={16} strokeWidth={1.75} aria-hidden />
        Pages
      </button>
    </div>
  );

  const trail = crumbs(meta.path, who);
  return (
    <section aria-label={meta.name} className="flex-1 min-w-0 min-h-0 h-full flex flex-col bg-panel relative" onPointerDownCapture={(e) => draftRef.current && !(e.target as HTMLElement).closest("[data-draft], [role='dialog']") && commit()}>
      <Bar crumbs={trail} onBack={onBack}>
        <span role="status" className={cx("text-xs whitespace-nowrap mr-1", session.state === "error" ? "text-bad" : "text-faint")}>
          {status}
        </span>
        {doc && (
          <button type="button" className="max-md:hidden text-xs text-faint hover:text-ink whitespace-nowrap h-8 px-2 rounded-[8px] outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setDialog("versions")}>
            Original kept
          </button>
        )}
        {doc && !readOnly && (
          <>
            <ToolButton label="Undo" onClick={undo} disabled={!session.canUndo && !draft}>
              <Undo2 size={17} strokeWidth={1.75} />
            </ToolButton>
            {session.canRedo && (
              <ToolButton label="Redo" onClick={redo}>
                <Redo2 size={17} strokeWidth={1.75} />
              </ToolButton>
            )}
          </>
        )}
        <ToolButton label="Earlier versions" onClick={() => (commit(), setDialog("versions"))}>
          <History size={17} strokeWidth={1.75} />
        </ToolButton>
        <ToolButton label="Download" onClick={() => void download()}>
          <Download size={17} strokeWidth={1.75} />
        </ToolButton>
        {me?.role !== "guest" && (
          <ToolButton label="Send to a chat" onClick={() => (commit(), setDialog("send"))}>
            <Send size={17} strokeWidth={1.75} />
          </ToolButton>
        )}
      </Bar>
      {!phone && toolbar}

      {session.state === "error" &&
        note(
          session.error,
          session.stuck ? (
            <button type="button" className={link} onClick={undo}>
              Undo that change
            </button>
          ) : (
            <button type="button" className={link} onClick={() => void session.retry()}>
              Try again
            </button>
          ),
          true,
        )}
      {doc && readOnly && note("You can view this file but not change it.")}
      {whiteoutNote &&
        note(
          WHITEOUT_NOTE,
          <ToolButton label="Dismiss" onClick={() => setWhiteoutNote(false)}>
            <X size={15} />
          </ToolButton>,
        )}
      {theirs && note(theirs)}
      {problem && doc && note(problem.text, problem.retry && <button type="button" className={link} onClick={() => void load()}>Try again</button>, true)}

      {board ? (
        <div className="flex-1 min-h-0 flex">
          {!phone && <Thumbs lib={board.lib} pdf={board.pdf} sheets={sheets} current={current} canEdit={!readOnly} className="w-[122px] shrink-0 border-r border-line" onGo={go} onMove={move} menu={pageMenu} onMenu={setMenu} onDelete={(i) => sheets.length > 1 && setDeleting(i)} />}
          <Pages board={board} sheets={sheets} zoom={zoom} onZoom={(f) => setZoom((z) => clampZoom(f(z)))} phone={phone} goto={goto} onCurrent={setCurrent} />
        </div>
      ) : (
        <div className="flex-1 min-h-0">
          {problem ? (
            <Blank text={problem.text} action={problem.retry ? { label: "Try again", onClick: () => (setProblem(null), void load()) } : { label: "Download", onClick: () => void download() }}>
              {session.unsaved && <p className="text-sm text-muted">Changes you haven’t saved are still on this device.</p>}
            </Blank>
          ) : (
            <Quiet />
          )}
        </div>
      )}

      {phone && toolbar}
      {doc && !readOnly && <AskAgent entry={meta} who={who} thing="PDF" before={flush} className={phone ? "shrink-0 m-2" : "absolute left-1/2 -translate-x-1/2 bottom-[18px] w-[min(560px,calc(100%-32px))]"} />}

      {menu && <PointMenu at={menu} onClose={() => setMenu(null)} />}
      {signing && <SignDialog userId={userId} onUse={useSignature} onClose={() => (setSigning(null), signature || setTool("select"))} />}
      {dialog === "versions" && <VersionsDialog entry={meta} canRestore={!readOnly} onClose={() => setDialog(null)} onRestore={restore} />}
      {dialog === "send" && <SendToChat entry={meta} before={flush} onClose={() => setDialog(null)} />}
      {dialog === "add" && <AddPagesDialog entry={meta} onAdd={addPdf} onClose={() => setDialog(null)} />}
      {dialog === "pages" && board && (
        <Modal title="Pages" onClose={() => setDialog(null)} wide>
          <div className="flex flex-col gap-3">
            <Thumbs
              lib={board.lib}
              pdf={board.pdf}
              sheets={sheets}
              current={current}
              canEdit={!readOnly}
              grid
              className="pdf-desk h-[52vh] rounded-xl border border-line"
              onGo={(k) => (setDialog(null), go(k))}
              onMove={move}
              menu={pageMenu}
              onMenu={setMenu}
              onDelete={(i) => sheets.length > 1 && setDeleting(i)}
            />
            {!readOnly && (
              <div className="flex flex-wrap gap-2">
                <Button className="h-11" onClick={() => addBlank(sheets.length - 1)}>
                  Add a blank page
                </Button>
                <Button className="h-11" onClick={() => (setCurrent(sheets.length - 1), setDialog("add"))}>
                  Add pages from a PDF…
                </Button>
              </div>
            )}
          </div>
        </Modal>
      )}
      {deleting !== null && (
        <ConfirmDialog
          title={`Delete page ${deleting + 1}?`}
          body="It stays in earlier versions."
          confirm="Delete"
          keep="Cancel"
          danger
          onConfirm={() => {
            commit();
            step({ kind: "delete", pages: [session.sheets[deleting]!.key] });
            setDeleting(null);
          }}
          onClose={() => setDeleting(null)}
        />
      )}
      {session.clashes.length > 0 && (
        <Modal title="This file changed while you were editing" onClose={() => session.resolve(false)}>
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted">These changes of yours no longer fit:</p>
            <ul className="text-sm max-h-[35vh] overflow-y-auto">
              {session.clashes.map((c, i) => (
                <li key={i} className="py-1 truncate">
                  {c.label}
                </li>
              ))}
            </ul>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" className="max-md:h-11" onClick={() => session.resolve(false)}>
                Leave theirs
              </Button>
              {session.clashes.some((c) => c.mine) && (
                <Button variant="primary" className="max-md:h-11" autoFocus onClick={() => session.resolve(true)}>
                  Add mine anyway
                </Button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
