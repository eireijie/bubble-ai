import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { ChevronLeft, History, Link2, ListTree, MoreHorizontal, Plus, Search, SlidersHorizontal, Waypoints } from "lucide-react";
import type { AccessRule } from "@bubble-ai/core";
import { api } from "../../api.ts";
import { RoundButton } from "../../components/kit.tsx";
import { useStore } from "../../store.ts";
import { go, goBack } from "../../router.ts";
import { cx } from "../../components/ui.tsx";
import { type GraphData } from "../../components/MemoryGraph.tsx";
import { type Change } from "../MemoryHome.tsx";
import { RoundMenu } from "../vault/RoundMenu.tsx";
import { VaultSide } from "../vault/VaultShell.tsx";
import { Quiet } from "../files/parts.tsx";
import { AgentsCard } from "./AgentsCard.tsx";
import { FileTree, useTreeSort } from "./FileTree.tsx";
import { HandoffsPane, RecentPane, SearchPane, TagsPane } from "./LeftPanes.tsx";
import { DeleteDialog, MoveDialog, RenameDialog } from "./NoteDialogs.tsx";
import { NotePane, type NoteInfo } from "./NotePane.tsx";
import { GraphSettings, NotesGraph, SHOW_ALL, usePlaces } from "./NotesGraph.tsx";
import { type GraphView } from "./VaultGraph.tsx";
import { RightPanel, type RightTab } from "./RightPanel.tsx";
import { type NoteMeta } from "./Sidebar.tsx";
import { PhoneBar } from "./parts.tsx";
import { NewFolderDialog, useGraphShows, useHandoffDot, useNoteTools, usePicks } from "./Workspace.tsx";
import { GRAPH_TAB, wordCount } from "./vaultLogic.ts";

type Panel = "search" | "handoffs" | "recent" | "tags";
/** A search asked for from a note (its Search button, a tag): the notes screen opens on it. */
let askedSearch: string | null = null;
const openNote = (p: string) => go({ view: "vault", path: p });
const round = { size: 18, strokeWidth: 1.8, "aria-hidden": true } as const;

/**
 * The Vault's notes on a phone: the switch, AGENTS.md, then the tree. Search, recent changes, what
 * was handed over and tags each open as a screen of their own with a back circle.
 */
export function PhoneFiles({
  notes,
  loaded,
  changes,
  rules,
  readOnly,
  folders,
  reveal,
  pendingEdit,
  onBack,
  onNewNote,
  onShare,
  onRenameFolder,
  onDeleteFolder,
  onStorage,
  refresh,
}: {
  notes: NoteMeta[];
  loaded: boolean;
  changes: Change[] | null;
  rules: AccessRule[];
  readOnly: boolean;
  folders: string[];
  /** a folder to show in the tree (an address that names one) */
  reveal: string | null;
  pendingEdit: MutableRefObject<string | null>;
  onBack?: () => void;
  onNewNote: (dir: string) => void;
  onShare: (path: string, folder: boolean) => void;
  onRenameFolder: (dir: string) => void;
  onDeleteFolder: (dir: string) => void;
  onStorage: () => void;
  refresh: () => Promise<void> | void;
}) {
  const [panel, setPanel] = useState<Panel | null>(() => (askedSearch !== null ? "search" : null));
  const [query, setQuery] = useState(() => askedSearch ?? "");
  const [ask, setAsk] = useState<{ kind: "rename" | "move" | "delete"; path: string } | null>(null);
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const [sort, setSort] = useTreeSort();
  const handed = useHandoffDot();
  const tools = useNoteTools({ onSide: setPanel, onStorage, sort, setSort });
  useEffect(() => {
    askedSearch = null;
  }, []);

  const moveInto = async (from: string, dir: string) => {
    try {
      await api("POST", "/api/vault/move", { from, to: `${dir ? dir + "/" : ""}${from.split("/").pop()}` });
      await refresh();
    } catch (e) {
      alert((e as Error).message);
    }
  };

  if (panel)
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <PhoneBar title={{ search: "Search", handoffs: "Handed over", recent: "Recent changes", tags: "Tags" }[panel]} onBack={() => setPanel(null)} />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          {panel === "search" && <SearchPane notes={notes} query={query} setQuery={setQuery} onOpen={openNote} />}
          {panel === "handoffs" && <HandoffsPane active={null} onOpen={openNote} />}
          {panel === "recent" && <RecentPane changes={changes} onOpen={openNote} />}
          {panel === "tags" && <TagsPane notes={notes} onTag={(t) => (setQuery(`tag:${t}`), setPanel("search"))} />}
        </div>
      </div>
    );

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <h1 className="sr-only">Notes</h1>
      <VaultSide on="notes" label="Notes">
        <div className="mb-3 flex shrink-0 items-center gap-2">
          {onBack && (
            <button onClick={onBack} className="circle" aria-label="Back">
              <ChevronLeft size={22} />
            </button>
          )}
          <button type="button" onClick={() => setPanel("search")} className="vault-find flex-1 text-left">
            <Search size={16} strokeWidth={1.8} aria-hidden /> Search
          </button>
          <RoundButton icon={<Waypoints {...round} />} label="Show the graph" onClick={() => openNote(GRAPH_TAB)} />
          {!readOnly && <RoundButton icon={<Plus {...round} />} label="New note" onClick={() => onNewNote("")} />}
          <RoundMenu icon={<MoreHorizontal {...round} />} label="More" items={tools} dot={handed ? "something was handed to you" : null} />
        </div>
        {!loaded && <Quiet />}
        {loaded && (
          <>
            <AgentsCard
              notes={notes}
              rules={rules}
              onOpen={openNote}
              onEdit={(p) => {
                pendingEdit.current = p;
                openNote(p);
              }}
              refresh={refresh}
            />
            <FileTree
              notes={notes}
              active={null}
              reveal={reveal}
              readOnly={readOnly}
              sort={sort}
              actions={{
                onOpen: openNote,
                onNew: onNewNote,
                onNewFolder: setNewFolder,
                onMove: moveInto,
                onRename: (p) => setAsk({ kind: "rename", path: p }),
                onMoveDialog: (p) => setAsk({ kind: "move", path: p }),
                onDelete: (p) => setAsk({ kind: "delete", path: p }),
                onShare,
                onRenameFolder,
                onDeleteFolder,
              }}
            />
          </>
        )}
      </VaultSide>
      {ask?.kind === "rename" && <RenameDialog path={ask.path} onClose={() => setAsk(null)} onDone={() => (setAsk(null), void refresh())} />}
      {ask?.kind === "move" && <MoveDialog path={ask.path} folders={folders} onClose={() => setAsk(null)} onDone={() => (setAsk(null), void refresh())} />}
      {ask?.kind === "delete" && <DeleteDialog path={ask.path} onClose={() => setAsk(null)} onDone={() => (setAsk(null), void refresh())} />}
      {newFolder !== null && <NewFolderDialog parent={newFolder} onClose={() => setNewFolder(null)} onDone={(dir) => (setNewFolder(null), onNewNote(dir))} />}
    </div>
  );
}

/** One note on a phone: the note itself, and a bar along the bottom for its links, outline and history. */
export function PhoneNote({
  path,
  all,
  graph,
  resolve,
  readOnly,
  pendingEdit,
  onWrite,
  onShare,
  onStorage,
  refresh,
}: {
  path: string;
  all: NoteMeta[];
  graph: GraphData | null;
  resolve: (target: string, from?: string | null) => string | null;
  readOnly: boolean;
  pendingEdit: MutableRefObject<string | null>;
  onWrite?: (title: string) => void;
  onShare: () => void;
  onStorage: () => void;
  refresh: () => Promise<void> | void;
}) {
  const [info, setInfo] = useState<NoteInfo | null>(null);
  const [sheet, setSheet] = useState<RightTab | null>(null);
  const editFirst = useRef(pendingEdit.current === path);
  useEffect(() => {
    if (pendingEdit.current === path) pendingEdit.current = null;
  }, [path, pendingEdit]);
  const toFiles = () => go({ view: "vault", path: null });
  const search = (q: string) => {
    askedSearch = q;
    toFiles();
  };
  const moved = async (_from: string, to: string | null) => {
    await refresh();
    if (to) location.replace(`#/vault/${to.split("/").map(encodeURIComponent).join("/")}`);
    else toFiles();
  };
  const bar = "flex h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] text-muted active:text-ink";
  const backlinks = info?.note.backlinks.length ?? 0;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <div className="min-h-0 flex-1">
        <NotePane
          key={path}
          path={path}
          notes={all}
          resolve={resolve}
          readOnly={readOnly}
          active
          editFirst={editFirst.current}
          leading={
            <button onClick={toFiles} className="circle mr-1 shrink-0" aria-label="All notes">
              <ChevronLeft size={22} />
            </button>
          }
          onInfo={setInfo}
          onOpen={(p) => openNote(p)}
          onWrite={onWrite}
          onSearch={search}
          onShare={onShare}
          extras={[{ label: "Show the graph", icon: <Waypoints size={17} />, onSelect: () => openNote(GRAPH_TAB) }]}
          onStorage={onStorage}
          onChanged={() => void refresh()}
          onMoved={moved}
        />
      </div>
      <nav aria-label="About this note" className="flex shrink-0 border-t border-line bg-panel px-2 pb-[env(safe-area-inset-bottom)]">
        <button className={bar} onClick={() => setSheet("links")}>
          <Link2 size={19} />
          {backlinks ? `${backlinks} ${backlinks === 1 ? "link" : "links"}` : "Links"}
        </button>
        <button className={bar} onClick={() => setSheet("outline")}>
          <ListTree size={19} />
          Outline
        </button>
        <button className={bar} onClick={() => search("")}>
          <Search size={19} />
          Search
        </button>
        <button className={bar} onClick={() => setSheet("history")}>
          <History size={19} />
          History
        </button>
      </nav>
      {sheet && info && (
        <Sheet onClose={() => setSheet(null)} label={sheet === "links" ? "Links" : sheet === "outline" ? "Outline" : "History"} foot={`${wordCount(info.content)} words`}>
          <RightPanel
            sheet
            info={info}
            graph={graph}
            tab={sheet}
            setTab={setSheet}
            readOnly={readOnly}
            onOpen={(p) => (setSheet(null), openNote(p))}
            onWrite={onWrite}
            onChanged={() => void refresh()}
          />
        </Sheet>
      )}
    </div>
  );
}

/** The graph on a phone: the whole screen, with a back circle. A tap on a dot brings up its card; a tap on an agent, what it knows. */
export function PhoneGraph({ graph, notes, rules, pendingEdit, onWrite, refresh }: { graph: GraphData | null; notes: NoteMeta[] | null; rules: AccessRule[]; pendingEdit: MutableRefObject<string | null>; onWrite?: (title: string) => void; refresh: () => Promise<void> | void }) {
  const { picked, agent, pick, look } = usePicks();
  const [shows, setShows] = useGraphShows();
  const [settings, setSettings] = useState(false);
  const places = usePlaces(notes ?? []);
  const agents = useStore((s) => s.agents);
  const view = useRef<GraphView | null>(null);
  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <NotesGraph
        graph={graph}
        notes={notes}
        rules={rules}
        shows={shows}
        picked={picked}
        agent={agent}
        found={null}
        around={picked}
        view={view}
        onPick={pick}
        onAgent={look}
        onOpen={(p, write) => {
          if (write) pendingEdit.current = p;
          openNote(p);
        }}
        onWrite={onWrite}
        onPlace={(key) => {
          const id = /^agents\/(.+)$/.exec(key)?.[1];
          if (id && agents.some((a) => a.id === id)) look(agent === id ? null : id);
          else view.current?.show(key);
        }}
        onChanged={refresh}
      />
      <button onClick={() => goBack({ view: "vault", path: null })} className="circle absolute left-3 top-[max(0.75rem,env(safe-area-inset-top))]" aria-label="Back to notes">
        <ChevronLeft size={22} />
      </button>
      <div className="vault-tools">
        <span data-graph-settings className="inline-flex">
          <RoundButton icon={<SlidersHorizontal {...round} />} label="Graph settings" aria-haspopup="dialog" aria-expanded={settings} on={settings} onClick={() => setSettings((o) => !o)} />
        </span>
      </div>
      {settings && <GraphSettings places={places} shows={shows} onShows={setShows} around={picked} onAll={() => (setShows(SHOW_ALL), view.current?.fit())} onClose={() => setSettings(false)} />}
    </div>
  );
}

/** A panel that comes up from the bottom of a phone screen; it shows at once, with no slide. */
function Sheet({ label, onClose, foot, children }: { label: string; onClose: () => void; foot?: ReactNode; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={label}>
      <button className="absolute inset-0 bg-black/40" aria-label="Close" onClick={onClose} />
      <div className="absolute inset-x-0 bottom-0 flex h-[72vh] flex-col rounded-t-[16px] border-t border-line bg-panel pb-[env(safe-area-inset-bottom)] shadow-float">
        <div className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-line2" aria-hidden />
        <div className="min-h-0 flex-1">{children}</div>
        {foot && <div className={cx("shrink-0 border-t border-line px-4 py-2 text-[12px] text-muted")}>{foot}</div>}
      </div>
    </div>
  );
}
