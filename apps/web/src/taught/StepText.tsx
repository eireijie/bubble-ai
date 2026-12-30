import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import type { PlanInput } from "@bubble-ai/core";
import { Repeat } from "lucide-react";
import { rawOffset, readSay, type NodeLike } from "./editorText.ts";
import { pieces, pillWords, putValue, readable, type Piece } from "./planEdit.ts";

/** A sentence with its pills, as it reads on the page. */
export function SayText({ text, inputs }: { text: string; inputs: PlanInput[] }) {
  return (
    <>
      {pieces(text, inputs).map((p, i) =>
        "words" in p ? (
          p.words
        ) : (
          <span key={i} className={p.known ? "tt-v" : "tt-v is-missing"}>
            {pillWords(p.key, inputs)}
          </span>
        ),
      )}
    </>
  );
}

const CLIP = "application/x-bubble-taught";

function nodesFor(list: Piece[], inputs: PlanInput[]): Node[] {
  return list.map((p) => {
    if ("words" in p) return document.createTextNode(p.words);
    const span = document.createElement("span");
    span.contentEditable = "false";
    span.dataset.raw = p.raw;
    span.className = p.known ? "tt-v" : "tt-v is-missing";
    span.textContent = pillWords(p.key, inputs);
    return span;
  });
}

const caretAfter = (node: Node) => {
  const range = document.createRange();
  range.setStartAfter(node);
  range.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
};
const caretAtEnd = (box: HTMLElement) => {
  const range = document.createRange();
  range.selectNodeContents(box);
  range.collapse(false);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
};

/** Where they clicked, when it's in the box: the words are where they were before it opened. */
function caretAtPoint(box: HTMLElement, at: { x: number; y: number }): boolean {
  const doc = document as Document & { caretRangeFromPoint?(x: number, y: number): Range | null; caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null };
  let range = doc.caretRangeFromPoint?.(at.x, at.y) ?? null;
  const pos = range ? null : doc.caretPositionFromPoint?.(at.x, at.y);
  if (pos) {
    range = document.createRange();
    range.setStart(pos.offsetNode, pos.offset);
  }
  if (!range || !box.contains(range.startContainer) || (range.startContainer.parentElement as HTMLElement | null)?.dataset.raw) return false;
  range.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  return true;
}

export type Done = "enter" | "escape" | "blur" | "unmount";

/**
 * Words edited where they stand. Pills behave like one letter: arrows go past them, Backspace takes
 * one, copy and paste keep them. Return keeps it, Escape puts back what was there, and clicking
 * elsewhere keeps it; pasting is plain text.
 */
export function SayEditor({ value, inputs, label, placeholder, at, onDone, onMake }: {
  value: string;
  inputs: PlanInput[];
  label: string;
  placeholder?: string;
  /** where the click that opened it was */
  at?: { x: number; y: number };
  /** false: it wasn't taken, keep editing */
  onDone(text: string, how: Done): boolean;
  /** selected words become something that changes each time: the sentence and the things after it, or null when it can't */
  onMake?(sentence: string, start: number, end: number): { say: string; inputs: PlanInput[] } | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  const latest = useRef({ value, inputs, onDone });
  latest.current = { value, inputs, onDone };
  const [picked, setPicked] = useState<{ start: number; end: number; text: string } | null>(null);

  const fill = (text: string, things = latest.current.inputs) => box.current!.replaceChildren(...nodesFor(pieces(text, things), things));

  useLayoutEffect(() => {
    fill(value);
    box.current!.focus();
    if (!at || !caretAtPoint(box.current!, at)) caretAtEnd(box.current!);
    // leaving the page mid-edit keeps what was typed
    return () => {
      if (done.current) return;
      const text = readSay(box.current as unknown as NodeLike);
      if (text !== latest.current.value) latest.current.onDone(text, "unmount");
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onSelect = () => {
      const sel = window.getSelection();
      const el = box.current;
      if (!el || !sel?.rangeCount || !el.contains(sel.getRangeAt(0).commonAncestorContainer)) return;
      const r = sel.getRangeAt(0);
      const start = rawOffset(el as unknown as NodeLike, r.startContainer as unknown as NodeLike, r.startOffset);
      const end = rawOffset(el as unknown as NodeLike, r.endContainer as unknown as NodeLike, r.endOffset);
      if (start === null || end === null) return;
      setPicked({ start, end, text: readSay(el as unknown as NodeLike).slice(start, end) });
    };
    document.addEventListener("selectionchange", onSelect);
    // bold, new lines and dropped things have no place in a sentence
    const el = box.current!;
    const refuse = (e: InputEvent) => (e.inputType.startsWith("format") || e.inputType === "insertParagraph" || e.inputType === "insertLineBreak" || e.inputType === "insertFromDrop") && e.preventDefault();
    el.addEventListener("beforeinput", refuse);
    return () => {
      document.removeEventListener("selectionchange", onSelect);
      el.removeEventListener("beforeinput", refuse);
    };
  }, []);

  const finish = (how: Done) => {
    if (done.current) return;
    const text = how === "escape" ? latest.current.value : readSay(box.current as unknown as NodeLike);
    // set first: what it does next may unmount this
    done.current = true;
    if (!latest.current.onDone(text, how)) done.current = false;
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      finish("enter");
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      finish("escape");
    }
  };

  const put = (list: Piece[]) => {
    const sel = window.getSelection();
    if (!sel?.rangeCount || !box.current!.contains(sel.getRangeAt(0).commonAncestorContainer)) caretAtEnd(box.current!);
    const range = window.getSelection()!.getRangeAt(0);
    range.deleteContents();
    const made = nodesFor(list, latest.current.inputs);
    const fragment = document.createDocumentFragment();
    fragment.append(...made);
    range.insertNode(fragment);
    if (made.length) caretAfter(made[made.length - 1]);
  };
  const paste = (e: ClipboardEvent) => {
    e.preventDefault();
    const mine = e.clipboardData.getData(CLIP);
    if (mine) {
      try {
        return put(JSON.parse(mine) as Piece[]);
      } catch {
        /* not ours after all: the words */
      }
    }
    document.execCommand("insertText", false, e.clipboardData.getData("text/plain").replace(/\s*[\r\n]+\s*/g, " "));
  };
  const copy = (e: ClipboardEvent) => {
    const sel = window.getSelection();
    if (!sel?.rangeCount || sel.isCollapsed) return;
    e.preventDefault();
    const raw = readSay(sel.getRangeAt(0).cloneContents() as unknown as NodeLike);
    e.clipboardData.setData("text/plain", readable(raw, inputs));
    e.clipboardData.setData(CLIP, JSON.stringify(pieces(raw, inputs)));
  };

  const make = () => {
    if (!picked || !onMake) return;
    const made = onMake(readSay(box.current as unknown as NodeLike), picked.start, picked.end);
    if (!made) return;
    fill(made.say, made.inputs);
    box.current!.focus();
    caretAtEnd(box.current!);
    setPicked(null);
  };
  const putIn = (key: string) => {
    const sentence = readSay(box.current as unknown as NodeLike);
    const where = picked ? picked.start : sentence.length;
    const next = putValue(sentence, where, key);
    const before = pieces(sentence.slice(0, where), inputs).filter((p) => "key" in p).length;
    fill(next);
    box.current!.focus();
    const pill = box.current!.querySelectorAll("[data-raw]")[before];
    if (pill) caretAfter(pill);
    else caretAtEnd(box.current!);
  };

  const words = !!onMake && !!picked && picked.end > picked.start && !!picked.text.trim() && !picked.text.includes("{{") && !picked.text.includes("}}");

  return (
    <div ref={wrap} className="tt-editing" onBlur={(e) => !wrap.current?.contains(e.relatedTarget as Node | null) && finish("blur")}>
      <div
        ref={box}
        className="tt-input"
        role="textbox"
        aria-label={label}
        aria-multiline="false"
        contentEditable
        suppressContentEditableWarning
        spellCheck
        data-placeholder={placeholder}
        onKeyDown={onKey}
        onPaste={paste}
        onCopy={copy}
        onCut={(e) => {
          copy(e);
          if (e.defaultPrevented) document.execCommand("delete");
        }}
        onDrop={(e) => e.preventDefault()}
        onDragStart={(e) => e.preventDefault()}
      />
      {(words || (onMake && inputs.length > 0)) && (
        <div className="tt-tools" role="toolbar" aria-label="Changes each time" onMouseDown={(e) => e.preventDefault()}>
          {words ? (
            <button type="button" onClick={make}>
              <Repeat size={14} strokeWidth={1.8} aria-hidden /> Changes each time
            </button>
          ) : (
            <>
              <span>Put in</span>
              {inputs.map((i) => (
                <button key={i.key} type="button" onClick={() => putIn(i.key)}>
                  {i.label}
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
