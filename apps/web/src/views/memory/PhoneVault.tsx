import { useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Clock, History, KeyRound, Link2, ListTree, Paperclip, Plus, Search, Send, Share2, X } from "lucide-react";
import { api } from "../../api.ts";
import { useStore } from "../../store.ts";
import { go } from "../../router.ts";
import { cx } from "../../components/ui.tsx";
import { type GraphData } from "../../components/MemoryGraph.tsx";
import { type Change } from "../MemoryHome.tsx";
import { FileTree } from "./FileTree.tsx";
import { GraphPane } from "./GraphPane.tsx";
import { HandoffsPane, RecentPane, SearchPane, useWhere } from "./LeftPanes.tsx";
import { DeleteDialog, MoveDialog, RenameDialog } from "./NoteDialogs.tsx";
import { NotePane, type NoteInfo } from "./NotePane.tsx";
import { RightPanel, type RightTab } from "./RightPanel.tsx";
import { type NoteMeta } from "./Sidebar.tsx";
import { PhoneBar } from "./parts.tsx";
import { FileItem, FilesPane, PasswordItem, PasswordsPane } from "./ItemPanes.tsx";
import { FILES_TAB, GRAPH_TAB, PASSWORDS_TAB, wordCount } from "./vaultLogic.ts";

type Panel = "search" | "handoffs" | "recent";
/** A search asked for from a note (its Search button, a tag): the files screen opens on it. */
let askedSearch: string | null = null;
const openNote = (p: string) => go({ view: "vault", path: p });

/**
 * Memory on a phone, the files screen: search, what was handed to you and what changed lately, then
 * the folders. Each opens as a screen of its own with a back circle.
 */
export function PhoneFiles({
  notes,
  changes,
  readOnly,
  folders,
  onBack,
  onNewNote,
  onShare,
  onRenameFolder,
  onDeleteFolder,
  refresh,
}: {
  notes: NoteMeta[];
  changes: Change[] | null;
  readOnly: boolean;
  folders: string[];
  onBack?: () => void;
  onNewNote: (dir: string) => void;
  onShare: (path: string, folder: boolean) => void;
  onRenameFolder: (dir: string) => void;
  onDeleteFolder: (dir: string) => void;
  refresh: () => Promise<void> | void;
}) {
  const [panel, setPanel] = useState<Panel | null>(() => (askedSearch !== null ? "search" : null));
  const [query, setQuery] = useState(() => askedSearch ?? "");
  const [ask, setAsk] = useState<{ kind: "rename" | "move" | "delete"; path: string } | null>(null);
  const handed = useHandedToYou();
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
        <PhoneBar title={panel === "search" ? "Search" : panel === "handoffs" ? "Handoffs" : "Recent changes"} onBack={() => setPanel(null)} />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          {panel === "search" && <SearchPane notes={notes} query={query} setQuery={setQuery} onOpen={openNote} />}
          {panel === "handoffs" && <HandoffsPane active={null} onOpen={openNote} />}
          {panel === "recent" && <RecentPane changes={changes} onOpen={openNote} />}
        </div>
      </div>
    );

  const card = "flex min-h-[72px] min-w-0 flex-1 flex-col items-start justify-between rounded-[12px] bg-card p-3 text-left outline-none active:bg-hover focus-visible:ring-2 focus-visible:ring-ring/40";
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-2 px-4 pb-2 pt-[max(0.75rem,env(safe-area-inset-top))]">
        {onBack && (
          <button onClick={onBack} className="circle" aria-label="Back">
            <ChevronLeft size={22} />
          </button>
        )}
        <h1 className="t-title flex-1">Memory</h1>
        <button onClick={() => openNote(GRAPH_TAB)} className="circle" aria-label="Graph">
          <Share2 size={19} />
        </button>
        {!readOnly && (
          <button onClick={() => onNewNote("")} className="circle" aria-label="New note">
            <Plus size={21} />
          </button>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto pb-28">
        <div className="px-4">
          <button onClick={() => setPanel("search")} className="flex h-11 w-full items-center gap-2.5 rounded-[12px] bg-chip px-3.5 text-[15px] text-faint">
            <Search size={17} /> Search notes
          </button>
          <div className="mt-3 overflow-hidden rounded-[12px] bg-card">
            <button className="flex h-12 w-full items-center gap-3 px-3.5 text-left text-[15px] outline-none active:bg-hover" onClick={() => openNote(FILES_TAB)}>
              <Paperclip size={18} className="text-muted" />
              <span className="flex-1">Files</span>
              <ChevronRight size={16} className="text-faint" />
            </button>
            <button className="flex h-12 w-full items-center gap-3 border-t border-line px-3.5 text-left text-[15px] outline-none active:bg-hover" onClick={() => openNote(PASSWORDS_TAB)}>
              <KeyRound size={18} className="text-muted" />
              <span className="flex-1">Passwords</span>
              <ChevronRight size={16} className="text-faint" />
            </button>
          </div>
          <div className="mt-3 flex gap-2.5">
            <button className={card} onClick={() => setPanel("handoffs")}>
              <span className="flex w-full items-center justify-between">
                <Send size={18} className="text-[color:var(--vault-link)]" />
                {handed > 0 && <span className="rounded-full bg-[color:var(--vault-link)] px-1.5 text-[12px] font-semibold leading-[18px] text-white">{handed}</span>}
              </span>
              <span className="text-[15px] font-medium">Handoffs</span>
            </button>
            <button className={card} onClick={() => setPanel("recent")}>
              <Clock size={18} className="text-muted" />
              <span className="text-[15px] font-medium">Recent</span>
            </button>
          </div>
        </div>
        <div className="mt-3 px-2">
          <FileTree
            notes={notes}
            active={null}
            reveal={null}
            readOnly={readOnly}
            header={(tools) => (
              <div className="flex h-10 items-center pl-2.5 pr-1">
                <h2 className="flex-1 text-[13px] font-semibold text-muted">Folders</h2>
                {tools}
              </div>
            )}
            actions={{
              onOpen: openNote,
              onNew: onNewNote,
              onNewFolder: (dir) => onNewNote(dir),
              onMove: moveInto,
              onRename: (p) => setAsk({ kind: "rename", path: p }),
              onMoveDialog: (p) => setAsk({ kind: "move", path: p }),
              onDelete: (p) => setAsk({ kind: "delete", path: p }),
              onShare,
              onRenameFolder,
              onDeleteFolder,
            }}
          />
        </div>
      </div>
      {ask?.kind === "rename" && <RenameDialog path={ask.path} onClose={() => setAsk(null)} onDone={() => (setAsk(null), void refresh())} />}
      {ask?.kind === "move" && <MoveDialog path={ask.path} folders={folders} onClose={() => setAsk(null)} onDone={() => (setAsk(null), void refresh())} />}
      {ask?.kind === "delete" && <DeleteDialog path={ask.path} onClose={() => setAsk(null)} onDone={() => (setAsk(null), void refresh())} />}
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
          onGraph={() => openNote(GRAPH_TAB)}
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

/** A list of files or passwords, or one of them, on a phone: a back bar, then the same views as the desktop tabs. */
export function PhoneItem({ tab }: { tab: string }) {
  const list = tab === FILES_TAB || tab === PASSWORDS_TAB;
  const one = tab.startsWith("@file/") ? "File" : "Password";
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <PhoneBar title={tab === FILES_TAB ? "Files" : tab === PASSWORDS_TAB ? "Passwords" : one} onBack={() => go({ view: "vault", path: list ? null : tab.startsWith("@file/") ? FILES_TAB : PASSWORDS_TAB })} />
      <div className="flex min-h-0 flex-1 flex-col">
        {tab === FILES_TAB && <FilesPane active={null} onOpen={openNote} />}
        {tab === PASSWORDS_TAB && <PasswordsPane active={null} onOpen={openNote} />}
        {tab.startsWith("@file/") && <FileItem key={tab} id={tab.slice(6)} onOpen={openNote} />}
        {tab.startsWith("@password/") && <PasswordItem key={tab} id={tab.slice(10)} onOpen={openNote} />}
      </div>
    </div>
  );
}

/** The graph on a phone: the whole screen, with a back circle. */
export function PhoneGraph({ graph, onWrite }: { graph: GraphData | null; onWrite?: (title: string) => void }) {
  const where = useWhere();
  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <div className="min-h-0 flex-1">
        <GraphPane graph={graph} around={null} where={where} onOpen={(p) => openNote(p)} onWrite={onWrite} />
      </div>
      <button onClick={() => go({ view: "vault", path: null })} className="circle absolute right-4 top-[max(0.75rem,env(safe-area-inset-top))]" aria-label="Close the graph">
        <X size={20} />
      </button>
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

/** How many handoffs wait for you: the number on the Handoffs card. */
function useHandedToYou(): number {
  const [n, setN] = useState(0);
  const memoryVersion = useStore((s) => s.memoryVersion);
  useEffect(() => {
    api<{ forYou: boolean }[]>("GET", "/api/vault/handoffs").then((l) => setN(l.filter((h) => h.forYou).length), () => setN(0));
  }, [memoryVersion]);
  return useMemo(() => n, [n]);
}
