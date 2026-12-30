/** Clipboard, Files and Keys: what opens over an agent's screen from the "…" menu. */
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { api } from "../api.ts";
import { ClipboardPanel, FilesPanel, remotePlatform } from "../components/ComputerSync.tsx";
import { Button, Input, cx } from "../components/ui.tsx";
import { isTopOverlay, useOverlay } from "../overlays.ts";
import type { Viewer } from "./useViewer.tsx";

/** Move focus into an overlay when it opens and back to where it came from when it closes. */
function useFocusScope(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const from = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const el = ref.current;
    (el?.querySelector<HTMLElement>("input, textarea, select, button, a[href]") ?? el)?.focus({ preventScroll: true });
    return () => {
      if (from && from !== document.body && from.isConnected) from.focus({ preventScroll: true });
    };
  }, []);
}

/**
 * One panel over the screen. It sits on the overlay stack, so Escape and a click outside close the top
 * one, and focus moves in and then back. Their buttons (data-overlay-ignore) and menus handle their own clicks.
 */
function FloatingPanel({ label, onClose, as: Tag = "aside", className, testId, children, onSubmit }: { label: string; onClose: () => void; as?: "aside" | "form"; className: string; testId?: string; children: ReactNode; onSubmit?: (e: FormEvent) => void }) {
  const id = useMemo(() => Symbol(`computer-${label}`), [label]);
  const ref = useRef<HTMLElement>(null);
  useOverlay(id, "modal");
  useFocusScope(ref);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!isTopOverlay(id)) return;
      const t = e.target as HTMLElement;
      if (ref.current?.contains(t) || t.closest?.("[data-overlay-ignore], [role=menu], [role=dialog]:not([data-computer])")) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !isTopOverlay(id)) return;
      e.stopPropagation();
      e.preventDefault();
      onClose();
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [id]);
  const props = { ref: ref as never, tabIndex: -1, "aria-label": label, className: cx(className, "outline-none"), "data-testid": testId, onSubmit };
  return Tag === "form" ? <form {...props}>{children}</form> : <aside {...props}>{children}</aside>;
}

const SIDE = "fixed inset-x-0 bottom-0 top-auto max-h-[70vh] z-40 md:absolute md:inset-x-auto md:right-3 md:top-3 md:bottom-auto md:w-80 md:max-h-[calc(100%-1.5rem)] overflow-y-auto text-sm bg-panel text-ink border border-line rounded-t-[16px] md:rounded-xl p-4 shadow-panel safe-bottom";

/** Files or the clipboard, beside the screen (not inside its keyboard capture, so copy and paste in them stays on this device). */
export function SidePanel({ viewer: v }: { viewer: Viewer }) {
  const [sent, setSent] = useState(0);
  // a file sent some other way shows in the open list too
  useEffect(() => {
    if (v.note?.startsWith("Sent ")) setSent((n) => n + 1);
  }, [v.note]);
  if (v.panel !== "files" && v.panel !== "clipboard") return null;
  const close = () => v.open(null);
  return (
    <FloatingPanel label={v.panel === "files" ? "Files" : "Clipboard"} onClose={close} className={SIDE} testId="float-panel">
      {v.panel === "files" ? <FilesPanel computer={v.computer} onClose={close} refresh={sent} onSent={v.say} /> : <ClipboardPanel computer={v.computer} mine={v.control.mine} platform={remotePlatform(v.computer, null)} screenOf={v.screenOf} onClose={close} />}
    </FloatingPanel>
  );
}

const KEYS = [["Return", "Enter"], ["Tab", "Tab"], ["Escape", "Escape"], ["Delete", "Backspace"]] as const;

/** Typing for a device with no keyboard of its own on the screen (a phone): words, and the few keys that matter. */
export function KeysRow({ viewer: v }: { viewer: Viewer }) {
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (v.panel !== "keys" || !v.control.mine) return null;
  const act = (action: object) => void api("POST", `/api/computers/${v.computer.id}/act`, { action, ...(v.screenOf ? { agent: v.screenOf } : {}) }).then(() => setError(null), (e) => setError((e as Error).message));
  return (
    <FloatingPanel
      label="Keys"
      onClose={() => v.open(null)}
      as="form"
      className="shrink-0 p-2 flex flex-col gap-2 w-full"
      onSubmit={(e) => {
        e.preventDefault();
        if (!typed) return;
        act({ action: "type", text: typed });
        setTyped("");
      }}
    >
      <div className="flex items-center gap-2">
        <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Type on computer" aria-label="Type on computer" className="flex-1 min-w-0" />
        <Button type="submit" disabled={!typed}>
          Send
        </Button>
      </div>
      <div className="flex items-center gap-2 overflow-x-auto [&>button]:shrink-0">
        {KEYS.map(([label, key]) => (
          <Button key={label} type="button" onClick={() => act({ action: "key", keys: key })}>
            {label}
          </Button>
        ))}
      </div>
      {error && <p className="text-xs text-bad" role="alert">{error}</p>}
    </FloatingPanel>
  );
}
