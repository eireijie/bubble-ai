import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { Seg } from "../../components/kit.tsx";
import { cx } from "../../components/ui.tsx";
import { go, href, parseRoute, useRoute, type Route } from "../../router.ts";
import { useStore } from "../../store.ts";
import { keep, recall } from "./kept.ts";
import "./vault.css";

/** The Vault: notes, files and passwords as one place, each a page with the same column on the left. */
export type VaultPage = "notes" | "files" | "passwords";

const HOME: Record<VaultPage, Route> = { notes: { view: "vault", path: null }, files: { view: "files", path: null }, passwords: { view: "passwords", itemId: null } };
export const vaultPageOf = (r: Route): VaultPage | null => (r.view === "vault" ? "notes" : r.view === "files" ? "files" : r.view === "passwords" ? "passwords" : null);

/** Guests can't see passwords, so they aren't offered them. */
export const vaultPages = (guest: boolean): (readonly [VaultPage, string])[] => [["notes", "Notes"], ["files", "Files"], ...(guest ? [] : [["passwords", "Passwords"] as const])];

/** Where a page was left this session, else its front. */
export const lastIn = (page: VaultPage): Route => {
  const at = recall<string>(`at:${page}`);
  return at ? parseRoute(at) : HOME[page];
};

/** set while the switch is being moved with the keyboard, so the next page's switch takes the focus */
let byKeys = false;

/** The switch at the top of every page of the Vault. */
export function VaultSwitch({ on, className }: { on: VaultPage; className?: string }) {
  const guest = useStore((s) => s.me?.role === "guest");
  const route = useRoute();
  const box = useRef<HTMLDivElement>(null);
  const at = vaultPageOf(route) === on ? href(route) : null;
  useEffect(() => {
    if (at) keep(`at:${on}`, at);
  }, [at, on]);
  useLayoutEffect(() => {
    if (byKeys) box.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    byKeys = false;
  }, []);
  return (
    <div ref={box} className={cx("vault-switch", className)} onKeyDown={() => (byKeys = true)} onPointerDown={() => (byKeys = false)}>
      <Seg fill label="What to show" value={on} options={vaultPages(guest)} onChange={(p) => p !== on && go(lastIn(p))} />
    </div>
  );
}

/** The left column: the switch, then what the page lists. Phones show it as the page's first screen. */
export function VaultSide({ on, label, foot, className, children }: { on: VaultPage; label: string; /** stays at the bottom */ foot?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <aside aria-label={label} className={cx("vault-side", className)}>
      <VaultSwitch on={on} />
      {children}
      {foot}
    </aside>
  );
}
