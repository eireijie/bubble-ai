/** One folder: what's in it, as a list or as pictures. */
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { FilePlus2, FolderPlus, LayoutGrid, List, MoreHorizontal, Upload } from "lucide-react";
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import { AgentAvatar, cx } from "../../components/ui.tsx";
import { useStore, usePrefs } from "../../store.ts";
import { useFileActions } from "./actions.tsx";
import { driveBlob } from "./driveApi.ts";
import { useWriting, type Loaded } from "./hooks.ts";
import { crumbs, displayName, folderSize, kindOf, sizeLabel, whenLabel, type Who } from "./paths.ts";
import { Bar, Blank, FileIcon, fileHref, PointMenu, Quiet, ToolButton, under, type MenuAt, type MenuItem } from "./parts.tsx";
import { PeopleButton } from "./PeopleButton.tsx";
import { useIsPhone } from "../memory/parts.tsx";
import { addUploads, dropOn } from "./uploads.tsx";

export const GRID_KEY = "wisp.files.grid";
const readGrid = () => {
  try {
    return localStorage.getItem(GRID_KEY) === "1";
  } catch {
    return false;
  }
};

/** Who changed it: you, a person by their first name, or an agent with its face. */
export function ChangedBy({ entry, size = 18 }: { entry: Pick<DriveEntry, "updatedBy">; size?: number }) {
  const by = entry.updatedBy;
  const me = useStore((s) => s.me?.user.id);
  const agent = useStore((s) => (by?.kind === "agent" ? s.agents.find((a) => a.id === by.id) : undefined));
  const person = useStore((s) => (by?.kind === "user" ? s.members.find((m) => m.id === by.id) : undefined));
  if (!by) return null;
  if (by.kind === "user") return <span className="truncate">{by.id === me ? "You" : (person?.name.split(" ")[0] ?? "Someone")}</span>;
  return (
    <span className="flex items-center gap-2 min-w-0">
      <AgentAvatar agent={agent} size={size} interactive={false} />
      <span className="truncate">{agent?.name ?? "Agent"}</span>
    </span>
  );
}

function Writing({ agentId }: { agentId: string }) {
  const name = useStore((s) => s.agents.find((a) => a.id === agentId)?.name ?? "An agent");
  return (
    <span className="inline-flex items-center gap-1.5 shrink-0 text-xs font-semibold text-(--agent-mark)">
      <span className="size-1.5 rounded-full bg-(--agent-mark)" aria-hidden />
      {name} is writing
    </span>
  );
}

function Thumb({ entry }: { entry: DriveEntry }) {
  const [url, setUrl] = useState<string | null>(null);
  const image = kindOf(entry) === "image" && !!entry.size && entry.size < 8_000_000;
  useEffect(() => {
    if (!image) return;
    let made: string | null = null;
    let gone = false;
    driveBlob(entry.id ?? entry.path).then(
      (b) => !gone && setUrl((made = URL.createObjectURL(b.type.startsWith("image/") ? b : new Blob([b], { type: entry.mime ?? "image/png" })))),
      () => {},
    );
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [image, entry.id, entry.version]);
  if (url) return <img src={url} alt="" loading="lazy" className="size-full object-cover" />;
  return <FileIcon entry={entry} size={28} />;
}

/** Arrows move between the rows; the menu keys and Delete act on the one you're on. */
function rowKeys(e: KeyboardEvent<HTMLElement>, open: (el: Element) => void, remove?: () => void) {
  const link = e.currentTarget;
  if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "ArrowLeft" || e.key === "ArrowRight") {
    const all = [...(link.closest("[data-rows]")?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
    const next = all[all.indexOf(link) + (e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : -1)];
    if (next) (e.preventDefault(), next.focus());
  } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
    e.preventDefault();
    open(link);
  } else if ((e.key === "Delete" || (e.key === "Backspace" && (e.metaKey || e.ctrlKey))) && remove) {
    e.preventDefault();
    remove();
  }
}

export interface FolderViewProps {
  who: Who;
  path: string;
  list: Loaded<DriveEntry[]>;
  access: "read" | "edit";
  onBack?: () => void;
  onNewDoc(): void;
  onNewFolder(): void;
  changed(): void;
}

export function FolderView({ who, path, list, access, onBack, onNewDoc, onNewFolder, changed }: FolderViewProps) {
  const [grid, setGrid] = useState(readGrid);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const actions = useFileActions(who, path, changed);
  const phone = useIsPhone();
  const writing = useWriting(list.data);
  const { clock } = usePrefs();
  const edit = access === "edit";
  const trail = crumbs(path, who);
  const entries = list.data;
  const toggleGrid = () => {
    setGrid((g) => {
      try {
        localStorage.setItem(GRID_KEY, g ? "0" : "1");
      } catch {}
      return !g;
    });
  };

  const menuFor = (e: DriveEntry): MenuItem[] => [{ label: "Open", onSelect: () => location.assign(fileHref(e.path)) }, ...actions.items(e)];
  const openMenu = (e: DriveEntry) => (ev: MouseEvent) => {
    ev.preventDefault();
    const r = (ev.currentTarget as Element).getBoundingClientRect();
    // the keyboard's menu key gives no point
    setMenu(ev.clientX || ev.clientY ? { x: ev.clientX, y: ev.clientY, items: menuFor(e) } : { x: r.left + 24, y: r.bottom, items: menuFor(e) });
  };
  const keys = (e: DriveEntry) => (ev: KeyboardEvent<HTMLElement>) => rowKeys(ev, (el) => setMenu(under(el, menuFor(e))), e.access === "edit" ? () => void actions.trash(e) : undefined);
  const more = (e: DriveEntry) => (
    <button
      type="button"
      className="ibtn size-7! max-md:size-11! pointer-coarse:size-11! opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100 pointer-coarse:opacity-100"
      aria-label={`More for ${e.name}`}
      title="More"
      aria-haspopup="menu"
      onClick={(ev) => setMenu(under(ev.currentTarget, menuFor(e)))}
    >
      <MoreHorizontal size={16} />
    </button>
  );

  const barMenu = (): MenuItem[] => {
    // the folder itself: its entry as it would be listed, for rename, move and Trash
    const self: DriveEntry = { id: null, path, name: trail.at(-1)?.name ?? "", kind: "folder", size: null, mime: null, version: null, createdAt: null, updatedAt: null, updatedBy: null, access };
    const make: MenuItem[] =
      edit && phone
        ? [
            { label: "New doc", icon: <FilePlus2 size={15} />, onSelect: onNewDoc },
            { label: "New folder", icon: <FolderPlus size={15} />, onSelect: onNewFolder },
            { label: "Upload", icon: <Upload size={15} />, onSelect: () => input.current?.click() },
            { label: grid ? "Show as a list" : "Show as pictures", icon: grid ? <List size={15} /> : <LayoutGrid size={15} />, onSelect: toggleGrid },
          ]
        : [];
    const own = actions.items(self);
    return make.length && own.length ? [...make, "divider", ...own] : [...make, ...own];
  };
  const hasMore = barMenu().length > 0;

  const meta = (e: DriveEntry) => (e.kind === "folder" ? folderSize(e) : sizeLabel(e.size));

  return (
    <section
      aria-label={trail.at(-1)?.name}
      className={cx("flex flex-1 flex-col min-w-0 min-h-0", over === path && "ring-2 ring-inset ring-info")}
      {...dropOn(edit ? path : null, (on) => setOver(on ? path : null))}
    >
      <Bar crumbs={trail} onBack={onBack}>
        <ToolButton label={grid ? "Show as a list" : "Show as pictures"} aria-pressed={grid} onClick={toggleGrid} className="max-md:hidden!">
          {grid ? <List size={16} strokeWidth={1.75} /> : <LayoutGrid size={16} strokeWidth={1.75} />}
        </ToolButton>
        <PeopleButton path={path} who={who} access={access} />
        {hasMore && (
          <ToolButton label="More" aria-haspopup="menu" onClick={(e) => setMenu(under(e.currentTarget, barMenu()))}>
            <MoreHorizontal size={16} strokeWidth={1.75} />
          </ToolButton>
        )}
      </Bar>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          addUploads(path, [...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
      <div className="@container min-h-0 flex-1 overflow-y-auto safe-bottom">
        {!entries && !list.error && <Quiet />}
        {list.error && <Blank text={list.error.message} action={{ label: "Try again", onClick: list.reload }} />}
        {entries && !entries.length && (
          <Blank text={edit ? "This folder is empty." : "This folder is empty. You can read it, not add to it."} action={edit ? { label: "New doc", onClick: onNewDoc } : undefined} />
        )}
        {entries && entries.length > 0 && !grid && (
          <table className="w-full table-fixed border-collapse text-sm">
            <thead className="@max-3xl:sr-only">
              <tr className="h-9 text-left text-xs text-faint">
                <th className="pl-6 pr-3 font-medium">Name</th>
                <th className="w-[142px] pr-3 font-medium">Changed by</th>
                <th className="w-[clamp(110px,18vw,198px)] pr-3 font-medium">When</th>
                <th className="w-[96px] pr-6 text-right font-medium">Size</th>
              </tr>
            </thead>
            <tbody data-rows>
              {entries.map((e) => (
                <tr
                  key={e.path}
                  onContextMenu={openMenu(e)}
                  onClick={(ev) => !(ev.target as Element).closest("a,button") && location.assign(fileHref(e.path))}
                  {...dropOn(e.kind === "folder" && e.access === "edit" ? e.path : null, (on) => setOver(on ? e.path : null))}
                  className={cx("group h-12 @max-3xl:h-14 border-t border-line2 hover:bg-hover cursor-default", over === e.path && "bg-hover")}
                >
                  <td className="pl-6 @max-3xl:pl-4 pr-3 py-2 overflow-hidden">
                    <span className="flex items-center gap-3 min-w-0">
                      <FileIcon entry={e} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2.5 min-w-0">
                          <a data-row href={fileHref(e.path)} onKeyDown={keys(e)} title={e.name} className="line-clamp-2 wrap-anywhere font-medium rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
                            {displayName(e.name)}
                          </a>
                          {e.id && writing.has(e.id) && <Writing agentId={writing.get(e.id)!} />}
                        </span>
                        <span className="@3xl:hidden flex items-center gap-1.5 text-xs text-muted min-w-0">
                          <ChangedBy entry={e} size={14} />
                          {e.updatedAt && <span className="shrink-0">· {whenLabel(e.updatedAt, new Date(), clock)}</span>}
                          {meta(e) && <span className="shrink-0">· {meta(e)}</span>}
                        </span>
                      </span>
                      <span className="shrink-0 @3xl:-my-1">{more(e)}</span>
                    </span>
                  </td>
                  <td className="@max-3xl:hidden pr-3 overflow-hidden">
                    <ChangedBy entry={e} />
                  </td>
                  <td className="@max-3xl:hidden pr-3 whitespace-nowrap overflow-hidden text-ellipsis">{whenLabel(e.updatedAt, new Date(), clock)}</td>
                  <td className="@max-3xl:hidden pr-6 text-right text-muted tabular-nums whitespace-nowrap">{meta(e)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {entries && entries.length > 0 && grid && (
          <ul data-rows className="grid gap-3 p-6 max-md:p-4 grid-cols-[repeat(auto-fill,minmax(150px,1fr))]">
            {entries.map((e) => (
              <li key={e.path} className="group relative" onContextMenu={openMenu(e)} {...dropOn(e.kind === "folder" && e.access === "edit" ? e.path : null, (on) => setOver(on ? e.path : null))}>
                <a data-row href={fileHref(e.path)} onKeyDown={keys(e)} title={e.name} className={cx("block rounded-xl border border-line hover:bg-hover overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-ring", over === e.path && "bg-hover")}>
                  <span className="grid place-items-center h-28 bg-chip overflow-hidden">
                    <Thumb entry={e} />
                  </span>
                  <span className="block px-3 py-2">
                    <span className="line-clamp-2 wrap-anywhere text-sm font-medium">{displayName(e.name)}</span>
                    <span className="block truncate text-xs text-muted">{e.id && writing.has(e.id) ? <Writing agentId={writing.get(e.id)!} /> : meta(e)}</span>
                  </span>
                </a>
                <span className="absolute top-1 right-1 rounded-[8px] bg-panel/90 opacity-0 group-hover:opacity-100 focus-within:opacity-100 max-md:opacity-100 pointer-coarse:opacity-100">{more(e)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {menu && <PointMenu at={menu} onClose={() => setMenu(null)} />}
      {actions.dialogs}
    </section>
  );
}
