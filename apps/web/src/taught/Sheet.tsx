import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { Modal, cx } from "../components/ui.tsx";

/** The app's dialog (a sheet on phones), appearing at once, with the board's surface and title. */
export function Sheet({ title, width = "narrow", onClose, children }: { title: string; width?: "narrow" | "wide"; onClose(): void; children: ReactNode }) {
  return (
    <Modal title={title} label={title} headerless still onClose={onClose} className={cx("tt-sheet", width === "wide" ? "is-wide" : "is-narrow")}>
      <h2>{title}</h2>
      {children}
    </Modal>
  );
}

/** The field to type in first: after the dialog has taken the keyboard for itself. Not on a touch screen, where it'd cover the page with a keyboard. */
export function useFirstFocus(ref: RefObject<HTMLElement | null>, selector = "input, textarea, select") {
  const done = useRef(false);
  useEffect(() => {
    if (done.current || window.matchMedia?.("(hover: none), (pointer: coarse)").matches) return;
    const timer = setTimeout(() => {
      done.current = true;
      // the first one that can be seen (not one folded away)
      [...(ref.current?.querySelectorAll<HTMLElement>(selector) ?? [])].find((el) => el.getClientRects().length > 0)?.focus();
    }, 0);
    return () => clearTimeout(timer);
  }, [ref, selector]);
}
