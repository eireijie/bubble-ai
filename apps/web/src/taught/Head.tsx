import { useEffect, useRef, useState, type ReactNode } from "react";
import { CalendarClock, MessageCircle, Play } from "lucide-react";
import { cx } from "../components/ui.tsx";
import { LIMITS } from "./planEdit.ts";
import type { Status } from "./status.ts";

/** The task's name, edited where it stands. */
function Name({ value, onRename }: { value: string; onRename(name: string): void }) {
  const [text, setText] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const done = useRef(false);
  useEffect(() => {
    if (text === null && refocus.current) button.current?.focus();
    refocus.current = false;
  }, [text]);
  const finish = (keep: boolean, back: boolean) => {
    if (done.current) return;
    done.current = true;
    refocus.current = back;
    if (keep && text !== null) onRename(text);
    setText(null);
  };
  if (text === null)
    return (
      <h1>
        <button
          ref={button}
          type="button"
          className="tt-bare tt-name"
          title={value}
          onClick={() => {
            done.current = false;
            setText(value);
          }}
        >
          {value}
        </button>
      </h1>
    );
  return (
    <h1 className="w-full">
      <input
        className="tt-name-input"
        aria-label="Name"
        value={text}
        maxLength={LIMITS.name}
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            // or the same press goes on to press the name, and opens it again
            e.preventDefault();
            finish(true, true);
          } else if (e.key === "Escape") {
            e.stopPropagation();
            finish(false, true);
          }
        }}
        onBlur={() => finish(true, false)}
      />
    </h1>
  );
}

/** The top line: what it's called, how it stands, and what can be done with it. */
export function Head({ name, status, menu, schedule, trying, saved, saving, onRename, onSchedule, onTry, onChat, onSave }: {
  name: string;
  status: Status | null;
  /** the quiet "…" */
  menu: ReactNode;
  /** when it runs ("1st of each month, 8:00 AM"), or null while it doesn't by itself */
  schedule: string | null;
  /** a try is going */
  trying: boolean;
  saved: boolean;
  saving: boolean;
  onRename(name: string): void;
  onSchedule(): void;
  onTry(): void;
  onChat(): void;
  onSave(): void;
}) {
  return (
    <header className="tt-head">
      <div className="tt-title">
        <Name value={name} onRename={onRename} />
        {status && (
          <span role="status" className={cx("tt-status", status.tone === "bad" && "is-bad")}>
            {status.text}
          </span>
        )}
      </div>
      <div className="tt-actions">
        {menu}
        <button type="button" className="kit-pill tt-outline" aria-haspopup="dialog" onClick={onSchedule}>
          <CalendarClock size={15} strokeWidth={1.8} aria-hidden />
          {schedule ?? "Schedule"}
        </button>
        {trying ? (
          <button type="button" className="kit-pill" aria-label="Trying it. Open chat" onClick={onChat}>
            <MessageCircle size={14} strokeWidth={1.8} aria-hidden />
            Trying…
          </button>
        ) : (
          <button type="button" className="kit-pill" onClick={onTry}>
            <Play size={11} fill="currentColor" strokeWidth={1.8} aria-hidden />
            Try it all
          </button>
        )}
        <button type="button" className="kit-pill is-main" aria-disabled={saved || saving || undefined} onClick={() => !saved && !saving && onSave()}>
          {saved ? "Saved" : "Save"}
        </button>
      </div>
    </header>
  );
}
