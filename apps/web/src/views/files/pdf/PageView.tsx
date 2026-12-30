/** One page: its picture, the fields and marks over it, and the pointer while a tool is in hand. */
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import type { PdfFieldInfo } from "@bubble-ai/core/src/drive.ts";
import { between, canvasSize, type Rect } from "./geometry.ts";
import { Fields, type Flash } from "./Fields.tsx";
import { Draft, Marks } from "./Marks.tsx";
import { readingOrder, type FieldValue, type Mark, type Sheet, type Values } from "./model.ts";
import { pageData, widgetRect, type PageData } from "./pagedata.ts";
import type { PdfJs } from "./pdfjs.ts";

export type Tool = "select" | "text" | "check" | "highlight" | "whiteout" | "sign";

export interface Point {
  x: number;
  y: number;
}

/** What the pages need from the screen around them. */
export interface Board {
  lib: PdfJs;
  pdf: PDFDocumentProxy;
  /** how often the document has been loaded: pages drawn from an older one are drawn again */
  load: number;
  readOnly: boolean;
  tool: Tool;
  values: Values;
  known: Map<string, PdfFieldInfo>;
  marks: { mark: Mark; step: string | null }[];
  draft: Mark[] | null;
  flash: Flash | null;
  /** a field to focus once its page is there */
  focus: { page: string; end: 1 | -1 } | null;
  onFocused(): void;
  onFill(name: string, value: FieldValue, before: FieldValue, merge: boolean, label: string): void;
  onSign(sheet: Sheet, rect: Rect): void;
  /** a click (or Enter) with a tool in hand */
  onPoint(sheet: Sheet, at: Point): void;
  /** a drag with Highlight or White out */
  onDrag(sheet: Sheet, from: Point, to: Point): void;
  onPick(step: string): void;
  onDraft(marks: Mark[]): void;
  onDone(): void;
  onDelete(): void;
  /** Tab past a page's fields; true when another page's field is coming */
  onLeave(index: number, dir: 1 | -1): boolean;
}

/**
 * Draw a page into a canvas of its own and swap it in once drawn, so a page never blinks while it's
 * redrawn (a new size, a new version).
 */
export function usePicture(pdf: PDFDocumentProxy, src: number | null, turn: number, width: number, mode: number) {
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (src === null || width <= 0) return;
    let task: RenderTask | null = null;
    let off = false;
    const draw = async () => {
      const page = await pdf.getPage(src);
      if (off) return;
      const base = page.getViewport({ scale: 1, rotation: turn });
      const height = (width * base.height) / base.width;
      const size = canvasSize({ width, height }, window.devicePixelRatio);
      const canvas = document.createElement("canvas");
      canvas.width = size.width;
      canvas.height = size.height;
      canvas.setAttribute("aria-hidden", "true");
      task = page.render({ canvas, viewport: page.getViewport({ scale: size.width / base.width, rotation: turn }), annotationMode: mode });
      await task.promise;
      if (off) return;
      host.current?.replaceChildren(canvas);
      setFailed(false);
    };
    // a zoom in progress stretches the old picture for a moment instead of redrawing at every step
    const t = setTimeout(() => draw().catch((e: { name?: string }) => !off && e?.name !== "RenderingCancelledException" && setFailed(true)), host.current?.childElementCount ? 150 : 0);
    return () => {
      off = true;
      clearTimeout(t);
      task?.cancel();
    };
  }, [pdf, src, turn, width, mode]);
  // give the memory back when the page scrolls away
  useEffect(() => () => {
    const canvas = host.current?.querySelector("canvas");
    if (canvas) canvas.width = canvas.height = 0;
  }, []);
  return { host, failed };
}

export function PageView({ board, sheet, index, total, scale, style }: { board: Board; sheet: Sheet; index: number; total: number; scale: number; style: CSSProperties }) {
  const { lib, pdf, readOnly, tool } = board;
  const width = sheet.width * scale;
  const height = sheet.height * scale;
  const { host, failed } = usePicture(pdf, sheet.src, sheet.turn, width, readOnly ? lib.AnnotationMode.ENABLE : lib.AnnotationMode.ENABLE_FORMS);
  const [data, setData] = useState<PageData | null>(null);
  useEffect(() => {
    let off = false;
    setData(null);
    if (sheet.src !== null) pageData(pdf, sheet.src, lib.OPS as unknown as Record<string, number>).then((d) => !off && setData(d), () => {});
    return () => void (off = true);
  }, [pdf, sheet.src, board.load]);

  const el = useRef<HTMLDivElement>(null);
  // Tab arrived from another page
  useEffect(() => {
    if (board.focus?.page !== sheet.key || !data) return;
    const stops = [...(el.current?.querySelectorAll<HTMLElement>("[data-field]:not(:disabled)") ?? [])];
    (board.focus.end > 0 ? stops[0] : stops.at(-1))?.focus({ preventScroll: true });
    board.onFocused();
  }, [board.focus, data]);

  const marks = board.marks.filter((m) => m.mark.page === sheet.key);
  const draft = board.draft?.[0]?.page === sheet.key ? board.draft : null;
  const drags = tool === "highlight" || tool === "whiteout";
  const from = useRef<Point | null>(null);
  const [box, setBox] = useState<Rect | null>(null);
  const at = (e: { clientX: number; clientY: number }): Point => {
    const r = el.current!.getBoundingClientRect();
    return { x: Math.max(0, Math.min(sheet.width, (e.clientX - r.left) / scale)), y: Math.max(0, Math.min(sheet.height, (e.clientY - r.top) / scale)) };
  };
  const down = (e: ReactPointerEvent) => {
    if (!drags || e.button > 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    from.current = at(e);
  };
  const move = (e: ReactPointerEvent) => from.current && setBox(between(from.current, at(e)));
  const up = (e: ReactPointerEvent) => {
    const start = from.current;
    from.current = null;
    setBox(null);
    if (!start) return;
    const end = at(e);
    if (Math.abs(end.x - start.x) * scale > 4 || Math.abs(end.y - start.y) * scale > 4) board.onDrag(sheet, start, end);
  };

  return (
    <div ref={el} className="pdf-paper absolute isolate" style={{ ...style, width, height }} role="group" aria-label={`Page ${index + 1} of ${total}`} data-page={sheet.key}>
      <div ref={host} className="absolute inset-0" />
      {failed && <p className="absolute inset-x-0 top-8 text-center text-sm text-[#555]">This page couldn’t be drawn.</p>}
      {sheet.src === null && <span className="sr-only">New page</span>}
      {data && !readOnly && (
        <Fields
          data={data}
          sheet={sheet}
          scale={scale}
          values={board.values}
          known={board.known}
          signatures={[...marks.map((m) => m.mark), ...(draft ?? [])].filter((m) => m.type === "image")}
          readOnly={readOnly}
          flash={board.flash}
          onFill={board.onFill}
          onSign={(rect) => board.onSign(sheet, rect)}
          onLeave={(dir) => board.onLeave(index, dir)}
        />
      )}
      <Marks marks={marks} sheet={sheet} scale={scale} pick={tool === "select" && !readOnly ? board.onPick : null} />
      {tool !== "select" && !readOnly && (
        <div
          className="pdf-catch"
          data-tool={tool}
          data-drag={drags || undefined}
          role="button"
          tabIndex={0}
          aria-label={`Put ${{ text: "text", check: "a check mark", highlight: "a highlight", whiteout: "white out", sign: "your signature" }[tool]} on page ${index + 1}`}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={() => ((from.current = null), setBox(null))}
          onClick={(e) => !drags && e.detail > 0 && board.onPoint(sheet, at(e))}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            // the middle of what's on screen, to be moved from there with the arrows
            const r = el.current!.getBoundingClientRect();
            const view = el.current!.closest("[data-scroller]")?.getBoundingClientRect() ?? r;
            const middle = (Math.max(r.top, view.top) + Math.min(r.bottom, view.bottom)) / 2;
            board.onPoint(sheet, at({ clientX: r.left + r.width / 2, clientY: middle }));
          }}
        />
      )}
      {box && <div className="absolute pointer-events-none" style={{ left: box.x * scale, top: box.y * scale, width: box.width * scale, height: box.height * scale, background: tool === "whiteout" ? "#fff" : "rgb(255 235 59 / 0.45)", outline: "1px dashed #6a4fe0", mixBlendMode: tool === "highlight" ? "multiply" : undefined }} />}
      {draft && <Draft marks={draft} sheet={sheet} scale={scale} onChange={board.onDraft} onDone={board.onDone} onDelete={board.onDelete} />}
    </div>
  );
}

/** A page's first signature field with nothing in it, to sign from the keyboard or the Sign tool. */
export function signatureRect(data: PageData, sheet: Sheet, at: Point): Rect | null {
  const all = readingOrder(data.widgets.filter((w) => w.kind === "signature" && !data.signed.has(w.id)).map((w) => widgetRect(w, sheet.turn)));
  return all.find((r) => at.x >= r.x && at.x <= r.x + r.width && at.y >= r.y && at.y <= r.y + r.height) ?? null;
}
