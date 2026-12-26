/** Files people and agents share: folders, docs, PDFs and the rest, all found by the address. */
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
import { Notices } from "./files/notice.tsx";
import { inOrder, isDocName, isDrivePath, isRoot, kindOf, parentOf, placeOf } from "./files/paths.ts";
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
  const list = useLoad(entry && !isFile ? `list:${entry.path}` : null, () => drive.list(entry!.path).then((r) => inOrder(r.entries)), changes);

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
  const selected = place.kind === "trash" ? "trash" : place.kind === "drive" ? (isFile ? folder : at) : `${place.kind}:${place.id}`;
  const noDrop = (e: DragEvent) => e.dataTransfer.types.includes("Files") && e.preventDefault();

  const main = () => {
    if (place.kind === "trash") return <TrashView who={who} list={trash} onBack={back} changed={changed} />;
    if (place.kind === "storage") return <StorageView place={places.data?.find((p) => p.kind === "storage" && p.id === place.id)} id={place.id} path={place.path} onBack={back} />;
    if (place.kind === "computer") return <ComputerView place={places.data?.find((p) => p.kind === "computer" && p.id === place.id)} id={place.id} onBack={back} />;
    if (!at) return null;
    if (entry && isFile) {
      if (kindOf(entry) === "doc") return <DocView key={entry.id} entry={entry} who={who} version={version} onBack={back} changed={changed} />;
      return <Viewer key={entry.id} entry={entry} who={who} onBack={back} changed={changed} />;
    }
    if (entry) return <FolderView key={entry.path} who={who} path={entry.path} list={list} access={entry.access} onBack={back} onNewDoc={() => setCreating("doc")} onNewFolder={() => setCreating("folder")} changed={changed} />;
    const error = loaded.error ?? (top ? roots.error : null) ?? (!isDrivePath(at) || (top && roots.data) ? new Error("There’s nothing there, or you can’t open it.") : null);
    return (
      <section className="flex flex-1 flex-col min-w-0 min-h-0">
        <Bar crumbs={[{ name: "Files", path: null }]} onBack={back} />
        {error ? <Blank text={error.message} action={{ label: "Go to Shared", onClick: () => go({ view: "files", path: "shared" }) }} /> : <Quiet />}
      </section>
    );
  };

  return (
    <div data-files className="relative flex flex-1 h-full min-w-0 min-h-0" onDragOver={noDrop} onDrop={noDrop}>
      <Column
        who={who}
        path={place.kind === "drive" ? (isFile ? folder : at) : ""}
        selected={selected}
        roots={roots}
        places={places.data ?? []}
        trashCount={trash.data?.length ?? null}
        version={version + made}
        target={target}
        onNewDoc={() => setCreating("doc")}
        onNewFolder={() => setCreating("folder")}
        onBack={onBack}
        className={cx("md:w-64 md:shrink-0 md:border-r md:border-line", columnPage ? "max-md:flex-1" : "max-md:hidden")}
      />
      <div className={cx("flex flex-1 min-w-0 min-h-0", columnPage && "max-md:hidden")}>{main()}</div>
      {create}
      <Uploads />
      <Notices />
    </div>
  );
}
