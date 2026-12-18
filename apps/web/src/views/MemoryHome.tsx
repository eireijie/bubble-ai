import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, ChevronLeft, Folder, Info, List, Plus, Search, Share2, X } from "lucide-react";
import type { AccessRule, Agent } from "@bubble-ai/core";
import { useStore } from "../store.ts";
import { href } from "../router.ts";
import { MEMORY_GROUP } from "./settings/map.ts";
import { AgentAvatar, Popover, cx } from "../components/ui.tsx";
import { useInPopup } from "../components/SettingsDialog.tsx";
import { type GraphData } from "../components/MemoryGraph.tsx";
import { MemoryGraphView } from "./MemoryGraphView.tsx";
import { FolderList } from "./memory/Panels.tsx";
import { FilterChip, iconBtn, menuRow, pageCol, pageTitle, whoIs } from "./memory/parts.tsx";
import { noteRows, shortWhen, type MemoryView } from "./memory/logic.ts";
import { type Hit, type NoteMeta } from "./memory/Sidebar.tsx";

export interface Change {
  hash: string;
  author: string;
  date: string;
  message: string;
  files: { path: string; change: "added" | "modified" | "deleted" | "renamed"; from?: string }[];
}

type Authors = Map<string, { author: string; at: number }>;

const VIEWS: { view: MemoryView; label: string; icon: typeof List }[] = [
  { view: "list", label: "List", icon: List },
  { view: "folders", label: "Folders", icon: Folder },
  { view: "graph", label: "Graph", icon: Share2 },
];
/** How many notes the list draws before "Show more". */
const PAGE = 100;

/**
 * What the view button opens: the three views with a check on the current one, then the quiet
 * ways out of the list: who changed what, About you, Import memory, Memory's settings (the Memory
 * group of Privacy), and seeing memory as an agent does.
 */
export function ViewMenu({ view, onView, onRecent, onSeeAs, close }: { view: MemoryView; onView: (view: MemoryView) => void; onRecent: () => void; onSeeAs?: () => void; close: () => void }) {
  const quiet = cx(menuRow, "text-muted");
  const act = (run: () => void) => () => {
    close();
    run();
  };
  return (
    <div role="menu" aria-label="View">
      {VIEWS.map((v) => (
        <button key={v.view} role="menuitemradio" aria-checked={v.view === view} onClick={act(() => onView(v.view))} className={menuRow}>
          <v.icon size={16} className="shrink-0 text-muted" aria-hidden />
          <span className="flex-1">{v.label}</span>
          {v.view === view && <Check size={15} className="shrink-0 text-muted" aria-hidden />}
        </button>
      ))}
      <div className="-mx-1 my-1 h-px bg-line" />
      <button role="menuitem" onClick={act(onRecent)} className={quiet}>
        Recent changes
      </button>
      <a role="menuitem" href={href({ view: "about" })} onClick={close} className={quiet}>
        About you
      </a>
      {/* round 11: bring what another AI knows about you */}
      <a role="menuitem" href={href({ view: "settings", page: "memory", item: "import" })} onClick={close} className={quiet}>
        Import memory
      </a>
      {/* who can see what, where memory is kept, Obsidian and backups: Privacy's Memory group */}
      <a role="menuitem" href={href({ view: "settings", page: "security", item: MEMORY_GROUP })} onClick={close} className={quiet}>
        Settings
      </a>
      {onSeeAs && (
        <button role="menuitem" onClick={act(onSeeAs)} className={quiet}>
          See as an agent…
        </button>
      )}
    </div>
  );
}

/**
 * The Memory page: a title, a view button and New note, one search, and the notes, newest first.
 * The view button swaps the list for folders or the graph; an author's ghost narrows the list to theirs.
 */
export function MemoryHome({
  view,
  onView,
  phone,
  onBack,
  notes,
  total,
  authors,
  query,
  setQuery,
  hits,
  by,
  byPaths,
  onBy,
  seeAs,
  onSeeAs,
  onStopSeeAs,
  onRecent,
  hidden,
  graph,
  graphPick,
  folder,
  rules,
  where,
  snippetHtml,
  onOpen,
  onFolder,
  onNew,
  onWrite,
  onShareFolder,
  onRenameFolder,
  onDeleteFolder,
}: {
  view: MemoryView;
  onView: (view: MemoryView) => void;
  phone: boolean;
  onBack?: () => void;
  /** notes the person (or the agent they're looking through) can open */
  notes: NoteMeta[] | null;
  /** how many notes there are in all, for "5 of 10 notes" */
  total: number;
  authors: Authors;
  query: string;
  setQuery: (q: string) => void;
  hits: Hit[] | null;
  /** only this author's notes, as the change feed names them */
  by: string | null;
  byPaths: Set<string> | null;
  onBy: (author: string | null) => void;
  /** the agent whose view of memory is showing */
  seeAs: Agent | null;
  /** pick an agent to look through (owners) */
  onSeeAs?: () => void;
  onStopSeeAs: () => void;
  /** open the feed of who changed what */
  onRecent: () => void;
  /** folders that agent can't see */
  hidden: string[];
  graph: GraphData | null;
  /** open the graph on this note */
  graphPick: string | null;
  /** the folder the address has open */
  folder: string | null;
  rules: AccessRule[];
  where: (path: string) => string;
  snippetHtml: (s: string) => string;
  onOpen: (path: string) => void;
  onFolder: (path: string | null) => void;
  onNew?: () => void;
  onWrite?: (title: string) => void;
  onShareFolder: (dir: string) => void;
  onRenameFolder: (dir: string) => void;
  onDeleteFolder: (dir: string) => void;
}) {
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  const [limit, setLimit] = useState(PAGE);
  const [showAccess, setShowAccess] = useState(false);
  const rows = useMemo(() => noteRows(notes ?? [], authors, by, byPaths), [notes, authors, by, byPaths]);
  const byWho = by ? whoIs(by, agents, members, 16) : null;
  const shownHits = useMemo(() => {
    if (!hits) return null;
    if (!by) return hits;
    const mine = new Set(rows.map((r) => r.note.path));
    return hits.filter((h) => mine.has(h.path));
  }, [hits, by, rows]);

  // in the pop-up (desktops): the whole width, room for its close button; the graph asks for the whole window
  const popup = useInPopup();
  const setFull = popup?.setFull;
  useEffect(() => {
    if (!setFull) return;
    setFull(view === "graph");
    return () => setFull(false);
  }, [setFull, view]);
  const col = popup ? "w-full px-7" : pageCol;

  const current = VIEWS.find((v) => v.view === view)!;
  const viewMenu = (
    <Popover
      up={false}
      align="right"
      className="w-52 p-1.5"
      trigger={(open, toggle) => (
        <button onClick={toggle} className={iconBtn} aria-haspopup="menu" aria-expanded={open} aria-label={`View: ${current.label}. Change view`} title="View">
          <current.icon size={16} />
        </button>
      )}
    >
      {(close) => <ViewMenu view={view} onView={onView} onRecent={onRecent} onSeeAs={onSeeAs} close={close} />}
    </Popover>
  );

  const head = (extra?: ReactNode) => {
    const buttons = (
      <>
        {extra}
        {viewMenu}
        {onNew && (
          <button className={iconBtn} onClick={onNew} aria-label="New note" title="New note">
            <Plus size={16} />
          </button>
        )}
      </>
    );
    return phone ? (
      <>
        <div className="flex items-center gap-2 pt-[max(0.75rem,env(safe-area-inset-top))]">
          {onBack && (
            <button className={iconBtn} onClick={onBack} aria-label="Back">
              <ChevronLeft size={20} />
            </button>
          )}
          <span className="flex-1" />
          <button type="button" className={iconBtn} aria-expanded={showAccess} aria-label="Who can see notes?" title="Who can see notes?" onClick={() => setShowAccess((v) => !v)}>
            <Info size={16} />
          </button>
          {buttons}
        </div>
        <h1 className={cx(pageTitle, "px-1 pt-2.5 pb-3")}>Memory</h1>
      </>
    ) : (
      <div className={cx("flex items-center gap-2 pb-3.5", popup ? "pt-6 pr-10" : "pt-9")}>
        <h1 className={cx(pageTitle, "flex-1")}>Memory</h1>
        <button type="button" className={iconBtn} aria-expanded={showAccess} aria-label="Who can see notes?" title="Who can see notes?" onClick={() => setShowAccess((v) => !v)}>
            <Info size={16} />
          </button>
        {buttons}
      </div>
    );
  };

  const shown = by ? rows.length : (notes?.length ?? 0);
  const chips = (seeAs || byWho) && (
    <div className="flex flex-wrap items-center gap-2 pb-2.5">
      {seeAs && <FilterChip avatar={<AgentAvatar agent={seeAs} size={16} interactive={false} />} text={`${seeAs.name} can see`} clear="Show everything again" onClear={onStopSeeAs} />}
      {byWho && <FilterChip avatar={byWho.avatar} text={`By ${byWho.name}`} clear="Show everyone's notes" onClear={() => onBy(null)} />}
      <span className="flex-1" />
      {notes && (
        <span className="text-xs text-muted" title={seeAs && hidden.length ? `Hidden: ${hidden.join(", ")}` : undefined}>
          {seeAs ? `${shown} of ${total} notes` : `${shown} ${shown === 1 ? "note" : "notes"}`}
        </span>
      )}
    </div>
  );

  if (view === "graph")
    return (
      <MemoryGraphView
        key={`${seeAs?.id ?? ""}:${graphPick ?? ""}`}
        graph={graph}
        initialSelect={graphPick}
        where={where}
        onOpen={onOpen}
        onWrite={onWrite}
        header={(filter) => (
          <div className={cx(col, "shrink-0")}>
            {head(filter)}
            {chips}
          </div>
        )}
      />
    );

  // the folder only when it isn't the default Shared one
  const folderCaption = (path: string) => (path.split("/").slice(0, -1).join("/").toLowerCase() === "shared" ? "" : where(path));
  const empty = (text: string) => <p className="border-t border-line px-1.5 py-4 text-[13px] text-muted">{text}</p>;
  return (
    <div className="h-full overflow-y-auto">
      <div data-tour="vault-list" className={cx(col, "pb-[max(1.5rem,env(safe-area-inset-bottom))]")}>
        {head()}
        {showAccess && <p className="mb-3 px-1 text-xs leading-5 text-muted">What your agents remember is shared across their AI tools, with access rules on every note. Shared notes and your notes are open to agents by default; use Sharing to restrict a note.</p>}
        <div className={cx("mb-3 flex items-center gap-2.5 bg-chip focus-within:ring-2 focus-within:ring-ring/30", popup ? "h-9 rounded-[8px] px-3" : "h-12 rounded-[20px] px-4")}>
          <Search size={16} className="shrink-0 text-muted" aria-hidden />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && shownHits?.[0]) onOpen(shownHits[0].path);
              if (e.key === "Escape") setQuery("");
            }}
            placeholder="Search what your agents know"
            aria-label="Search what your agents know"
            className="min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted"
          />
          {query && (
            <button className="grid size-6 shrink-0 place-items-center rounded-[8px] text-muted hover:text-ink" onClick={() => setQuery("")} aria-label="Clear search">
              <X size={15} />
            </button>
          )}
        </div>
        {chips}
        {query.trim() ? (
          // searching: what matches takes the place of the list
          !shownHits ? <p role="status" className="py-4 text-sm text-muted">Searching memory…</p> : shownHits.length ? (
            shownHits.map((h) => {
              const last = authors.get(h.path);
              return (
                <Row key={h.path} title={h.title} aside={folderCaption(h.path)} line={<span dangerouslySetInnerHTML={{ __html: snippetHtml(h.snippet) }} />} author={last?.author ?? null} at={last?.at ?? 0} onOpen={() => onOpen(h.path)} onAuthor={onBy} />
              );
            })
          ) : (
            empty("No matches")
          )
        ) : !notes ? <p role="status" className="py-4 text-sm text-muted">Loading notes…</p> : view === "folders" ? (
          <FolderList notes={notes} open={folder} authors={authors} rules={rules} readOnly={!!seeAs} hidden={seeAs ? hidden : undefined} onFolder={onFolder} onOpen={onOpen} onAuthor={onBy} onShare={onShareFolder} onRename={onRenameFolder} onDelete={onDeleteFolder} />
        ) : rows.length ? (
          <>
            {rows.slice(0, limit).map((r) => (
              <Row key={r.note.path} title={r.note.title} line={folderCaption(r.note.path)} author={r.author} at={r.at} onOpen={() => onOpen(r.note.path)} onAuthor={onBy} />
            ))}
            {rows.length > limit && (
              <button onClick={() => setLimit(limit + PAGE)} className="mt-1 h-10 w-full border-t border-line text-[13px] font-medium text-muted hover:text-ink">
                Show more
              </button>
            )}
          </>
        ) : (
          empty(by ? "No notes" : "No notes yet")
        )}
      </div>
    </div>
  );
}

/** One note in the list: its title, a muted line (its folder; what matched, when searching), and at the right who changed it last and when. */
function Row({ title, aside, line, author, at, onOpen, onAuthor }: { title: string; aside?: string; line: ReactNode; author: string | null; at: number; onOpen: () => void; onAuthor: (author: string) => void }) {
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  const w = author ? whoIs(author, agents, members, 16) : null;
  const when = shortWhen(at);
  return (
    <div className="flex min-h-14 items-center gap-3.5 border-t border-line px-1.5 py-2.5">
      <button onClick={onOpen} className="min-w-0 flex-1 text-left outline-none focus-visible:underline">
        <span className="flex items-baseline gap-2">
          <span className="truncate text-[15px] leading-[22px] font-semibold">{title}</span>
          {aside && <span className="shrink-0 max-w-[45%] truncate text-xs text-muted">{aside}</span>}
        </span>
        {line && <span className="block truncate text-[13px] leading-[18px] text-muted">{line}</span>}
      </button>
      {w ? (
        <button onClick={() => onAuthor(author!)} aria-label={`Only ${w.name}'s notes`} className="flex shrink-0 items-center gap-1.5 text-xs leading-4 text-muted outline-none hover:text-ink focus-visible:text-ink">
          {w.avatar}
          {w.name}
          {when && ` · ${when}`}
        </button>
      ) : (
        when && <span className="shrink-0 text-xs leading-4 text-muted">{when}</span>
      )}
    </div>
  );
}
