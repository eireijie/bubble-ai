import type { ReactNode } from "react";
import { goBack, type Route } from "../router";

/** A Back control: the page before this one, or `fallback` when there is none (a deep link). Pass the look through className/children. */
export function BackButton({ fallback, className, label = "Back", children }: { fallback: Route; className?: string; label?: string; children: ReactNode }) {
  return (
    <button type="button" className={className} aria-label={label} onClick={() => goBack(fallback)}>
      {children}
    </button>
  );
}
