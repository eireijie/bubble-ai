import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, FilePlus, FolderPlus, Lock, PencilLine, FolderInput, Trash2, SquareArrowOutUpRight, ArrowDownUp, Check } from "lucide-react";
import { useStore } from "../../store.ts";
import { AgentAvatar, cx } from "../../components/ui.tsx";
import { buildTree, type NoteMeta, type TreeNode } from "./Sidebar.tsx";
import { useFolderLabel } from "./parts.tsx";
import { fixedFolder } from "./logic.ts";

const OPEN_KEY = "wisp.memory.open";
const SORT_KEY = "wisp.memory.sort";
type Sort = "name" | "new";

function loadSet(key: string, fallback: string[]): Set<string> {
  try {
    const v = localStorage.getItem(key);
    return new Set(v ? (JSON.parse(v) as string[]) : fallback);
  } catch {
    return new Set(fallback);
  }
}

export interface TreeActions {
  onOpen: (path: string, fresh: boolean) => void;
  onNew: (dir: string) => void;
  onNewFolder: (dir: string) => void;
  onMove: (from: string, toDir: string) => void;
  onRename: (path: string) => void;
  onMoveDialog: (path: string) => void;
  onDelete: (path: string) => void;
  onShare: (path: string, folder: boolean) => void;
  onRenameFolder: (dir: string) => void;
  onDeleteFolder: (dir: string) => void;
}

type MenuAt = { x: number; y: number; path: string; folder: boolean };

/**
 * The file explorer, as in Obsidian: folders open and close (and stay that way), notes open in
 * the current tab (⌘-click: a new one), a right-click offers what can be done there, and a note
 * dragged onto a folder moves into it.
 */
export function FileTree({ notes, active, reveal, readOnly, actions, header }: { notes: NoteMeta[]; active: string | null; reveal: string | null; readOnly?: boolean; actions: TreeActions; header: (tools: ReactNode) => ReactNode }) {
  const meId = useStore((s) => s.me?.user.id);
  const agents = useStore((s) => s.agents);
  const label = useFolderLabel();
  const [open, setOpen] = useState(() => loadSet(OPEN_KEY, ["shared"]));
  const [sort, setSort] = useState<Sort>(() => (localStorage.getItem(SORT_KEY) === "new" ? "new" : "name"));
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [sortOpen, setSortOpen] = useState(false);
  const tree = useMemo(() => buildTree(notes, meId), [notes, meId]);
  const activeRef = useRef<HTMLButtonElement | null>(null);

  const save = (next: Set<string>) => {
    setOpen(next);
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
    } catch {}
  };
  const toggle = (p: string) => {
    const next = new Set(open);
    if (next.has(p)) next.delete(p);
    else next.add(p);
    save(next);
  };
  // the open note's folders open, so it can be seen in the tree
  useEffect(() => {
    const target = reveal ?? active;
    if (!target) return;
    const steps = treeSteps(tree, target);
    if (steps.some((s) => !open.has(s))) save(new Set([...open, ...steps]));
    requestAnimationFrame(() => activeRef.current?.scrollIntoView({ block: "nearest" }));
  }, [active, reveal, tree]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent | KeyboardEvent) => (e instanceof KeyboardEvent ? e.key === "Escape" && setMenu(null) : setMenu(null));
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    window.addEventListener("blur", close as () => void);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
      window.removeEventListener("blur", close as () => void);
    };
  }, [menu]);

  const order = (nodes: TreeNode[]) => {
    const folders = nodes.filter((n) => !n.note);
    const files = nodes.filter((n) => n.note);
    files.sort((a, b) => (sort === "new" ? b.note!.updatedAt - a.note!.updatedAt : a.note!.title.localeCompare(b.note!.title)));
    return [...folders, ...files];
  };

  const folderIcon = (n: TreeNode) => {
    const m = n.name.match(/^agents\/(.+)$/);
    const agent = m && agents.find((a) => a.id === m[1]);
    return agent ? <AgentAvatar agent={agent} size={16} interactive={false} /> : null;
  };

  const dropProps = (dir: string) =>
    readOnly
      ? {}
      : {
          onDragOver: (e: React.DragEvent) => {
            if (!e.dataTransfer.types.includes("text/x-wisp-note")) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            setOver(dir);
          },
          onDragLeave: () => setOver((o) => (o === dir ? null : o)),
          onDrop: (e: React.DragEvent) => {
            const from = e.dataTransfer.getData("text/x-wisp-note");
            setOver(null);
            if (!from) return;
            e.preventDefault();
            e.stopPropagation();
            if (from.split("/").slice(0, -1).join("/") !== dir) actions.onMove(from, dir);
          },
        };

  const row = "group h-7 max-md:h-11 w-full flex items-center gap-1.5 rounded-[6px] pr-2 text-[13px] max-md:text-[15px] text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/40";
  const draw = (nodes: TreeNode[], depth: number): ReactNode =>
    order(nodes).map((n) => {
      const pad = { paddingLeft: 8 + depth * 14 };
      if (n.note) {
        const on = n.note.path === active;
        return (
          <button
            key={n.path}
            ref={on ? activeRef : undefined}
            draggable={!readOnly}
            onDragStart={(e) => {
              e.dataTransfer.setData("text/x-wisp-note", n.note!.path);
              e.dataTransfer.effectAllowed = "move";
            }}
            onClick={(e) => actions.onOpen(n.note!.path, e.metaKey || e.ctrlKey)}
            onAuxClick={(e) => e.button === 1 && actions.onOpen(n.note!.path, true)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, path: n.note!.path, folder: false });
            }}
            aria-current={on ? "page" : undefined}
            title={n.note.path}
            className={cx(row, on ? "bg-accent-soft text-ink" : "text-ink/80 hover:bg-hover")}
            style={{ paddingLeft: 8 + depth * 14 + 18 }}
          >
            <span className="truncate">{n.note.title}</span>
          </button>
        );
      }
      const isOpen = open.has(n.path);
      const dir = n.path;
      return (
        <div key={n.path} {...dropProps(dir)} className={cx("rounded-[6px]", over === dir && "bg-accent-soft/60 ring-1 ring-ring/50")}>
          <button
            onClick={() => toggle(n.path)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, path: dir, folder: true });
            }}
            aria-expanded={isOpen}
            aria-label={depth === 0 ? label(n.name) : n.name}
            className={cx(row, depth === 0 ? "font-semibold text-ink" : "text-ink/80", "hover:bg-hover")}
            style={pad}
          >
            {isOpen ? <ChevronDown size={12} className="shrink-0 text-muted" /> : <ChevronRight size={12} className="shrink-0 text-muted" />}
            {depth === 0 && folderIcon(n)}
            <span className="truncate">{depth === 0 ? label(n.name) : n.name}</span>
            {depth === 0 && <span className="ml-auto pl-2 text-[11px] font-normal tabular-nums text-faint">{n.count}</span>}
          </button>
          {isOpen && <div className="relative">{draw([...n.children.values()], depth + 1)}</div>}
        </div>
      );
    });

  const tool = "grid size-7 place-items-center rounded-[6px] text-muted outline-none hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/40";
  const tools = (
    <>
      {!readOnly && (
        <>
          <button className={tool} onClick={() => actions.onNew(dirOf(active) ?? "")} aria-label="New note" title="New note">
            <FilePlus size={15} />
          </button>
          <button className={tool} onClick={() => actions.onNewFolder(dirOf(active) ?? "shared")} aria-label="New folder" title="New folder">
            <FolderPlus size={15} />
          </button>
        </>
      )}
      <div className="relative">
        <button className={tool} onClick={() => setSortOpen((o) => !o)} aria-label="Sort" title="Sort" aria-expanded={sortOpen}>
          <ArrowDownUp size={15} />
        </button>
        {sortOpen && (
          <div className="absolute right-0 top-8 z-30 w-44 rounded-[10px] border border-line2 bg-panel p-1 shadow-float" onMouseLeave={() => setSortOpen(false)}>
            {(["name", "new"] as Sort[]).map((s) => (
              <button
                key={s}
                className="h-8 w-full rounded-[6px] px-2 flex items-center gap-2 text-[13px] hover:bg-hover"
                onClick={() => {
                  setSort(s);
                  localStorage.setItem(SORT_KEY, s);
                  setSortOpen(false);
                }}
              >
                <span className="flex-1 text-left">{s === "name" ? "By name" : "Newest first"}</span>
                {sort === s && <Check size={14} className="text-muted" />}
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );

  const item = "h-8 w-full flex items-center gap-2.5 rounded-[6px] px-2 text-[13px] text-left hover:bg-hover";
  const m = menu;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {header(tools)}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3" {...dropProps("")}>
        {tree.length ? draw(tree, 0) : <p className="px-3 py-2 text-[13px] text-muted">No notes yet</p>}
      </div>
      {m && (
        <div role="menu" className="fixed z-50 w-52 rounded-[10px] border border-line2 bg-panel p-1 shadow-float" style={{ left: Math.min(m.x, window.innerWidth - 220), top: Math.min(m.y, window.innerHeight - 260) }} onMouseDown={(e) => e.stopPropagation()}>
          {m.folder ? (
            <>
              {!readOnly && (
                <button role="menuitem" className={item} onClick={() => (setMenu(null), actions.onNew(m.path))}>
                  <FilePlus size={15} className="text-muted" />
                  New note here
                </button>
              )}
              {!readOnly && (
                <button role="menuitem" className={item} onClick={() => (setMenu(null), actions.onNewFolder(m.path))}>
                  <FolderPlus size={15} className="text-muted" />
                  New folder here
                </button>
              )}
              <button role="menuitem" className={item} onClick={() => (setMenu(null), actions.onShare(m.path, true))}>
                <Lock size={15} className="text-muted" />
                Who can see it
              </button>
              {!readOnly && !fixedFolder(m.path) && (
                <>
                  <button role="menuitem" className={item} onClick={() => (setMenu(null), actions.onRenameFolder(m.path))}>
                    <PencilLine size={15} className="text-muted" />
                    Rename
                  </button>
                  <div className="my-1 h-px bg-line" />
                  <button role="menuitem" className={cx(item, "text-bad")} onClick={() => (setMenu(null), actions.onDeleteFolder(m.path))}>
                    <Trash2 size={15} />
                    Delete
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              <button role="menuitem" className={item} onClick={() => (setMenu(null), actions.onOpen(m.path, true))}>
                <SquareArrowOutUpRight size={15} className="text-muted" />
                Open in new tab
              </button>
              <button role="menuitem" className={item} onClick={() => (setMenu(null), actions.onShare(m.path, false))}>
                <Lock size={15} className="text-muted" />
                Who can see it
              </button>
              {!readOnly && (
                <>
                  <button role="menuitem" className={item} onClick={() => (setMenu(null), actions.onRename(m.path))}>
                    <PencilLine size={15} className="text-muted" />
                    Rename
                  </button>
                  <button role="menuitem" className={item} onClick={() => (setMenu(null), actions.onMoveDialog(m.path))}>
                    <FolderInput size={15} className="text-muted" />
                    Move to…
                  </button>
                  <div className="my-1 h-px bg-line" />
                  <button role="menuitem" className={cx(item, "text-bad")} onClick={() => (setMenu(null), actions.onDelete(m.path))}>
                    <Trash2 size={15} />
                    Delete
                  </button>
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

const dirOf = (p: string | null) => (p && /\.md$/i.test(p) ? p.split("/").slice(0, -1).join("/") : p);

/** The tree folders (as buildTree names them) that hold a path. */
function treeSteps(tree: TreeNode[], target: string): string[] {
  const out: string[] = [];
  let level = tree;
  for (;;) {
    const next = level.find((n) => !n.note && (target === n.path || target.startsWith(n.path + "/")));
    if (!next) return out;
    out.push(next.path);
    level = [...next.children.values()];
  }
}
