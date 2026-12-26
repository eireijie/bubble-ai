import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Activity, Folder, KeyRound, Apple, Brain, Compass, ChevronsUpDown, FolderPlus, HardDrive, ListChecks, MessageSquarePlus, Monitor, Package, PanelLeftOpen, Puzzle, Search, Settings, SquareTerminal, Users } from "lucide-react";
import { PlusLine } from "./r11Icons.tsx";
import { BubbleIcon } from "./icons.tsx";
import type { FeatureKey, Section } from "@bubble-ai/core";
import { useStore, useInboxCount, usePrefs } from "../store.ts";
import { liveShape } from "../liveShape.ts";
import { machinesOn, useDevices } from "../devices.ts";
import { go, href, type Route } from "../router.ts";
import { openDm } from "../openDm.ts";
import { useOrgs } from "./OrgSwitcher.tsx";
import { Menu, cx } from "./ui.tsx";
import { PersonFace } from "./personFace.tsx";
import { ChatAvatar, UnreadDot, chatPreviewLine, startNewAgent, type Chat, type PreviewLine } from "./ChatList.tsx";
import { BLUE_DOT, RailChatMenu, SideList, newSideSection, useSideLayout } from "./SideList.tsx";
import { placeChats } from "../sidebarLayout.ts";
import { SIDEBAR, SIDEBAR_CLOSE_MS, SIDEBAR_EASE, SIDEBAR_OPEN_MS, SIDEBAR_TOGGLE, dragWidth, loadSidebar, saveSidebar, settle, stepWidth, type SidebarState } from "../sidebarWidth.ts";

/** Where the Chats item goes, and what desktops open on: the chat you were last in, kept on this device. */
const LAST_CHAT_KEY = "bubble.last-chat";
let lastChat: string | null = null;
export function rememberChat(id: string | null) {
  if (!id || id === lastChat) return;
  lastChat = id;
  try {
    localStorage.setItem(LAST_CHAT_KEY, id);
  } catch {}
}
function keptChat(): string | null {
  if (lastChat) return lastChat;
  try {
    return localStorage.getItem(LAST_CHAT_KEY);
  } catch {
    return null;
  }
}
export function chatsTarget(): string {
  const id = homeChat(useStore.getState().channels, false);
  return id ? href({ view: "chat", channelId: id, threadId: null }) : href({ view: "chats" });
}

/**
 * The chat desktops open on (#/): the one you were last in when it's still there, else (with
 * `newest`) the chat or team with the newest message. Null when there is none.
 */
export function homeChat(channels: { id: string; kind: string; joined?: boolean; archivedAt?: string | null; last?: { at: string } | null; createdAt: string }[], newest = true): string | null {
  const kept = keptChat();
  const open = (c: (typeof channels)[number]) => !c.archivedAt && (c.kind !== "channel" || c.joined);
  if (kept && channels.some((c) => c.id === kept && open(c))) return kept;
  if (!newest) return null;
  let best: { id: string; at: number } | null = null;
  for (const c of channels) {
    if (!open(c)) continue;
    const at = Date.parse(c.last?.at ?? c.createdAt);
    if (!best || at > best.at) best = { id: c.id, at };
  }
  return best?.id ?? null;
}

export { initialsOf } from "./personFace.tsx";

/** Phones: your picture (or initials) on a glass circle, at the top of the chats. They open the Profile. */
export function UserAvatarButton({ size = 44 }: { size?: number }) {
  const me = useStore((s) => s.me)!;
  const { orgs } = useOrgs();
  const elsewhere = orgs.some((o) => o.unread && !o.current && o.id !== me.workspace.id);
  return (
    <a href={href({ view: "you" })} aria-label="Your profile and settings" title="Your profile and settings" data-tour="you" className="lg grid shrink-0 place-items-center rounded-full font-semibold" style={{ width: size, height: size, fontSize: 13 }}>
      <PersonFace name={me.user.name} photo={me.user.photo} size={size} />
      {elsewhere && <span className="absolute right-0 bottom-0 z-[2] size-3 rounded-full bg-badge border-2 border-app" aria-label="New messages in another workspace" />}
    </a>
  );
}

/** A row of the wide sidebar (60px, a big wisp, a rounded tile when it's the open one), and its square on the rail. Hover eases in; a press gives a little. */
const ITEM = "relative flex h-[60px] w-full items-center gap-3 rounded-[12px] px-2 text-left text-[16px] outline-none transition-[background-color,transform] duration-150 ease-out active:scale-[0.985] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40";
// the narrow rail (100px): a 56px agent in a 64px highlight leaves 18px either side, like the 20px around the window buttons
const TILE = "relative grid size-[64px] place-items-center rounded-[16px] outline-none transition-[background-color,transform] duration-150 ease-out active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40";

/** A small violet dot that breathes while an agent is working. */
function WorkDot({ corner }: { corner?: boolean }) {
  return <span aria-hidden className={cx("side-pulse shrink-0 rounded-full bg-wisp", corner ? "absolute bottom-[4px] right-[4px] size-[7px] box-content border-2 border-sidebar" : "size-[6px]")} />;
}

function useSideChats(): Chat[] {
  const channels = useStore((s) => s.channels);
  const agents = useStore((s) => s.agents);
  return useMemo(() => {
    const out: Chat[] = [];
    for (const a of agents) {
      const dm = channels.find((c) => c.kind === "dm" && c.name.endsWith(`:${a.id}`));
      out.push({ key: `a:${a.id}`, kind: "dm", channel: dm ?? null, agent: a, name: a.name, at: dm?.last ? Date.parse(dm.last.at) : 0, unread: dm?.unread ?? 0, pinned: !!dm?.starred, muted: dm?.notify === "mute", sectionId: dm?.sectionId ?? null });
    }
    for (const c of channels) {
      if (c.kind !== "channel" || !c.joined || c.archivedAt) continue;
      out.push({ key: `c:${c.id}`, kind: "team", channel: c, agent: null, name: c.name, at: Date.parse(c.last?.at ?? c.createdAt), unread: c.unread, pinned: c.starred, muted: c.notify === "mute", sectionId: c.sectionId });
    }
    return out.sort((x, y) => y.at - x.at || x.name.localeCompare(y.name));
  }, [channels, agents]);
}

/** One group of the sidebar. `plain` has no header; `section` is one the person made. */
export interface SideGroup {
  id: string;
  label: string;
  chats: Chat[];
  plain?: boolean;
  section?: Section;
}

/**
 * The sidebar's groups: Pinned, then every agent and team that's in no section as one list with
 * no header (newest first, the order the chats come in), then the person's own sections. A
 * section shows once it exists, even empty; Pinned and the plain list only when they hold something.
 */
export function sidebarGroups(chats: Chat[], sections: Section[]): SideGroup[] {
  const ids = new Set(sections.map((s) => s.id));
  const groups: SideGroup[] = [
    { id: "pinned", label: "Pinned", chats: chats.filter((c) => c.pinned) },
    { id: "chats", label: "Agents and teams", plain: true, chats: chats.filter((c) => !c.pinned && (!c.sectionId || !ids.has(c.sectionId))) },
    ...sections.map((s) => ({ id: s.id, label: s.name, section: s, chats: chats.filter((c) => !c.pinned && c.sectionId === s.id) })),
  ];
  return groups.filter((g) => !!g.section || g.chats.length > 0);
}

const NO_LINE: PreviewLine = { text: "", working: false };

/** The same line under a name: a row whose words didn't change keeps the line object it had. */
const sameLine = (a: PreviewLine | undefined, b: PreviewLine): a is PreviewLine => !!a && a.text === b.text && a.working === b.working && !a.needs === !b.needs && !a.icon && !b.icon;

/** A chat in the sidebar. It renders again only when its own chat or its line changes, not on every step of dragging the sidebar's edge. */
const SideRow = memo(function SideRow({ chat, chats, wide, active, activeId, line, onNewSection }: { chat: Chat; chats: readonly Chat[]; wide: boolean; active: boolean; activeId: string | null; line: PreviewLine; onNewSection: () => void }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const unread = chat.unread > 0;
  const label = `${chat.name}${unread ? `, ${chat.unread} unread` : ""}${line.working ? ", working" : ""}${line.needs ? ", needs you" : ""}`;
  // one blue dot (round 4): it needs you, or there's something unread
  const dot = !!line.needs || unread;
  const cls = cx(wide ? ITEM : TILE, active ? "bg-side-active" : "hover:bg-side-hover");
  const inner = (
    <>
      {wide && (dot ? <UnreadDot chat={chat} className="side-dot" blue={BLUE_DOT} size={9} /> : <span aria-hidden className="side-dot" />)}
      {/* agents and teams at one size: every bubble shape fills its box (Bubble.tsx) */}
      <span className={cx("relative grid shrink-0 place-items-center", wide ? "size-[46px]" : "size-[56px]")}>
        <ChatAvatar chat={chat} size={wide ? 46 : 56} />
        {!wide && dot && <UnreadDot chat={chat} className="side-tile-dot" blue={BLUE_DOT} />}
      </span>
      {wide && (
        <span className={cx("flex min-w-0 flex-1 flex-col", chat.muted && "opacity-60")}>
          <span className="truncate font-medium leading-[22px] text-ink">{chat.name}</span>
          {line.text && (
            <span className={cx("flex min-w-0 items-center gap-1.5 text-[15px] leading-[21px]", line.working ? "text-wisp-strong" : "text-muted")}>
              {line.working && <WorkDot />}
              {line.icon && <span className="inline-flex shrink-0">{line.icon}</span>}
              <span className={cx("truncate", line.working && "shimmer-text")}>{line.text}</span>
            </span>
          )}
        </span>
      )}
      {!wide && line.working && <WorkDot corner />}
    </>
  );
  const url = chat.channel ? href({ view: "chat", channelId: chat.channel.id, threadId: null }) : undefined;
  return (
    // right-click: the same menu as the wide sidebar, Pin and Unpin included (round 16)
    <div onContextMenu={(e) => (e.preventDefault(), setMenu({ x: e.clientX, y: e.clientY }))}>
      {url ? (
        <a href={url} aria-label={label} title={wide ? undefined : label} aria-current={active ? "page" : undefined} data-bub-host="" className={cls}>{inner}</a>
      ) : (
        <button type="button" onClick={() => chat.agent && void openDm(chat.agent.id)} aria-label={label} title={wide ? undefined : label} data-bub-host="" className={cls}>{inner}</button>
      )}
      {menu && <RailChatMenu chats={chats} chat={chat} at={menu} active={activeId} line={line} onClose={() => setMenu(null)} onNewFolder={onNewSection} />}
    </div>
  );
});

/** The line under your name at the foot of the sidebar: what's on and what waits, the parts that are zero left out. */
export function youStatus(computersOn: number, needs: number): string {
  return [computersOn > 0 && `${computersOn} ${computersOn === 1 ? "computer" : "computers"} on`, needs > 0 && `${needs > 99 ? "99+" : needs} ${needs === 1 ? "needs" : "need"} you`].filter(Boolean).join(" · ");
}

/**
 * Where ⌘1 to ⌘5 go (the desktop's Go menu answers the same keys): Computers, Memory, Marketplace,
 * Tasks (its Marketplace page until it's added) and Code (only once it's added). Null when that one
 * isn't there; guests get Memory alone.
 */
export function shortcutTarget(n: number, o: { guest: boolean; tasks: boolean; code: boolean }): string | null {
  const targets: (string | false)[] = [
    !o.guest && href({ view: "computers", computerId: null }),
    href({ view: "vault", path: null }),
    !o.guest && href({ view: "marketplace" }),
    !o.guest && href(o.tasks ? { view: "tasks" } : { view: "marketplace", app: "m:tasks" }),
    !o.guest && o.code && href({ view: "code" }),
  ];
  return targets[n - 1] || null;
}

function useMedia(query: string, fallback: boolean): boolean {
  const [on, setOn] = useState(() => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(query).matches : fallback));
  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia(query);
    const change = () => setOn(mq.matches);
    change();
    mq.addEventListener("change", change);
    return () => mq.removeEventListener("change", change);
  }, [query]);
  return on;
}

/**
 * The desktop sidebar (2026-11-28 "Profile holds everything", sidebar B): only your agents and
 * teams, like a contacts list, always docked beside the page, with + at the top right and you at
 * the foot. You is a strip of clear glass the chats scroll under; it opens the Profile, which holds
 * every other place and setting. Drag its edge to make it wider or narrower and it stays there;
 * pulled narrow it snaps to a rail of bubbles, whose foot has a button to open it again and your
 * initials. ⌘\ collapses and expands it, a double-click on the edge resets it, and the width is
 * remembered on this device.
 */
export function Rail({ route, popup = null }: { route: Route; /** the pop-up open over the page, if any: the Profile shows as open */ popup?: Route | null }) {
  const me = useStore((s) => s.me)!;
  const computers = useStore((s) => s.computers);
  const agents = useStore((s) => s.agents);
  const people = useStore((s) => s.members);
  const approvals = useStore((s) => s.approvals);
  // who is working where, not the words: a run streaming its reply doesn't redraw the sidebar; only
  // a run starting, changing tools or ending does (liveShape.ts)
  const live = useStore(liveShape);
  const inbox = useInboxCount();
  const prefs = usePrefs();
  const { orgs } = useOrgs();
  const isGuest = me.role === "guest";
  const chats = useSideChats();
  const devices = useDevices(15_000);
  // what's open: the pop-up when there is one, else the page
  const open = popup ?? route;

  const [side, setSide] = useState<SidebarState>(loadSidebar);
  const roomy = useMedia(`(min-width: ${SIDEBAR.roomy}px)`, true);
  // a small window shows the rail; opening it by hand keeps it open until the window has room again
  const [peek, setPeek] = useState(false);
  useEffect(() => {
    if (roomy) setPeek(false);
  }, [roomy]);
  const [drag, setDrag] = useState<number | null>(null);
  const [snapping, setSnapping] = useState(false);
  const dragRef = useRef<{ left: number; width: number; moved: boolean } | null>(null);
  const navRef = useRef<HTMLElement>(null);

  useEffect(() => saveSidebar(side), [side]);

  const resting = roomy ? (side.collapsed ? SIDEBAR.rail : side.width) : peek ? side.width : SIDEBAR.rail;
  const width = drag ?? resting;
  const wide = width > SIDEBAR.rail;

  const toggle = () => {
    if (!roomy) setPeek((p) => !p);
    else setSide((s) => ({ ...s, collapsed: !s.collapsed }));
  };
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || (e.key !== "\\" && e.code !== "Backslash")) return;
      e.preventDefault();
      toggleRef.current();
    };
    const asked = () => toggleRef.current();
    window.addEventListener("keydown", key);
    window.addEventListener(SIDEBAR_TOGGLE, asked);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener(SIDEBAR_TOGGLE, asked);
    };
  }, []);

  const snapTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(snapTimer.current), []);
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    dragRef.current = { left: navRef.current?.getBoundingClientRect().left ?? 0, width, moved: false };
    document.body.classList.add("side-resizing");
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const next = dragWidth(e.clientX - d.left);
    if (!d.moved && next === d.width) return;
    const was = drag ?? d.width;
    d.moved = true;
    // crossing into or out of the rail animates; following the pointer doesn't
    if ((was <= SIDEBAR.rail) !== (next <= SIDEBAR.rail)) {
      setSnapping(true);
      clearTimeout(snapTimer.current);
      snapTimer.current = setTimeout(() => setSnapping(false), SIDEBAR_OPEN_MS + 20);
    }
    setDrag(next);
  };
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    document.body.classList.remove("side-resizing");
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    if (d.moved && drag != null) {
      const next = settle(side, drag);
      setSide(next);
      if (!roomy) setPeek(!next.collapsed);
    }
    setDrag(null);
  };
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const next = stepWidth(roomy || peek ? side : { ...side, collapsed: true }, e.key === "ArrowLeft" ? -1 : 1);
      setSide(next);
      if (!roomy) setPeek(!next.collapsed);
    } else if (e.key === "Enter") {
      e.preventDefault();
      toggle();
    }
  };
  const reset = () => {
    setSide({ width: SIDEBAR.default, collapsed: false });
    if (!roomy) setPeek(true);
  };

  const transition = drag != null && !snapping ? "none" : `width ${wide ? SIDEBAR_OPEN_MS : SIDEBAR_CLOSE_MS}ms ${SIDEBAR_EASE}`;

  const active = route.view === "chat" ? route.channelId : null;
  // the rail: pins first, a hairline, then everyone else (no headers)
  const [layout] = useSideLayout(chats);
  const { railChats, railPins } = useMemo(() => {
    const placed = placeChats(layout, chats);
    const byKey = new Map(chats.map((c) => [c.key, c]));
    const pick = (keys: string[]) => keys.map((k) => byKey.get(k)!).filter(Boolean);
    const pins = pick(placed.pins);
    return { railPins: pins.length, railChats: [...pins, ...pick(placed.sections.flatMap((s) => s.keys))] };
  }, [layout, chats]);
  const setWide = () => (roomy ? setSide((s) => ({ ...s, collapsed: false })) : setPeek(true));
  // the line under each name: the same words as the phone's list. A line that reads the same keeps
  // its object, so one agent starting to work redraws its own row, not every row
  const hadLines = useRef(new Map<string, PreviewLine>());
  const lines = useMemo(() => {
    const ctx = { meId: me.user.id, agents, members: people, approvals, clock: prefs.clock };
    const had = hadLines.current;
    return (hadLines.current = new Map(
      chats.map((c) => {
        const line = chatPreviewLine(c, live, ctx);
        const was = had.get(c.key);
        return [c.key, sameLine(was, line) ? was : line];
      }),
    ));
  }, [chats, live, agents, people, approvals, me.user.id, prefs.clock]);
  const elsewhere = orgs.some((o) => o.unread && !o.current && o.id !== me.workspace.id);

  const icon = { size: 18, strokeWidth: 1.8 };
  const startFolder = () => (wide ? newSideSection() : (setWide(), setTimeout(newSideSection, SIDEBAR_OPEN_MS)));
  // + (round 11): a new agent, team or chat, a folder, and browsing teams
  const addItems = [
    ...(!isGuest ? [{ label: "New agent", icon: <BubbleIcon {...icon} />, onSelect: startNewAgent }] : []),
    ...(!isGuest ? [{ label: "New team", icon: <Users {...icon} />, onSelect: () => useStore.setState({ channelBrowser: { sectionId: null, create: true } }) }] : []),
    { label: "New chat", icon: <MessageSquarePlus {...icon} />, onSelect: () => useStore.setState({ newChatOpen: true }) },
    ...(!isGuest ? [{ label: "New folder", icon: <FolderPlus {...icon} />, onSelect: startFolder }] : []),
    "divider" as const,
    { label: "Teams", icon: <Search {...icon} />, onSelect: () => useStore.setState({ channelBrowser: { sectionId: null } }) },
  ];

  const initials = <PersonFace name={me.user.name} photo={me.user.photo} size={wide ? 34 : 40} />;
  const plus = (size: 32 | 40) => (
    <Menu
      up={false}
      align={size === 32 ? "right" : "left"}
      items={addItems}
      trigger={(isOpen, t) => (
        <button type="button" data-tour="new" onClick={t} aria-expanded={isOpen} aria-haspopup="menu" aria-label="New agent, team or chat" title="New" className={cx("lg grid shrink-0 place-items-center rounded-full", size === 32 ? "s32 size-8" : "size-10")}>
          <PlusLine size={16} />
        </button>
      )}
    />
  );

  const mi = { size: 16, strokeWidth: 1.8 };
  const explore = (compact = false) => (
    <Menu align="left" items={[
      { label: "Memory", icon: <Brain {...mi} />, onSelect: () => go({ view: "vault", path: null }) },
      { label: "Files", icon: <Folder {...mi} />, onSelect: () => go({ view: "files" as const, path: null }) },
      ...(!isGuest ? [{ label: "Passwords", icon: <KeyRound {...mi} />, onSelect: () => go({ view: "passwords" as const, itemId: null }) }] : []),
      ...(!isGuest ? [{ label: "Computers", icon: <Monitor {...mi} />, onSelect: () => go({ view: "computers" as const, computerId: null }) }] : []),
      { label: "Skills & apps", icon: <Puzzle {...mi} />, onSelect: () => go({ view: "marketplace", section: null }) },
      ...(!isGuest ? [{ label: "Community mods", icon: <Package {...mi} />, onSelect: () => go({ view: "marketplace" as const, section: "mods" as const }) }] : []),
      "divider",
      ...(!isGuest ? [
        { label: "Working now", icon: <Activity {...mi} />, onSelect: () => go({ view: "working" as const }) },
        { label: "Tasks", icon: <ListChecks {...mi} />, onSelect: () => go({ view: "tasks" as const }) },
        { label: "Terminals", icon: <SquareTerminal {...mi} />, onSelect: () => go({ view: "code" as const }) },
      ] : []),
      { label: "Settings", icon: <Settings {...mi} />, onSelect: () => go({ view: "settings", page: null }) },
    ]} trigger={(isOpen, toggle) => (
      <button type="button" onClick={toggle} aria-expanded={isOpen} aria-haspopup="menu" aria-label="Explore Bubble" title="Explore Bubble" className={cx("lg flex shrink-0 items-center justify-center gap-1.5 rounded-full text-muted", compact ? "mt-2 size-10" : "mr-auto h-8 px-2 text-[12px]")}>
        <Compass size={17} strokeWidth={1.8} />{!compact && "Explore"}
      </button>
    )} />
  );

  // you (the Profile): what's on and what waits, said under your name and on the rail's initials
  const profile = href({ view: "settings", page: null });
  const profileOn = open.view === "settings" && !open.page;
  const onCount = machinesOn(isGuest ? [] : devices, computers);
  const status = youStatus(onCount, isGuest ? 0 : inbox);
  const needs = !isGuest && inbox > 0;
  const youLabel = [`${me.user.name}: your profile, places and settings`, status, elsewhere && "new messages in another workspace"].filter(Boolean).join(", ");

  return (
    <div className="relative z-30 flex shrink-0">
      <nav ref={navRef} aria-label="Bubble AI" data-wide={wide || undefined} className={cx("side side-glass r11-side relative flex h-full flex-col overflow-hidden", wide ? "px-4" : "items-center pb-[18px]")} style={{ width, transition }}>
        {wide ? (
          <>
            {/* the window-button row: + sits beside the traffic lights */}
            <div className="r11-toprow flex shrink-0 items-center justify-end gap-2 px-1">{explore()}{plus(32)}</div>
            {/* the chats run to the bottom and scroll under the glass strip; the padding lets the last one clear it */}
            <div className="side-list -mx-4 min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 pb-[64px]">
              <SideList chats={chats} lines={lines} active={active} />
            </div>
            <a href={profile} data-tour="you" aria-label={youLabel} title="Your profile and settings" aria-current={profileOn ? "page" : undefined} className="you-strip">
              <span className="you-lens" aria-hidden>
                {initials}
                {needs && <span className="you-dot" style={{ background: BLUE_DOT }} />}
                {elsewhere && <span className="you-dot is-low bg-badge" />}
              </span>
              <span className="min-w-0 flex-1" aria-hidden>
                <span className="block truncate text-[14px] font-semibold leading-[18px]">{me.user.name}</span>
                {status && <span className="block truncate text-[12px] leading-4 text-muted">{status}</span>}
              </span>
              <ChevronsUpDown size={15} strokeWidth={1.8} className="shrink-0 text-faint" aria-hidden />
            </a>
          </>
        ) : (
          <>
            <div className="r11-railtop shrink-0" />
            {plus(40)}
            {explore(true)}
            <div className="side-list mt-4 flex min-h-0 w-full flex-1 flex-col items-center gap-2 overflow-y-auto overflow-x-hidden py-1">
              {railChats.map((c, i) => (
                <div key={c.key} className="contents">
                  {i === railPins && i > 0 && <div aria-hidden className="my-1 h-px w-8 shrink-0 bg-line" />}
                  <SideRow chat={c} chats={chats} wide={false} active={!!c.channel && c.channel.id === active} activeId={active} line={lines.get(c.key) ?? NO_LINE} onNewSection={startFolder} />
                </div>
              ))}
            </div>
            <div className="flex shrink-0 flex-col items-center gap-2 pt-3">
              <button type="button" onClick={setWide} aria-label="Open the sidebar" title="Open the sidebar (⌘\)" className="grid size-8 place-items-center rounded-full text-muted outline-none hover:bg-side-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/40">
                <PanelLeftOpen size={17} strokeWidth={1.8} aria-hidden />
              </button>
              <a href={profile} data-tour="you" aria-label={youLabel} title="Your profile and settings" aria-current={profileOn ? "page" : undefined} className={cx("lg grid size-10 shrink-0 place-items-center rounded-full text-[12.5px] font-semibold", profileOn && "is-on")}>
                {initials}
                {(elsewhere || needs) && <span aria-hidden className="absolute! -right-px -top-px z-[2]! box-content size-2 rounded-full border-2 border-[var(--r11-dot-ring)]" style={{ background: elsewhere ? "var(--badge)" : BLUE_DOT }} />}
              </a>
            </div>
          </>
        )}
      </nav>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        aria-valuemin={SIDEBAR.rail}
        aria-valuemax={SIDEBAR.max}
        aria-valuenow={width}
        tabIndex={0}
        data-drag={drag != null || undefined}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onDoubleClick={reset}
        onKeyDown={onKey}
        className="side-edge"
      >
        <span />
      </div>
    </div>
  );
}
