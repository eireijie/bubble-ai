import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

/**
 * Tabs like the ones on a person's card in Messages (board "A. Tabs, like Messages", 2026-12-26): a
 * strip of names that scrolls sideways, over pages you can also swipe between. The page beside the
 * open one is drawn a moment later, so a swipe never lands on an empty one; the others aren't there.
 */

const Pages = createContext<{ at: number; near: boolean; id: string }>({ at: 0, near: false, id: "" });

export function ProfileTabs<T extends string>({ tabs, value, onChange, label, covered = false, children }: { tabs: readonly (readonly [T, string])[]; value: T; onChange: (tab: T) => void; label: string; /** a page is open over them: they wait, out of sight */ covered?: boolean; children: ReactNode }) {
  const id = useId();
  const at = Math.max(0, tabs.findIndex(([t]) => t === value));
  const strip = useRef<HTMLDivElement>(null);
  const pages = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setNear(true), 400);
    return () => clearTimeout(t);
  }, []);

  // the open tab sits in the middle of the strip, so the ones on both sides show
  useLayoutEffect(() => {
    const el = strip.current;
    const tab = el?.children[at] as HTMLElement | undefined;
    if (el && tab && !covered) el.scrollLeft = tab.offsetLeft - (el.clientWidth - tab.offsetWidth) / 2;
  }, [at, covered]);
  // the page that shows is the tab's, at once; a swipe has already moved it
  useLayoutEffect(() => {
    const el = pages.current;
    if (!el || covered) return;
    const place = () => {
      if (el.clientWidth && Math.round(el.scrollLeft / el.clientWidth) !== at) el.scrollLeft = at * el.clientWidth;
    };
    place();
    if (typeof ResizeObserver === "undefined") return;
    // a new width moves every page: it stays on this one
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      el.scrollLeft = at * width;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [at, covered]);
  // a mouse wheel moves the strip sideways (React's own wheel handler can't stop the page from moving too)
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  const key = (e: KeyboardEvent, i: number) => {
    const to = e.key === "ArrowRight" ? (i + 1) % tabs.length : e.key === "ArrowLeft" ? (i - 1 + tabs.length) % tabs.length : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    onChange(tabs[to]![0]);
    (strip.current?.children[to] as HTMLElement | undefined)?.focus({ preventScroll: true });
  };
  return (
    <Pages.Provider value={{ at, near, id }}>
      <div className="pt" hidden={covered}>
        <div ref={strip} role="tablist" aria-label={label} className="pt-strip">
          {tabs.map(([t, name], i) => (
            <button key={t} type="button" role="tab" id={`${id}t${i}`} aria-selected={i === at} aria-controls={`${id}p${i}`} tabIndex={i === at ? 0 : -1} onClick={() => i !== at && onChange(t)} onKeyDown={(e) => key(e, i)}>
              {name}
            </button>
          ))}
        </div>
        <div
          ref={pages}
          className="pt-pages"
          onScroll={(e) => {
            const el = e.currentTarget;
            if (e.target !== el || !el.clientWidth || covered) return;
            const i = Math.round(el.scrollLeft / el.clientWidth);
            if (i !== at && tabs[i]) onChange(tabs[i]![0]);
          }}
        >
          {children}
        </div>
      </div>
    </Pages.Provider>
  );
}

/** One tab's page. `keep`: it stays there out of sight, so what was typed in it is kept. */
export function TabPage({ index, keep = false, children }: { index: number; keep?: boolean; children: ReactNode }) {
  const { at, near, id } = useContext(Pages);
  const on = index === at;
  return (
    <div role="tabpanel" id={`${id}p${index}`} aria-labelledby={`${id}t${index}`} inert={!on} className="pt-page">
      {(on || keep || (near && Math.abs(index - at) === 1)) && children}
    </div>
  );
}
