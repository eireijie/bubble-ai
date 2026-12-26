import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { Clock, ExternalLink, FilePlus, FileText, Folder, Hash, KeyRound, Paperclip, PanelLeft, PanelRight, Plus, Search, Send, Settings2, Share2, X, ChevronLeft, ChevronRight } from "lucide-react";
import { api } from "../../api.ts";
import { useStore } from "../../store.ts";
import { go, href } from "../../router.ts";
import { MEMORY_GROUP } from "../settings/map.ts";
import { AgentAvatar, Menu, cx, timeAgo } from "../../components/ui.tsx";
import { type GraphData } from "../../components/MemoryGraph.tsx";
import { obsidianLink, onHubMachine, useMemoryStorage } from "../../obsidian.ts";
import { type Change } from "../MemoryHome.tsx";
import { FileTree } from "./FileTree.tsx";
import { GraphPane } from "./GraphPane.tsx";
import { HandoffsPane, PaneHead, RecentPane, SearchPane, Switcher, TagsPane, useWhere } from "./LeftPanes.tsx";
import { NotePane, type NoteInfo } from "./NotePane.tsx";
import { RightPanel, type RightTab } from "./RightPanel.tsx";
import { type NoteMeta } from "./Sidebar.tsx";
import { MemoryDialog, field, isNotePath, pillPrimary, whoIs } from "./parts.tsx";
import { DeleteDialog, MoveDialog, RenameDialog } from "./NoteDialogs.tsx";
import { type Agent } from "@bubble-ai/core";
import { FileItem, FilesPane, PasswordItem, PasswordsPane } from "./ItemPanes.tsx";
import { FILES_TAB, GRAPH_TAB, PASSWORDS_TAB, closeTab, isItemTab, openInTabs, retab, wordCount, type Tabs } from "./vaultLogic.ts";

type Side = "files" | "attachments" | "passwords" | "search" | "handoffs" | "tags" | "recent";
/** the tabs that aren't notes: they have no links panel */
const notNote = (p: string | null) => p === GRAPH_TAB || (!!p && isItemTab(p));
const LAYOUT_KEY = "wisp.memory.layout";
const [RIBBON_W, LEFT_W, RIGHT_W] = [52, 264, 300];
/** the narrowest a note gets beside both panels, and beside the left one alone */
const [NOTE_MIN, NOTE_MIN_SIDE] = [440, 360];
const TABS_KEY = "wisp.memory.tabs";

interface Layout {
  side: Side;
  left: boolean;
  right: boolean;
  rightTab: RightTab;
}
function loadLayout(): Layout {
  const wide = typeof window !== "undefined" && window.innerWidth >= 1400;
  try {
    return { side: "files", left: true, right: wide, rightTab: "links", ...(JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}") as Partial<Layout>) };
  } catch {
    return { side: "files", left: true, right: wide, rightTab: "links" };
  }
}
function loadTabs(): Tabs {
  try {
    const t = JSON.parse(localStorage.getItem(TABS_KEY) ?? "null") as Tabs | null;
    if (t && Array.isArray(t.list)) return { list: t.list.filter((x) => typeof x === "string").slice(0, 20), active: Math.max(0, Math.min(t.active | 0, t.list.length - 1)) };
  } catch {}
  return { list: [], active: 0 };
}

/**
 * Memory on a desktop, laid out like Obsidian: a ribbon of tools, the file tree (or search, handoffs,
 * tags, recent changes), notes in tabs, and a panel of links, outline and history beside them.
 */
export function Workspace({
  path,
  notes,
  all,
  graph,
  changes,
  readOnly,
  seeAs,
  onStopSeeAs,
  onSeeAs,
  refresh,
  resolve,
  folders,
  pendingEdit,
  onNewNote,
  onWrite,
  onShare,
  onRenameFolder,
  onDeleteFolder,
  onStorage,
}: {
  path: string | null;
  notes: NoteMeta[];
  all: NoteMeta[];
  graph: GraphData | null;
  changes: Change[] | null;
  readOnly: boolean;
  seeAs: Agent | null;
  onStopSeeAs: () => void;
  onSeeAs?: () => void;
  refresh: () => Promise<void> | void;
  resolve: (target: string, from?: string | null) => string | null;
  folders: string[];
  pendingEdit: MutableRefObject<string | null>;
  onNewNote: (dir: string, name?: string) => void;
  onWrite?: (title: string) => void;
  onShare: (path: string, folder: boolean) => void;
  onRenameFolder: (dir: string) => void;
  onDeleteFolder: (dir: string) => void;
  onStorage: () => void;
}) {
  const [layout, setLayoutState] = useState<Layout>(loadLayout);
  const [tabs, setTabs] = useState<Tabs>(loadTabs);
  const [info, setInfo] = useState<NoteInfo | null>(null);
  const [query, setQuery] = useState("");
  const [switcher, setSwitcher] = useState(false);
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ kind: "rename" | "move" | "delete"; path: string } | null>(null);
  const fresh = useRef(false);
  const lastNote = useRef<string | null>(null);
  const storage = useMemoryStorage();
  const where = useWhere();
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);

  const setLayout = (p: Partial<Layout>) =>
    setLayoutState((l) => {
      const next = { ...l, ...p };
      try {
        localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  useEffect(() => {
    try {
      localStorage.setItem(TABS_KEY, JSON.stringify(tabs));
    } catch {}
  }, [tabs]);

  // the address says what's open: a note (or the graph) comes forward in the tabs
  const isItem = (p: string | null): p is string => !!p && (isNotePath(p) || p === GRAPH_TAB || isItemTab(p));
  useEffect(() => {
    if (isItem(path)) {
      setTabs((t) => openInTabs(t, path, fresh.current));
      fresh.current = false;
    } else if (!path && tabs.list.length) {
      location.replace(href({ view: "vault", path: tabs.list[tabs.active] ?? tabs.list[0]! }));
    }
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = tabs.list[tabs.active] ?? null;
  // the note has taken up the intent to write (child effects run first)
  useEffect(() => {
    if (pendingEdit.current === current) pendingEdit.current = null;
  }, [current, pendingEdit]);
  if (current && !notNote(current)) lastNote.current = current;
  const open = useCallback((p: string, inNewTab = false) => {
    fresh.current = inNewTab;
    go({ view: "vault", path: p });
  }, []);
  const activate = (i: number) => go({ view: "vault", path: tabs.list[i]! });
  const close = (i: number) => {
    const next = closeTab(tabs, i);
    setTabs(next);
    if (i === tabs.active || !next.list.length) {
      const to = next.list[next.active] ?? null;
      if (to) go({ view: "vault", path: to });
      else {
        setInfo(null);
        go({ view: "vault", path: null });
      }
    }
  };
  const moved = async (from: string, to: string | null) => {
    const next = retab(tabs, from, to);
    setTabs(next);
    await refresh();
    if (current === from) {
      const at = to ?? next.list[next.active] ?? null;
      if (at) location.replace(href({ view: "vault", path: at }));
      else go({ view: "vault", path: null });
    }
  };
  const moveInto = async (from: string, dir: string) => {
    const to = `${dir ? dir + "/" : ""}${from.split("/").pop()}`;
    try {
      await api("POST", "/api/vault/move", { from, to });
      await moved(from, to);
    } catch (e) {
      alert((e as Error).message);
    }
  };
  // the panels give way to the note when the window is narrow: the right one first
  const [width, setWidth] = useState(0);
  const rowObserver = useRef<ResizeObserver | null>(null);
  const measure = useCallback((el: HTMLDivElement | null) => {
    rowObserver.current?.disconnect();
    if (!el) return;
    rowObserver.current = new ResizeObserver(([e]) => setWidth(Math.round(e!.contentRect.width)));
    rowObserver.current.observe(el);
  }, []);
  const room = width ? width - RIBBON_W : Infinity;
  const bothFit = room - LEFT_W - RIGHT_W >= NOTE_MIN;
  const showLeft = layout.left && room - LEFT_W >= NOTE_MIN_SIDE;
  const showRight = layout.right && !!current && !notNote(current) && room - (showLeft ? LEFT_W : 0) - RIGHT_W >= NOTE_MIN;
  const openLeft = (p: Partial<Layout> = {}) => setLayout({ ...p, left: true, ...(bothFit ? {} : { right: false }) });
  const search = (q: string) => {
    setQuery(q);
    openLeft({ side: "search" });
  };
  const pickSide = (s: Side) => (layout.side === s && showLeft ? setLayout({ left: false }) : openLeft({ side: s }));
  const makeNamed = async (name: string) => {
    const dir = lastNote.current ? lastNote.current.split("/").slice(0, -1).join("/") : "shared";
    const p = `${dir}/${name.replace(/[\\/:*?"<>|]+/g, " ").trim()}.md`;
    try {
      if (!all.some((n) => n.path.toLowerCase() === p.toLowerCase())) await api("PUT", "/api/vault/note", { path: p, content: `# ${name}\n\n` });
      await refresh();
      open(p);
    } catch (e) {
      alert((e as Error).message);
    }
  };

  // ⌘O finds a note, ⌘⇧F searches everything
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "o" && !e.shiftKey) {
        e.preventDefault();
        setSwitcher(true);
      } else if (key === "f" && e.shiftKey) {
        e.preventDefault();
        openLeft({ side: "search" });
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });

  const handoffDot = useHandoffDot();
  const ribbonBtn = "relative grid size-9 place-items-center rounded-[8px] text-muted outline-none hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/40";
  const sides: { side: Side; label: string; icon: ReactNode; dot?: boolean }[] = [
    { side: "files", label: "Notes", icon: <Folder size={18} /> },
    { side: "attachments", label: "Files", icon: <Paperclip size={18} /> },
    { side: "passwords", label: "Passwords", icon: <KeyRound size={18} /> },
    { side: "search", label: "Search (⌘⇧F)", icon: <Search size={18} /> },
    { side: "handoffs", label: "Handoffs", icon: <Send size={18} />, dot: handoffDot },
    { side: "tags", label: "Tags", icon: <Hash size={18} /> },
    { side: "recent", label: "Recent changes", icon: <Clock size={18} /> },
  ];
  const openObsidian = () => {
    if (storage?.path && onHubMachine()) window.location.href = obsidianLink(storage.path);
    else onStorage();
  };

  const ribbon = (
    <nav aria-label="Memory tools" className="flex w-[52px] shrink-0 flex-col items-center gap-1 border-r border-line pt-1">
      {sides.map((s) => {
        const on = showLeft && layout.side === s.side;
        return (
          <button key={s.side} className={cx(ribbonBtn, on && "bg-chip text-ink")} aria-pressed={on} aria-label={s.label} title={s.label} onClick={() => pickSide(s.side)}>
            {s.icon}
            {s.dot && <span className="absolute right-1.5 top-1.5 size-[7px] rounded-full bg-[color:var(--vault-link)]" aria-hidden />}
          </button>
        );
      })}
      <button className={cx(ribbonBtn, current === GRAPH_TAB && "bg-chip text-ink")} aria-label="Graph" title="Graph" onClick={() => open(GRAPH_TAB, current !== GRAPH_TAB && !!current)}>
        <Share2 size={18} />
      </button>
      <div className="flex-1" />
      <button className={ribbonBtn} aria-label="Open in Obsidian" title="Open in Obsidian" onClick={openObsidian}>
        <ExternalLink size={17} />
      </button>
      <div className="grid h-[52px] shrink-0 place-items-center">
        <Menu
          align="left"
          up
          trigger={(_o, t) => (
            <button className={ribbonBtn} onClick={t} aria-haspopup="menu" aria-label="Memory settings" title="Memory settings">
              <Settings2 size={17} />
            </button>
          )}
          items={[
            { label: "About you", onSelect: () => (location.hash = href({ view: "about" })) },
            { label: "Import memory", onSelect: () => (location.hash = href({ view: "settings", page: "memory", item: "import" })) },
            { label: "Where memory is kept", onSelect: onStorage },
            { label: "Memory settings", onSelect: () => (location.hash = href({ view: "settings", page: "security", item: MEMORY_GROUP })) },
            ...(onSeeAs ? [{ label: "See as an agent…", onSelect: onSeeAs }] : []),
          ]}
        />
      </div>
    </nav>
  );

  const treeHead = (tools: ReactNode) => (
    <PaneHead title="Memory">
      {tools}
    </PaneHead>
  );
  const left = showLeft && (
    <aside aria-label="Memory side panel" className="flex w-[264px] shrink-0 flex-col border-r border-line">
      {layout.side === "files" && (
        <>
          <FileTree
            notes={notes}
            active={!notNote(current) ? current : null}
            reveal={path && !isItem(path) ? path : null}
            readOnly={readOnly}
            header={(tools) => (
              <>
                {treeHead(tools)}
                <div className="px-2.5 pb-2">
                  <button onClick={() => setSwitcher(true)} className="flex h-8 w-full items-center gap-2 rounded-[8px] bg-chip px-2.5 text-[13px] text-faint hover:text-muted">
                    <Search size={14} />
                    <span className="flex-1 text-left">Find a note</span>
                    <span className="text-[11px]">⌘O</span>
                  </button>
                </div>
              </>
            )}
            actions={{
              onOpen: open,
              onNew: (dir) => onNewNote(dir),
              onNewFolder: (dir) => setNewFolder(dir),
              onMove: moveInto,
              onRename: (p) => setAsk({ kind: "rename", path: p }),
              onMoveDialog: (p) => setAsk({ kind: "move", path: p }),
              onDelete: (p) => setAsk({ kind: "delete", path: p }),
              onShare,
              onRenameFolder,
              onDeleteFolder,
            }}
          />
          <div className="flex h-[52px] shrink-0 items-center gap-2 border-t border-line px-3.5 text-[12px] text-muted">
            <span className="flex-1 truncate">{storage?.sync?.allowed ? "Syncs with Obsidian" : "Kept as Markdown files"}</span>
            <span className="tabular-nums">{notes.length} notes</span>
          </div>
        </>
      )}
      {layout.side === "attachments" && <FilesPane active={current} onOpen={open} />}
      {layout.side === "passwords" && <PasswordsPane active={current} onOpen={open} />}
      {layout.side === "search" && <SearchPane notes={notes} query={query} setQuery={setQuery} onOpen={open} />}
      {layout.side === "handoffs" && <HandoffsPane active={current} onOpen={open} />}
      {layout.side === "tags" && <TagsPane notes={notes} onTag={(t) => search(`tag:${t}`)} />}
      {layout.side === "recent" && <RecentPane changes={changes} onOpen={open} />}
    </aside>
  );

  const [names, setNames] = useState<Record<string, string>>({});
  // a file's or password's tab shows its name; looked up once per tab
  useEffect(() => {
    const want = tabs.list.filter((t) => (t.startsWith("@file/") || t.startsWith("@password/")) && !(t in names));
    if (!want.length) return;
    let on = true;
    Promise.all([
      want.some((t) => t.startsWith("@file/")) ? api<{ id: string; name: string }[]>("GET", "/api/files").catch(() => []) : [],
      want.some((t) => t.startsWith("@password/")) ? api<{ items?: { id: string; name: string }[] }>("GET", "/api/vault/items").then((r) => r.items ?? [], () => []) : [],
    ]).then(([files, pw]) => {
      if (!on) return;
      const found: Record<string, string> = {};
      for (const t of want) {
        const hit = t.startsWith("@file/") ? files.find((f) => `@file/${f.id}` === t) : pw.find((i) => `@password/${i.id}` === t);
        found[t] = hit?.name ?? (t.startsWith("@file/") ? "File" : "Password");
      }
      setNames((n) => ({ ...n, ...found }));
    });
    return () => {
      on = false;
    };
  }, [tabs.list]); // eslint-disable-line react-hooks/exhaustive-deps
  const tabTitle = (item: string) => (item === GRAPH_TAB ? "Graph" : item === FILES_TAB ? "Files" : item === PASSWORDS_TAB ? "Passwords" : item.startsWith("@file/") || item.startsWith("@password/") ? (names[item] ?? (item.startsWith("@file/") ? "File" : "Password")) : (all.find((n) => n.path === item)?.title ?? item.split("/").pop()!.replace(/\.md$/i, "")));
  const toggleBtn = "grid size-7 shrink-0 place-items-center rounded-[6px] text-muted hover:bg-hover hover:text-ink";
  const tabBar = (
    <div role="tablist" aria-label="Open notes" className="flex h-11 shrink-0 items-center gap-0.5 border-b border-line px-2">
      <button className={toggleBtn} onClick={() => (showLeft ? setLayout({ left: false }) : openLeft())} aria-label={showLeft ? "Hide the side panel" : "Show the side panel"} title={showLeft ? "Hide the side panel" : "Show the side panel"}>
        <PanelLeft size={15} />
      </button>
      <button className={toggleBtn} onClick={() => history.back()} aria-label="Back" title="Back">
        <ChevronLeft size={15} />
      </button>
      <button className={toggleBtn} onClick={() => history.forward()} aria-label="Forward" title="Forward">
        <ChevronRight size={15} />
      </button>
      <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto pl-1.5 [scrollbar-width:none]">
        {tabs.list.map((item, i) => {
          const on = i === tabs.active;
          return (
            <div key={item} role="tab" aria-selected={on} className={cx("group flex h-8 min-w-[90px] max-w-[200px] shrink items-center gap-1.5 rounded-[8px] pl-3 pr-1.5 text-[13px]", on ? "bg-chip text-ink" : "text-muted hover:bg-hover/60 hover:text-ink")}>
              <button className="min-w-0 flex-1 truncate text-left outline-none" onClick={() => activate(i)} onAuxClick={(e) => e.button === 1 && close(i)} title={isItemTab(item) || item === GRAPH_TAB ? tabTitle(item) : item}>
                {item === GRAPH_TAB && <Share2 size={12} className="mr-1.5 inline -translate-y-px" />}
                {tabTitle(item)}
              </button>
              <button onClick={() => close(i)} aria-label={`Close ${tabTitle(item)}`} className={cx("grid size-5 shrink-0 place-items-center rounded-[4px] text-muted hover:bg-hover hover:text-ink", !on && "opacity-0 group-hover:opacity-100")}>
                <X size={12} />
              </button>
            </div>
          );
        })}
        <button className={toggleBtn} onClick={() => setSwitcher(true)} aria-label="Open a note in a new tab" title="Open a note (⌘O)">
          <Plus size={15} />
        </button>
      </div>
      {!notNote(current) && (
        <button className={toggleBtn} onClick={() => (showRight ? setLayout({ right: false }) : setLayout({ right: true, ...(bothFit ? {} : { left: false }) }))} aria-label={showRight ? "Hide links and outline" : "Show links and outline"} title={showRight ? "Hide links and outline" : "Show links and outline"}>
          <PanelRight size={15} />
        </button>
      )}
    </div>
  );

  const recent = useMemo(() => [...notes].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8), [notes]);
  const center = !current ? (
    <div className="mx-auto w-full max-w-[520px] px-8 pt-[12vh]">
      <h2 className="text-[20px] font-semibold">No note open</h2>
      <div className="mt-4 flex flex-wrap gap-2">
        {!readOnly && (
          <button className={cx(pillPrimary, "h-9 text-[13px]")} onClick={() => onNewNote(lastNote.current?.split("/").slice(0, -1).join("/") ?? "")}>
            <FilePlus size={15} /> New note
          </button>
        )}
        <button className="inline-flex h-9 items-center gap-1.5 rounded-[8px] border border-control-line bg-control px-4 text-[13px] hover:bg-hover" onClick={() => setSwitcher(true)}>
          <Search size={15} /> Find a note <span className="text-faint">⌘O</span>
        </button>
        <button className="inline-flex h-9 items-center gap-1.5 rounded-[8px] border border-control-line bg-control px-4 text-[13px] hover:bg-hover" onClick={() => open(GRAPH_TAB)}>
          <Share2 size={15} /> Graph
        </button>
      </div>
      {recent.length > 0 && (
        <>
          <h3 className="mb-1 mt-8 text-[12px] font-semibold text-muted">Recently changed</h3>
          {recent.map((n) => (
            <button key={n.path} onClick={(e) => open(n.path, e.metaKey || e.ctrlKey)} className="flex h-9 w-full items-center gap-2.5 rounded-[6px] px-2 text-left text-[14px] hover:bg-hover">
              <FileText size={15} className="shrink-0 text-muted" />
              <span className="min-w-0 flex-1 truncate">{n.title}</span>
              <span className="shrink-0 text-[12px] text-faint">{where(n.path)}</span>
            </button>
          ))}
        </>
      )}
    </div>
  ) : current === GRAPH_TAB ? (
    <GraphPane graph={graph} around={lastNote.current} where={where} onOpen={open} onWrite={onWrite} />
  ) : current === FILES_TAB ? (
    <FilesPane active={null} onOpen={open} />
  ) : current === PASSWORDS_TAB ? (
    <PasswordsPane active={null} onOpen={open} />
  ) : current.startsWith("@file/") ? (
    <FileItem key={current} id={current.slice(6)} onOpen={open} />
  ) : current.startsWith("@password/") ? (
    <PasswordItem key={current} id={current.slice(10)} onOpen={open} />
  ) : (
    <NotePane
      key={current}
      path={current}
      notes={all}
      resolve={resolve}
      editFirst={pendingEdit.current === current}
      readOnly={readOnly}
      active
      onInfo={setInfo}
      onOpen={open}
      onWrite={onWrite}
      onSearch={search}
      onShare={() => onShare(current, false)}
      onGraph={() => open(GRAPH_TAB, true)}
      onStorage={onStorage}
      onChanged={() => void refresh()}
      onMoved={moved}
    />
  );

  const author = info?.note.editedBy ? whoIs(info.note.editedBy, agents, members, 14) : null;
  const status = (
    <footer className="flex h-7 shrink-0 items-center gap-4 border-t border-line px-3.5 text-[12px] text-muted">
      {seeAs ? (
        <span className="flex items-center gap-1.5 text-ink">
          <AgentAvatar agent={seeAs} size={14} interactive={false} />
          Seeing memory as {seeAs.name}
          <button onClick={onStopSeeAs} className="ml-1 text-muted underline underline-offset-2 hover:text-ink">
            Stop
          </button>
        </span>
      ) : (
        author &&
        !notNote(current) && (
          <span className="flex items-center gap-1.5">
            {author.avatar}
            {author.name} edited {info?.note.editedAt ? timeAgo(info.note.editedAt) : ""}
          </span>
        )
      )}
      <span className="flex-1" />
      {info && !notNote(current) && (
        <>
          <button className="hover:text-ink" onClick={() => setLayout({ right: true, rightTab: "links", ...(bothFit ? {} : { left: false }) })}>
            {info.note.backlinks.length} {info.note.backlinks.length === 1 ? "backlink" : "backlinks"}
          </button>
          <span>{wordCount(info.content)} words</span>
          <span>{info.editing ? "Editing" : "Reading"}</span>
        </>
      )}
    </footer>
  );

  return (
    <section aria-label="Memory" className="mem-walled flex h-full min-h-0 min-w-0 flex-1 flex-col bg-panel md:bg-transparent">
      <div ref={measure} className="flex min-h-0 min-w-0 flex-1">
        {ribbon}
        {left}
        <main className="flex min-w-0 flex-1 flex-col">
          {tabBar}
          <div className="min-h-0 flex-1">{center}</div>
          {status}
        </main>
        {showRight && <RightPanel info={info} graph={graph} tab={layout.rightTab} setTab={(t) => setLayout({ rightTab: t })} readOnly={readOnly} onOpen={open} onWrite={onWrite} onChanged={() => void refresh()} />}
      </div>
      {switcher && <Switcher notes={notes} onOpen={open} onCreate={readOnly ? undefined : makeNamed} onClose={() => setSwitcher(false)} />}
      {ask?.kind === "rename" && <RenameDialog path={ask.path} onClose={() => setAsk(null)} onDone={(to) => (setAsk(null), void moved(ask.path, to))} />}
      {ask?.kind === "move" && <MoveDialog path={ask.path} folders={folders} onClose={() => setAsk(null)} onDone={(to) => (setAsk(null), void moved(ask.path, to))} />}
      {ask?.kind === "delete" && <DeleteDialog path={ask.path} onClose={() => setAsk(null)} onDone={() => (setAsk(null), void moved(ask.path, null))} />}
      {newFolder !== null && <NewFolderDialog parent={newFolder} onClose={() => setNewFolder(null)} onDone={(dir) => (setNewFolder(null), onNewNote(dir))} />}
    </section>
  );
}

/** Whether a handoff is waiting for you: the dot on the ribbon's Handoffs. */
function useHandoffDot(): boolean {
  const [dot, setDot] = useState(false);
  const memoryVersion = useStore((s) => s.memoryVersion);
  useEffect(() => {
    api<{ forYou: boolean; readBy: string[] }[]>("GET", "/api/vault/handoffs").then((l) => setDot(l.some((h) => h.forYou)), () => setDot(false));
  }, [memoryVersion]);
  return dot;
}

function NewFolderDialog({ parent, onClose, onDone }: { parent: string; onClose: () => void; onDone: (dir: string) => void }) {
  const [name, setName] = useState("");
  const clean = name.trim().replace(/[\\/]+/g, " ").trim();
  return (
    <MemoryDialog
      title="New folder"
      onClose={onClose}
      footer={
        <button className={pillPrimary} disabled={!clean} onClick={() => onDone(`${parent ? parent + "/" : ""}${clean}`)}>
          Next: its first note
        </button>
      }
    >
      <input autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && clean && onDone(`${parent ? parent + "/" : ""}${clean}`)} placeholder="Folder name" aria-label="Folder name" className={field} />
      <p className="mt-2 px-1 text-[12px] text-muted">Folders hold notes, so it starts with one. It goes in {parent || "the top folder"}.</p>
    </MemoryDialog>
  );
}
