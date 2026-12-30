import { useLayoutEffect, useRef, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { goReplace, go, type Route } from "../router.ts";
import { useStore } from "../store.ts";
import { useInPopup } from "./SettingsDialog.tsx";
import { PopTop, RoundButton, Seg } from "./kit.tsx";

/**
 * Explore's five places (owner, 2026-12-30: "right now there is too much"). A place with more than one
 * page has them as tabs under its name; every page keeps its own address.
 */
export type Place = "activity" | "agents" | "computers" | "apps";
export type PlaceTab = "all" | "needs" | "working" | "tasks" | "agents" | "teams" | "computers" | "terminals" | "apps" | "mods";

interface TabInfo {
  key: PlaceTab;
  label: string;
  to: Route;
  noGuests?: boolean;
}

export const PLACE_TITLE: Record<Place, string> = { activity: "Activity", agents: "Agents", computers: "Computers", apps: "Apps" };

/** Phones reach Apps from the tab bar, where it's called Marketplace. */
export const appsTitle = (popup: boolean): string => (popup ? PLACE_TITLE.apps : "Marketplace");

const TABS: Record<Place, TabInfo[]> = {
  activity: [
    { key: "all", label: "All", to: { view: "activity" }, noGuests: true },
    { key: "needs", label: "Needs you", to: { view: "dashboard" } },
    { key: "working", label: "Working now", to: { view: "working" }, noGuests: true },
    { key: "tasks", label: "Tasks", to: { view: "tasks" }, noGuests: true },
  ],
  agents: [
    { key: "agents", label: "Agents", to: { view: "agents", agentId: null } },
    { key: "teams", label: "Teams", to: { view: "teams" } },
  ],
  computers: [
    { key: "computers", label: "Computers", to: { view: "computers", computerId: null } },
    { key: "terminals", label: "Terminals", to: { view: "code" }, noGuests: true },
  ],
  apps: [
    { key: "apps", label: "Skills and apps", to: { view: "marketplace", section: null } },
    { key: "mods", label: "Community mods", to: { view: "marketplace", section: "mods" }, noGuests: true },
  ],
};

export const placeTabs = (place: Place, guest: boolean): TabInfo[] => TABS[place].filter((t) => !guest || !t.noGuests);

/** set while the tabs are being moved with the keyboard, so the next page's tabs take the focus */
let byKeys = false;

/** A place's tabs. One page flipped for another leaves no step behind for Back. With one tab there's nothing to pick. */
export function PlaceTabs({ place, on, className }: { place: Place; on: PlaceTab; className?: string }) {
  const guest = useStore((s) => s.me?.role === "guest");
  const popup = !!useInPopup();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (byKeys) box.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    byKeys = false;
  }, []);
  const tabs = placeTabs(place, guest);
  if (tabs.length < 2) return null;
  const open = (key: PlaceTab) => {
    const to = tabs.find((t) => t.key === key)?.to;
    if (!to || key === on) return;
    // phones: Terminals is a page over Computers, which its Back returns to. In a pop-up it takes the pop-up's place
    if (to.view === "code" && !popup) go(to);
    else goReplace(to);
  };
  return (
    <div ref={box} className={className ?? "shrink-0 overflow-x-auto px-5 pb-3 [scrollbar-width:none] max-md:px-3"} onKeyDown={() => (byKeys = true)} onPointerDown={() => (byKeys = false)}>
      <Seg label={PLACE_TITLE[place]} value={on} options={tabs.map((t) => [t.key, t.label] as const)} onChange={open} />
    </div>
  );
}

/** The top of a page in a place: the place's name, what you can do on this page, and the tabs under it. */
export function PlaceTop({ place, on, onBack, children }: { place: Place; on: PlaceTab; onBack?: () => void; children?: ReactNode }) {
  return (
    <>
      <PopTop title={PLACE_TITLE[place]} back={onBack && <RoundButton className="md:hidden!" icon={<ChevronLeft size={20} aria-hidden />} label="Back" onClick={onBack} />}>
        {children}
      </PopTop>
      <PlaceTabs place={place} on={on} />
    </>
  );
}
