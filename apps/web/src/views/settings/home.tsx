import { useState, type ReactNode } from "react";
import { Building2, ChevronRight, Compass, Info, LogOut, Monitor, ShieldCheck, SlidersHorizontal, UserRound, X } from "lucide-react";
import "../../round11-settings.css";
import { useStore } from "../../store.ts";
import { href } from "../../router.ts";
import { useFeatures } from "../../features.ts";
import { useDevices } from "../../devices.ts";
import { YourPhotoButton } from "../../components/personFace.tsx";
import { cx } from "../../components/ui.tsx";
import { useOrgs } from "../../components/OrgSwitcher.tsx";
import { SignOutButton } from "./signout.tsx";
import { FIVE_LABEL, FIVE_ROUTE, fivePages, type Five } from "./map.ts";

const IC = { size: 18, strokeWidth: 1.8 };

/** Each settings page's line icon. */
export const FIVE_ICON: Record<Five, ReactNode> = {
  you: <UserRound {...IC} />,
  agents: <SlidersHorizontal {...IC} />,
  computers: <Monitor {...IC} />,
  privacy: <ShieldCheck {...IC} />,
  about: <Info {...IC} />,
  learn: <Compass {...IC} />,
};

/** One row: a line icon, the name, a value, a chevron. */
function PRow({ icon, label, value, to }: { icon: ReactNode; label: string; value?: ReactNode; to: string }) {
  return (
    <a href={to} className="pf-row">
      <span className="pf-ic" aria-hidden>
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="pf-val">
        {value}
        <ChevronRight size={14} strokeWidth={2} className="shrink-0 text-faint" aria-hidden />
      </span>
    </a>
  );
}

/**
 * Behind your picture: your settings and nothing else (owner, 2026-12-24: "it should just be
 * settings, the explore should have all the other pages"). Your photo (a click changes it), name and
 * email; the settings search; the settings pages; your workspace and Sign out. Every other page is in
 * Explore (components/ExploreMenu.tsx). Desktops show it as a 460px pop-up, phones as a page. Guests
 * get only what they can use.
 */
export function ProfileHome({ onClose, search }: { onClose?: () => void; search?: ReactNode }) {
  const me = useStore((s) => s.me)!;
  const guest = me.role === "guest";
  const pages = fivePages(guest, useFeatures()).filter((p) => p !== "learn");
  const devices = useDevices(30_000);
  const { orgs, current } = useOrgs();
  const elsewhere = orgs.some((o) => o.unread && !o.current && o.id !== me.workspace.id);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const deviceCount = devices?.filter((d) => d.mine || d.shared).length ?? 0;

  return (
    <div className="pf mx-auto flex w-full max-w-[520px] flex-col gap-4">
      <header className="flex items-center gap-3.5">
        <YourPhotoButton className="pf-me" onError={setPhotoError} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[18px] font-[650] leading-[23px] tracking-[-0.01em]">{me.user.name}</h1>
          <div className={cx("truncate text-[13px] leading-[18px]", photoError ? "text-bad" : "text-muted")} role={photoError ? "alert" : undefined}>
            {photoError ?? me.user.email}
          </div>
        </div>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close" title="Close (Esc)" className="pf-round">
            <X size={15} strokeWidth={2} />
          </button>
        )}
      </header>
      {search}
      <section aria-label="Settings" className="pf-card">
        {pages.map((p) => (
          <PRow key={p} icon={FIVE_ICON[p]} label={FIVE_LABEL[p]} value={p === "computers" && deviceCount > 0 ? deviceCount : undefined} to={href({ view: "settings", page: FIVE_ROUTE[p] })} />
        ))}
      </section>
      <section aria-label="Workspace" className="pf-card">
        <PRow
          icon={<Building2 {...IC} />}
          label="Workspace"
          value={
            <span className="flex min-w-0 items-center gap-1.5">
              {elsewhere && <span className="size-2 shrink-0 rounded-full bg-badge" role="img" aria-label="New messages in another workspace" />}
              <span className="max-w-[160px] truncate">{current?.name ?? me.workspace.name}</span>
            </span>
          }
          to={href({ view: "settings", page: "general" })}
        />
        <SignOutButton className="pf-row text-bad!">
          <span className="pf-ic" aria-hidden>
            <LogOut {...IC} />
          </span>
          Sign out
        </SignOutButton>
      </section>
    </div>
  );
}
