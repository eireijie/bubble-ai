/** The PDF's form fields, as real inputs laid over the page, in reading order so Tab moves through them. */
import { useRef, type CSSProperties, type KeyboardEvent } from "react";
import type { PdfFieldInfo } from "@bubble-ai/core/src/drive.ts";
import { turnOf, type Rect } from "./geometry.ts";
import { readingOrder, type FieldValue, type Sheet, type Values } from "./model.ts";
import { widgetRect, type PageData, type Widget } from "./pagedata.ts";

export interface Flash {
  names: Set<string>;
  by: string;
}

/** The value a radio button stands for, in the server's words (its option), from the button's own. */
export function radioOption(w: Widget, options: string[] | undefined): string {
  const own = w.value ?? "";
  if (!options?.length || options.includes(own)) return own;
  // a form that lists its choices separately numbers its buttons
  return options[Number(own)] ?? options[w.index] ?? own;
}

/** A list's value as one of its choices: the file may hold the hidden value rather than the words shown. */
const shown = (w: Widget, v: string) => w.options?.find((o) => o.label === v)?.label ?? w.options?.find((o) => o.value === v)?.label ?? v;

/** Where a box goes, turned to read the way the field does. */
function place(r: Rect, scale: number, angle: number): CSSProperties {
  const sideways = angle % 180 !== 0;
  const width = (sideways ? r.height : r.width) * scale;
  const height = (sideways ? r.width : r.height) * scale;
  return { left: (r.x + r.width / 2) * scale - width / 2, top: (r.y + r.height / 2) * scale - height / 2, width, height, ...(angle ? { transform: `rotate(${angle}deg)` } : {}) };
}

export function Fields({ data, sheet, scale, values, known, signatures, readOnly, flash, onFill, onSign, onLeave }: {
  data: PageData;
  sheet: Sheet;
  scale: number;
  values: Values;
  known: Map<string, PdfFieldInfo>;
  /** places on this page where a signature has been put since it was loaded */
  signatures: Rect[];
  readOnly: boolean;
  flash: Flash | null;
  onFill(name: string, value: FieldValue, before: FieldValue, merge: boolean, label: string): void;
  onSign(rect: Rect): void;
  /** Tab past this page's last (or first) field; true when another page's field takes the focus */
  onLeave(dir: 1 | -1): boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const ordered = readingOrder(data.widgets.map((w) => ({ w, ...widgetRect(w, sheet.turn) })));

  const tab = (e: KeyboardEvent) => {
    if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;
    const stops = [...(box.current?.querySelectorAll<HTMLInputElement>("[data-field]:not(:disabled)") ?? [])];
    const edge = e.shiftKey ? stops[0] : stops.at(-1);
    const at = e.target as HTMLInputElement;
    if ((at === edge || (at.type === "radio" && at.name === edge?.name)) && onLeave(e.shiftKey ? -1 : 1)) e.preventDefault();
  };

  return (
    <div ref={box} onKeyDown={tab}>
      {ordered.map(({ w, ...rect }) => {
        const info = known.get(w.name);
        const off = readOnly || w.readOnly || !info || !!info.readOnly;
        const angle = turnOf(sheet.turn - w.turned);
        const style = place(rect, scale, angle);
        const value = values[w.name] ?? null;
        const height = (angle % 180 ? rect.width : rect.height) * scale;
        // the form's own size, as other viewers draw it; 0 means "to fit"
        const fontSize = w.fontSize ? Math.min(w.fontSize * scale, height * 0.8) : Math.max(6, Math.min(height * 0.62, (w.multiline ? 11 : 12) * scale));
        const key = w.id;
        const set = (next: FieldValue, merge = false) => onFill(w.name, next, value, merge, w.label);
        const common = { "data-field": w.name, "aria-label": w.label, className: "pdf-field", disabled: off };
        if (w.kind === "signature") {
          const done = data.signed.has(w.id) || signatures.some((s) => Math.abs(s.x + s.width / 2 - (rect.x + rect.width / 2)) < rect.width / 2 && Math.abs(s.y + s.height / 2 - (rect.y + rect.height / 2)) < rect.height);
          if (done || off) return null;
          return (
            <button key={key} type="button" data-field={w.name} className="pdf-sign" style={{ ...style, fontSize: Math.max(9, Math.min(14 * Math.max(1, scale), height * 0.5)) }} onClick={() => onSign(rect)}>
              Sign here<span className="sr-only">: {w.label}</span>
            </button>
          );
        }
        if (w.kind === "checkbox" || w.kind === "radio") {
          const option = w.kind === "radio" ? radioOption(w, info?.options) : "";
          return (
            <input
              key={key}
              {...common}
              type={w.kind}
              name={w.name}
              aria-label={w.kind === "radio" ? `${w.label}: ${option}` : w.label}
              checked={w.kind === "radio" ? value === option : value === true}
              onChange={(e) => set(w.kind === "radio" ? option : e.target.checked)}
              style={{ ...style, fontSize: Math.min(height, (angle % 180 ? rect.height : rect.width) * scale) }}
            />
          );
        }
        if (w.kind === "dropdown" || w.kind === "list") {
          const chosen = (Array.isArray(value) ? value : value ? [String(value)] : []).map((v) => shown(w, v));
          const choices = info?.options ?? w.options?.map((o) => o.label) ?? [];
          const many = w.kind === "list" && !!w.multiple;
          return (
            <select
              key={key}
              {...common}
              multiple={many}
              size={w.kind === "list" ? Math.max(2, Math.floor(height / (fontSize * 1.3))) : undefined}
              value={many ? chosen : (chosen[0] ?? "")}
              onChange={(e) => set([...e.target.selectedOptions].map((o) => o.value))}
              style={{ ...style, fontSize }}
            >
              {w.kind === "dropdown" && !chosen.length && <option value="" disabled />}
              {chosen.filter((c) => !choices.includes(c)).map((c) => <option key={c} value={c}>{c}</option>)}
              {choices.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          );
        }
        const text = {
          ...common,
          disabled: undefined,
          readOnly: off,
          value: typeof value === "string" ? value : "",
          maxLength: w.maxLength,
          onChange: (e: { target: { value: string } }) => set(e.target.value, true),
          style: { ...style, fontSize, textAlign: w.align },
          autoComplete: "off",
        };
        return w.multiline ? <textarea key={key} {...text} /> : <input key={key} {...text} type="text" />;
      })}
      {flash &&
        ordered.filter(({ w }, i) => flash.names.has(w.name) && ordered.findIndex((o) => o.w.name === w.name) === i).map(({ w, ...rect }) => (
          <div key={w.id} className="pdf-flash" style={place(rect, scale, 0)}>
            <span>{flash.by}</span>
          </div>
        ))}
    </div>
  );
}
