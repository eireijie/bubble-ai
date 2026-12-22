/** Connected storage and computers, listed with what the app already has for them. */
import { Folder, File } from "lucide-react";
import type { DrivePlace } from "@bubble-ai/core/src/drive.ts";
import type { StorageEntry } from "@bubble-ai/core";
import { api } from "../../api.ts";
import { FilesPanel } from "../../components/ComputerSync.tsx";
import { usePrefs, useStore } from "../../store.ts";
import { href } from "../../router.ts";
import { useLoad } from "./hooks.ts";
import { sizeLabel, whenLabel } from "./paths.ts";
import { Bar, Blank, fileHref, Quiet } from "./parts.tsx";

const storageHref = (id: string, path: string) => href({ view: "files", path: `storage/${id}${path === "/" ? "" : path}` });

export function StorageView({ place, id, path, onBack }: { place: DrivePlace | undefined; id: string; path: string; onBack?: () => void }) {
  const { clock } = usePrefs();
  const list = useLoad(place ? `storage:${id}:${path}` : null, () => api<{ entries: StorageEntry[] }>("GET", `/api/storage/${id}/browse?path=${encodeURIComponent(path)}`).then((r) => r.entries));
  const parts = path.split("/").filter(Boolean);
  const trail = [{ name: place?.name ?? "Connected", path: `storage/${id}` }, ...parts.map((name, i) => ({ name, path: `storage/${id}/${parts.slice(0, i + 1).join("/")}` }))];
  const entries = list.data ? [...list.data].sort((a, b) => Number(b.type === "folder") - Number(a.type === "folder") || a.name.localeCompare(b.name)) : null;
  const row = "flex items-center gap-3 min-h-12 px-6 max-md:px-4 border-b border-line2 text-sm";
  return (
    <section aria-label={trail.at(-1)!.name} className="flex flex-1 flex-col min-w-0 min-h-0">
      <Bar crumbs={trail} onBack={onBack} />
      <div className="min-h-0 flex-1 overflow-y-auto safe-bottom">
        {!place && <Blank text="Only the workspace owner can look through connected storage." />}
        {place && !entries && !list.error && <Quiet />}
        {list.error && <Blank text={list.error.message} action={{ label: "Try again", onClick: list.reload }} />}
        {entries && !entries.length && <Blank text="This folder is empty." />}
        <ul>
          {entries?.map((e) => {
            const inside = (
              <>
                {e.type === "folder" ? <Folder size={18} strokeWidth={1.75} className="shrink-0 text-muted" aria-hidden /> : <File size={18} strokeWidth={1.75} className="shrink-0 text-muted" aria-hidden />}
                <span className="min-w-0 flex-1 truncate font-medium">{e.name}</span>
                <span className="shrink-0 text-muted max-md:hidden">{whenLabel(e.modified, new Date(), clock)}</span>
                <span className="shrink-0 w-20 text-right text-muted tabular-nums">{e.type === "folder" ? "" : sizeLabel(e.size)}</span>
              </>
            );
            return (
              <li key={e.path}>
                {e.type === "folder" ? (
                  <a href={storageHref(id, e.path)} className={`${row} hover:bg-hover outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`}>
                    {inside}
                  </a>
                ) : (
                  <div className={row}>{inside}</div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

export function ComputerView({ place, id, onBack }: { place: DrivePlace | undefined; id: string; onBack?: () => void }) {
  const computer = useStore((s) => s.computers.find((c) => c.id === id));
  const name = computer?.name ?? place?.name ?? "Computer";
  const offline = place?.online === false;
  return (
    <section aria-label={name} className="flex flex-1 flex-col min-w-0 min-h-0">
      <Bar crumbs={[{ name, path: null }]} onBack={onBack} />
      <div className="min-h-0 flex-1 overflow-y-auto safe-bottom">
        {offline ? (
          <Blank text={`${name} is offline. Its files show once it’s back on.`} />
        ) : !computer ? (
          place ? (
            <Quiet />
          ) : (
            <Blank text="That computer isn’t here any more, or you can’t use it." />
          )
        ) : (
          <div className="p-4 md:p-6 max-w-[720px]">
            <FilesPanel computer={computer} onClose={() => location.assign(fileHref(""))} />
          </div>
        )}
      </div>
    </section>
  );
}
