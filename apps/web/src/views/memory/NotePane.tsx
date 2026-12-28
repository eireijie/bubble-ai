import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { BookOpen, Calendar, CircleDot, ExternalLink, FolderInput, Lock, MoreHorizontal, PencilLine, Plus, Send, Tag, Text, Trash2, User, Pencil } from "lucide-react";
import { api } from "../../api.ts";
import { useStore } from "../../store.ts";
import { renderMarkdown } from "../../markdown.ts";
import { RoundButton } from "../../components/kit.tsx";
import { Button, cx, timeAgo } from "../../components/ui.tsx";
import { saveWords } from "../files/doc/DocView.tsx";
import { type Draft, type Saver, type SaveState } from "../files/doc/saver.ts";
import { asItWas, follow, followCaret, followKept, keptFor, keptNow, noteSaver, openNotes } from "./noteSaver.ts";
import { RoundMenu } from "../vault/RoundMenu.tsx";
import { fileName } from "./graphLayout.ts";
import { obsidianLink, onHubMachine, useMemoryStorage } from "../../obsidian.ts";
import { type Note } from "./NoteView.tsx";
import { DeleteDialog, MoveDialog, RenameDialog } from "./NoteDialogs.tsx";
import { folderSteps, noteName, useFolderLabel, whoIs } from "./parts.tsx";
import { bodyOnly } from "./logic.ts";
import { type NoteMeta } from "./Sidebar.tsx";
import { handoffParty, linkText, openLink, suggestNotes, toggleTask } from "./vaultLogic.ts";

/** A note as the Memory page shows it, with what the panel beside it and the bar under it need. */
export interface OpenNote extends Note {
  version?: number;
  outgoing?: { target: string; path: string | null }[];
}
export interface NoteInfo {
  note: OpenNote;
  /** the text as it is now, edits included */
  content: string;
  editing: boolean;
}

type MenuItems = ComponentProps<typeof RoundMenu>["items"];
const round = { size: 16, strokeWidth: 1.8, "aria-hidden": true } as const;

/**
 * One note, as Obsidian shows it: where it lives, its properties, then the text. ⌘E switches between
 * reading it and writing it; what's written saves itself. Links, tags and tasks work while reading.
 */
export function NotePane({
  path,
  notes,
  resolve,
  readOnly,
  active,
  onInfo,
  onOpen,
  onWrite,
  onSearch,
  onShare,
  onStorage,
  onChanged,
  onMoved,
  editFirst,
  leading,
  tools,
  extras = [],
}: {
  path: string;
  notes: NoteMeta[];
  resolve: (t: string, from?: string | null) => string | null;
  readOnly?: boolean;
  /** the tab on show: only it answers ⌘E */
  active: boolean;
  onInfo: (info: NoteInfo | null) => void;
  onOpen: (path: string, fresh: boolean) => void;
  onWrite?: (title: string) => void;
  onSearch: (q: string) => void;
  onShare: (path: string) => void;
  onStorage: () => void;
  onChanged: () => void;
  onMoved: (from: string, to: string | null) => void;
  /** a note just made here opens straight into writing */
  editFirst?: boolean;
  /** before the breadcrumb: the phone's back circle */
  leading?: ReactNode;
  /** round buttons before Edit: search and the graph */
  tools?: ReactNode;
  /** more for the "…" menu: the links, outline and history beside it */
  extras?: MenuItems;
}) {
  const [note, setNote] = useState<OpenNote | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noRoom, setNoRoom] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [save, setSave] = useState<{ state: SaveState; message?: string }>({ state: "saved" });
  const [dialog, setDialog] = useState<"rename" | "move" | "delete" | null>(null);
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  const memoryVersion = useStore((s) => s.memoryVersion);
  const storage = useMemoryStorage();
  const label = useFolderLabel();
  const handles = useMemo(() => new Set(agents.map((a) => a.handle)), [agents]);
  const textRef = useRef<HTMLDivElement>(null);
  const workspaceId = useStore((s) => s.me?.workspace.id);
  const meId = useStore((s) => s.me?.user.id);
  const saver = useRef<Saver | null>(null);
  const reload = useRef(() => {});
  /** its new name, when somebody moved it while it's open here */
  const [went, setWent] = useState<string | null>(null);
  const wentTo = useRef<string | null>(null);
  const editing = useRef(false);
  editing.current = draft !== null;
  // pending while a word is half composed (accents, Japanese, phone keyboards)
  const composed = useRef(Promise.resolve());

  // ---- reading and saving ----------------------------------------------------------------
  useEffect(() => {
    let live = true;
    let opening = false;
    const read = (n: OpenNote) => {
      setError(null);
      setNote(n);
      // it came back
      setSave((was) => (was.state === "error" && !saver.current?.dirty ? { state: "saved" } : was));
    };
    const failed = (e: Error & { status?: number }) => {
      // a save that can't reach the server is said above the text, not instead of the note
      if (live && (!saver.current || e.status === 404)) setError(e.message);
      throw e;
    };
    const mayWrite = (n: OpenNote) => !readOnly && (n.access === "edit" || n.access === "manage");
    const opened = async (n: OpenNote, before: Draft | null = null) => {
      const writer = mayWrite(n) ? (meId ?? null) : null;
      const kept = await keptFor(workspaceId ?? null, writer, path, before);
      if (!live) return;
      read(n);
      const sv = noteSaver<OpenNote>(workspaceId ?? null, path, writer, n, {
        read: (next) => {
          if (!live) return;
          if (writer || !meId || !mayWrite(next)) return read(next);
          // they may write in it from now on: it's opened anew, with what this device still has for it
          if (saver.current) openNotes.delete(saver.current);
          saver.current = null;
          opening = true;
          void opened(next, keptNow(workspaceId ?? null, meId, path)).finally(() => (opening = false));
        },
        wrote: () => onChanged(),
        // in the box at once: a key pressed before it got there would wipe the words that just arrived
        apply: (text) =>
          flushSync(() => {
            setNote((was) => (was ? { ...was, content: text } : was));
            setDraft((d) => (d === null ? null : text));
          }),
        settled: () => composed.current,
        persisted: (ok) => setNoRoom(!ok),
        // with nothing unsaved there is nothing to keep on screen
        gone: () => live && !saver.current?.dirty && saver.current?.status !== "conflict" && setError("Note not found"),
        moved: (to) => {
          if (!live) return;
          setWent((wentTo.current = to));
          // nobody is pulled out of a sentence: the page goes there when they're done
          if (!editing.current) onMoved(path, to);
        },
        state: (state, message) => {
          setSave({ state, message });
          // what's waiting for a choice is on screen
          if (state === "conflict" && saver.current) setDraft(saver.current.text);
        },
      }, kept);
      saver.current = sv;
      openNotes.add(sv);
      // typed here last time and never saved
      if (sv.dirty || sv.status === "conflict") {
        setDraft(sv.text);
        setSave({ state: sv.status });
      }
    };
    const missing = async (e: Error & { status?: number }) => {
      if (e.status !== 404 || !live) return failed(e);
      const to = await follow(workspaceId ?? null, meId ?? null, path);
      if (to) return void (live && onMoved(path, to));
      // deleted, with words typed here that never got there: they're shown again, to be copied
      const kept = readOnly ? null : await keptFor(workspaceId ?? null, meId ?? null, path);
      if (!kept) return failed(e);
      await opened({ path, title: noteName(path), tags: [], links: [], ...asItWas(kept), frontmatter: {}, backlinks: [], access: "edit", editedBy: null, editedAt: null });
    };
    reload.current = () => {
      if (saver.current) return void saver.current.remote();
      if (opening) return;
      opening = true;
      const before = keptNow(workspaceId ?? null, meId ?? null, path);
      const kept = readOnly ? undefined : followKept(workspaceId ?? null, meId ?? null, path).catch(() => {});
      Promise.all([api<OpenNote>("GET", `/api/vault/note?path=${encodeURIComponent(path)}`), kept])
        .then(([n]) => opened(n, before), missing)
        .catch(() => {})
        .finally(() => (opening = false));
    };
    // closing or hiding the page saves what was typed
    const leave = () => void saver.current?.flush();
    const hidden = () => document.visibilityState === "hidden" && leave();
    const back = () => void saver.current?.retry();
    const unload = (e: BeforeUnloadEvent) => {
      if (!saver.current?.dirty) return;
      leave();
      e.preventDefault();
    };
    window.addEventListener("pagehide", leave);
    window.addEventListener("beforeunload", unload);
    window.addEventListener("online", back);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      live = false;
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("online", back);
      document.removeEventListener("visibilitychange", hidden);
      // leaving the note (another tab, another place) saves what was typed
      if (saver.current) {
        openNotes.delete(saver.current);
        void saver.current.close();
      }
      saver.current = null;
    };
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => reload.current(), [path, memoryVersion]);

  const canEdit = !readOnly && !!note && (note.access === "edit" || note.access === "manage");
  // what's on its way to the server too: a tick made while the one before it saves
  const shown = saver.current?.text ?? note?.content ?? "";
  const content = draft ?? shown;

  useEffect(() => {
    if (note) onInfo({ note, content, editing: draft !== null });
  }, [note, content, draft]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onInfo(null), []); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (text: string) => {
    saver.current?.edit(text);
    setDraft(text);
  };
  const startEditing = (text?: string) => {
    if (!canEdit) return;
    if (text === undefined) setDraft(shown);
    else change(text);
  };
  const stopEditing = async () => {
    const sv = saver.current;
    await sv?.flush();
    // text the server doesn't have stays in the editor
    if (sv?.dirty || sv?.status === "conflict") return;
    setDraft(null);
    if (wentTo.current) onMoved(path, wentTo.current);
  };
  const toggle = () => (draft === null ? startEditing() : stopEditing());
  const firstEdit = useRef(editFirst);
  useEffect(() => {
    if (firstEdit.current && canEdit) {
      firstEdit.current = false;
      startEditing();
    }
  }, [canEdit]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!active) return;
    const k = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key === "e" && canEdit) {
        e.preventDefault();
        toggle();
      } else if (key === "s" && draft !== null) {
        e.preventDefault();
        void saver.current?.flush();
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });

  // ---- reading ---------------------------------------------------------------------------
  const title = note?.title || noteName(path);
  const html = useMemo(() => renderMarkdown(bodyOnly(shown, title), { known: (t) => !!resolve(t, path), handles, stripFrontmatter: true, note: true }), [shown, resolve, path, handles, title]);

  // ![[notes]] embedded in this one: filled in with that note's text, one level deep
  useEffect(() => {
    const el = textRef.current;
    if (!el || draft !== null) return;
    let live = true;
    for (const box of el.querySelectorAll<HTMLElement>("[data-embed]")) {
      const target = resolve(box.dataset.embed!, path);
      if (!target || target === path) continue;
      api<Note>("GET", `/api/vault/note?path=${encodeURIComponent(target)}`).then(
        (n) => {
          if (!live) return;
          const head = `<div class="embed-head"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg><a class="wikilink" data-wikilink="${escapeAttr(box.dataset.embed!)}">${escapeHtml(n.title)}</a></div>`;
          box.innerHTML = head + `<div class="embed-body">${renderMarkdown(bodyOnly(n.content, n.title), { known: (t) => !!resolve(t, target), handles, stripFrontmatter: true })}</div>`;
        },
        () => {},
      );
    }
    return () => {
      live = false;
    };
  }, [html, draft, path, resolve, handles]);

  const onText = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    const link = t.closest<HTMLElement>("[data-wikilink]");
    if (link) {
      e.preventDefault();
      const found = resolve(link.dataset.wikilink!, path);
      if (found) onOpen(found, e.metaKey || e.ctrlKey);
      else if (!readOnly) onWrite?.(link.dataset.wikilink!);
      return;
    }
    const box = t.closest<HTMLInputElement>("input[data-task]");
    if (box) {
      if (!canEdit) return e.preventDefault();
      const next = toggleTask(shown, Number(box.dataset.task));
      setNote({ ...note!, content: next });
      saver.current?.edit(next);
      void saver.current?.flush();
      return;
    }
    const tag = t.closest<HTMLElement>(".tag");
    if (tag) onSearch(`tag:${tag.textContent!.replace(/^#/, "")}`);
  };

  if (error)
    return <p className="mx-auto max-w-[700px] px-8 pt-10 text-[14px] text-muted">{/not found/i.test(error) ? "This note was moved or deleted." : error}</p>;
  if (!note) return null;

  const words = saveWords(save.state, save.message);
  const here = went ?? path;
  const dir = here.split("/").slice(0, -1).join("/");
  const crumbs = dir ? folderSteps(dir).map((s, i) => (i === 0 ? label(s) : s)) : [];
  const openObsidian = () => {
    if (storage?.path && onHubMachine()) window.location.href = obsidianLink(storage.path, here);
    else onStorage();
  };
  const fm = note.frontmatter ?? {};
  const handoff = fm.type === "handoff";
  const author = note.editedBy ? whoIs(note.editedBy, agents, members, 14) : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-[62px] shrink-0 items-center gap-2 pl-6 pr-[18px] text-[13.5px] text-faint max-md:min-h-14 max-md:gap-1.5 max-md:pb-1 max-md:pl-3 max-md:pr-3 max-md:pt-[max(0.5rem,env(safe-area-inset-top))]">
        {leading}
        <nav aria-label="Where this note is" className="flex min-w-0 flex-1 items-center gap-1.5">
          {crumbs.map((c, i) => (
            <span key={i} className={cx("flex min-w-0 items-center gap-1.5", i > 0 && "max-md:hidden")}>
              <span className="truncate">{c}</span>
              <span aria-hidden>/</span>
            </span>
          ))}
          <span className="truncate text-ink">{fileName(here)}</span>
        </nav>
        {tools}
        {canEdit && <RoundButton icon={draft === null ? <Pencil {...round} /> : <BookOpen {...round} />} label={draft === null ? "Edit" : "Read"} title={draft === null ? "Edit (⌘E)" : "Read (⌘E)"} onClick={toggle} />}
        <RoundMenu
          icon={<MoreHorizontal {...round} />}
          label="More"
          items={[
            { label: "Who can see it", icon: <Lock size={17} />, onSelect: () => onShare(here) },
            ...(canEdit ? [{ label: "Rename", icon: <PencilLine size={17} />, onSelect: () => setDialog("rename") }, { label: "Move to…", icon: <FolderInput size={17} />, onSelect: () => setDialog("move") }] : []),
            ...extras,
            { label: "Open in Obsidian", icon: <ExternalLink size={17} />, onSelect: openObsidian },
            ...(canEdit ? ["divider" as const, { label: "Delete", icon: <Trash2 size={17} />, danger: true, onSelect: () => setDialog("delete") }] : []),
          ]}
        />
      </div>

      {words.long && (save.state !== "offline" || saver.current?.dirty) && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-card px-6 py-2 text-sm max-md:px-4">
          <span className="mr-auto">{words.long}</span>
          {save.state === "conflict" ? (
            <>
              <Button variant="ghost" onClick={() => void saver.current?.resolve("mine")} className="max-md:h-11">
                Keep mine
              </Button>
              <Button variant="ghost" onClick={() => void saver.current?.resolve("theirs")} className="max-md:h-11">
                Keep theirs
              </Button>
              <Button variant="primary" onClick={() => void saver.current?.resolve("both")} className="max-md:h-11">
                Keep both
              </Button>
            </>
          ) : (
            <Button variant="ghost" onClick={() => void saver.current?.retry()} className="max-md:h-11">
              Try again
            </Button>
          )}
        </div>
      )}
      {noRoom && (
        <p role="alert" className="shrink-0 border-b border-line px-6 py-2 text-sm text-bad max-md:px-4">
          This device has no room to keep your text. Stay on this page until it says Saved.
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto" data-note-scroll>
        <article className="mx-auto w-full max-w-[720px] px-8 max-md:px-5 pb-24 pt-4">
          {draft !== null ? (
            <SourceEditor value={draft} onChange={change} notes={notes} path={path} composed={composed} />
          ) : (
            <>
              {handoff && <HandoffHead fm={fm} at={note.editedAt} onReply={canEdit ? () => startEditing(`${shown.replace(/\s+$/, "")}\n\n## Reply\n`) : undefined} onShare={() => onShare(here)} />}
              <h1 className="mb-3 break-words text-[30px] font-bold leading-[38px] tracking-[-0.01em]">{title}</h1>
              <Properties fm={fm} tags={note.tags} resolve={(t) => resolve(t, path)} onOpen={onOpen} onSearch={onSearch} />
              <div ref={textRef} onClick={onText} onDoubleClick={() => canEdit && !window.getSelection()?.toString() && startEditing()} className={cx("prose-w vault-note pt-4", !readOnly && onWrite && "[&_.wikilink.missing]:cursor-pointer")} dangerouslySetInnerHTML={{ __html: html }} />
              {!bodyOnly(shown, title).trim() && canEdit && (
                <button onClick={() => startEditing()} className="mt-2 text-[15px] text-muted hover:text-ink">
                  Write something
                </button>
              )}
              {author && (
                <div className="mt-10 flex items-center gap-1.5 text-[12px] text-faint">
                  {author.avatar}
                  {author.name} · {note.editedAt ? timeAgo(note.editedAt) : ""}
                </div>
              )}
            </>
          )}
        </article>
      </div>

      {dialog === "rename" && <RenameDialog path={here} onClose={() => setDialog(null)} onDone={(to) => (setDialog(null), onMoved(path, to))} />}
      {dialog === "move" && <MoveDialog path={here} folders={[...new Set(notes.map((n) => n.path.split("/").slice(0, -1).join("/")).filter(Boolean))]} onClose={() => setDialog(null)} onDone={(to) => (setDialog(null), onMoved(path, to))} />}
      {dialog === "delete" && <DeleteDialog path={here} onClose={() => setDialog(null)} onDone={() => (setDialog(null), onMoved(path, null))} />}
    </div>
  );
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const escapeAttr = escapeHtml;

/** A handoff's top line: who handed it to whom, and when. */
function HandoffHead({ fm, at, onReply, onShare }: { fm: Record<string, string | string[]>; at: string | null; onReply?: () => void; onShare: () => void }) {
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  const from = typeof fm.from === "string" ? fm.from : "";
  const who = from ? whoIs(from, agents, members, 28) : null;
  const to = handoffParty(fm.to);
  return (
    <div className="mb-5 rounded-[10px] bg-accent-soft px-4 py-3">
      <div className="flex flex-wrap items-center gap-2.5">
        {who?.avatar ?? <Send size={18} className="text-muted" />}
        <div className="min-w-0 flex-1 basis-[180px] text-[14px]">
          <div>
            <strong>{who?.name ?? "Someone"}</strong> handed this to <strong>{to || "an agent"}</strong>
          </div>
          {at && <div className="text-[12px] text-muted">{timeAgo(at)}</div>}
        </div>
        {onReply && (
          <button onClick={onReply} className="h-8 max-md:h-10 rounded-[8px] bg-accent px-3 text-[13px] font-medium text-accent-ink hover:opacity-90">
            Reply in note
          </button>
        )}
        <button onClick={onShare} className="h-8 max-md:h-10 rounded-[8px] border border-control-line bg-control px-3 text-[13px] hover:bg-hover">
          Share
        </button>
      </div>
    </div>
  );
}

const PROP_ICON: Record<string, typeof Text> = { type: Text, status: CircleDot, due: Calendar, date: Calendar, created: Calendar, updated: Calendar, owner: User, from: User, to: User, person: User, people: User, author: User, tags: Tag };
const HIDDEN_PROPS = new Set(["title", "tags", "aliases", "cssclasses"]);

/** The note's properties (front matter), always in view like Obsidian's, with links and tags that work. */
function Properties({ fm, tags, resolve, onOpen, onSearch }: { fm: Record<string, string | string[]>; tags: string[]; resolve: (t: string) => string | null; onOpen: (p: string, fresh: boolean) => void; onSearch: (q: string) => void }) {
  const rows = Object.entries(fm).filter(([k, v]) => !HIDDEN_PROPS.has(k) && (Array.isArray(v) ? v.length : v !== ""));
  if (!rows.length && !tags.length) return null;
  const value = (k: string, v: string, i: number) => {
    const link = v.match(/^\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]$/);
    if (link) {
      const to = resolve(link[1]!);
      return to ? (
        <button key={i} onClick={(e) => onOpen(to, e.metaKey || e.ctrlKey)} className="text-[color:var(--vault-link)] underline decoration-[color:var(--vault-link)]/40 underline-offset-[3px] hover:decoration-[color:var(--vault-link)]">
          {link[2] ?? link[1]}
        </button>
      ) : (
        <span key={i} className="text-muted">
          {link[2] ?? link[1]}
        </span>
      );
    }
    if (k === "status") {
      const done = /^(done|complete|closed|shipped)$/i.test(v);
      const off = /^(dropped|cancel+ed|archived)$/i.test(v);
      return (
        <span key={i} className={cx("inline-flex h-[22px] items-center rounded-[6px] px-2 text-[12px] capitalize", off ? "bg-chip text-muted" : done ? "bg-chip text-ink" : "bg-[color-mix(in_oklab,var(--kind-shared)_16%,transparent)] text-[color:var(--kind-shared)]")}>
          {v}
        </span>
      );
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return <span key={i}>{new Date(v + "T00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</span>;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) && !isNaN(Date.parse(v))) return <span key={i}>{new Date(v).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}</span>;
    if (k === "type") return <span key={i} className="capitalize">{v}</span>;
    return (
      <span key={i} className="break-words">
        {v}
      </span>
    );
  };
  return (
    <dl className="mb-1 border-b border-line pb-3 text-[13px]" aria-label="Properties">
      {rows.map(([k, v]) => {
        const Icon = PROP_ICON[k] ?? Text;
        return (
          <div key={k} className="grid min-h-[30px] grid-cols-[132px_minmax(0,1fr)] items-center">
            <dt className="flex items-center gap-2 text-muted">
              <Icon size={14} aria-hidden />
              {k}
            </dt>
            <dd className="flex min-w-0 flex-wrap items-center gap-1.5">{(Array.isArray(v) ? v : [v]).map((x, i) => value(k, x, i))}</dd>
          </div>
        );
      })}
      {tags.length > 0 && (
        <div className="grid min-h-[30px] grid-cols-[132px_minmax(0,1fr)] items-center">
          <dt className="flex items-center gap-2 text-muted">
            <Tag size={14} aria-hidden />
            tags
          </dt>
          <dd className="flex flex-wrap gap-1.5">
            {tags.map((t) => (
              <button key={t} onClick={() => onSearch(`tag:${t}`)} className="inline-flex h-[22px] items-center rounded-[6px] bg-[color-mix(in_oklab,var(--vault-link)_14%,transparent)] px-2 text-[12px] text-[color:var(--vault-link)] hover:opacity-80">
                #{t}
              </button>
            ))}
          </dd>
        </div>
      )}
    </dl>
  );
}

// ---- writing -------------------------------------------------------------------------------

/** Where the caret sits in a textarea, measured with a hidden copy of its text. */
function caretPoint(el: HTMLTextAreaElement, pos: number): { x: number; y: number } {
  const div = document.createElement("div");
  const cs = getComputedStyle(el);
  for (const p of ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "paddingTop", "paddingLeft", "paddingRight", "borderTopWidth", "borderLeftWidth", "boxSizing", "width", "tabSize"] as const) (div.style as unknown as Record<string, string>)[p] = cs[p];
  div.style.position = "absolute";
  div.style.visibility = "hidden";
  div.style.whiteSpace = "pre-wrap";
  div.style.overflowWrap = "break-word";
  div.textContent = el.value.slice(0, pos);
  const mark = document.createElement("span");
  mark.textContent = "​";
  div.appendChild(mark);
  document.body.appendChild(div);
  const point = { x: mark.offsetLeft, y: mark.offsetTop + mark.offsetHeight };
  div.remove();
  return point;
}

/** The note's Markdown, as Obsidian's source mode: front matter and all, with [[ suggesting notes to link. */
function SourceEditor({ value, onChange, notes, path, composed }: { value: string; onChange: (v: string) => void; notes: NoteMeta[]; path: string; composed: { current: Promise<void> } }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState<number | null>(null);
  const [pick, setPick] = useState(0);
  const [closed, setClosed] = useState<number | null>(null);
  // the text in the box and where the cursor is in it
  const box = useRef<{ text: string; at: [number, number] }>({ text: value, at: [value.length, value.length] });
  const endWord = useRef(() => {});
  useEffect(() => () => endWord.current(), []);
  const link = caret !== null ? openLink(value, caret) : null;
  const others = useMemo(() => notes.filter((n) => n.path !== path), [notes, path]);
  const options = link && closed !== link.start ? suggestNotes(others, link.query) : [];
  const showing = !!link && closed !== link.start;
  const point = showing && ref.current && caret !== null ? caretPoint(ref.current, link!.start) : null;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
    // someone else's words arrived: the cursor stays where the person was writing
    if (value !== box.current.text) {
      const at = followCaret(box.current, value);
      if (document.activeElement === el) el.setSelectionRange(...at);
    }
  }, [value]);
  useEffect(() => {
    const el = ref.current;
    if (!el || el.dataset.focused) return;
    el.dataset.focused = "1";
    el.focus();
    el.setSelectionRange(value.length, value.length);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setPick(0), [link?.query]);

  const insert = (text: string) => {
    if (!link || caret === null) return;
    // a closing ]] typed already stays single
    const after = value.slice(caret).startsWith("]]") ? value.slice(caret + 2) : value.slice(caret);
    const next = `${value.slice(0, link.start)}[[${text}]]${after}`;
    const at = link.start + text.length + 4;
    onChange(next);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(at, at);
      setCaret(at);
    });
  };
  const choose = (i: number) => {
    if (i < options.length) insert(linkText(options[i]!.path, notes, options[i]!.title));
    else if (link?.query.trim()) insert(link.query.trim());
  };
  const count = options.length + (link?.query.trim() ? 1 : 0);

  return (
    <div className="relative">
      <textarea
        ref={ref}
        value={value}
        spellCheck
        aria-label="Note text"
        onChange={(e) => {
          box.current = { text: e.target.value, at: [e.target.selectionStart, e.target.selectionEnd] };
          onChange(e.target.value);
          setCaret(e.target.selectionStart);
        }}
        onSelect={(e) => {
          const t = e.target as HTMLTextAreaElement;
          box.current.at = [t.selectionStart, t.selectionEnd];
          setCaret(t.selectionStart);
        }}
        onCompositionStart={() => (composed.current = new Promise((done) => (endWord.current = done)))}
        onCompositionEnd={() => endWord.current()}
        onBlur={() => setTimeout(() => setCaret(null), 150)}
        onKeyDown={(e) => {
          if (!showing || !count) return;
          if (e.key === "ArrowDown") (e.preventDefault(), setPick((p) => (p + 1) % count));
          else if (e.key === "ArrowUp") (e.preventDefault(), setPick((p) => (p - 1 + count) % count));
          else if (e.key === "Enter" || e.key === "Tab") (e.preventDefault(), choose(pick));
          else if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), setClosed(link!.start));
        }}
        className="block min-h-[60vh] w-full resize-none overflow-hidden bg-transparent font-mono text-[14px] leading-[24px] text-ink outline-none"
      />
      {showing && count > 0 && point && (
        <div role="listbox" aria-label="Link to a note" className="absolute z-20 w-[300px] rounded-[10px] border border-line2 bg-panel p-1 shadow-float" style={{ left: Math.min(point.x, (ref.current?.clientWidth ?? 600) - 300), top: point.y + 4 }}>
          {options.map((n, i) => (
            <button key={n.path} role="option" aria-selected={i === pick} onMouseDown={(e) => (e.preventDefault(), choose(i))} className={cx("flex h-8 w-full items-center gap-2 rounded-[6px] px-2 text-left text-[13px]", i === pick && "bg-accent-soft")}>
              <span className="min-w-0 flex-1 truncate">{n.title}</span>
              <span className="max-w-[45%] truncate text-[11px] text-muted">{n.path.split("/").slice(0, -1).join("/")}</span>
            </button>
          ))}
          {link!.query.trim() && (
            <button role="option" aria-selected={pick === options.length} onMouseDown={(e) => (e.preventDefault(), choose(options.length))} className={cx("flex h-8 w-full items-center gap-2 rounded-[6px] px-2 text-left text-[13px] text-muted", pick === options.length && "bg-accent-soft text-ink")}>
              <Plus size={13} />
              Link a new note “{link!.query.trim()}”
            </button>
          )}
        </div>
      )}
    </div>
  );
}
