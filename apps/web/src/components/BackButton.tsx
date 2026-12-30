import type { ReactNode } from "react";
import { goBack, type Route } from "../router";

/** A Back control: to `fallback`, the page this one belongs to, when it was opened from there, else to the last chat or home (router.ts). Pass the look through className/children. */
export function BackButton({ fallback, className, label = "Back", children }: { fallback: Route; className?: string; label?: string; children: ReactNode }) {
  return (
    <button type="button" className={className} aria-label={label} onClick={() => goBack(fallback)}>
      {children}
    </button>
  );
}
