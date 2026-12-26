import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type MutableRefObject, type ReactNode } from "react";
import { ArrowDownAZ, ArrowDownWideNarrow, Clock, Database, ExternalLink, FilePlus, FolderPlus, Hash, Import, MoreHorizontal, PanelLeft, PanelRight, Plus, Search, Send, Settings2, SlidersHorizontal, UserRound, Waypoints, X, ChevronLeft } from "lucide-react";
import type { AccessRule } from "@bubble-ai/core";
import { ApiError, api } from "../../api.ts";
import { RoundButton } from "../../components/kit.tsx";
import { useStore } from "../../store.ts";
import { go, href } from "../../router.ts";
import { MEMORY_GROUP } from "../settings/map.ts";
import { cx } from "../../components/ui.tsx";
import { type GraphData } from "../../components/MemoryGraph.tsx";
import { obsidianLink, onHubMachine, useMemoryStorage } from "../../obsidian.ts";
import { type Change } from "../MemoryHome.tsx";
import { keep, recall } from "../vault/kept.ts";
import { RoundMenu } from "../vault/RoundMenu.tsx";
import { VaultSide } from "../vault/VaultShell.tsx";
import { Quiet, Steps } from "../files/parts.tsx";
import { AgentsCard } from "./AgentsCard.tsx";
import { FileTree, useTreeSort, type Sort } from "./FileTree.tsx";
import { HandoffsPane, RecentPane, SearchPane, Switcher, TagsPane } from "./LeftPanes.tsx";
import { NotePane, type NoteInfo } from "./NotePane.tsx";
import { GraphSettings, NotesGraph, SHOW_ALL, usePlaces, type GraphShows } from "./NotesGraph.tsx";
import { type GraphView } from "./VaultGraph.tsx";
import { fileName } from "./graphLayout.ts";
import { RightPanel, type RightTab } from "./RightPanel.tsx";
import { type NoteMeta } from "./Sidebar.tsx";
import { MemoryDialog, field, isNotePath, pillPrimary } from "./parts.tsx";
import { DeleteDialog, MoveDialog, RenameDialog } from "./NoteDialogs.tsx";
import { GRAPH_TAB, closeTab, openInTabs, retab, type Tabs } from "./vaultLogic.ts";
import { moveNote } from "./noteSaver.ts";

/** What the column shows: the tree, or one of the tools over it. */
type Side = "tree" | "search" | "handoffs" | "tags" | "recent";
const LAYOUT_KEY = "wisp.memory.layout";
const SHOWS_KEY = "wisp.memory.graph";
const [LEFT_W, RIGHT_W] = [264, 300];
/** the narrowest a note gets beside the links panel */
const NOTE_MIN = 440;
const TABS_KEY = "wisp.memory.tabs";

interface Layout {
  /** the column is there; without it the note or graph has the whole page */
  left: boolean;
  right: boolean;
  rightTab: RightTab;
}
function loadLayout(): Layout {
  const wide = typeof window !== "undefined" && window.innerWidth >= 1500;
  try {
    const was = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}") as Partial<Layout>;
    return { left: was.left ?? true, right: was.right ?? wide, rightTab: was.rightTab ?? "links" };
  } catch {
    return { left: true, right: wide, rightTab: "links" };
  }
}
function loadTabs(): Tabs {
  try {
    const t = JSON.parse(localStorage.getItem(TABS_KEY) ?? "null") as Tabs | null;
    // the graph was a tab once; it's the page itself now
    if (t && Array.isArray(t.list)) {
      const list = t.list.filter((x) => typeof x === "string" && x !== GRAPH_TAB).slice(0, 20);
      return { list, active: Math.max(0, Math.min(t.active | 0, list.length - 1)) };
    }
  } catch {
    // unreadable: start with none
  }
  return { list: [], active: 0 };
}

/** The picked note and agent, kept for as long as the app is open, so coming back finds them. */
export function usePicks() {
  const [picked, setPicked] = useState<string | null>(() => recall<string | null>("notes:picked") ?? null);
  const [agent, setAgent] = useState<string | null>(() => recall<string | null>("notes:agent") ?? null);
  return {
    picked,
    agent,
    pick: useCallback((id: string | null) => setPicked(keep("notes:picked", id)), []),
    look: useCallback((id: string | null) => (setAgent(keep("notes:agent", id)), setPicked(keep("notes:picked", null))), []),
  };
}

/** The graph's settings, remembered on this device. */
export function useGraphShows(): [GraphShows, (s: GraphShows) => void] {
  const [shows, set] = useState<GraphShows>(() => {
    try {
      return { ...SHOW_ALL, ...(JSON.parse(localStorage.getItem(SHOWS_KEY) ?? "{}") as Partial<GraphShows>), around: false };
    } catch {
      return SHOW_ALL;
    }
  });
  return [
    shows,
    (s) => {
      set(s);
      try {
        localStorage.setItem(SHOWS_KEY, JSON.stringify(s));
      } catch {
        // private windows: they last for this visit
      }
    },
  ];
}

const mi = { size: 15, strokeWidth: 1.75 } as const;
const round = { size: 16, strokeWidth: 1.8, "aria-hidden": true } as const;

/** Everything about notes that isn't on the page itself: the "…" on the graph, the same on phones. */
export function useNoteTools({ onSide, onStorage, sort, setSort }: { onSide: (s: "recent" | "handoffs" | "tags") => void; onStorage: () => void; sort: Sort; setSort: (s: Sort) => void }): ComponentProps<typeof RoundMenu>["items"] {
  const storage = useMemoryStorage();
  const guest = useStore((s) => s.me?.role === "guest");
  return [
    { label: "Recent changes", icon: <Clock {...mi} />, onSelect: () => onSide("recent") },
    { label: "Handed over", icon: <Send {...mi} />, onSelect: () => onSide("handoffs") },
    { label: "Tags", icon: <Hash {...mi} />, onSelect: () => onSide("tags") },
    "divider",
    { label: "Sort by name", icon: <ArrowDownAZ {...mi} />, checked: sort === "name", onSelect: () => setSort("name") },
    { label: "Newest first", icon: <ArrowDownWideNarrow {...mi} />, checked: sort === "new", onSelect: () => setSort("new") },
    "divider",
    { label: "About you", icon: <UserRound {...mi} />, onSelect: () => (location.hash = href({ view: "about" })) },
    ...(!guest
      ? [
          { label: "Bring in notes", icon: <Import {...mi} />, onSelect: () => (location.hash = href({ view: "settings", page: "memory", item: "import" })) },
          { label: "Where notes are kept", icon: <Database {...mi} />, onSelect: onStorage },
          { label: "Open in Obsidian", icon: <ExternalLink {...mi} />, onSelect: () => (storage?.path && onHubMachine() ? (window.location.href = obsidianLink(storage.path)) : onStorage()) },
          { label: "Settings", icon: <Settings2 {...mi} />, onSelect: () => (location.hash = href({ view: "settings", page: "security", item: MEMORY_GROUP })) },
        ]
      : []),
  ];
}

/**
 * The Vault's notes on a desktop: the tree (or a search) in the column, and beside it everyone's
 * notes as one picture, or the note that's open with its links, outline and history.
 */
export function Workspace({
  path,
  notes,
  graph,
  changes,
  rules,
  readOnly,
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
  notes: NoteMeta[] | null;
  graph: GraphData | null;
  changes: Change[] | null;
  rules: AccessRule[];
  readOnly: boolean;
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
  const all = useMemo(() => notes ?? [], [notes]);
  const [layout, setLayoutState] = useState<Layout>(loadLayout);
  const [tabs, setTabs] = useState<Tabs>(loadTabs);
  const [side, setSide] = useState<Side>("tree");
  const [info, setInfo] = useState<NoteInfo | null>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<string[] | null>(null);
  const [switcher, setSwitcher] = useState(false);
  const [settings, setSettings] = useState(false);
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ kind: "rename" | "move" | "delete"; path: string } | null>(null);
  const [sort, setSort] = useTreeSort();
  const [shows, setShows] = useGraphShows();
  const { picked, agent, pick, look } = usePicks();
  const agents = useStore((s) => s.agents);
  const places = usePlaces(all);
  const graphView = useRef<GraphView | null>(null);
  const fresh = useRef(false);
  const lastNote = useRef<string | null>(recall<string>("notes:last") ?? null);

  const setLayout = (p: Partial<Layout>) =>
    setLayoutState((l) => {
      const next = { ...l, ...p };
      try {
        localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
      } catch {
        // private windows
      }
      return next;
    });
  useEffect(() => {
    try {
      localStorage.setItem(TABS_KEY, JSON.stringify(tabs));
    } catch {
      // private windows
    }
  }, [tabs]);

  // the address says what's open: a note, or the graph (with a folder to show in the tree)
  const current = path && isNotePath(path) ? path : null;
  const folder = path && !current && path !== GRAPH_TAB ? path : null;
  useEffect(() => {
    if (!current) return setInfo(null);
    // read now: the update itself may run later, when this has been reset
    const own = fresh.current;
    setTabs((t) => openInTabs(t, current, own));
    fresh.current = false;
    lastNote.current = keep("notes:last", current);
  }, [current]);
  useEffect(() => {
    if (path === GRAPH_TAB) location.replace(href({ view: "vault", path: null }));
    // an agent's folder (its page's "Open all of Scout's memory") opens on what it knows
    const id = /^agents\/([^/]+)$/.exec(folder ?? "")?.[1];
    if (id && agents.some((a) => a.id === id)) look(id);
  }, [path, agents.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // the note has taken up the intent to write (child effects run first)
  useEffect(() => {
    if (pendingEdit.current === current) pendingEdit.current = null;
  }, [current, pendingEdit]);

  const toGraph = useCallback(() => go({ view: "vault", path: null }), []);
  const open = useCallback((p: string, inNewTab = false) => {
    fresh.current = inNewTab;
    if (p.toLowerCase().endsWith(".md")) keep("notes:picked", p);
    go({ view: "vault", path: p });
  }, []);
  const edit = (p: string) => {
    pendingEdit.current = p;
    open(p);
  };
  const close = (i: number) => {
    const next = closeTab(tabs, i);
    setTabs(next);
    if (tabs.list[i] !== current) return;
    const to = next.list[next.active] ?? null;
    go({ view: "vault", path: to });
  };
  const moved = async (from: string, to: string | null) => {
    const next = retab(tabs, from, to);
    setTabs(next);
    if (picked === from) pick(to);
    await refresh();
    if (current === from) {
      const at = to ?? next.list[next.active] ?? null;
      if (at) location.replace(href({ view: "vault", path: at }));
      else toGraph();
    }
  };
  const moveInto = async (from: string, dir: string) => {
    const to = `${dir ? dir + "/" : ""}${from.split("/").pop()}`;
    try {
      await moveNote(from, to);
      await moved(from, to);
    } catch (e) {
      alert((e as Error).message);
    }
  };

  // the links panel gives way to the note when the window is narrow
  const [width, setWidth] = useState(0);
  const rowObserver = useRef<ResizeObserver | null>(null);
  const measure = useCallback((el: HTMLDivElement | null) => {
    rowObserver.current?.disconnect();
    if (!el) return;
    rowObserver.current = new ResizeObserver(([e]) => setWidth(Math.round(e!.contentRect.width)));
    rowObserver.current.observe(el);
  }, []);
  const roomBeside = !width || width - (layout.left ? LEFT_W : 0) - RIGHT_W >= NOTE_MIN;
  const showRight = layout.right && !!current && roomBeside;

  /** a tool in the column: the column comes back for it */
  const openSide = (s: Side) => {
    setSide(s);
    if (!layout.left) setLayout({ left: true });
  };
  const search = (q: string) => {
    setQuery(q);
    openSide("search");
  };
  const makeNamed = async (name: string) => {
    const dir = lastNote.current ? lastNote.current.split("/").slice(0, -1).join("/") : "shared";
    const p = `${dir}/${name.replace(/[\\/:*?"<>|]+/g, " ").trim()}.md`;
    try {
      let at = all.find((n) => n.path.toLowerCase() === p.toLowerCase())?.path;
      if (!at) {
        // made meanwhile by someone else: that one opens, as it is
        await api("PUT", "/api/vault/note", { path: p, content: `# ${name}\n\n`, version: 0 }).catch((e) => {
          if (!(e instanceof ApiError && e.status === 409 && e.details)) throw e;
          at = e.details;
        });
      }
      await refresh();
      open(at ?? p);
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
        openSide("search");
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });

  const handed = useHandoffDot();
  const tools = useNoteTools({ onSide: openSide, onStorage, sort, setSort });
  const listItem = { label: layout.left ? "Hide the list" : "Show the list", icon: <PanelLeft {...mi} />, onSelect: () => setLayout({ left: !layout.left }) };
  const listButton = !layout.left && <RoundButton icon={<PanelLeft {...round} />} label="Show the list" onClick={() => setLayout({ left: true })} />;
  const searchButton = <RoundButton icon={<Search {...round} />} label="Search every note" title="Search every note (⌘⇧F)" on={side === "search"} onClick={() => (side === "search" && layout.left ? setSide("tree") : openSide("search"))} />;
  const newIn = () => (agent ? `agents/${agent}` : (lastNote.current?.split("/").slice(0, -1).join("/") ?? ""));

  const paneHead = (title: string) => (
    <div className="mb-1 flex h-9 shrink-0 items-center gap-1.5">
      <button type="button" className="files-step size-7!" aria-label="Back to the list" title="Back to the list" onClick={() => setSide("tree")}>
        <ChevronLeft size={17} strokeWidth={2} aria-hidden />
      </button>
      <h2 className="text-[14px] font-semibold">{title}</h2>
    </div>
  );
  const foundSet = useMemo(() => (found ? new Set(found) : null), [found]);
  /** in the column: beside the graph one click shows a note's card; beside a note it opens */
  const pickNote = !current ? (p: string) => pick(p) : undefined;

  const column = (
    <VaultSide on="notes" label="Notes">
      {side === "tree" && (
        <>
          {notes && <AgentsCard notes={all} rules={rules} onEdit={edit} onOpen={open} refresh={refresh} />}
          {notes && (
            <FileTree
              notes={all}
              active={current ?? picked}
              reveal={folder}
              agent={current ? null : agent}
              readOnly={readOnly}
              sort={sort}
              actions={{
                onOpen: open,
                onPick: pickNote,
                onAgent: (id) => {
                  look(id);
                  if (current && id) toGraph();
                },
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
          )}
        </>
      )}
      {side === "search" && paneHead("Search")}
      {side === "search" && <SearchPane notes={all} query={query} setQuery={setQuery} onOpen={open} onFound={setFound} />}
      {side === "handoffs" && paneHead("Handed over")}
      {side === "handoffs" && <HandoffsPane active={current} onOpen={open} />}
      {side === "tags" && paneHead("Tags")}
      {side === "tags" && <TagsPane notes={all} onTag={(t) => search(`tag:${t}`)} />}
      {side === "recent" && paneHead("Recent changes")}
      {side === "recent" && <RecentPane changes={changes} onOpen={open} />}
    </VaultSide>
  );

  // more than one note open: a tab each, over the note
  const tabBar = current && tabs.list.length > 1 && (
    <div role="tablist" aria-label="Open notes" className="flex h-10 shrink-0 items-end gap-0.5 overflow-x-auto px-4 [scrollbar-width:none]">
      {tabs.list.map((item, i) => {
        const on = item === current;
        return (
          <div key={item} className={cx("group flex h-8 min-w-[90px] max-w-[200px] shrink items-center gap-1.5 rounded-[8px] pl-3 pr-1.5 text-[13px]", on ? "bg-(--selected) text-ink" : "text-muted hover:bg-(--kit-hover) hover:text-ink")}>
            <button type="button" role="tab" aria-selected={on} className="min-w-0 flex-1 truncate rounded-[4px] text-left outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => open(item)} onAuxClick={(e) => e.button === 1 && close(i)} title={item}>
              {fileName(item)}
            </button>
            <button type="button" onClick={() => close(i)} aria-label={`Close ${fileName(item)}`} className={cx("grid size-5 shrink-0 place-items-center rounded-[4px] outline-none hover:text-ink focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring", !on && "opacity-0 group-hover:opacity-100")}>
              <X size={12} aria-hidden />
            </button>
          </div>
        );
      })}
    </div>
  );

  let page: ReactNode;
  if (current)
    page = (
      <>
        {tabBar}
        <div className="min-h-0 flex-1">
          <NotePane
            key={current}
            path={current}
            notes={all}
            resolve={resolve}
            editFirst={pendingEdit.current === current}
            readOnly={readOnly}
            active
            leading={
              <>
                {listButton}
                <Steps inside="#/vault" />
              </>
            }
            tools={
              <>
                {searchButton}
                <RoundButton icon={<Waypoints {...round} />} label="Show the graph" onClick={toGraph} />
              </>
            }
            extras={[
              { label: showRight ? "Hide links and history" : "Links and history", icon: <PanelRight size={17} />, onSelect: () => setLayout({ right: !showRight, ...(!showRight && width && width - LEFT_W - RIGHT_W < NOTE_MIN ? { left: false } : {}) }) },
              { ...listItem, icon: <PanelLeft size={17} /> },
            ]}
            onInfo={setInfo}
            onOpen={open}
            onWrite={onWrite}
            onSearch={search}
            onShare={() => onShare(current, false)}
            onStorage={onStorage}
            onChanged={() => void refresh()}
            onMoved={moved}
          />
        </div>
      </>
    );
  else if (!notes) page = <Quiet />;
  else
    page = (
      <>
        <NotesGraph
          graph={graph}
          notes={notes}
          rules={rules}
          shows={shows}
          picked={picked}
          agent={agent}
          found={foundSet}
          around={picked ?? lastNote.current}
          view={graphView}
          onPick={pick}
          onAgent={look}
          onOpen={(p, write) => (write ? edit(p) : open(p))}
          onWrite={onWrite}
          onPlace={(key) => {
            const id = /^agents\/(.+)$/.exec(key)?.[1];
            if (id && agents.some((a) => a.id === id)) look(agent === id ? null : id);
            else graphView.current?.show(key);
          }}
          onChanged={refresh}
        />
        {listButton && <div className="vault-tools right-auto! left-[18px]">{listButton}</div>}
        <div className="vault-tools">
          {searchButton}
          <span data-graph-settings className="inline-flex">
            <RoundButton icon={<SlidersHorizontal {...round} />} label="Graph settings" aria-haspopup="dialog" aria-expanded={settings} on={settings} onClick={() => setSettings((o) => !o)} />
          </span>
          {!readOnly && (
            <RoundMenu
              icon={<Plus {...round} />}
              label="New"
              items={[
                { label: "New note", icon: <FilePlus {...mi} />, onSelect: () => onNewNote(newIn()) },
                { label: "New folder", icon: <FolderPlus {...mi} />, onSelect: () => setNewFolder(newIn() || "shared") },
              ]}
            />
          )}
          <RoundMenu icon={<MoreHorizontal {...round} />} label="More" items={[...tools, "divider", listItem]} dot={handed ? "something was handed to you" : null} />
        </div>
        {settings && <GraphSettings places={places} shows={shows} onShows={setShows} around={picked ?? lastNote.current} onAll={() => (setShows(SHOW_ALL), graphView.current?.fit())} onClose={() => setSettings(false)} />}
      </>
    );

  return (
    <div ref={measure} className="mem-walled vault">
      <h1 className="sr-only">Notes</h1>
      {layout.left && column}
      <main className="vault-main">{page}</main>
      {showRight && <RightPanel info={info} graph={graph} tab={layout.rightTab} setTab={(t) => setLayout({ rightTab: t })} readOnly={readOnly} onOpen={open} onWrite={onWrite} onChanged={() => void refresh()} />}
      {switcher && <Switcher notes={all} onOpen={open} onCreate={readOnly ? undefined : makeNamed} onClose={() => setSwitcher(false)} />}
      {ask?.kind === "rename" && <RenameDialog path={ask.path} onClose={() => setAsk(null)} onDone={(to) => (setAsk(null), void moved(ask.path, to))} />}
      {ask?.kind === "move" && <MoveDialog path={ask.path} folders={folders} onClose={() => setAsk(null)} onDone={(to) => (setAsk(null), void moved(ask.path, to))} />}
      {ask?.kind === "delete" && <DeleteDialog path={ask.path} onClose={() => setAsk(null)} onDone={() => (setAsk(null), void moved(ask.path, null))} />}
      {newFolder !== null && <NewFolderDialog parent={newFolder} onClose={() => setNewFolder(null)} onDone={(dir) => (setNewFolder(null), onNewNote(dir))} />}
    </div>
  );
}

/** Whether a handoff is waiting for you: the dot on "…". */
export function useHandoffDot(): boolean {
  const [dot, setDot] = useState(false);
  const memoryVersion = useStore((s) => s.memoryVersion);
  useEffect(() => {
    api<{ forYou: boolean; readBy: string[] }[]>("GET", "/api/vault/handoffs").then((l) => setDot(l.some((h) => h.forYou)), () => setDot(false));
  }, [memoryVersion]);
  return dot;
}

export function NewFolderDialog({ parent, onClose, onDone }: { parent: string; onClose: () => void; onDone: (dir: string) => void }) {
  const [name, setName] = useState("");
  const clean = name.trim().replace(/[\\/]+/g, " ").trim();
  const done = () => clean && onDone(`${parent ? parent + "/" : ""}${clean}`);
  return (
    <MemoryDialog
      title="New folder"
      onClose={onClose}
      footer={
        <button className={pillPrimary} disabled={!clean} onClick={done}>
          Next: its first note
        </button>
      }
    >
      <input autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && done()} placeholder="Folder name" aria-label="Folder name" className={field} />
    </MemoryDialog>
  );
}
