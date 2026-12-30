import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { FileText, Folder, FolderInput, FolderOpen, FolderPlus, FilePlus, Lock, Network, PencilLine, Shield, SquareArrowOutUpRight, Trash2, Users } from "lucide-react";
import { useStore } from "../../store.ts";
import { AgentAvatar, UserAvatar, cx } from "../../components/ui.tsx";
import { PointMenu, type MenuAt, type MenuItem } from "../files/parts.tsx";
import { buildTree, type NoteMeta, type TreeNode } from "./Sidebar.tsx";
import { fileName } from "./graphLayout.ts";
import { useFolderLabel } from "./parts.tsx";
import { fixedFolder } from "./logic.ts";

const OPEN_KEY = "wisp.memory.open";
const SORT_KEY = "wisp.memory.sort";
export type Sort = "name" | "new";

function loadSet(key: string, fallback: string[]): Set<string> {
  try {
    const v = localStorage.getItem(key);
    return new Set(v ? (JSON.parse(v) as string[]) : fallback);
  } catch {
    return new Set(fallback);
  }
}
/** The order notes are listed in, remembered on this device. */
export function useTreeSort(): [Sort, (s: Sort) => void] {
  const [sort, set] = useState<Sort>(() => {
    try {
      return localStorage.getItem(SORT_KEY) === "new" ? "new" : "name";
    } catch {
      return "name";
    }
  });
  return [
    sort,
    (s) => {
      set(s);
      try {
        localStorage.setItem(SORT_KEY, s);
      } catch {
        // private windows: the choice lasts for this visit
      }
    },
  ];
}

export interface TreeActions {
  onOpen: (path: string, fresh: boolean) => void;
  /** beside the graph, a click picks a note (its card comes up) and a double click opens it */
  onPick?: (path: string) => void;
  /** pressing an agent's name shows what it knows */
  onAgent?: (agentId: string | null) => void;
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

const NOTE = "text/x-wisp-note";
const agentIn = (top: string) => /^agents\/(.+)$/.exec(top)?.[1] ?? null;

/**
 * Everyone's notes as one tree (board Memory): Shared, Only you, each agent, then other people's,
 * teams' and your own folders. Folders open and close (and stay that way), a right-click offers what
 * can be done there, a note dragged onto a folder moves into it, and the arrow keys walk it.
 */
export function FileTree({ notes, active, reveal, agent, readOnly, sort, actions }: { notes: NoteMeta[]; active: string | null; reveal: string | null; /** the agent whose view is on */ agent?: string | null; readOnly?: boolean; sort: Sort; actions: TreeActions }) {
  const meId = useStore((s) => s.me?.user.id);
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  const guest = useStore((s) => s.me?.role === "guest");
  const label = useFolderLabel();
  const [open, setOpen] = useState(() => loadSet(OPEN_KEY, ["shared"]));
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const tree = useMemo(() => buildTree(notes, meId, guest ? [] : ["shared", ...(meId ? [`people/${meId}`] : []), ...agents.map((a) => `agents/${a.id}`)]), [notes, meId, agents, guest]);
  const box = useRef<HTMLDivElement>(null);

  const save = (next: Set<string>) => {
    setOpen(next);
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
    } catch {
      // private windows
    }
  };
  const toggle = (p: string, on = !open.has(p)) => {
    if (on === open.has(p)) return;
    const next = new Set(open);
    if (on) next.add(p);
    else next.delete(p);
    save(next);
  };
  // the open note's folders open, so it can be seen in the tree
  useEffect(() => {
    const target = reveal ?? active;
    if (!target) return;
    const steps = treeSteps(tree, target);
    if (steps.some((s) => !open.has(s))) save(new Set([...open, ...steps]));
    requestAnimationFrame(() => box.current?.querySelector('[aria-current="page"], [data-reveal]')?.scrollIntoView({ block: "nearest" }));
  }, [active, reveal, tree]); // eslint-disable-line react-hooks/exhaustive-deps

  // an agent picked in the graph opens its notes here too
  useEffect(() => {
    if (!agent) return;
    toggle(`agents/${agent}`, true);
    requestAnimationFrame(() => box.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" }));
  }, [agent]); // eslint-disable-line react-hooks/exhaustive-deps

  const order = (nodes: TreeNode[]) => {
    const files = nodes.filter((n) => n.note);
    files.sort((a, b) => (sort === "new" ? b.note!.updatedAt - a.note!.updatedAt : fileName(a.note!.path).localeCompare(fileName(b.note!.path), undefined, { numeric: true })));
    return [...nodes.filter((n) => !n.note).sort((a, b) => a.name.localeCompare(b.name)), ...files];
  };

  const placeIcon = (name: string): ReactNode => {
    const id = agentIn(name);
    const person = /^people\/(.+)$/.exec(name)?.[1];
    if (id) return <AgentAvatar agent={agents.find((a) => a.id === id)} size={20} interactive={false} />;
    if (person === meId) return <Lock size={17} strokeWidth={1.8} />;
    if (person) return <UserAvatar name={members.find((m) => m.id === person)?.name ?? "?"} id={person} size={20} />;
    if (name === "shared") return <Users size={17} strokeWidth={1.8} />;
    if (name === "teams") return <Network size={17} strokeWidth={1.8} />;
    if (name === "groups") return <Shield size={17} strokeWidth={1.8} />;
    return <Folder size={17} strokeWidth={1.8} />;
  };

  const dropProps = (dir: string) =>
    readOnly
      ? {}
      : {
          onDragOver: (e: React.DragEvent) => {
            if (!e.dataTransfer.types.includes(NOTE)) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = "move";
            setOver(dir);
          },
          onDragLeave: () => setOver((o) => (o === dir ? null : o)),
          onDrop: (e: React.DragEvent) => {
            const from = e.dataTransfer.getData(NOTE);
            setOver(null);
            if (!from) return;
            e.preventDefault();
            e.stopPropagation();
            if (from.split("/").slice(0, -1).join("/") !== dir) actions.onMove(from, dir);
          },
        };

  const folderMenu = (dir: string): MenuItem[] => [
    ...(!readOnly
      ? [
          { label: "New note here", icon: <FilePlus size={15} />, onSelect: () => actions.onNew(dir) },
          { label: "New folder here", icon: <FolderPlus size={15} />, onSelect: () => actions.onNewFolder(dir) },
        ]
      : []),
    { label: "Who can see it", icon: <Lock size={15} />, onSelect: () => actions.onShare(dir, true) },
    ...(!readOnly && !fixedFolder(dir)
      ? [{ label: "Rename", icon: <PencilLine size={15} />, onSelect: () => actions.onRenameFolder(dir) }, "divider" as const, { label: "Delete", icon: <Trash2 size={15} />, danger: true, onSelect: () => actions.onDeleteFolder(dir) }]
      : []),
  ];
  const noteMenu = (path: string): MenuItem[] => [
    { label: "Open", icon: <FileText size={15} />, onSelect: () => actions.onOpen(path, false) },
    { label: "Open in a new tab", icon: <SquareArrowOutUpRight size={15} />, onSelect: () => actions.onOpen(path, true) },
    { label: "Who can see it", icon: <Lock size={15} />, onSelect: () => actions.onShare(path, false) },
    ...(!readOnly
      ? [
          { label: "Rename", icon: <PencilLine size={15} />, onSelect: () => actions.onRename(path) },
          { label: "Move to…", icon: <FolderInput size={15} />, onSelect: () => actions.onMoveDialog(path) },
          "divider" as const,
          { label: "Delete", icon: <Trash2 size={15} />, danger: true, onSelect: () => actions.onDelete(path) },
        ]
      : []),
  ];
  const menuAt = (items: () => MenuItem[]) => (e: React.MouseEvent) => {
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    // the keyboard's menu key gives no point
    setMenu({ x: e.clientX || r.left + 24, y: e.clientY || r.bottom, items: items() });
  };

  /** Up and down walk the rows; right opens a folder, left closes it or goes up to it. */
  const keys = (n: TreeNode) => (e: KeyboardEvent<HTMLElement>) => {
    const rows = [...(box.current?.querySelectorAll<HTMLElement>("[data-tree-row]") ?? [])];
    const at = rows.indexOf(e.currentTarget);
    const goTo = (el: HTMLElement | undefined) => el && (e.preventDefault(), el.focus());
    if (e.key === "ArrowDown") goTo(rows[at + 1]);
    else if (e.key === "ArrowUp") goTo(rows[at - 1]);
    else if (e.key === "Home") goTo(rows[0]);
    else if (e.key === "End") goTo(rows.at(-1));
    else if (e.key === "ArrowRight" && !n.note) (e.preventDefault(), toggle(n.path, true));
    else if (e.key === "ArrowLeft") {
      if (!n.note && open.has(n.path)) return e.preventDefault(), toggle(n.path, false);
      const deep = Number(e.currentTarget.dataset.treeRow);
      goTo(rows.slice(0, at).reverse().find((r) => Number(r.dataset.treeRow) < deep));
    } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      setMenu({ x: r.left + 24, y: r.bottom, items: n.note ? noteMenu(n.note.path) : folderMenu(n.path) });
    }
  };

  const draw = (nodes: TreeNode[], depth: number): ReactNode =>
    (depth ? order(nodes) : nodes).map((n) => {
      // a place's own rows start under its name, each level a step in
      const pad = depth ? { paddingLeft: 10 + depth * 22 } : undefined;
      if (n.note) {
        const path = n.note.path;
        const on = path === active;
        return (
          <button
            key={n.path}
            type="button"
            data-tree-row={depth}
            draggable={!readOnly}
            onDragStart={(e) => {
              e.dataTransfer.setData(NOTE, path);
              e.dataTransfer.effectAllowed = "move";
            }}
            // Enter (and a screen reader's press) comes as a click with no count: it opens the note
            onClick={(e) => (actions.onPick && e.detail > 0 && !e.metaKey && !e.ctrlKey ? actions.onPick(path) : actions.onOpen(path, e.metaKey || e.ctrlKey))}
            onDoubleClick={() => actions.onPick && actions.onOpen(path, false)}
            onAuxClick={(e) => e.button === 1 && actions.onOpen(path, true)}
            onContextMenu={menuAt(() => noteMenu(path))}
            onKeyDown={keys(n)}
            aria-current={on ? "page" : undefined}
            title={n.note.title === fileName(path).replace(/\.md$/i, "") ? undefined : n.note.title}
            className={cx("vault-row is-sub", on && "is-on")}
            style={pad ?? { paddingLeft: 13 }}
          >
            <FileText size={15} strokeWidth={1.8} className="shrink-0 text-muted" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{fileName(path)}</span>
          </button>
        );
      }
      const isOpen = open.has(n.path);
      const dir = n.path;
      const id = depth === 0 ? agentIn(n.name) : null;
      const press = () => {
        if (id && actions.onAgent) {
          // an agent's name shows what it knows and opens its notes; pressed again, both go back
          const on = agent !== id;
          actions.onAgent(on ? id : null);
          return on ? undefined : toggle(dir, false);
        }
        toggle(dir);
      };
      return (
        <div key={n.path} {...dropProps(dir)} className={cx("flex flex-col gap-px rounded-[10px]", over === dir && "bg-(--selected)")}>
          <button
            type="button"
            data-tree-row={depth}
            data-reveal={reveal === dir || undefined}
            onClick={press}
            onContextMenu={menuAt(() => folderMenu(dir))}
            onKeyDown={keys(n)}
            aria-expanded={isOpen}
            aria-pressed={id && actions.onAgent ? agent === id : undefined}
            className={cx("vault-row", depth === 0 ? "font-semibold" : "is-sub", ((id && agent === id) || reveal === dir) && "is-on")}
            style={pad}
          >
            {depth === 0 ? (
              <span className="vault-ic" aria-hidden>
                {placeIcon(n.name)}
              </span>
            ) : isOpen ? (
              <FolderOpen size={15} strokeWidth={1.8} className="shrink-0 text-muted" aria-hidden />
            ) : (
              <Folder size={15} strokeWidth={1.8} className="shrink-0 text-muted" aria-hidden />
            )}
            <span className="min-w-0 flex-1 truncate">{depth === 0 ? label(n.name) : n.name === "skills" ? "Skills" : n.name}</span>
            {depth === 0 && <span className="vault-n">{n.count}</span>}
          </button>
          {isOpen && draw([...n.children.values()], depth + 1)}
        </div>
      );
    });

  return (
    <div ref={box} role="group" aria-label="Notes" className="-mx-1 flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-1 pb-3 max-md:pb-28" {...dropProps("")}>
      {tree.length ? draw(tree, 0) : <p className="px-3 py-2 text-[13px] text-muted">No notes yet</p>}
      {menu && <PointMenu at={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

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
