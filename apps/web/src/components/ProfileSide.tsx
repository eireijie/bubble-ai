import { useEffect, useRef, type ReactNode } from "react";
import { closePopup } from "../router.ts";
import { topOverlay } from "../overlays.ts";
import { escapeCloses } from "./SettingsDialog.tsx";
import "../views/agent-settings.css";

/**
 * An agent's profile on desktops (board Profile, 2026-12-23): a panel docked to the right edge, up to
 * 440px wide, in the sidebar's tint, that pushes the chat narrower. It opens and closes at once; Escape
 * closes it when nothing sits on top of it and you aren't typing in the chat. Narrow windows lay it over
 * the chat instead (index.css), and so does any page that isn't a chat (`over`: the Vault has columns of its own).
 * `under`: the agent's settings are open over it, so it only shows.
 */
export function ProfileSide({ closing, under = false, over = false, label, children }: { closing: boolean; under?: boolean; over?: boolean; label: string; children: ReactNode }) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (closing || under) return;
    const key = (e: KeyboardEvent) => {
      if (topOverlay() && topOverlay() !== "help") return;
      if (document.querySelector('[role="menu"], [role="listbox"], [aria-modal="true"]')) return;
      const t = e.target as HTMLElement | null;
      // Escape in the chat's message box is the chat's own; on a button there (the name that opened this) it closes the panel
      if (t && !panel.current?.contains(t) && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (!escapeCloses(e, false)) return;
      e.preventDefault();
      closePopup();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [closing, under]);
  return (
    <aside ref={panel} aria-label={label} data-closing={closing || undefined} inert={closing || under} data-over={over || undefined} className="profile-side">
      <div className="profile-side-inner">{children}</div>
    </aside>
  );
}
