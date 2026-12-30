/**
 * While there are picks, a number in the message box that means one shows as a small violet numeral.
 * The textarea keeps its own text, caret, selection and input methods: a copy of it lies behind with
 * the violet circle, and one in front covers its digit with a small bold white one, both with exactly
 * its metrics and scroll.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { numeralsIn } from "./pickText.ts";
import "./picks.css";

/** What decides where each letter sits. */
const METRICS = ["fontFamily", "fontSize", "fontWeight", "fontStyle", "fontVariant", "fontStretch", "fontKerning", "fontFeatureSettings", "fontVariationSettings", "letterSpacing", "wordSpacing", "lineHeight", "textIndent", "textTransform", "textRendering", "textAlign", "direction", "tabSize", "whiteSpace", "wordBreak", "overflowWrap", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft"] as const;

export function Numerals({ target, text, numbers }: { target: RefObject<HTMLTextAreaElement | null>; text: string; numbers: ReadonlySet<number> }) {
  const back = useRef<HTMLDivElement>(null);
  const front = useRef<HTMLDivElement>(null);
  // a selected number is drawn by the box itself, so it reads like the rest of what's selected
  const [selected, setSelected] = useState<[number, number] | null>(null);

  const sync = () => {
    const box = target.current;
    if (!box) return;
    const style = getComputedStyle(box);
    for (const copy of [back.current, front.current]) {
      if (!copy) continue;
      for (const key of METRICS) copy.style[key] = style[key];
      Object.assign(copy.style, { left: `${box.offsetLeft + box.clientLeft}px`, top: `${box.offsetTop + box.clientTop}px`, width: `${box.clientWidth}px`, height: `${box.clientHeight}px` });
      copy.scrollTop = box.scrollTop;
    }
  };

  useLayoutEffect(() => {
    sync();
    // the box sizes itself after this (and may scroll): once more when it has
    const frame = requestAnimationFrame(sync);
    return () => cancelAnimationFrame(frame);
  });
  useEffect(() => {
    const box = target.current;
    if (!box) return;
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    watch?.observe(box);
    const select = () => setSelected(document.activeElement === box && box.selectionStart !== box.selectionEnd ? [box.selectionStart, box.selectionEnd] : null);
    box.addEventListener("scroll", sync);
    box.addEventListener("blur", select);
    document.addEventListener("selectionchange", select);
    return () => {
      watch?.disconnect();
      box.removeEventListener("scroll", sync);
      box.removeEventListener("blur", select);
      document.removeEventListener("selectionchange", select);
    };
  }, []);

  const found = numeralsIn(text, numbers);
  const copy = (inFront: boolean) => {
    const out: ReactNode[] = [];
    let from = 0;
    for (const m of found) {
      const hidden = inFront && selected && selected[0] < m.at + m.length && selected[1] > m.at;
      out.push(text.slice(from, m.at), <span key={m.at} data-n={m.n} className={hidden ? undefined : "pick-n"}>{text.slice(m.at, m.at + m.length)}</span>);
      from = m.at + m.length;
    }
    // a last line that's empty still takes its room
    out.push(`${text.slice(from)}\u200b`);
    return out;
  };

  return (
    <>
      <div ref={back} aria-hidden className="pick-mirror is-back">{copy(false)}</div>
      <div ref={front} aria-hidden className="pick-mirror is-front">{copy(true)}</div>
    </>
  );
}
