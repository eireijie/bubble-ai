/** The Vault's column for files: what's recent, whose files, what's connected, computers, and Trash at the foot. */
import { useState, type ReactNode } from "react";
import { ChevronLeft, Clock, Cloud, Folder, HardDrive, Laptop, Lock, Monitor, Trash2, Users } from "lucide-react";
import type { DriveEntry, DrivePlace } from "@bubble-ai/core/src/drive.ts";
import { Label } from "../../components/kit.tsx";
import { AgentAvatar, cx, UserAvatar } from "../../components/ui.tsx";
import { useStore } from "../../store.ts";
import { href } from "../../router.ts";
import { VaultSide } from "../vault/VaultShell.tsx";
import { drive } from "./driveApi.ts";
import { SearchField, useWords } from "./FolderView.tsx";
import { useLoad, type Loaded } from "./hooks.ts";
import { crumbs, parentOf, rootName, rootOf, type Who } from "./paths.ts";
import { fileHref, FileIcon, FolderGlyph, Quiet, ToolButton } from "./parts.tsx";
import { dropOn } from "./uploads.tsx";

export interface ColumnProps {
  who: Who;
  /** the drive folder or file open, "" for none */
  path: string;
  /** which row is marked: a top folder, "recent", "trash", "storage:<id>", "computer:<id>" */
  selected: string;
  roots: Loaded<DriveEntry[]>;
  places: DrivePlace[];
  trashCount: number | null;
  version: number;
  phone?: boolean;
  /** something dragged from the page was let go on a place */
  onDrop?: (path: string, folder: string) => void;
  onBack?: () => void;
  className?: string;
}

const ic = { size: 17, strokeWidth: 1.8 } as const;

function Row({ to, selected, icon, name, count, drop, onMoved }: { to: string; selected?: boolean; icon: ReactNode; name: string; count?: number; drop?: string | null; onMoved?: (path: string) => void }) {
  const [over, setOver] = useState(false);
  return (
    <a href={to} title={name} aria-current={selected ? "page" : undefined} draggable={false} {...dropOn(drop ?? null, setOver, onMoved)} className={cx("vault-row px-3!", selected && "is-on font-semibold", over && "ring-2 ring-info")}>
      <span className="vault-ic" aria-hidden>
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {!!count && <span className="vault-n">{count}</span>}
    </a>
  );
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
  if (space === "shared") return <Folder {...ic} />;
  if (space === "agents") return <AgentAvatar agent={agent} size={20} interactive={false} />;
  if (space === "teams") return <Users {...ic} />;
  return id === me ? <Lock {...ic} /> : <UserAvatar name={person?.name ?? "?"} id={id} size={20} />;
}

export function Column({ who, path, selected, roots, places, trashCount, version, phone, onDrop, onBack, className }: ColumnProps) {
  const [words, setWords, query] = useWords();
  const found = useLoad(phone && query ? `search:${query}` : null, () => drive.search(query), version);
  // guests can't throw anything away or bring it back
  const guest = useStore((s) => s.me?.role === "guest");
  const devices = useStore((s) => s.computers);
  const storage = places.filter((p) => p.kind === "storage");
  // only a computer that's on can show its files
  const computers = places.filter((p) => p.kind === "computer" && p.online !== false);
  const label = (text: string) => (
    <Label className="px-3 pb-1.5 pt-[18px]">
      {text}
    </Label>
  );
  return (
    <VaultSide
      on="files"
      label="Files"
      className={className}
      foot={
        !guest && !phone ? (
          <div className="shrink-0 pt-2">
            <Row to={fileHref("trash")} selected={selected === "trash"} icon={<Trash2 {...ic} />} name="Trash" count={trashCount ?? undefined} />
          </div>
        ) : null
      }
    >
      {phone && (
        <div className="mb-2 flex shrink-0 items-center gap-1">
          {onBack && (
            <ToolButton label="Back" onClick={onBack}>
              <ChevronLeft size={22} />
            </ToolButton>
          )}
          <h1 className="sr-only">Files</h1>
          <SearchField words={words} setWords={setWords} className="min-w-0 flex-1" />
        </div>
      )}
      <nav aria-label="Folders and places" className="-mx-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1 pb-1 max-md:pb-28">
        {phone && query ? (
          <div aria-live="polite">
            {!found.data && !found.error && <Quiet label="Looking…" />}
            {found.error && <p className="px-3 py-3 text-sm text-bad">{found.error.message}</p>}
            {found.data && !found.data.length && <p className="px-3 py-3 text-sm text-muted">No file called “{query}”.</p>}
            {found.data?.map((e) => (
              <a key={e.path} href={fileHref(e.path)} onClick={() => setWords("")} className="vault-row h-auto! min-h-14 px-3! py-2!">
                <span className="vault-ic">{e.kind === "folder" ? <FolderGlyph size={22} /> : <FileIcon entry={e} />}</span>
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 wrap-anywhere">{e.name}</span>
                  <span className="block truncate text-[13px] text-faint">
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
              <div className="px-3 py-3 text-sm">
                <p className="text-bad">{roots.error.message}</p>
                <button type="button" className="btn btn-ghost mt-1 -ml-2 max-md:h-11" onClick={roots.reload}>
                  Try again
                </button>
              </div>
            )}
            {roots.data && <Row to={fileHref("recent")} selected={selected === "recent"} icon={<Clock {...ic} />} name="Recent" />}
            {shownRoots(roots.data ?? [], who.meId, path).map((r) => (
              <Row key={r.path} to={fileHref(r.path)} selected={selected === r.path} icon={<RootIcon root={r.path} />} name={rootName(r.path, who)} drop={r.access === "edit" ? r.path : null} onMoved={onDrop && ((p) => onDrop(p, r.path))} />
            ))}
            {storage.length > 0 && label("Connected")}
            {storage.map((p) => (
              <Row key={p.id} to={href({ view: "files", path: `storage/${p.id}` })} selected={selected === `storage:${p.id}`} icon={/drive|dropbox|onedrive|cloud|box/i.test(p.name) ? <Cloud {...ic} /> : <HardDrive {...ic} />} name={p.name} />
            ))}
            {computers.length > 0 && label("Computers")}
            {computers.map((p) => (
              <Row key={p.id} to={href({ view: "files", path: `computer/${p.id}` })} selected={selected === `computer:${p.id}`} icon={devices.find((c) => c.id === p.id)?.kind === "device" ? <Laptop {...ic} /> : <Monitor {...ic} />} name={p.name} />
            ))}
            {phone && !guest && roots.data && <Row to={fileHref("trash")} selected={selected === "trash"} icon={<Trash2 {...ic} />} name="Trash" count={trashCount ?? undefined} />}
          </>
        )}
      </nav>
    </VaultSide>
  );
}
