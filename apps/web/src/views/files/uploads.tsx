/** Files on their way in. They carry on while you look elsewhere, so the list lives outside the screen. */
import { useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { cx } from "../../components/ui.tsx";
import { LAYER } from "../../components/layers.ts";
import { drive, tooBig, upload } from "./driveApi.ts";
import { freeName } from "./paths.ts";

export interface Upload {
  key: number;
  name: string;
  folder: string;
  file: File;
  /** 0 to 1 */
  part: number;
  state: "up" | "done" | "error" | "exists";
  error?: string;
  stop?: AbortController;
}

let list: Upload[] = [];
let next = 0;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const emit = () => listeners.forEach((l) => l());
const set = (key: number, change: Partial<Upload>) => {
  list = list.map((u) => (u.key === key ? { ...u, ...change } : u));
  emit();
};
export const dismiss = (key: number) => {
  list.find((u) => u.key === key)?.stop?.abort();
  list = list.filter((u) => u.key !== key);
  emit();
};
export const uploads = () => list;

async function send(u: Upload, how: { replace?: boolean; name?: string } = {}) {
  const stop = new AbortController();
  const name = how.name ?? u.name;
  set(u.key, { state: "up", part: 0, stop, name, error: undefined });
  try {
    await upload(u.folder, u.file, name, { replace: how.replace, signal: stop.signal, progress: (part) => set(u.key, { part }) });
    set(u.key, { state: "done", part: 1 });
    setTimeout(() => dismiss(u.key), 2500);
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status === -1) return;
    set(u.key, status === 409 && !how.replace ? { state: "exists" } : { state: "error", error: (e as Error).message });
  }
}

export function addUploads(folder: string, files: File[]) {
  for (const file of files) {
    const u: Upload = { key: ++next, name: file.name, folder, file, part: 0, state: "up" };
    const big = tooBig(file);
    list = [...list, big ? { ...u, state: "error", error: big } : u];
    if (!big) void send(u);
  }
  emit();
}

export const replace = (u: Upload) => void send(u, { replace: true });
export async function keepBoth(u: Upload) {
  // only from "exists", and out of it at once: a second click must not start a second send
  if (list.find((x) => x.key === u.key)?.state !== "exists") return;
  set(u.key, { state: "up", part: 0, error: undefined });
  try {
    const { entries } = await drive.list(u.folder);
    // stopped meanwhile: there was nothing to call off yet, so it just isn't sent
    if (!list.some((x) => x.key === u.key)) return;
    await send(u, { name: freeName(u.name, entries.map((e) => e.name)) });
  } catch (e) {
    set(u.key, { state: "error", error: (e as Error).message });
  }
}

export function Uploads() {
  const shown = useSyncExternalStore(
    subscribe,
    uploads,
    uploads,
  );
  if (!shown.length) return null;
  const small = "btn btn-ghost h-7 max-md:h-11 px-2 text-xs";
  return (
    <section aria-label="Uploads" className={cx("fixed right-3 bottom-3 w-[320px] max-w-[calc(100vw-24px)] max-h-[50vh] overflow-y-auto rounded-xl border border-line bg-card shadow-panel p-1.5 safe-bottom", LAYER.sheet)}>
      {shown.map((u) => (
        <div key={u.key} className="px-2.5 py-2">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm">{u.name}</span>
            <span className="text-xs text-faint tabular-nums">{u.state === "up" ? `${Math.round(u.part * 100)}%` : u.state === "done" ? "Uploaded" : ""}</span>
            <button type="button" className="ibtn size-6! max-md:size-11!" onClick={() => dismiss(u.key)} aria-label={u.state === "up" ? `Stop uploading ${u.name}` : `Dismiss ${u.name}`} title={u.state === "up" ? "Stop" : "Dismiss"}>
              <X size={14} />
            </button>
          </div>
          {u.state === "up" && (
            <div className="mt-1.5 h-1 rounded-full bg-(--selected)" role="progressbar" aria-label={`Uploading ${u.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(u.part * 100)}>
              <div className="h-full rounded-full bg-ink" style={{ width: `${u.part * 100}%` }} />
            </div>
          )}
          {u.state === "error" && (
            <p role="alert" className="mt-1 text-xs text-bad">
              {u.error}
            </p>
          )}
          {u.state === "exists" && (
            <div className="mt-1 flex items-center gap-1 flex-wrap">
              <span className="text-xs text-muted mr-auto">Already there.</span>
              <button type="button" className={small} onClick={() => replace(u)}>
                Replace
              </button>
              <button type="button" className={small} onClick={() => void keepBoth(u)}>
                Keep both
              </button>
              <button type="button" className={small} onClick={() => dismiss(u.key)}>
                Skip
              </button>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}

/** What a file or folder being dragged inside Files carries: its path. */
export const DRAGGED = "text/x-bubble-file";
export const dragFile = (path: string) => ({
  draggable: true,
  onDragStart: (e: React.DragEvent) => {
    e.dataTransfer.setData(DRAGGED, path);
    e.dataTransfer.effectAllowed = "move";
  },
});

/** Drag-and-drop for something that is a folder: the handlers, when you may add to it. `move`: something from Files was let go here. */
export function dropOn(folder: string | null, over: (on: boolean) => void, move?: (path: string) => void) {
  if (folder === null) return {};
  const ours = (e: React.DragEvent) => !!move && e.dataTransfer.types.includes(DRAGGED);
  return {
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes("Files") && !ours(e)) return;
      e.preventDefault();
      e.stopPropagation();
      over(true);
    },
    onDragLeave: (e: React.DragEvent) => !e.currentTarget.contains(e.relatedTarget as Node) && over(false),
    onDrop: (e: React.DragEvent) => {
      const path = ours(e) ? e.dataTransfer.getData(DRAGGED) : "";
      if (!path && !e.dataTransfer.files.length) return;
      e.preventDefault();
      e.stopPropagation();
      over(false);
      if (path) return move!(path);
      addUploads(folder, [...e.dataTransfer.files]);
    },
  };
}
