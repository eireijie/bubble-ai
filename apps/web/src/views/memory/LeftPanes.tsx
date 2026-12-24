import { useEffect, useMemo, useRef, useState } from "react";
import { FileText, Plus, Search, X } from "lucide-react";
import { api } from "../../api.ts";
import { toBody } from "../../overlays.ts";
import { useStore } from "../../store.ts";
import { fileName } from "./graphLayout.ts";
import { cx, timeAgo } from "../../components/ui.tsx";
import { type Hit, type NoteMeta } from "./Sidebar.tsx";
import { whoIs, useFolderLabel, folderSteps } from "./parts.tsx";
import { changeDays } from "./logic.ts";
import { type Change } from "../MemoryHome.tsx";
import { handoffParty, matchesNote, parseQuery, plainSnippet } from "./vaultLogic.ts";

/** Where a note lives, in words: "Shared / projects", "Scout". */
export function useWhere() {
  const label = useFolderLabel();
  return (p: string) => {
    const dir = p.split("/").slice(0, -1).join("/");
    return dir ? folderSteps(dir).map((s, i) => (i === 0 ? label(s) : s)).join(" / ") : "Top folder";
  };
}

function hitHtml(s: string) {
  const esc = plainSnippet(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
  return esc.replace(/\*\*(.+?)\*\*/g, '<mark class="rounded-[3px] bg-accent-soft px-0.5 text-ink">$1</mark>');
}

/** Search across every note, with Obsidian's terms: tag:, path:, file: and "exact words". `onFound` hears which notes matched (null: no search on). */
export function SearchPane({ notes, query, setQuery, onOpen, onFound }: { notes: NoteMeta[]; query: string; setQuery: (q: string) => void; onOpen: (p: string, fresh: boolean) => void; onFound?: (paths: string[] | null) => void }) {
  const [hits, setHits] = useState<Hit[] | null>(null);
  const where = useWhere();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    const q = query.trim();
    if (!q) return setHits(null);
    let live = true;
    const t = setTimeout(
      () =>
        api<Hit[]>("GET", `/api/vault/search?q=${encodeURIComponent(q)}&limit=50`).then(
          (r) => live && setHits(r),
          // the hub can't read the terms: match names here
          () => {
            const pq = parseQuery(q);
            if (live) setHits(notes.filter((n) => matchesNote(n, pq)).map((n) => ({ path: n.path, title: n.title, snippet: "" })));
          },
        ),
      150,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, notes]);
  useEffect(() => onFound?.(hits ? hits.map((h) => h.path) : null), [hits]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onFound?.(null), []); // eslint-disable-line react-hooks/exhaustive-deps
  const tips = ["tag:#project", "path:shared/", "file:plan", '"exact words"'];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-0.5 pb-2 max-md:px-4">
        <label className="vault-find">
          <Search size={15} strokeWidth={1.8} className="shrink-0" aria-hidden />
          <input ref={input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search every note" aria-label="Search every note" />
          {query && (
            <button type="button" onClick={() => setQuery("")} aria-label="Clear" className="-mr-1.5 grid size-6 shrink-0 place-items-center rounded-full outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring max-md:size-11">
              <X size={14} aria-hidden />
            </button>
          )}
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {!query.trim() ? (
          <div className="px-2 pt-1 text-[12px] text-muted">
            <div className="flex flex-wrap gap-1.5">
              {tips.map((t) => (
                <button key={t} onClick={() => setQuery(t.replace(/#project|plan|exact words|shared\//, (m) => (m === "shared/" ? "shared/" : "")))} className="h-6 rounded-[6px] bg-chip px-2 font-mono max-md:h-11 text-[11.5px] text-ink/80 hover:bg-line2">
                  {t}
                </button>
              ))}
            </div>
          </div>
        ) : hits === null ? null : hits.length ? (
          <>
            <p className="px-2 pb-1 text-[12px] text-muted">
              {hits.length} {hits.length === 1 ? "note" : "notes"}
            </p>
            {hits.map((h) => (
              <button key={h.path} onClick={(e) => onOpen(h.path, e.metaKey || e.ctrlKey)} className="block w-full rounded-[6px] px-2 py-1.5 text-left hover:bg-hover">
                <div className="truncate text-[13.5px] font-medium">{fileName(h.path)}</div>
                <div className="truncate text-[11px] text-faint">{where(h.path)}</div>
                {h.snippet && <div className="mt-0.5 line-clamp-2 text-[12px] leading-[17px] text-muted" dangerouslySetInnerHTML={{ __html: hitHtml(h.snippet) }} />}
              </button>
            ))}
          </>
        ) : (
          <p className="px-2 text-[13px] text-muted">No matches</p>
        )}
      </div>
    </div>
  );
}

export interface Handoff {
  path: string;
  title: string;
  from: string;
  to: string | string[];
  created: string;
  updatedAt: number;
  excerpt: string;
  readBy: string[];
  forYou: boolean;
}

/** Notes agents handed to each other (or to you): open ones first, who read them, and what's for you. */
export function HandoffsPane({ active, onOpen }: { active: string | null; onOpen: (p: string, fresh: boolean) => void }) {
  const [list, setList] = useState<Handoff[] | null>(null);
  const [filter, setFilter] = useState<"open" | "read" | "you">("open");
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  const memoryVersion = useStore((s) => s.memoryVersion);
  useEffect(() => {
    api<Handoff[]>("GET", "/api/vault/handoffs").then(setList, () => setList([]));
  }, [memoryVersion]);
  const open = (h: Handoff) => !h.readBy.length;
  const shown = (list ?? []).filter((h) => (filter === "open" ? open(h) : filter === "read" ? !open(h) : h.forYou));
  const chip = "h-7 rounded-[6px] px-2.5 text-[12px] text-muted hover:text-ink aria-pressed:bg-chip aria-pressed:text-ink";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex gap-1 px-2.5 pb-2">
        <button className={chip} aria-pressed={filter === "open"} onClick={() => setFilter("open")}>
          Not read {list ? list.filter(open).length : ""}
        </button>
        <button className={chip} aria-pressed={filter === "read"} onClick={() => setFilter("read")}>
          Read
        </button>
        <button className={chip} aria-pressed={filter === "you"} onClick={() => setFilter("you")}>
          For you
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-1.5 pb-3">
        {list && !shown.length && (
          <p className="px-2 pt-1 text-[13px] leading-5 text-muted">{list.length ? "Nothing here." : "When an agent passes work to another, it shows up here."}</p>
        )}
        {shown.map((h) => {
          const from = whoIs(h.from, agents, members, 22);
          return (
            <button key={h.path} onClick={(e) => onOpen(h.path, e.metaKey || e.ctrlKey)} aria-current={h.path === active ? "page" : undefined} className={cx("flex w-full gap-2.5 rounded-[8px] p-2 text-left", h.path === active ? "bg-accent-soft" : "hover:bg-hover")}>
              <span className="mt-0.5">{from.avatar}</span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-1.5 text-[13px]">
                  <strong className="truncate">{from.name}</strong>
                  <span className="text-faint">→</span>
                  <strong className="truncate">{handoffParty(h.to)}</strong>
                  <span className="ml-auto shrink-0 text-[11px] text-faint">{h.created ? timeAgo(h.created) : ""}</span>
                </span>
                <span className="block truncate text-[13px]">{h.title}</span>
                <span className={cx("block truncate text-[12px]", h.forYou ? "text-[color:var(--vault-link)]" : "text-muted")}>{h.forYou ? "For you" : h.readBy.length ? `Read by ${h.readBy.map((r) => whoIs(r, agents, members).name).join(", ")}` : "Not read yet"}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Every tag, with how many notes carry it. A tag searches for its notes. */
export function TagsPane({ notes, onTag }: { notes: NoteMeta[]; onTag: (t: string) => void }) {
  const tags = useMemo(() => {
    const c = new Map<string, number>();
    for (const n of notes) for (const t of n.tags) c.set(t, (c.get(t) ?? 0) + 1);
    return [...c].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [notes]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {!tags.length && <p className="px-2 text-[13px] text-muted">No tags yet. Write #tag in a note.</p>}
        {tags.map(([t, n]) => (
          <button key={t} onClick={() => onTag(t)} className="flex h-7 w-full items-center rounded-[6px] px-2 text-[13px] hover:bg-hover">
            <span className="truncate text-[color:var(--vault-link)]">#{t}</span>
            <span className="ml-auto pl-2 text-[11px] tabular-nums text-faint">{n}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Who changed what, newest first, by day. */
export function RecentPane({ changes, onOpen }: { changes: Change[] | null; onOpen: (p: string, fresh: boolean) => void }) {
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  const days = useMemo(() => changeDays(changes ?? []), [changes]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {changes && !changes.length && <p className="px-2 text-[13px] text-muted">Nothing changed yet.</p>}
        {days.map((d) => (
          <section key={d.day}>
            <h3 className="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-faint">{d.day}</h3>
            {d.items.map((c) => {
              const w = whoIs(c.author, agents, members, 18);
              return c.files.map((f) => (
                <button key={c.hash + f.path} disabled={f.change === "deleted"} onClick={(e) => onOpen(f.path, e.metaKey || e.ctrlKey)} className="flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left hover:bg-hover disabled:opacity-50">
                  {w.avatar}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px]">{fileName(f.path)}</span>
                    <span className="block truncate text-[11px] text-faint">
                      {w.name} · {f.change} · {timeAgo(c.date)}
                    </span>
                  </span>
                </button>
              ));
            })}
          </section>
        ))}
      </div>
    </div>
  );
}

/** ⌘O: find a note by name (or its text), open it, or make it. Also how a note is picked for an agent (`notes` are the ones to pick from). */
export function Switcher({ notes, onOpen, onCreate, onClose, label = "Open a note", placeholder = "Find or make a note" }: { notes: NoteMeta[]; onOpen: (p: string, fresh: boolean) => void; onCreate?: (name: string) => void; onClose: () => void; label?: string; placeholder?: string }) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [hits, setHits] = useState<Hit[]>([]);
  const where = useWhere();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const byName = useMemo(() => {
    const t = q.trim().toLowerCase();
    const list = [...notes].sort((a, b) => b.updatedAt - a.updatedAt);
    if (!t) return list.slice(0, 8);
    return list
      .map((n) => {
        const title = n.title.toLowerCase();
        const file = n.path.toLowerCase();
        return { n, s: title.startsWith(t) ? 3 : title.includes(t) ? 2 : file.includes(t) ? 1 : 0 };
      })
      .filter((x) => x.s)
      .sort((a, b) => b.s - a.s)
      .slice(0, 8)
      .map((x) => x.n);
  }, [q, notes]);
  useEffect(() => {
    const t = q.trim();
    if (t.length < 3) return setHits([]);
    let live = true;
    const timer = setTimeout(() => api<Hit[]>("GET", `/api/vault/search?q=${encodeURIComponent(t)}&limit=6`).then((r) => live && setHits(r), () => {}), 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);
  const inText = hits.filter((h) => !byName.some((n) => n.path === h.path) && notes.some((n) => n.path === h.path));
  type Row = { kind: "note"; path: string; title: string; sub: string; snippet?: string } | { kind: "new" };
  const rows: Row[] = [...byName.map((n) => ({ kind: "note" as const, path: n.path, title: fileName(n.path), sub: where(n.path) })), ...inText.map((h) => ({ kind: "note" as const, path: h.path, title: fileName(h.path), sub: where(h.path), snippet: h.snippet })), ...(onCreate && q.trim() ? [{ kind: "new" as const }] : [])];
  useEffect(() => setSel(0), [q]);
  const choose = (r: Row | undefined, fresh: boolean) => {
    if (!r) return;
    onClose();
    if (r.kind === "new") onCreate?.(q.trim());
    else onOpen(r.path, fresh);
  };
  const k = "inline-grid h-5 min-w-5 place-items-center rounded-[5px] bg-chip px-1 text-[11px] text-muted";
  return toBody(
    <div className="fixed inset-0 z-50 bg-black/40 win:top-(--wc-h)" onMouseDown={onClose}>
      <div role="dialog" aria-label={label} className="absolute left-1/2 top-[14vh] w-[620px] max-w-[calc(100%-32px)] -translate-x-1/2 overflow-hidden rounded-[12px] border border-line2 bg-panel shadow-float" onMouseDown={(e) => e.stopPropagation()}>
        <label className="flex h-[52px] items-center gap-2.5 border-b border-line px-4">
          <Search size={16} className="text-muted" />
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={placeholder}
            aria-label={placeholder}
            className="min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-faint"
            onKeyDown={(e) => {
              if (e.key === "Escape") (e.preventDefault(), onClose());
              else if (e.key === "ArrowDown") (e.preventDefault(), setSel((s) => Math.min(s + 1, rows.length - 1)));
              else if (e.key === "ArrowUp") (e.preventDefault(), setSel((s) => Math.max(s - 1, 0)));
              else if (e.key === "Enter") {
                e.preventDefault();
                choose(e.shiftKey && onCreate ? { kind: "new" } : rows[sel], e.metaKey || e.ctrlKey);
              }
            }}
          />
        </label>
        <div className="max-h-[50vh] overflow-y-auto p-1.5" role="listbox">
          {rows.map((r, i) => (
            <button key={r.kind === "new" ? "new" : r.path} role="option" aria-selected={i === sel} onMouseEnter={() => setSel(i)} onClick={(e) => choose(r, e.metaKey || e.ctrlKey)} className={cx("flex min-h-11 w-full items-center gap-2.5 rounded-[8px] px-3 py-1.5 text-left text-[14px]", i === sel && "bg-accent-soft")}>
              {r.kind === "new" ? (
                <>
                  <Plus size={15} className="text-muted" />
                  <span className="flex-1 text-muted">New note “{q.trim()}”</span>
                  <span className={k}>⇧↵</span>
                </>
              ) : (
                <>
                  <FileText size={15} className="shrink-0 text-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{r.title}</span>
                    {r.snippet && <span className="block truncate text-[12px] text-muted" dangerouslySetInnerHTML={{ __html: hitHtml(r.snippet) }} />}
                  </span>
                  <span className="max-w-[40%] shrink-0 truncate text-[12px] text-faint">{r.sub}</span>
                </>
              )}
            </button>
          ))}
          {!rows.length && <p className="px-3 py-2 text-[13px] text-muted">No notes match.</p>}
        </div>
        <div className="flex h-9 items-center gap-4 border-t border-line px-4 text-[12px] text-muted max-md:hidden">
          <span>
            <span className={k}>↑↓</span> move
          </span>
          <span>
            <span className={k}>↵</span> {onCreate ? "open" : "pick"}
          </span>
          {onCreate && (
            <span>
              <span className={k}>⌘↵</span> new tab
            </span>
          )}
        </div>
      </div>
    </div>,
  );
}
