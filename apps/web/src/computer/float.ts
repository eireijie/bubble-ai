/** Floating an agent's computer in a small window of its own, in the desktop app (chat-windows' neighbour, computer-windows.cjs). A browser has no such window, so there's no button for it there. */
import { useState } from "react";
import type { Viewer } from "./useViewer.tsx";
import { shownElsewhere } from "./useControl.ts";

export interface FloatToggle {
  label: string;
  onSelect(): void;
}

/** What the bar's float button does here; `leave` closes this view once the window shows it, with control going along. Null: no such window here. */
export function useFloat(v: Viewer, leave?: () => void): FloatToggle | null {
  const [asking, setAsking] = useState(false);
  const bridge = typeof window === "undefined" ? undefined : window.wispDesktop?.computerWindow;
  if (!bridge || !v.state.shows) return null;
  return {
    label: "Float on top",
    onSelect: () => {
      if (asking) return;
      setAsking(true);
      const held = v.control.mine;
      void bridge
        .open({ computerId: v.computer.id, agentId: v.agent?.id ?? null })
        // it closes here only once it's there, so control never drops in between
        .then(async (opened) => opened && (await shownElsewhere(v.computer.id, held)) && leave?.())
        .catch(() => {})
        .finally(() => setAsking(false));
    },
  };
}
