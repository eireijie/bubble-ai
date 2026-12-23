import type { ReactNode } from "react";
import { X } from "lucide-react";
// Imported here, not in the lazy CompactChat: this frame must look right even when the hub is
// unreachable and the lazily loaded chat chunk can't be fetched.
import "../views/compact.css";

/**
 * The shell of a compact (pop-out) desktop window: a slim header you drag the window by, with its
 * title, any extra buttons, and Close where the system draws none (Windows and Linux windows here
 * have no frame; the Mac has its own traffic lights). It is eager and has no hooks, so the loading
 * and error screens of a pop-out can sit inside it and the window never ends up undraggable or
 * unclosable.
 */
export function CompactFrame({ title, actions, children }: { title: string; actions?: ReactNode; children?: ReactNode }) {
  const bridge = window.wispDesktop?.chatWindow;
  const mac = window.wispDesktop?.platform === "darwin";
  return (
    <div className="compact-chat h-full flex flex-col bg-panel" data-mac={mac || undefined}>
      <header className="compact-head">
        <span className="compact-title truncate">{title}</span>
        {actions}
        {/* the Mac draws its own close button; Windows and Linux windows here have no frame */}
        {!mac && (
          <button type="button" className="compact-btn" onClick={() => bridge?.close()} aria-label="Close" title="Close">
            <X size={16} strokeWidth={1.8} />
          </button>
        )}
      </header>
      <div className="relative flex-1 min-h-0 flex flex-col">{children}</div>
    </div>
  );
}

/** A screen of the app (loading, error): inside the compact window's frame when this is one, as is otherwise. */
export const inCompactFrame = (compact: boolean, node: ReactNode, title = "Bubble AI") => (compact ? <CompactFrame title={title}>{node}</CompactFrame> : node);
