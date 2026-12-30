/**
 * What was pointed at, above the message box: a chip for each with its picture, number and name.
 * Click the picture (or press Enter) to see it; double-click the name (or F2) to rename it; drag it,
 * or Alt with the arrows, to reorder. The numbers follow, in the words too. A grip and an × show
 * under the pointer or with the keyboard, without the chip changing size.
 */
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from "react";
import { AppWindow, GripVertical, Loader2, Monitor, MousePointerClick, RotateCw, SquareDashedMousePointer, SquareMousePointer, Type, X } from "lucide-react";
import type { ScreenPick } from "@bubble-ai/core";
import { useStore } from "../../store.ts";
import { PickViewer } from "../PickViewer.tsx";
import { cx } from "../ui.tsx";
import { canRefresh, dropPicks, refreshPick, usePicture, useWordsOnly } from "./pickStore.ts";
import { movePick, removePick, renamePick, type DraftPick, type EditPicks } from "./pickText.ts";
import "./picks.css";

const KIND_ICON = { element: SquareMousePointer, region: SquareDashedMousePointer, window: AppWindow, app: AppWindow, display: Monitor, text: Type } satisfies Record<ScreenPick["kind"], unknown>;
/** Only chips are dropped on chips: not files, not words. */
const DRAGGED = "application/x-bubble-pick";
/** Nothing to show: the reader left it out to be safe, or pictures stay on their computer. (Selected text is its words: no picture is missing.) */
const bare = (p: DraftPick) => !p.url && !p.fileId && p.kind !== "text";

function Thumb({ pick, busy }: { pick: DraftPick; busy: boolean }) {
  const { url, failed } = usePicture(pick);
  const Icon = KIND_ICON[pick.kind] ?? SquareMousePointer;
  return (
    <span className="pick-thumb">
      {url && !failed ? <img src={url} alt="" draggable={false} /> : <Icon size={14} strokeWidth={1.8} aria-hidden />}
      <span className="pick-grip" aria-hidden>
        <GripVertical size={14} strokeWidth={2} />
      </span>
      {busy && (
        <span className="pick-busy" aria-hidden>
          <Loader2 size={13} className="animate-spin" />
        </span>
      )}
    </span>
  );
}

export function PickChips({ picks, edit, busy = false, onPoint, onFocusBox }: {
  picks: DraftPick[];
  edit: EditPicks;
  /** the message they're in is going: nothing changes until it has */
  busy?: boolean;
  /** point at more (only where Point and Chat works) */
  onPoint?: () => void;
  onFocusBox: () => void;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; after: boolean } | null>(null);
  /** being looked at again, by id */
  const [again, setAgain] = useState<readonly string[]>([]);
  const list = useRef<HTMLUListElement>(null);
  // whether one from an agent's computer can be refreshed changes as that computer turns on and off
  useStore((s) => s.computers);
  const noPicture = useWordsOnly(picks.some(bare)) === false;
  // Enter and Escape end a rename; the blur that follows must not end it again
  const renamed = useRef(false);
  // what was just pointed at is in view, however many there are
  const shown = useRef(0);
  useEffect(() => {
    if (picks.length > shown.current && list.current) list.current.scrollTop = list.current.scrollHeight;
    shown.current = picks.length;
  }, [picks.length]);

  const chip = (id: string) => list.current?.querySelector<HTMLElement>(`[data-pick="${CSS.escape(id)}"]`);
  const later = (run: () => void) => requestAnimationFrame(run);

  const remove = (id: string, byKeys: boolean) => {
    const i = picks.findIndex((p) => p.id === id);
    const next = picks[i + 1] ?? picks[i - 1];
    dropPicks(picks.slice(i, i + 1));
    edit((d) => removePick(d, id));
    // the keyboard goes on to the next chip; a mouse goes back to the words
    later(() => (byKeys && next ? chip(next.id)?.focus() : window.matchMedia?.("(pointer: fine)").matches && onFocusBox()));
  };
  const move = (id: string, to: number) => {
    edit((d) => movePick(d, id, to));
    later(() => chip(id)?.focus());
  };
  const refresh = async (p: DraftPick) => {
    if (again.includes(p.id)) return;
    setAgain((now) => [...now, p.id]);
    await refreshPick(p, edit);
    setAgain((now) => now.filter((id) => id !== p.id));
  };
  const startRename = (id: string) => {
    if (busy) return;
    renamed.current = false;
    setRenaming(id);
  };
  const endRename = (id: string, name: string | null, refocus: boolean) => {
    if (renamed.current) return;
    renamed.current = true;
    if (name !== null) edit((d) => ({ picks: renamePick(d.picks ?? [], id, name) }));
    setRenaming(null);
    if (refocus) later(() => chip(id)?.focus());
  };

  const keys = (e: KeyboardEvent, id: string, i: number) => {
    if (busy) return;
    if (e.key === "F2") return e.preventDefault(), startRename(id);
    if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) return e.preventDefault(), move(id, i + (e.key === "ArrowLeft" ? -1 : 1));
    if (e.key === "Delete" || e.key === "Backspace") return e.preventDefault(), remove(id, true);
  };
  const click = (e: MouseEvent, i: number) => {
    // a key press (no click count) or the picture opens it; the name waits for a double click
    if (e.detail === 0 || (e.target as Element).closest(".pick-thumb")) setViewing(i);
  };

  const dragOver = (e: DragEvent<HTMLLIElement>, id: string) => {
    if (!e.dataTransfer.types.includes(DRAGGED)) return;
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    const after = e.clientX > r.left + r.width / 2;
    if (over?.id !== id || over.after !== after) setOver({ id, after });
  };
  const drop = (e: DragEvent<HTMLLIElement>, i: number) => {
    const id = e.dataTransfer.getData(DRAGGED);
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    const from = picks.findIndex((p) => p.id === id);
    const r = e.currentTarget.getBoundingClientRect();
    const to = i + (e.clientX > r.left + r.width / 2 ? 1 : 0);
    move(id, from < to ? to - 1 : to);
    setDragged(null);
    setOver(null);
  };

  return (
    <>
      <ul ref={list} className="pick-chips" aria-label="Pointed at" aria-busy={busy || undefined}>
        {picks.map((p, i) => (
          <li
            key={p.id}
            className={cx("pick-chip", busy && "is-going", dragged === p.id && "is-dragging", over?.id === p.id && dragged !== p.id && (over.after ? "is-after" : "is-before"))}
            draggable={!busy && renaming !== p.id}
            onDragStart={(e) => {
              e.dataTransfer.setData(DRAGGED, p.id);
              e.dataTransfer.effectAllowed = "move";
              setDragged(p.id);
            }}
            onDragOver={(e) => dragOver(e, p.id)}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
            onDrop={(e) => drop(e, i)}
            onDragEnd={() => (setDragged(null), setOver(null))}
          >
            {renaming === p.id ? (
              <span className="pick-main">
                <Thumb pick={p} busy={busy} />
                <span className="pick-num" aria-hidden>{p.n}</span>
                <input
                  className="pick-input"
                  autoFocus
                  defaultValue={p.name}
                  maxLength={120}
                  aria-label={`Name of ${p.n}`}
                  onFocus={(e) => e.currentTarget.select()}
                  onBlur={(e) => endRename(p.id, e.currentTarget.value, false)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) (e.preventDefault(), endRename(p.id, e.currentTarget.value, true));
                    if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), endRename(p.id, null, true));
                  }}
                />
              </span>
            ) : (
              <button
                type="button"
                className="pick-main"
                data-pick={p.id}
                title={p.name}
                aria-label={`Preview ${p.n}, ${p.name}${noPicture && bare(p) ? ", no picture" : ""}${busy ? ", going up" : ""}`}
                aria-keyshortcuts="F2 Alt+ArrowLeft Alt+ArrowRight Delete"
                onClick={(e) => click(e, i)}
                onDoubleClick={(e) => !(e.target as Element).closest(".pick-thumb") && startRename(p.id)}
                onKeyDown={(e) => keys(e, p.id, i)}
              >
                {/* an agent's computer takes seconds; on this one the app's own menu is up first */}
                <Thumb pick={p} busy={busy || (p.on.kind === "computer" && again.includes(p.id))} />
                <span className="pick-num">{p.n}</span>
                <span className="pick-name">{p.name}</span>
                {noPicture && bare(p) && <span className="pick-none">No picture</span>}
              </button>
            )}
            {!busy && canRefresh(p) && (
              <button type="button" className="pick-x pick-again" onClick={() => void refresh(p)} aria-busy={again.includes(p.id) || undefined} aria-label={`Refresh ${p.name}`} title="Refresh">
                <RotateCw size={10} strokeWidth={2.4} />
              </button>
            )}
            {!busy && (
              <button type="button" className="pick-x" onClick={(e) => remove(p.id, e.detail === 0)} aria-label={`Remove ${p.name}`}>
                <X size={11} strokeWidth={2.4} />
              </button>
            )}
          </li>
        ))}
        {onPoint && !busy && (
          <li>
            <button type="button" className="pick-add" onClick={onPoint} aria-label="Point at something else" title="Point and Chat">
              <MousePointerClick size={15} strokeWidth={1.8} />
            </button>
          </li>
        )}
      </ul>
      {viewing !== null && <PickViewer picks={picks} start={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}
