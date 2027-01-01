/** What can be done to a file or folder: the same choices from a row, a right-click and More. */
import { useState, type ReactNode } from "react";
import { Download, FolderInput, Pencil, Trash2 } from "lucide-react";
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import { saveBlob } from "../../save.ts";
import { createFlight, useBusy } from "../../components/inflight.ts";
import { MoveDialog, NameDialog } from "./dialogs.tsx";
import { drive, driveBlob } from "./driveApi.ts";
import { fail, notify } from "./notice.tsx";
import { fileHref, type MenuItem } from "./parts.tsx";
import { baseName, displayName, isDocName, isRoot, parentOf, type Who } from "./paths.ts";

/** Keep the address on the same thing after it was renamed or moved. */
export function followPath(open: string, from: string, to: string | null) {
  if (open !== from && !open.startsWith(`${from}/`)) return;
  const next = to === null ? parentOf(from) : to + open.slice(from.length);
  location.replace(fileHref(next));
}

const downloads = createFlight();

/** One download of a file at a time: a second tap while it is coming would save it twice. */
export function download(entry: DriveEntry) {
  return downloads.run(entry.id ?? entry.path, async () => {
    try {
      const saved = await saveBlob(await driveBlob(entry.id ?? entry.path), entry.name);
      if (saved === "saved") notify({ text: `${entry.name} is in Downloads.` });
    } catch (e) {
      fail(e);
    }
  });
}

/** For a Download button: busy while its file is coming, so it can be disabled. */
export function useDownload(entry: DriveEntry) {
  const b = useBusy();
  return { busy: b.busy, start: () => void b.run(() => download(entry)) };
}

export function useFileActions(who: Who, open: string, changed: () => void) {
  const [renaming, setRenaming] = useState<DriveEntry | null>(null);
  const [moving, setMoving] = useState<DriveEntry | null>(null);

  const moveTo = async (entry: DriveEntry, to: string) => {
    await drive.move(entry.path, to);
    changed();
    followPath(open, entry.path, to);
  };

  /** Dropped onto a folder: moved there, with a way back. */
  const drop = async (path: string, folder: string) => {
    if (parentOf(path) === folder || path === folder || folder.startsWith(`${path}/`)) return;
    const to = `${folder}/${baseName(path)}`;
    try {
      const now = await drive.move(path, to);
      changed();
      followPath(open, path, now.path);
      notify({ text: `${displayName(now.name)} was moved.`, action: { label: "Undo", run: () => void drive.move(now.path, path).then(changed, fail) } });
    } catch (e) {
      fail(e);
    }
  };

  const trash = async (entry: DriveEntry) => {
    try {
      const gone = await drive.trash(entry.path);
      changed();
      followPath(open, entry.path, null);
      notify({
        text: `${displayName(entry.name)} is in Trash.`,
        action: { label: "Undo", run: () => void drive.restore(gone.id).then(changed, fail) },
      });
    } catch (e) {
      fail(e);
    }
  };

  const items = (entry: DriveEntry): MenuItem[] => {
    const out: MenuItem[] = [];
    const change = entry.access === "edit" && !isRoot(entry.path);
    if (change) {
      out.push({ label: "Rename", icon: <Pencil size={15} />, onSelect: () => setRenaming(entry) });
      out.push({ label: "Move", icon: <FolderInput size={15} />, onSelect: () => setMoving(entry) });
    }
    if (entry.kind === "file") out.push({ label: "Download", icon: <Download size={15} />, onSelect: () => void download(entry) });
    if (change) out.push("divider", { label: "Move to Trash", icon: <Trash2 size={15} />, danger: true, onSelect: () => void trash(entry) });
    return out;
  };

  const dialogs: ReactNode = (
    <>
      {renaming && (
        <NameDialog
          title="Rename"
          label="Name"
          action="Rename"
          initial={displayName(renaming.name)}
          onClose={() => setRenaming(null)}
          onSubmit={async (name) => {
            const ext = renaming.kind === "file" && isDocName(renaming.name) && !isDocName(name) ? renaming.name.slice(renaming.name.lastIndexOf(".")) : "";
            if (name + ext !== renaming.name) await moveTo(renaming, `${parentOf(renaming.path)}/${name}${ext}`);
          }}
        />
      )}
      {moving && <MoveDialog entry={moving} who={who} onClose={() => setMoving(null)} onMove={(folder) => moveTo(moving, `${folder}/${moving.name}`)} />}
    </>
  );

  return { items, dialogs, trash, moveTo, drop };
}
