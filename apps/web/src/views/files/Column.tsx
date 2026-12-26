/** The left column: new and upload, find a file, the folders, what's connected, computers, Trash. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, Cloud, FilePlus2, Folder, FolderPlus, HardDrive, Lock, Monitor, Search, Trash2, Upload, Users } from "lucide-react";
import type { DriveEntry, DrivePlace } from "@bubble-ai/core/src/drive.ts";
import { AgentAvatar, cx, UserAvatar } from "../../components/ui.tsx";
import { useStore } from "../../store.ts";
import { href } from "../../router.ts";
import { drive } from "./driveApi.ts";
import { useLoad, type Loaded } from "./hooks.ts";
import { crumbs, displayName, parentOf, rootName, rootOf, type Who } from "./paths.ts";
import { fileHref, FileIcon, Quiet, ToolButton } from "./parts.tsx";
import { addUploads, dropOn } from "./uploads.tsx";

export interface ColumnProps {
  who: Who;
  /** the drive folder or file open, "" for none */
  path: string;
  /** which row is marked: a drive path, "trash", "storage:<id>", "computer:<id>" */
  selected: string;
  roots: Loaded<DriveEntry[]>;
  places: DrivePlace[];
  trashCount: number | null;
  version: number;
  /** the folder new things go into, or null when you can't add here */
  target: string | null;
  onNewDoc(): void;
  onNewFolder(): void;
  onBack?: () => void;
  className?: string;
}

const row = "flex items-center gap-2.5 h-8 max-md:h-11 pointer-coarse:h-11 mx-2 pl-2.5 pr-2.5 rounded-[8px] text-[13px] max-md:text-[15px] outline-none focus-visible:ring-2 focus-visible:ring-ring";

function Row({ to, selected, indent = 0, icon, name, count, strong, drop, children }: { to: string; selected?: boolean; indent?: number; icon: ReactNode; name: string; count?: number; strong?: boolean; drop?: string | null; children?: ReactNode }) {
  const [over, setOver] = useState(false);
  return (
    <a href={to} title={name} aria-current={selected ? "page" : undefined} {...dropOn(drop ?? null, setOver)} style={{ paddingLeft: 10 + indent * 22 }} className={cx(row, selected ? "bg-(--selected)" : "hover:bg-hover", over && "ring-2 ring-info")}>
      <span className="flex w-4 h-4 shrink-0 items-center justify-center text-muted" aria-hidden>
        {icon}
      </span>
      <span className={cx("min-w-0 flex-1 truncate", strong && "font-semibold")}>{name}</span>
      {!!count && <span className="text-xs text-faint tabular-nums">{count}</span>}
      {children}
    </a>
  );
}

/** The folders inside one that's open, and theirs when they're open too. */
function Branch({ path, depth, open, selected, version }: { path: string; depth: number; open: Set<string>; selected: string; version: number }) {
  const list = useLoad(`tree:${path}`, () => drive.list(path).then((r) => r.entries.filter((e) => e.kind === "folder")), version);
  return (
    <>
      {list.data?.map((e) => (
        <div key={e.path}>
          <Row to={fileHref(e.path)} selected={selected === e.path} indent={depth} icon={<Folder size={16} strokeWidth={1.75} />} name={e.name} count={e.items} drop={e.access === "edit" ? e.path : null} />
          {open.has(e.path) && <Branch path={e.path} depth={depth + 1} open={open} selected={selected} version={version} />}
        </div>
      ))}
    </>
  );
}

/** Every folder on the way to `path`, and `path` itself. */
export function openFolders(path: string): Set<string> {
  const open = new Set(["shared"]);
  for (let at = path; at; at = parentOf(at)) open.add(at);
  return open;
}

/** Which top folders are listed: another person's only once there's something in it. */
export function shownRoots(roots: DriveEntry[], meId: string | undefined, path: string): DriveEntry[] {
  const order = (p: string) => (p === "shared" ? 0 : p === `people/${meId}` ? 1 : p.startsWith("agents/") ? 2 : p.startsWith("teams/") ? 3 : 4);
  return roots.filter((r) => !r.path.startsWith("people/") || r.path === `people/${meId}` || !!r.items || rootOf(path) === r.path).sort((a, b) => order(a.path) - order(b.path));
}

function RootIcon({ root }: { root: string }) {
  const [space, id] = root.split("/");
  const me = useStore((s) => s.me?.user.id);
  const agent = useStore((s) => (space === "agents" ? s.agents.find((a) => a.id === id) : undefined));
  const person = useStore((s) => (space === "people" ? s.members.find((m) => m.id === id) : undefined));
  if (space === "shared") return <Folder size={16} strokeWidth={1.75} />;
  if (space === "agents") return <AgentAvatar agent={agent} size={16} />;
  if (space === "teams") return <Users size={16} strokeWidth={1.75} />;
  return id === me ? <Lock size={16} strokeWidth={1.75} /> : <UserAvatar name={person?.name ?? "?"} id={id} size={16} />;
}

const Label = ({ children }: { children: ReactNode }) => <h2 className="mt-4 mb-1 px-[18px] text-xs font-medium text-faint">{children}</h2>;

export function Column({ who, path, selected, roots, places, trashCount, version, target, onNewDoc, onNewFolder, onBack, className }: ColumnProps) {
  const [words, setWords] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQuery(words.trim()), words.trim() ? 200 : 0);
    return () => clearTimeout(t);
  }, [words]);
  const found = useLoad(query ? `search:${query}` : null, () => drive.search(query), version);
  const input = useRef<HTMLInputElement>(null);
  const open = openFolders(path);
  // guests can't throw anything away or bring it back
  const guest = useStore((s) => s.me?.role === "guest");
  const storage = places.filter((p) => p.kind === "storage");
  const computers = places.filter((p) => p.kind === "computer");
  return (
    <aside aria-label="Folders" className={cx("flex flex-col min-h-0 bg-panel", className)}>
      <div className="shrink-0 flex items-center gap-1 h-11 max-md:h-14 pl-[18px] max-md:pl-1 pr-2 box-content pt-[env(safe-area-inset-top)]">
        {onBack && (
          <ToolButton label="Back" onClick={onBack} className="md:hidden!">
            <ChevronLeft size={22} />
          </ToolButton>
        )}
        <h1 className="mr-auto text-sm max-md:text-base font-bold">Files</h1>
        <ToolButton label="New doc" onClick={onNewDoc} disabled={target === null}>
          <FilePlus2 size={16} strokeWidth={1.75} />
        </ToolButton>
        <ToolButton label="New folder" onClick={onNewFolder} disabled={target === null}>
          <FolderPlus size={16} strokeWidth={1.75} />
        </ToolButton>
        <ToolButton label="Upload" onClick={() => input.current?.click()} disabled={target === null}>
          <Upload size={16} strokeWidth={1.75} />
        </ToolButton>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (target !== null) addUploads(target, [...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
      </div>

      <label className="shrink-0 mx-2.5 mb-1 flex items-center gap-2 h-8 max-md:h-11 px-2.5 rounded-[8px] bg-chip">
        <Search size={14} className="shrink-0 text-faint" aria-hidden />
        <input type="search" value={words} onChange={(e) => setWords(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setWords("")} placeholder="Find a file" aria-label="Find a file" className="min-w-0 flex-1 bg-transparent text-[13px] max-md:text-base outline-none placeholder:text-faint" />
      </label>

      <nav aria-label="Folders and places" className="min-h-0 flex-1 overflow-y-auto pb-3">
        {query ? (
          <div aria-live="polite">
            {!found.data && !found.error && <Quiet label="Looking…" />}
            {found.error && <p className="px-[18px] py-3 text-sm text-bad">{found.error.message}</p>}
            {found.data && !found.data.length && <p className="px-[18px] py-3 text-sm text-muted">No file called “{query}”.</p>}
            {found.data?.map((e) => (
              <a key={e.path} href={fileHref(e.path)} onClick={() => setWords("")} className="flex items-start gap-2.5 mx-2 px-2.5 py-1.5 max-md:py-2.5 rounded-[8px] hover:bg-hover outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <FileIcon entry={e} size={16} className="mt-0.5" />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 wrap-anywhere text-[13px] max-md:text-[15px]">{displayName(e.name)}</span>
                  <span className="block truncate text-xs text-faint">
                    {crumbs(parentOf(e.path), who)
                      .map((c) => c.name)
                      .join(" / ")}
                  </span>
                </span>
              </a>
            ))}
          </div>
        ) : (
          <>
            {!roots.data && !roots.error && <Quiet />}
            {roots.error && (
              <div className="px-[18px] py-3 text-sm">
                <p className="text-bad">{roots.error.message}</p>
                <button type="button" className="btn btn-ghost mt-1 -ml-2 max-md:h-11" onClick={roots.reload}>
                  Try again
                </button>
              </div>
            )}
            {shownRoots(roots.data ?? [], who.meId, path).map((r) => (
              <div key={r.path}>
                <Row to={fileHref(r.path)} selected={selected === r.path} strong={r.path === "shared"} icon={<RootIcon root={r.path} />} name={rootName(r.path, who)} count={r.items} drop={r.access === "edit" ? r.path : null} />
                {open.has(r.path) && <Branch path={r.path} depth={1} open={open} selected={selected} version={version} />}
              </div>
            ))}
            {storage.length > 0 && <Label>Connected</Label>}
            {storage.map((p) => (
              <Row key={p.id} to={href({ view: "files", path: `storage/${p.id}` })} selected={selected === `storage:${p.id}`} icon={/drive|dropbox|onedrive|cloud|box/i.test(p.name) ? <Cloud size={16} strokeWidth={1.75} /> : <HardDrive size={16} strokeWidth={1.75} />} name={p.name} />
            ))}
            {computers.length > 0 && <Label>Computers</Label>}
            {computers.map((p) => (
              <Row key={p.id} to={href({ view: "files", path: `computer/${p.id}` })} selected={selected === `computer:${p.id}`} icon={<Monitor size={16} strokeWidth={1.75} />} name={p.name}>
                {p.online === false && <span className="text-xs text-faint">Offline</span>}
              </Row>
            ))}
          </>
        )}
      </nav>

      {!guest && (
        <div className="shrink-0 border-t border-line py-2 safe-bottom">
          <Row to={fileHref("trash")} selected={selected === "trash"} icon={<Trash2 size={16} strokeWidth={1.75} />} name="Trash" count={trashCount ?? undefined} />
        </div>
      )}
    </aside>
  );
}
