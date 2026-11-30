import { useEffect, useState, type ReactNode } from "react";
import type { HarnessOption, HarnessSettingValue } from "@bubble-ai/core";
import { cx } from "./ui.tsx";

/**
 * The control for one of a harness's own settings: a switch for on/off, a menu for a list, a small
 * box for a number or text (saved on Enter or leaving it). `value` is what's set (undefined or null:
 * the harness's own default); `onSet(null)` goes back to the default.
 */
export function HarnessOptionControl({
  option,
  value,
  onSet,
  disabled,
  Switch,
  selectClass,
}: {
  option: HarnessOption;
  value: HarnessSettingValue | null | undefined;
  onSet: (v: HarnessSettingValue | null) => void;
  disabled?: boolean;
  /** the page's own switch, so the row looks like its neighbours */
  Switch: (p: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) => ReactNode;
  selectClass: string;
}) {
  const shown = value ?? option.default;
  if (option.type === "bool") return <Switch on={shown === true} onChange={(on) => onSet(on)} label={option.label} disabled={disabled} />;
  if (option.type === "enum") {
    const known = option.default !== undefined;
    return (
      <select aria-label={option.label} value={shown === undefined || shown === null ? "" : String(shown)} disabled={disabled} onChange={(e) => onSet(e.target.value === "" ? null : e.target.value)} className={selectClass}>
        {!known && <option value="">Default</option>}
        {(option.choices ?? []).map((c) => (
          <option key={c.value} value={c.value}>
            {c.label ?? c.value}
          </option>
        ))}
      </select>
    );
  }
  return <ValueBox option={option} value={shown} onSet={onSet} disabled={disabled} className={selectClass} />;
}

function ValueBox({ option, value, onSet, disabled, className }: { option: HarnessOption; value: HarnessSettingValue | null | undefined; onSet: (v: HarnessSettingValue | null) => void; disabled?: boolean; className: string }) {
  const text = value === undefined || value === null ? "" : String(value);
  const [draft, setDraft] = useState(text);
  useEffect(() => setDraft(text), [text]);
  const save = () => {
    const t = draft.trim();
    if (t === text) return;
    if (!t) return onSet(null);
    if (option.type === "number") {
      const n = Number(t);
      if (!Number.isFinite(n)) return setDraft(text);
      return onSet(n);
    }
    onSet(t);
  };
  return (
    <input
      aria-label={option.label}
      inputMode={option.type === "number" ? "decimal" : undefined}
      value={draft}
      placeholder="Default"
      disabled={disabled}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
      className={cx(className, option.type === "number" ? "w-24 text-right" : "w-40")}
    />
  );
}
