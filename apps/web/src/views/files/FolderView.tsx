/** One folder (or what changed lately, or what was found): as pictures or as a list. */
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { ChevronDown, ChevronUp, FilePlus2, FolderPlus, LayoutGrid, List, MoreHorizontal, Plus, Search, Upload, Users, X } from "lucide-react";
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import { PillButton, Seg } from "../../components/kit.tsx";
import { AgentAvatar, cx } from "../../components/ui.tsx";
import { useStore, usePrefs } from "../../store.ts";
import { useIsPhone } from "../memory/parts.tsx";
import { useFileActions } from "./actions.tsx";
import { drive } from "./driveApi.ts";
import { useLoad, useWriting, type Loaded } from "./hooks.ts";
import { crumbs, folderSize, parentOf, sizeLabel, sorted, whenWord, type Crumb, type Sort, type SortBy, type Who } from "./paths.ts";
import { Bar, Blank, FileIcon, fileHref, FolderGlyph, PointMenu, Quiet, ToolButton, under, type MenuAt, type MenuItem } from "./parts.tsx";
import { PeopleDialog } from "./PeopleButton.tsx";
import { FilePreview } from "./Preview.tsx";
import { addUploads, dragFile, dropOn } from "./uploads.tsx";

export const GRID_KEY = "wisp.files.grid";
const SORT_KEY = "wisp.files.sort";
const stored = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const store = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // private windows: the choice lasts for this visit
  }
};
/** What was picked last; before that, pictures on a desktop and the list on a phone. */
const readGrid = (phone: boolean) => (stored(GRID_KEY) ?? (phone ? "0" : "1")) === "1";
export function readSort(text: string | null): Sort | null {
  const [by, way] = (text ?? "").split(":");
  return by === "name" || by === "changed" || by === "size" ? { by, down: way === "down" } : null;
}

/** Who changed it: you, a person by their first name, or an agent by its. */
export function useChanger(): (by: DriveEntry["updatedBy"]) => string {
  const me = useStore((s) => s.me?.user.id);
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  return (by) => {
    if (!by) return "";
    if (by.kind === "agent") return agents.find((a) => a.id === by.id)?.name ?? "Agent";
    return by.id === me ? "You" : (members.find((m) => m.id === by.id)?.name.split(" ")[0] ?? "Someone");
  };
}

/** The same with an agent's face, for the Trash. */
export function ChangedBy({ entry, size = 18 }: { entry: Pick<DriveEntry, "updatedBy">; size?: number }) {
  const by = entry.updatedBy;
  const name = useChanger()(by);
  const agent = useStore((s) => (by?.kind === "agent" ? s.agents.find((a) => a.id === by.id) : undefined));
  if (!by) return null;
  if (by.kind === "user") return <span className="truncate">{name}</span>;
  return (
    <span className="flex items-center gap-2 min-w-0">
      <AgentAvatar agent={agent} size={size} interactive={false} />
      <span className="truncate">{name}</span>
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

/** The next thing in the direction of an arrow key, by where things are on screen. */
function beside(from: HTMLElement, key: string): HTMLElement | undefined {
  const all = [...(from.closest("[data-rows]")?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
  const at = all.indexOf(from);
  if (key === "Home") return all[0];
  if (key === "End") return all.at(-1);
  if (key === "ArrowRight") return all[at + 1];
  if (key === "ArrowLeft") return all[at - 1];
  const r = from.getBoundingClientRect();
  const down = key === "ArrowDown";
  let best: HTMLElement | undefined;
  let score = Infinity;
  for (const el of all) {
    const b = el.getBoundingClientRect();
    const gap = down ? b.top - r.top : r.top - b.top;
    if (gap < 4) continue;
    const far = gap * 4 + Math.abs(b.left - r.left);
    if (far < score) (best = el), (score = far);
  }
  return best;
}

/** What was typed into a search box, a moment after the typing stops. */
export function useWords(): [string, (w: string) => void, string] {
  const [words, setWords] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQuery(words.trim()), words.trim() ? 200 : 0);
    return () => clearTimeout(t);
  }, [words]);
  return [words, setWords, query];
}

export function SearchField({ words, setWords, className }: { words: string; setWords: (w: string) => void; className?: string }) {
  return (
    <label className={cx("vault-find", className)}>
      <Search size={15} strokeWidth={1.8} className="shrink-0" aria-hidden />
      <input type="search" value={words} onChange={(e) => setWords(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setWords("")} placeholder="Search" aria-label="Search files" autoComplete="off" />
      {words && (
        <button type="button" onClick={() => setWords("")} aria-label="Clear" className="-mr-1.5 grid size-6 shrink-0 place-items-center rounded-full outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring max-md:size-11">
          <X size={14} aria-hidden />
        </button>
      )}
    </label>
  );
}

export interface FolderViewProps {
  who: Who;
  /** the folder, or null for what changed lately */
  path: string | null;
  list: Loaded<DriveEntry[]>;
  access: "read" | "edit";
  version?: number | string;
  onBack?: () => void;
  onNewDoc(): void;
  onNewFolder(): void;
  changed(): void;
}

export function FolderView({ who, path, list, access, version = 0, onBack, onNewDoc, onNewFolder, changed }: FolderViewProps) {
  const phone = useIsPhone();
  const [grid, setGrid] = useState(() => readGrid(phone));
  const [sort, setSort] = useState(() => readSort(stored(SORT_KEY)));
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [people, setPeople] = useState(false);
  const [words, setWords, query] = useWords();
  const found = useLoad(query ? `search:${query}` : null, () => drive.search(query), version);
  const input = useRef<HTMLInputElement>(null);
  const actions = useFileActions(who, path ?? "", changed);
  const by = useChanger();
  const shown = query ? found : list;
  const writing = useWriting(shown.data);
  const { clock } = usePrefs();
  const edit = access === "edit";
  const trail: (Crumb | { name: string; path: null })[] = path ? crumbs(path, who) : [{ name: "Recent", path: null }];
  // lately changed and found things keep their own order until a column is picked
  const loose = !path || !!query;
  const entries = shown.data && (loose && !sort ? shown.data : sorted(shown.data, sort));
  const folders = entries?.filter((e) => e.kind === "folder") ?? [];
  const files = entries?.filter((e) => e.kind === "file") ?? [];
  const showAs = (as: "grid" | "list") => (setGrid(as === "grid"), store(GRID_KEY, as === "grid" ? "1" : "0"));
  const sortBy = (col: SortBy) => {
    const next: Sort | null = sort?.by !== col ? { by: col, down: false } : !sort.down ? { by: col, down: true } : null;
    setSort(next);
    store(SORT_KEY, next ? `${next.by}${next.down ? ":down" : ""}` : "");
  };

  const open = (e: DriveEntry) => location.assign(fileHref(e.path));
  const menuFor = (e: DriveEntry): MenuItem[] => [{ label: "Open", onSelect: () => open(e) }, ...(loose ? [{ label: "Show in its folder", onSelect: () => location.assign(fileHref(parentOf(e.path))) }] : []), ...actions.items(e)];
  const openMenu = (e: DriveEntry) => (ev: MouseEvent) => {
    ev.preventDefault();
    setPicked(e.path);
    const r = (ev.currentTarget as Element).getBoundingClientRect();
    // the keyboard's menu key gives no point
    setMenu(ev.clientX || ev.clientY ? { x: ev.clientX, y: ev.clientY, items: menuFor(e) } : { x: r.left + 24, y: r.bottom, items: menuFor(e) });
  };
  const keys = (e: DriveEntry) => (ev: KeyboardEvent<HTMLElement>) => {
    const el = ev.currentTarget;
    if (/^(Arrow|Home$|End$)/.test(ev.key) && !ev.metaKey && !ev.altKey) {
      const next = beside(el, ev.key);
      if (next) (ev.preventDefault(), next.focus());
    } else if (ev.key === "ContextMenu" || (ev.shiftKey && ev.key === "F10")) {
      ev.preventDefault();
      setMenu(under(el, menuFor(e)));
    } else if ((ev.key === "Delete" || (ev.key === "Backspace" && (ev.metaKey || ev.ctrlKey))) && e.access === "edit") {
      ev.preventDefault();
      void actions.trash(e);
    }
  };
  /** Like Finder: a click picks it, a double click or Enter opens it. A finger's tap opens it. */
  const item = (e: DriveEntry, i: number) => {
    const on = picked === e.path;
    return {
      "data-row": true,
      href: fileHref(e.path),
      title: e.name,
      // one stop for Tab; the arrows go through the rest
      tabIndex: on || (i === 0 && !entries?.some((x) => x.path === picked)) ? 0 : -1,
      "aria-current": on || undefined,
      onFocus: () => setPicked(e.path),
      onClick: (ev: MouseEvent) => {
        const finger = (ev.nativeEvent as PointerEvent).pointerType === "touch" || phone;
        // Enter (and a screen reader's press) comes as a click with no count; ⌘-click stays the browser's
        if (ev.detail === 0 || finger || ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
        ev.preventDefault();
        setPicked(e.path);
      },
      onDoubleClick: () => open(e),
      onKeyDown: keys(e),
      ...(e.access === "edit" ? dragFile(e.path) : { draggable: false }),
    };
  };
  const into = (e: DriveEntry) => dropOn(e.kind === "folder" && e.access === "edit" ? e.path : null, (on) => setOver(on ? e.path : null), (p) => void actions.drop(p, e.path));
  const look = (e: DriveEntry) => cx(picked === e.path && "is-on", over === e.path && "is-over");
  const more = (e: DriveEntry) => (
    <button
      type="button"
      tabIndex={-1}
      className="ibtn size-7! max-md:size-11! pointer-coarse:size-11! opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100 pointer-coarse:opacity-100"
      aria-label={`More for ${e.name}`}
      title="More"
      aria-haspopup="menu"
      onClick={(ev) => setMenu(under(ev.currentTarget, menuFor(e)))}
    >
      <MoreHorizontal size={16} />
    </button>
  );

  const size = (e: DriveEntry) => (e.kind === "folder" ? folderSize(e) : sizeLabel(e.size));
  const changedWords = (e: DriveEntry) => [by(e.updatedBy), whenWord(e.updatedAt, new Date(), clock)].filter(Boolean).join(", ");
  const inside = (e: DriveEntry) =>
    crumbs(parentOf(e.path), who)
      .map((c) => c.name)
      .join(" / ");
  /** under the name: who changed it and when; for something found, where it is */
  const about = (e: DriveEntry) => (e.id && writing.has(e.id) ? <Writing agentId={writing.get(e.id)!} /> : query ? inside(e) : changedWords(e));

  const make: MenuItem[] = [
    { label: "New doc", icon: <FilePlus2 size={15} />, onSelect: onNewDoc },
    { label: "New folder", icon: <FolderPlus size={15} />, onSelect: onNewFolder },
    { label: "Upload", icon: <Upload size={15} />, onSelect: () => input.current?.click() },
  ];
  /** The folder itself: who can open it, and what can be done to it. */
  const folderMenu = (): MenuItem[] => {
    if (!path) return [];
    // its entry as it would be listed
    const self: DriveEntry = { id: null, path, name: trail.at(-1)?.name ?? "", kind: "folder", size: null, mime: null, version: null, createdAt: null, updatedAt: null, updatedBy: null, access };
    const own = actions.items(self);
    return [{ label: "Who can open this folder", icon: <Users size={15} />, onSelect: () => setPeople(true) }, ...(own.length ? (["divider", ...own] as MenuItem[]) : [])];
  };
  const phoneMenu = (): MenuItem[] => {
    const own = folderMenu();
    const view: MenuItem = { label: grid ? "Show as a list" : "Show as pictures", icon: grid ? <List size={15} /> : <LayoutGrid size={15} />, onSelect: () => showAs(grid ? "list" : "grid") };
    return [...(edit ? make : []), view, ...(own.length ? (["divider", ...own] as MenuItem[]) : [])];
  };

  const head = (col: SortBy, label: string, className?: string) => (
    <button type="button" onClick={() => sortBy(col)} aria-label={`Sort by ${label.toLowerCase()}`} aria-pressed={sort?.by === col} className={cx("flex items-center gap-1 rounded-[5px] outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring", sort?.by === col && "text-ink", className)}>
      {label}
      {/* up: A to Z, oldest first, smallest first */}
      {sort?.by === col && (sort.down === (col !== "name") ? <ChevronUp size={13} aria-hidden /> : <ChevronDown size={13} aria-hidden />)}
    </button>
  );

  return (
    <section
      aria-label={trail.at(-1)?.name}
      className={cx("flex flex-1 flex-col min-w-0 min-h-0", over === path && path && "ring-2 ring-inset ring-info")}
      {...dropOn(edit && path ? path : null, (on) => setOver(on ? path : null))}
    >
      <Bar crumbs={trail} onBack={onBack} about={folderMenu}>
        <SearchField words={words} setWords={setWords} className="w-[210px] max-md:hidden" />
        <span className="ml-1.5 mr-1.5 max-md:hidden [&_button]:w-9 [&_button]:px-0! [&_svg]:mx-auto">
          <Seg
            label="Show as"
            value={grid ? "grid" : "list"}
            onChange={showAs}
            options={[
              ["grid", <><LayoutGrid key="i" size={16} strokeWidth={1.8} aria-hidden /><span className="sr-only">Pictures</span></>],
              ["list", <><List key="i" size={16} strokeWidth={1.8} aria-hidden /><span className="sr-only">List</span></>],
            ]}
          />
        </span>
        <PillButton main className="h-[34px]! max-md:hidden" icon={<Plus size={16} strokeWidth={2} aria-hidden />} disabled={!edit} title={edit ? undefined : "You can read this folder, not add to it"} aria-haspopup="menu" onClick={(e) => setMenu(under(e.currentTarget, make))}>
          New
        </PillButton>
        <ToolButton label="More" aria-haspopup="menu" className="md:hidden!" onClick={(e) => setMenu(under(e.currentTarget, phoneMenu()))}>
          <MoreHorizontal size={18} strokeWidth={1.75} />
        </ToolButton>
      </Bar>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          addUploads(path ?? "shared", [...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
      <div className="@container min-h-0 flex-1 overflow-y-auto safe-bottom" onClick={(e) => !(e.target as Element).closest("[data-row],button") && setPicked(null)} aria-live={query ? "polite" : undefined}>
        {!entries && !shown.error && <Quiet label={query ? "Looking…" : undefined} />}
        {shown.error && <Blank text={shown.error.message} action={{ label: "Try again", onClick: shown.reload }} />}
        {entries && !entries.length && (query ? <Blank text={`No file called “${query}”.`} /> : !path ? <Blank text="Nothing here yet." /> : <Blank text={edit ? "This folder is empty." : "This folder is empty. You can read it, not add to it."} action={edit ? { label: "New doc", onClick: onNewDoc } : undefined} />)}

        {grid && entries && entries.length > 0 && (
          <div data-rows className="px-6 pb-6 pt-3 max-md:px-4">
            {folders.length > 0 && (
              <ul aria-label="Folders" className="grid grid-cols-[repeat(auto-fill,minmax(clamp(150px,46%,210px),1fr))] gap-3">
                {folders.map((e, i) => (
                  <li key={e.path} className="group relative min-w-0" onContextMenu={openMenu(e)} {...into(e)}>
                    <a {...item(e, i)} className={cx("files-tile", look(e))}>
                      <FolderGlyph />
                      <span className="min-w-0 flex-1">
                        <span className="files-name line-clamp-2 wrap-anywhere text-[14px] font-semibold leading-[19px]">{e.name}</span>
                        <span className="block truncate text-[12.5px] leading-[17px] text-faint">{query ? inside(e) : folderSize(e)}</span>
                      </span>
                    </a>
                    <span className="absolute right-2 top-4 max-md:right-0 max-md:top-2">{more(e)}</span>
                  </li>
                ))}
              </ul>
            )}
            {files.length > 0 && (
              <ul aria-label="Files" className={cx("grid grid-cols-[repeat(auto-fill,minmax(clamp(150px,46%,210px),1fr))] gap-x-3 gap-y-[22px]", folders.length > 0 && "mt-[22px]")}>
                {files.map((e, i) => (
                  <li key={e.path} className="group relative min-w-0" onContextMenu={openMenu(e)}>
                    <a {...item(e, folders.length + i)} className={cx("files-card", look(e))}>
                      <FilePreview entry={e} />
                      <span className="files-name mt-[9px] line-clamp-2 wrap-anywhere text-[13.5px] font-semibold leading-[19px]">{e.name}</span>
                      <span className="block truncate text-[12.5px] leading-[17px] text-faint">{about(e)}</span>
                    </a>
                    <span className="absolute right-1.5 top-1.5 rounded-[8px] bg-panel/90 opacity-0 focus-within:opacity-100 group-hover:opacity-100 max-md:opacity-100 pointer-coarse:opacity-100">{more(e)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {!grid && entries && entries.length > 0 && (
          <div className="px-6 pb-6 pt-2.5 max-md:px-2">
            <div className="files-cols h-[34px] text-[12.5px] text-faint @max-[560px]:hidden">
              {head("name", "Name")}
              {head("changed", "Changed")}
              {head("size", "Size", "justify-self-end")}
            </div>
            <ul data-rows aria-label={trail.at(-1)?.name}>
              {entries.map((e, i) => (
                <li key={e.path} className="group relative" onContextMenu={openMenu(e)} {...into(e)}>
                  <a {...item(e, i)} className={cx("files-cols files-row", look(e))}>
                    <span className="flex min-w-0 items-center gap-[13px]">
                      <span className="flex w-6 shrink-0 justify-center">{e.kind === "folder" ? <FolderGlyph size={24} /> : <FileIcon entry={e} />}</span>
                      <span className="min-w-0 flex-1 pr-8 max-md:pr-11">
                        <span className="flex min-w-0 items-center gap-2.5">
                          <span className="files-name line-clamp-2 min-w-0 wrap-anywhere">{e.name}</span>
                          {loose && <span className="hidden min-w-0 shrink-[3] truncate text-[12.5px] text-faint @[561px]:inline">{inside(e)}</span>}
                          {e.id && writing.has(e.id) && <Writing agentId={writing.get(e.id)!} />}
                        </span>
                        <span className="block truncate text-[12.5px] text-faint @[561px]:hidden">{[query ? inside(e) : changedWords(e), size(e)].filter(Boolean).join(" · ")}</span>
                      </span>
                    </span>
                    <span className="files-wide truncate text-[13px] text-muted">{changedWords(e)}</span>
                    <span className="files-wide whitespace-nowrap text-right text-[13px] tabular-nums text-muted">{size(e)}</span>
                  </a>
                  <span className="absolute right-[316px] top-1/2 -translate-y-1/2 @max-[560px]:right-1">{more(e)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {menu && <PointMenu at={menu} onClose={() => setMenu(null)} />}
      {people && path && <PeopleDialog path={path} who={who} access={access} onClose={() => setPeople(false)} />}
      {actions.dialogs}
    </section>
  );
}
