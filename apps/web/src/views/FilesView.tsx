/** The Vault's files: folders, docs, PDFs and the rest people and agents share, all found by the address. */
import { useEffect, useRef, useState, type DragEvent } from "react";
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import { cx } from "../components/ui.tsx";
import { go, goBack } from "../router.ts";
import { useStore } from "../store.ts";
import { useIsPhone } from "./memory/parts.tsx";
import { Column } from "./files/Column.tsx";
import { NameDialog } from "./files/dialogs.tsx";
import { drive } from "./files/driveApi.ts";
import { DocView } from "./files/doc/DocView.tsx";
import { FolderView } from "./files/FolderView.tsx";
import { useDriveVersion, useLoad, useWho } from "./files/hooks.ts";
import { fail, Notices, notify } from "./files/notice.tsx";
import { followPath } from "./files/actions.tsx";
import { baseName, displayName, isDocName, isDrivePath, isRoot, kindOf, parentOf, placeOf, rootOf } from "./files/paths.ts";
import { Bar, Blank, fileHref, Quiet } from "./files/parts.tsx";
import { PdfEditor } from "./files/PdfEditor.tsx";
import { ComputerView, StorageView } from "./files/Places.tsx";
import { TrashView } from "./files/TrashView.tsx";
import { Uploads } from "./files/uploads.tsx";
import { Viewer } from "./files/Viewer.tsx";

export function FilesView({ path, onBack }: { path: string | null; onBack?: () => void }) {
  const place = placeOf(path);
  const who = useWho();
  const phone = useIsPhone();
  const version = useDriveVersion();
  const computers = useStore((s) => s.computers.map((c) => `${c.id}:${c.status}`).join());
  const [made, setMade] = useState(0);
  const changes = `${version}:${made}`;
  const changed = () => setMade((n) => n + 1);

  const roots = useLoad("roots", () => drive.list("").then((r) => r.entries), changes);
  const places = useLoad("places", drive.places, `${changes}:${computers}`);
  const trash = useLoad("trash", drive.trashList, changes);

  /** the address says which thing; on a desktop "Files" alone shows Shared */
  const at = place.kind === "drive" ? place.path || (phone ? "" : "shared") : "";
  const top = isRoot(at);
  const loaded = useLoad(at && !top && isDrivePath(at) ? `info:${at}` : null, () => drive.info(at), changes);

  // a doc stays open if it's renamed, moved or thrown away while you're in it
  const last = useRef<{ at: string; entry: DriveEntry } | null>(null);
  if (loaded.data) last.current = { at, entry: loaded.data };
  const kept = last.current?.at === at && last.current.entry.kind === "file" ? last.current.entry : null;
  const entry: DriveEntry | null = loaded.data ?? (top ? (roots.data?.find((r) => r.path === at) ?? null) : kept);
  const gone = !!loaded.error && (loaded.error as { status?: number }).status === 404;
  useEffect(() => {
    const was = last.current;
    if (!gone || !was || was.at !== at || !was.entry.id) return;
    drive.info(was.entry.id).then(
      (now) => now.path !== at && location.replace(fileHref(now.path)),
      () => {},
    );
  }, [gone, at]);

  const isFile = entry?.kind === "file";
  const folder = entry ? (isFile ? parentOf(entry.path) : entry.path) : "shared";
  const fallback = roots.data?.find((r) => r.path === "shared");
  const target = entry ? (entry.access === "edit" ? folder : null) : fallback?.access === "edit" ? "shared" : null;
  const list = useLoad(entry && !isFile ? `list:${entry.path}` : null, () => drive.list(entry!.path).then((r) => r.entries), changes);
  const recent = useLoad(place.kind === "recent" ? "recent" : null, drive.recent, changes);

  const [creating, setCreating] = useState<"doc" | "folder" | null>(null);
  const create = creating && target && (
    <NameDialog
      title={creating === "doc" ? "New doc" : "New folder"}
      label="Name"
      action="Create"
      onClose={() => setCreating(null)}
      onSubmit={async (name) => {
        if (creating === "folder") {
          const made = await drive.mkdir(`${target}/${name}`);
          changed();
          go({ view: "files", path: made.path });
        } else {
          const title = isDocName(name) ? name.slice(0, name.lastIndexOf(".")) : name;
          const doc = await drive.saveDoc(`${target}/${title}.md`, `# ${title}\n\n`);
          changed();
          go({ view: "files", path: doc.path });
        }
      }}
    />
  );

  const up = (to: string) => () => goBack({ view: "files", path: to || null });
  // a PDF takes the whole of Files
  if (entry && isFile && kindOf(entry) === "pdf")
    return (
      <>
        <PdfEditor key={entry.id} entry={entry} onBack={up(parentOf(entry.path))} />
        <Uploads />
        <Notices />
      </>
    );

  const columnPage = place.kind === "drive" && !place.path;
  const back = phone ? up(at && !top ? parentOf(at) : "") : undefined;
  // the column marks whose files these are, however deep the folder
  const selected = place.kind === "trash" || place.kind === "recent" ? place.kind : place.kind === "drive" ? rootOf(isFile ? folder : at) : `${place.kind}:${place.id}`;
  const noDrop = (e: DragEvent) => e.dataTransfer.types.includes("Files") && e.preventDefault();

  /** something dragged onto a place in the column: moved to its top folder, with a way back */
  const dropInto = async (from: string, to: string) => {
    if (parentOf(from) === to || from === to) return;
    try {
      const now = await drive.move(from, `${to}/${baseName(from)}`);
      changed();
      followPath(at, from, now.path);
      notify({ text: `${displayName(now.name)} was moved.`, action: { label: "Undo", run: () => void drive.move(now.path, from).then(changed, fail) } });
    } catch (e) {
      fail(e);
    }
  };

  const folderView = { who, version: changes, onBack: back, onNewDoc: () => setCreating("doc"), onNewFolder: () => setCreating("folder"), changed };
  const main = () => {
    if (place.kind === "recent") return <FolderView key="recent" {...folderView} path={null} list={recent} access={target ? "edit" : "read"} />;
    if (place.kind === "trash") return <TrashView who={who} list={trash} onBack={back} changed={changed} />;
    if (place.kind === "storage") return <StorageView place={places.data?.find((p) => p.kind === "storage" && p.id === place.id)} id={place.id} path={place.path} onBack={back} />;
    if (place.kind === "computer") return <ComputerView place={places.data?.find((p) => p.kind === "computer" && p.id === place.id)} id={place.id} onBack={back} />;
    if (!at) return null;
    if (entry && isFile) {
      if (kindOf(entry) === "doc") return <DocView key={entry.id} entry={entry} who={who} version={version} onBack={back} changed={changed} />;
      return <Viewer key={entry.id} entry={entry} who={who} onBack={back} changed={changed} />;
    }
    if (entry) return <FolderView key={entry.path} {...folderView} path={entry.path} list={list} access={entry.access} />;
    const error = loaded.error ?? (top ? roots.error : null) ?? (!isDrivePath(at) || (top && roots.data) ? new Error("There’s nothing there, or you can’t open it.") : null);
    return (
      <section className="flex flex-1 flex-col min-w-0 min-h-0">
        <Bar crumbs={[{ name: "Files", path: null }]} onBack={back} />
        {error ? <Blank text={error.message} action={{ label: "Go to Shared", onClick: () => go({ view: "files", path: "shared" }) }} /> : <Quiet />}
      </section>
    );
  };

  return (
    <div data-files className="mem-walled vault relative" onDragOver={noDrop} onDrop={noDrop}>
      <Column
        who={who}
        path={place.kind === "drive" ? (isFile ? folder : at) : ""}
        selected={selected}
        roots={roots}
        places={places.data ?? []}
        trashCount={trash.data?.length ?? null}
        version={version + made}
        phone={phone}
        onDrop={(from, to) => void dropInto(from, to)}
        onBack={onBack}
        className={cx(!columnPage && "max-md:hidden")}
      />
      <main className={cx("vault-main", columnPage && "max-md:hidden")}>{main()}</main>
      {create}
      <Uploads />
      <Notices />
    </div>
  );
}
