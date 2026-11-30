import { useEffect, useState, type ReactNode } from "react";
import { Bell, Blocks, Building2, ChevronRight, Compass, Info, LifeBuoy, ListChecks, ListTodo, LogOut, Monitor, ShieldCheck, SlidersHorizontal, Sparkles, UserRound, Users, X } from "lucide-react";
import "../../round11-settings.css";
import { FEATURE_KEYS } from "@bubble-ai/core";
import { api } from "../../api.ts";
import { useInboxCount, useStore } from "../../store.ts";
import { liveShape } from "../../liveShape.ts";
import { href, type Route } from "../../router.ts";
import { useFeatures } from "../../features.ts";
import { machinesOn, useDevices } from "../../devices.ts";
import { useNoteStatus } from "../../noteStatus.ts";
import { useReadyChecklist } from "../../onboarding.ts";
import { STOPS, TOTAL, seenCount } from "../../tour.ts";
import { initialsOf, modNav } from "../../components/Rail.tsx";
import { isOn, useConnectors } from "../../components/ConnectParts.tsx";
import { BubbleIcon } from "../../components/icons.tsx";
import { PlaceIcon, type PlaceKey } from "../../components/r11Icons.tsx";
import { cx } from "../../components/ui.tsx";
import { useOrgs } from "../../components/OrgSwitcher.tsx";
import { startTour } from "../../components/tour/tourRun.ts";
import { SignOutButton } from "./signout.tsx";
import { FIVE_LABEL, FIVE_ROUTE, fivePages, type Five } from "./map.ts";

const IC = { size: 18, strokeWidth: 1.8 };

/** Each settings page's line icon, and the one line under its name on the Profile. */
export const FIVE_ICON: Record<Five, ReactNode> = {
  you: <UserRound {...IC} />,
  agents: <SlidersHorizontal {...IC} />,
  computers: <Monitor {...IC} />,
  privacy: <ShieldCheck {...IC} />,
  about: <Info {...IC} />,
  learn: <Compass {...IC} />,
  mods: <Blocks {...IC} />,
};
const FIVE_SUB: Record<Five, string> = {
  you: "Name, look, notifications, voice",
  agents: "Defaults, ask before, AI accounts, passwords",
  computers: "Away from home, phone, sizes",
  mods: "Turn extras on and off",
  privacy: "Password, people, memory access, backup",
  about: "Version, updates, hub address",
  learn: "",
};

interface Usage {
  totals: { tokens: number };
  background: { dailyTokens: number | null };
}

/** This week's tokens against the weekly share of the daily limit; null while loading or for guests. */
function useWeekUsage(on: boolean): { pct: number | null; tokens: number } | null {
  const [u, setU] = useState<Usage | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    api<Usage>("GET", "/api/usage?range=7d").then((x) => live && setU(x), () => {});
    return () => {
      live = false;
    };
  }, [on]);
  if (!u) return null;
  const cap = u.background.dailyTokens ? u.background.dailyTokens * 7 : null;
  return { tokens: u.totals.tokens, pct: cap ? Math.min(100, Math.round((u.totals.tokens / cap) * 100)) : null };
}

const compact = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

/** Tasks still open (not done or failed), while the Tasks mod is on; null while loading or off. */
function useOpenTasks(on: boolean): number | null {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    if (!on) return setN(null);
    let live = true;
    api<{ status: string }[]>("GET", "/api/tasks").then((all) => live && setN(all.filter((t) => t.status !== "done" && t.status !== "failed").length), () => {});
    return () => {
      live = false;
    };
  }, [on]);
  return n;
}

/** The desktop app's version number (the web has none of its own). */
function useAppVersion(): string | null {
  const [v, setV] = useState<string | null>(null);
  useEffect(() => {
    window.wispDesktop?.updates?.status().then((s) => s?.current && setV(s.current), () => {});
  }, []);
  return v;
}

/** What the Computers tile says: how many are on, and who is working ("2 on, Luna working"). */
export function computersLine(on: number, working: string[]): string {
  const who = working.length === 0 ? null : working.length === 1 ? `${working[0]} working` : `${working.length} working`;
  return [on > 0 ? `${on} on` : "None on", who].filter(Boolean).join(", ");
}

/** What the Memory tile says: "148 notes, 3 new". */
export function notesLine(notes: number | null, fresh: number): string {
  if (notes == null) return "";
  return `${notes} ${notes === 1 ? "note" : "notes"}${fresh > 0 ? `, ${fresh} new` : ""}`;
}

function Chev() {
  return <ChevronRight size={14} strokeWidth={2} className="shrink-0 text-faint" aria-hidden />;
}

/** One row of a Profile card: a line icon, the name (and one line under it), a value, a chevron. */
function PRow({ icon, label, sub, value, to, onClick, danger, chevron = true }: { icon: ReactNode; label: string; sub?: string; value?: ReactNode; to?: string; onClick?: () => void; danger?: boolean; chevron?: boolean }) {
  const inner = (
    <>
      <span className="pf-ic" aria-hidden>
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {sub && <span className="pf-sub truncate">{sub}</span>}
      </span>
      {(value != null || chevron) && (
        <span className="pf-val">
          {value}
          {chevron && <Chev />}
        </span>
      )}
    </>
  );
  const cls = cx("pf-row", sub && "is-two", danger && "text-bad!");
  if (to)
    return (
      <a href={to} className={cls}>
        {inner}
      </a>
    );
  return (
    <button type="button" onClick={onClick} className={cls}>
      {inner}
    </button>
  );
}

function Card({ cap, children, className }: { cap?: string; children: ReactNode; className?: string }) {
  return (
    <section aria-label={cap} className={className}>
      {cap && <h2 className="pf-cap">{cap}</h2>}
      <div className="pf-card">{children}</div>
    </section>
  );
}

/** One of your three places, with what's going on there. */
function Tile({ place, label, line, dot, to, "data-tour": tour }: { place: PlaceKey; label: string; line: string; dot?: string | null; to: string; "data-tour": string }) {
  return (
    <a href={to} className="pf-tile" data-tour={tour} aria-label={[label, line].filter(Boolean).join(", ")}>
      <span className="flex items-center justify-between" aria-hidden>
        <PlaceIcon place={place} size={22} />
        {dot && <span className="size-2 rounded-full" style={{ background: dot }} />}
      </span>
      <span className="mt-auto min-w-0" aria-hidden>
        <span className="block truncate text-[14px] font-semibold leading-[18px]">{label}</span>
        <span className="block truncate text-[12px] leading-4 text-muted">{line || " "}</span>
      </span>
    </a>
  );
}

/**
 * The Profile (2026-11-28 "Profile holds everything"): the home of everything that isn't a chat. It
 * replaces the sidebar's places row, the More menu and the settings home; every feature keeps one
 * home, and this is where the way to it is. Your name and Edit profile at the top. Then, on the
 * left, your three places (Computers, Memory, Marketplace) with what's going on in each, your agents
 * and their work, the pages mods add, and this week's usage; on the right, the settings search, the
 * six settings pages, Help, your workspace and Sign out. Desktops show it as a two-column pop-up
 * (`wide`); phones as one column in the same order. Guests get only what they can use.
 */
export function ProfileHome({ onClose, search, wide }: { onClose?: () => void; search?: ReactNode; wide?: boolean }) {
  const me = useStore((s) => s.me)!;
  const agents = useStore((s) => s.agents);
  const computers = useStore((s) => s.computers);
  const live = useStore(liveShape);
  const guest = me.role === "guest";
  const features = useFeatures();
  const pages = fivePages(guest, features).filter((p) => p !== "learn");
  const usage = useWeekUsage(!guest);
  const connectors = useConnectors();
  const devices = useDevices(30_000);
  const inbox = useInboxCount();
  const { notes, fresh } = useNoteStatus();
  const ready = useReadyChecklist();
  const learnSeen = useStore((s) => seenCount(s.me?.prefs.learn, STOPS));
  const openTasks = useOpenTasks(!guest && features.tasks);
  const version = useAppVersion();
  const { orgs: allOrgs, current } = useOrgs();
  const orgName = current?.name ?? me.workspace.name;
  const elsewhere = allOrgs.some((o) => o.unread && !o.current && o.id !== me.workspace.id);
  const page = (p: Five) => href({ view: "settings", page: FIVE_ROUTE[p] });
  const to = (r: Route) => href(r);

  const onCount = machinesOn(guest ? [] : devices, computers);
  const working = [...new Set(Object.values(live).map((r) => r.agentId))].map((id) => agents.find((a) => a.id === id)?.name).filter((n): n is string => !!n);
  const connected = connectors?.filter(isOn).length ?? null;
  const deviceCount = devices?.filter((d) => d.mine || d.shared).length ?? 0;
  const modsOn = FEATURE_KEYS.filter((k) => features[k]).length;
  const role = me.role === "owner" ? `Owner of ${orgName}` : me.role === "guest" ? `Guest in ${orgName}` : `Member of ${orgName}`;
  const mods = guest ? [] : modNav(features);
  const pageValue: Partial<Record<Five, ReactNode>> = {
    computers: deviceCount > 0 ? deviceCount : undefined,
    mods: `${modsOn} on`,
    about: version ?? undefined,
  };

  const header = (
    <header className="flex items-center gap-4">
      <span className="pf-me" aria-hidden>
        {initialsOf(me.user.name)}
      </span>
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-[20px] font-[650] leading-6 tracking-[-0.01em]">{me.user.name}</h1>
        {/* a phone has no room for both on one line: the email, then the role under it */}
        {wide ? (
          <div className="truncate text-[13px] leading-[18px] text-muted">{[me.user.email, role].filter(Boolean).join(" · ")}</div>
        ) : (
          [me.user.email, role].filter(Boolean).map((line) => (
            <div key={line} className="truncate text-[13px] leading-[18px] text-muted">
              {line}
            </div>
          ))
        )}
      </div>
      <a href={page("you")} className="pf-pill">
        Edit profile
      </a>
      {onClose && (
        <button type="button" onClick={onClose} aria-label="Close" title="Close (Esc)" className="pf-round">
          <X size={15} strokeWidth={2} />
        </button>
      )}
    </header>
  );

  const places = (
    <div className="grid grid-cols-3 gap-2">
      {!guest && <Tile place="computers" label="Computers" line={computersLine(onCount, working)} dot={onCount > 0 ? "#30d158" : null} to={to({ view: "computers", computerId: null })} data-tour="computers" />}
      <Tile place="memory" label="Memory" line={notesLine(notes, fresh)} dot={fresh > 0 ? "var(--wisp)" : null} to={to({ view: "vault", path: null })} data-tour="vault" />
      {!guest && <Tile place="marketplace" label="Marketplace" line={connected == null ? "" : `${connected} connected`} to={to({ view: "marketplace" })} data-tour="apps" />}
    </div>
  );

  const work = (
    <Card cap="Agents and work">
      <PRow icon={<BubbleIcon {...IC} />} label="All agents" value={agents.length} to={to({ view: "agents", agentId: null })} />
      {!guest && <PRow icon={<Bell {...IC} />} label="Needs you" value={inbox > 0 ? <span className="pf-count">{inbox > 99 ? "99+" : inbox}</span> : undefined} to={to({ view: "dashboard" })} />}
      {!guest && features.tasks && <PRow icon={<ListTodo {...IC} />} label="Tasks" value={openTasks ? `${openTasks} open` : undefined} to={to({ view: "tasks" })} />}
      <PRow icon={<Users {...IC} />} label="Browse teams" onClick={() => useStore.setState({ channelBrowser: { sectionId: null } })} />
      {!guest && ready.started && ready.left > 0 && <PRow icon={<ListChecks {...IC} />} label="Finish setup" value={`${ready.left} left`} to={to({ view: "settings", page: "learn" })} />}
    </Card>
  );

  const fromMods = mods.length > 0 && (
    <Card cap="From your mods">
      {mods.map((m) => (
        <PRow key={m.feature} icon={m.icon(18)} label={m.label} to={to(m.to)} />
      ))}
    </Card>
  );

  const week = !guest && (
    <a href={to({ view: "settings", page: "usage" })} className="pf-usage">
      <span className="flex justify-between gap-3 text-[14px]">
        <span>Usage this week</span>
        <span className="text-[13px] text-muted">{usage == null ? "" : !usage.tokens ? "None yet" : usage.pct != null ? `${usage.pct}%` : `${compact(usage.tokens)} tokens`}</span>
      </span>
      <span className="pf-bar" aria-hidden>
        <span style={{ width: `${usage?.pct ?? 0}%` }} />
      </span>
    </a>
  );

  const settings = (
    <Card cap="Settings">
      {pages.map((p) => (
        <PRow key={p} icon={FIVE_ICON[p]} label={FIVE_LABEL[p]} sub={FIVE_SUB[p]} value={pageValue[p]} to={page(p)} />
      ))}
    </Card>
  );

  const help = (
    <Card cap="Help">
      <PRow icon={<LifeBuoy {...IC} />} label="Help and fixes" to={to({ view: "help" })} />
      {!guest && <PRow icon={<Compass {...IC} />} label="Show me around" value={learnSeen < TOTAL ? `${learnSeen} of ${TOTAL}` : undefined} chevron={false} onClick={() => startTour(learnSeen >= TOTAL ? 0 : undefined)} />}
      <PRow icon={<Sparkles {...IC} />} label="What's new" to={to({ view: "settings", page: "updates", item: "news" })} />
    </Card>
  );

  const account = (
    <div className={cx("pf-card", wide && "mt-auto")}>
      <PRow
        icon={<Building2 {...IC} />}
        label="Workspace"
        value={
          <span className="flex min-w-0 items-center gap-1.5">
            {elsewhere && <span className="size-2 shrink-0 rounded-full bg-badge" role="img" aria-label="New messages in another workspace" />}
            <span className="max-w-[160px] truncate">{orgName}</span>
          </span>
        }
        to={to({ view: "settings", page: "general" })}
      />
      <SignOutButton className="pf-row text-bad!">
        <span className="pf-ic" aria-hidden>
          <LogOut {...IC} />
        </span>
        Sign out
      </SignOutButton>
    </div>
  );

  const searchBox = search && <div>{search}</div>;

  if (wide)
    return (
      <div className="pf flex flex-col gap-[18px]">
        {header}
        <div className="grid grid-cols-2 gap-5">
          <div className="flex min-w-0 flex-col gap-4">
            {places}
            {work}
            {fromMods}
            {week}
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            {searchBox}
            {settings}
            {help}
            {account}
          </div>
        </div>
      </div>
    );
  return (
    <div className="pf mx-auto flex w-full max-w-[520px] flex-col gap-4 pb-6">
      {header}
      {places}
      {work}
      {fromMods}
      {week}
      {searchBox}
      {settings}
      {help}
      {account}
    </div>
  );
}
