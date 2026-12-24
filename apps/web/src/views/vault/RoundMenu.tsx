import { useEffect, useRef, type ComponentProps, type ReactNode, type RefObject } from "react";
import { RoundButton } from "../../components/kit.tsx";
import { Menu } from "../../components/ui.tsx";

/**
 * The shared Menu is drawn on the page itself, so Tab from its button doesn't reach it: opening it
 * moves to its first choice, the arrows move between choices, and closing it goes back to the button.
 */
export function MenuKeys({ open, from }: { open: boolean; /** what holds the button */ from: RefObject<HTMLElement | null> }) {
  useEffect(() => {
    if (!open) return;
    const items = () => [...document.querySelectorAll<HTMLElement>('[role="menu"]:not([data-closing]) [role^="menuitem"]')];
    // the menu measures itself before it shows
    const first = setTimeout(() => items()[0]?.focus(), 30);
    const move = (e: KeyboardEvent) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const all = items();
      const at = all.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      all[(at + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
    };
    window.addEventListener("keydown", move);
    return () => {
      clearTimeout(first);
      window.removeEventListener("keydown", move);
      const at = document.activeElement;
      if (!at || at === document.body || at.closest('[role="menu"]')) from.current?.querySelector("button")?.focus({ preventScroll: true });
    };
  }, [open, from]);
  return null;
}

/** A round button that opens a menu. `dot`: something in the menu is waiting. */
export function RoundMenu({ icon, label, items, size, dot }: { icon: ReactNode; label: string; items: ComponentProps<typeof Menu>["items"]; size?: 32 | 34; dot?: string | null }) {
  const box = useRef<HTMLSpanElement>(null);
  return (
    <span ref={box} className="relative inline-flex">
      <Menu
        align="right"
        items={items}
        trigger={(open, toggle) => (
          <>
            <RoundButton icon={icon} label={dot ? `${label}, ${dot}` : label} title={label} size={size} aria-haspopup="menu" aria-expanded={open} onClick={toggle} />
            <MenuKeys open={open} from={box} />
          </>
        )}
      />
      {dot && <span aria-hidden className="pointer-events-none absolute right-0 top-0 size-2.5 rounded-full border-2 border-panel bg-(--wisp-strong)" />}
    </span>
  );
}
