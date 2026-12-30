import type { ReactNode } from "react";
import { X } from "lucide-react";
// Imported here, not in the lazy CompactChat: this frame must look right even when the hub is
// unreachable and the lazily loaded chat chunk can't be fetched.
import "../views/compact.css";

/**
 * The shell of a compact (pop-out) desktop window: one header you drag the window by (the chat's
 * name, or `who` in its place; any extra buttons; Close), then what it holds. The window has no frame
 * of its own on any system. It is eager and has no hooks, so the loading and error screens of a
 * pop-out can sit inside it and the window never ends up undraggable or unclosable.
 */
export function CompactFrame({ title, who, actions, children }: { title: string; /** the chat's switcher, in place of its title */ who?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  const bridge = window.wispDesktop?.chatWindow;
  return (
    <div className="compact-chat h-full flex flex-col bg-panel">
      <header className="compact-head">
        {who ?? <span className="compact-title truncate">{title}</span>}
        <span className="compact-gap" />
        {actions}
        <button type="button" className="compact-btn" onClick={() => bridge?.close()} aria-label="Close" title="Close">
          <X size={15} strokeWidth={1.8} />
        </button>
      </header>
      <div className="relative flex-1 min-h-0 flex flex-col">{children}</div>
    </div>
  );
}

/** A screen of the app (loading, error): inside the compact window's frame when this is one, as is otherwise. */
export const inCompactFrame = (compact: boolean, node: ReactNode, title = "Bubble AI") => (compact ? <CompactFrame title={title}>{node}</CompactFrame> : node);
