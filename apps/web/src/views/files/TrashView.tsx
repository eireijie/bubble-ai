/** What was thrown away: put it back, or (the owner) empty it for good. */
import { useState } from "react";
import type { DriveEntry, DriveTrashEntry } from "@bubble-ai/core/src/drive.ts";
import { ConfirmDialog } from "../../components/InboxParts.tsx";
import { PillButton } from "../../components/kit.tsx";
import { useStore, usePrefs } from "../../store.ts";
import { ChangedBy } from "./FolderView.tsx";
import { NameDialog } from "./dialogs.tsx";
import { drive } from "./driveApi.ts";
import type { Loaded } from "./hooks.ts";
import { fail, notify } from "./notice.tsx";
import { crumbs, displayName, freeName, parentOf, sizeLabel, whenLabel, type Who } from "./paths.ts";
import { Bar, Blank, FileIcon, FolderGlyph, Quiet } from "./parts.tsx";

/** The list of what emptying takes, short enough to read. */
export function goingList(entries: DriveTrashEntry[], max = 6): string {
  const names = entries.slice(0, max).map((e) => e.name);
  const rest = entries.length - names.length;
  return `${names.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`;
}

export function TrashView({ who, list, onBack, changed }: { who: Who; list: Loaded<DriveTrashEntry[]>; onBack?: () => void; changed(): void }) {
  const owner = useStore((s) => s.me?.role === "owner");
  const { clock } = usePrefs();
  const [emptying, setEmptying] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [taken, setTaken] = useState<{ entry: DriveTrashEntry; name: string } | null>(null);
  const entries = list.data;

  const back = (e: DriveEntry) => {
    changed();
    notify({ text: `${displayName(e.name)} is back.` });
  };
  const restore = async (entry: DriveTrashEntry) => {
    setBusy(entry.id);
    try {
      back(await drive.restore(entry.id));
    } catch (e) {
      if ((e as { status?: number }).status !== 409) return fail(e);
      // something else has its name now: ask for another
      const there = await drive.list(parentOf(entry.path)).then(
        (r) => r.entries.map((x) => x.name),
        () => [entry.name],
      );
      setTaken({ entry, name: freeName(entry.name, there) });
    } finally {
      setBusy(null);
    }
  };
  const empty = async () => {
    setBusy("all");
    try {
      await drive.emptyTrash();
      changed();
      setEmptying(false);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-label="Trash" className="flex flex-1 flex-col min-w-0 min-h-0">
      <Bar crumbs={[{ name: "Trash", path: null }]} onBack={onBack}>
        {owner && !!entries?.length && (
          <PillButton onClick={() => setEmptying(true)}>Empty</PillButton>
        )}
      </Bar>
      <div className="min-h-0 flex-1 overflow-y-auto safe-bottom">
        {!entries && !list.error && <Quiet />}
        {list.error && <Blank text={list.error.message} action={{ label: "Try again", onClick: list.reload }} />}
        {entries && !entries.length && <Blank text="Trash is empty." />}
        <ul>
          {entries?.map((e) => (
            <li key={e.id} className="mx-2 flex min-h-[54px] items-center gap-[13px] rounded-[10px] px-3.5 py-1.5 max-md:mx-0">
              <span className="flex w-6 shrink-0 justify-center">{e.kind === "folder" ? <FolderGlyph size={24} /> : <FileIcon entry={e} />}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px]" title={e.name}>
                  {e.name}
                </span>
                <span className="flex items-center gap-1.5 text-[12.5px] text-faint min-w-0">
                  <span className="truncate">
                    {crumbs(parentOf(e.path), who)
                      .map((c) => c.name)
                      .join(" / ")}
                  </span>
                  <span className="shrink-0">·</span>
                  <ChangedBy entry={{ updatedBy: e.trashedBy }} size={14} />
                  <span className="shrink-0">· {whenLabel(e.trashedAt, new Date(), clock)}</span>
                  {e.kind === "file" && <span className="shrink-0 max-md:hidden">· {sizeLabel(e.size)}</span>}
                </span>
              </span>
              <PillButton disabled={busy !== null} onClick={() => void restore(e)} aria-label={`Restore ${e.name}`}>
                Restore
              </PillButton>
            </li>
          ))}
        </ul>
      </div>
      {emptying && entries && (
        <ConfirmDialog
          title="Empty Trash?"
          body={`${goingList(entries)} will be deleted for good. This can’t be undone.`}
          confirm={`Delete ${entries.length === 1 ? "it" : `${entries.length} things`} for good`}
          keep="Cancel"
          danger
          busy={busy === "all"}
          onConfirm={() => void empty()}
          onClose={() => setEmptying(false)}
        />
      )}
      {taken && (
        <NameDialog
          title="That name is taken"
          label="Restore as"
          action="Restore"
          initial={taken.name}
          onClose={() => setTaken(null)}
          onSubmit={async (name) => back(await drive.restore(taken.entry.id, `${parentOf(taken.entry.path)}/${name}`))}
        />
      )}
    </section>
  );
}
