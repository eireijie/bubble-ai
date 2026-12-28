import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Activity, Bell, ChartNoAxesColumn, FileText, Flag, Folder, LifeBuoy, ListChecks, MessageSquare, Monitor, Package, Puzzle, Search, SquareTerminal, Users, Vault, type LucideIcon } from "lucide-react";
import type { Agent, DriveEntry, Message } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useInboxCount, useStore, type ChannelInfo } from "../store.ts";
import { go, type Route } from "../router.ts";
import { openDm } from "../openDm.ts";
import { useFeatures } from "../features.ts";
import { useReadyChecklist } from "../onboarding.ts";
import { tightestPlan, usePlans } from "../plans.ts";
import { splitSessions, useWorking } from "../working.ts";
import { drive } from "../views/files/driveApi.ts";
import { findByWords, placesFor } from "./searchIndex.ts";
import { cleanPreview } from "./CommandPalette.tsx";
import { ChatAvatar } from "./ChatList.tsx";
import { BubbleIcon } from "./icons.tsx";
import { LAYER } from "./layers.ts";
import { cx } from "./ui.tsx";
import "./explore.css";

/**
 * Explore (December 2026 boards): one card under the sidebar's buttons with search at the top and
 * every page in a few rows (2026-12-24: your picture opens settings and nothing else, so everything
 * that isn't a setting is here). Typing puts what's found in the same card; ⌘K still opens the full
 * search, which also has the actions. Phones have it as a page (views/ExplorePage.tsx).
 */
export interface ExploreRow {
  key: string;
  label: string;
  icon: ReactNode;
  /** quiet words on the right */
  hint?: string;
  /** the hint is a count of what waits on you: drawn as a blue badge */
  waiting?: boolean;
  /** the small words over a group of results */
  group?: string;
  run: () => void;
}

const icon = (Icon: LucideIcon) => <Icon size={18} strokeWidth={1.8} aria-hidden />;

export interface ExploreNumbers {
  guest: boolean;
  /** waiting on you */
  needs: number;
  working: number;
  openTasks: number;
  agents: number;
  teams: number;
  computersOn: number;
  /** what's left of the plan closest to running out ("Claude 26% left") */
  plan?: string;
  /** setup was started and isn't finished */
  setup: number;
}

const some = (n: number, words = (x: string) => x) => (n > 0 ? words(n > 99 ? "99+" : String(n)) : undefined);

/** "Explore", and how many things wait on you there. */
export const exploreLabel = (needs: number): string => (needs > 0 ? `Explore, ${needs} ${needs === 1 ? "needs" : "need"} you` : "Explore");

/** The menu's groups. Guests get only what they may open; a count of nothing is left out. */
export function exploreGroups(o: ExploreNumbers): ExploreRow[][] {
  const row = (key: string, label: string, Icon: LucideIcon, to: Route, hint?: string): ExploreRow => ({ key, label, icon: icon(Icon), hint, run: () => go(to) });
  const member = !o.guest;
  return [
    member
      ? [
          { ...row("needs", "Needs you", Bell, { view: "dashboard" }, some(o.needs)), waiting: o.needs > 0 },
          row("working", "Working now", Activity, { view: "working" }, some(o.working)),
          row("tasks", "Tasks", ListChecks, { view: "tasks" }, some(o.openTasks, (n) => `${n} open`)),
          ...(o.setup > 0 ? [row("setup", "Finish setup", Flag, { view: "settings", page: "learn" }, `${o.setup} left`)] : []),
        ]
      : [],
    [
      { ...row("agents", "Agents", Bell, { view: "agents", agentId: null }, some(o.agents)), icon: <BubbleIcon size={18} strokeWidth={1.8} /> },
      { key: "teams", label: "Teams", icon: icon(Users), hint: some(o.teams), run: () => useStore.setState({ channelBrowser: { sectionId: null } }) },
    ],
    [
      row("vault", "Vault", Vault, { view: "vault", path: null }, o.guest ? "Notes, files" : "Notes, files, passwords"),
      ...(member ? [row("computers", "Computers", Monitor, { view: "computers", computerId: null }, some(o.computersOn, (n) => `${n} on`))] : []),
    ],
    [
      row("skills", "Skills and apps", Puzzle, { view: "marketplace", section: null }),
      ...(member ? [row("mods", "Community mods", Package, { view: "marketplace", section: "mods" }), row("code", "Terminals", SquareTerminal, { view: "code" })] : []),
    ],
    [...(member ? [row("usage", "Usage", ChartNoAxesColumn, { view: "settings", page: "usage" }, o.plan)] : []), row("help", "Help", LifeBuoy, { view: "help" })],
  ].filter((g) => g.length > 0);
}

/** Tasks still open (not done or failed), while Tasks board is added. */
function useOpenTasks(on: boolean): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!on) return setN(0);
    let live = true;
    api<{ status: string }[]>("GET", "/api/tasks").then((all) => live && setN(all.filter((t) => t.status !== "done" && t.status !== "failed").length), () => {});
    return () => {
      live = false;
    };
  }, [on]);
  return n;
}

/** What each row says beside its name, asked while Explore is open. */
export function useExploreNumbers(guest: boolean, computersOn: number): ExploreNumbers {
  const features = useFeatures();
  const needs = useInboxCount();
  const agents = useStore((s) => s.agents.length);
  const teams = useStore((s) => s.channels.reduce((n, c) => n + (c.kind === "channel" && c.joined && !c.archivedAt ? 1 : 0), 0));
  const sessions = useWorking((w) => w.sessions);
  const openTasks = useOpenTasks(!guest && features.tasks);
  const plan = tightestPlan(usePlans(!guest, "today"));
  const ready = useReadyChecklist();
  useEffect(() => {
    if (!guest) void useWorking.getState().load();
  }, [guest]);
  return { guest, needs: guest ? 0 : needs, working: sessions ? splitSessions(sessions).now.length : 0, openTasks, agents, teams, computersOn, plan, setup: !guest && ready.started ? ready.left : 0 };
}

export interface Found {
  messages: (Message & { channelName: string })[];
  notes: { path: string; title: string }[];
  files: DriveEntry[];
}

/** What typing finds: chats and teams by name, computers, places and settings, then files, messages and notes from the hub. */
export function exploreResults(typed: string, o: { agents: Agent[]; channels: ChannelInfo[]; computers: { id: string; name: string }[]; guest: boolean; features: Parameters<typeof placesFor>[1]; found: Found | null }): ExploreRow[] {
  const needle = typed.trim().toLowerCase().replace(/^[#@]/, "");
  if (!needle) return [];
  const has = (s: string) => s.toLowerCase().includes(needle);
  const out: ExploreRow[] = [];
  const agents = o.agents.filter((a) => has(a.name) || has(a.handle)).map((a): ExploreRow => ({ key: `a:${a.id}`, group: "Chats", label: a.name, icon: <ChatAvatar chat={{ kind: "dm", agent: a, channel: null }} size={22} />, run: () => void openDm(a.id) }));
  const teams = o.channels
    .filter((c) => c.kind === "channel" && has(c.name))
    .map((c): ExploreRow => ({ key: `c:${c.id}`, group: "Chats", label: c.name, hint: c.archivedAt ? "Archived" : c.joined ? undefined : "Not joined", icon: <ChatAvatar chat={{ kind: "team", agent: null, channel: c }} size={22} />, run: () => go({ view: "chat", channelId: c.id, threadId: null }) }));
  out.push(...[...agents, ...teams].sort((x, y) => Number(!x.label.toLowerCase().startsWith(needle)) - Number(!y.label.toLowerCase().startsWith(needle))).slice(0, 8));
  if (!o.guest) for (const c of o.computers.filter((c) => has(c.name)).slice(0, 4)) out.push({ key: `pc:${c.id}`, group: "Computers", label: c.name, icon: icon(Monitor), run: () => go({ view: "computers", computerId: c.id }) });
  for (const p of findByWords(typed, placesFor(o.guest, o.features)).slice(0, 8)) out.push({ key: `p:${p.key}`, group: "Places", label: p.label, hint: p.where, icon: icon(p.icon), run: () => go(p.to) });
  for (const f of (o.found?.files ?? []).slice(0, 5)) out.push({ key: `f:${f.path}`, group: "Files", label: f.name, icon: icon(f.kind === "folder" ? Folder : FileText), run: () => go({ view: "files", path: f.path }) });
  for (const m of (o.found?.messages ?? []).slice(0, 5)) out.push({ key: `m:${m.id}`, group: "Messages", label: cleanPreview(m.body, 80) || "Sent something", icon: icon(MessageSquare), run: () => go({ view: "chat", channelId: m.channelId, threadId: m.threadId, messageId: m.id }) });
  for (const n of (o.found?.notes ?? []).slice(0, 5)) out.push({ key: `n:${n.path}`, group: "Notes", label: cleanPreview(n.title, 60) || n.path.split("/").pop()!.replace(/\.md$/i, ""), icon: icon(FileText), run: () => go({ view: "vault", path: n.path }) });
  return out;
}

/** Messages, notes and files only the hub knows: asked once two characters are typed. Null while waiting. */
function useFound(q: string): Found | null {
  const [found, setFound] = useState<{ q: string; found: Found } | null>(null);
  const words = q.trim();
  useEffect(() => {
    if (words.length < 2) return;
    let live = true;
    const t = setTimeout(() => {
      void Promise.all([
        api<Pick<Found, "messages" | "notes">>("GET", `/api/search?q=${encodeURIComponent(words)}`).catch(() => ({ messages: [], notes: [] })),
        drive.search(words).catch(() => [] as DriveEntry[]),
      ]).then(([r, files]) => live && setFound({ q: words, found: { messages: r.messages, notes: r.notes, files } }));
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [words]);
  if (words.length < 2) return { messages: [], notes: [], files: [] };
  return found?.q === words ? found.found : null;
}

/** The card itself: a search box and, under it, the places or what was found. Arrows pick, Enter opens, Escape clears then closes. */
export function ExploreCard({ guest, computersOn, onClose }: { guest: boolean; computersOn: number; /** `back`: put the focus back on the button */ onClose: (back?: boolean) => void }) {
  const agents = useStore((s) => s.agents);
  const channels = useStore((s) => s.channels);
  const computers = useStore((s) => s.computers);
  const features = useFeatures();
  const numbers = useExploreNumbers(guest, computersOn);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(-1);
  const listRef = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // the box is where you start typing
  useEffect(() => input.current?.focus({ preventScroll: true }), []);
  const found = useFound(q);
  const typing = !!q.trim();
  const groups = exploreGroups(numbers);
  const results = useMemo(() => exploreResults(q, { agents, channels, computers: computers ?? [], guest, features, found }), [q, agents, channels, computers, guest, features, found]);
  const rows = typing ? results : groups.flat();
  // nothing is picked until an arrow is pressed; a search picks its first result
  useEffect(() => setSel(q.trim() ? 0 : -1), [q]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${sel}"]`)?.scrollIntoView({ block: "nearest" });
  }, [sel]);
  const choose = (r: ExploreRow | undefined) => {
    if (!r) return;
    onClose();
    r.run();
  };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (q) setQ("");
      else onClose(true);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setSel((s) => (rows.length ? (s < 0 && step < 0 ? rows.length - 1 : (s + step + rows.length) % rows.length) : -1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(rows[sel]);
    }
  };
  const option = (r: ExploreRow, i: number) => (
    <button key={r.key} id={`explore-opt-${i}`} type="button" role="option" aria-selected={i === sel} tabIndex={-1} data-index={i} onMouseMove={() => setSel(i)} onClick={() => choose(r)} className={cx("explore-row", i === sel && "is-sel")}>
      <span className="explore-icon">{r.icon}</span>
      <span className="min-w-0 flex-1 truncate">{r.label}</span>
      {r.hint && <span className={r.waiting ? "explore-count" : "explore-hint"}>{r.hint}</span>}
    </button>
  );
  let n = 0;
  let last: string | undefined;
  return (
    <>
      <label className="explore-search">
        <Search size={17} strokeWidth={1.8} aria-hidden />
        <input ref={input} role="combobox" aria-label="Search" aria-expanded="true" aria-controls="explore-list" aria-activedescendant={rows[sel] ? `explore-opt-${sel}` : undefined} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={key} placeholder="Search chats, files, settings" />
      </label>
      <div ref={listRef} id="explore-list" role="listbox" aria-label={typing ? "Results" : "Places"} className="explore-list">
        {typing
          ? results.map((r, i) => {
              const starts = r.group !== last;
              last = r.group;
              return (
                <div key={r.key} role="presentation">
                  {starts && <div role="presentation" className="explore-group">{r.group}</div>}
                  {option(r, i)}
                </div>
              );
            })
          : groups.map((g, i) => (
              <div key={i} role="group">
                {i > 0 && <div role="presentation" className="explore-line" />}
                {g.map((r) => option(r, n++))}
              </div>
            ))}
        {typing && results.length === 0 && found && <p className="explore-none">No results</p>}
      </div>
    </>
  );
}

const WIDTH = 372;

/** The card, floating by the button that opened it: under the buttons, or beside the narrow strip. */
export function ExploreMenu({ anchor, beside, guest, computersOn, onClose }: { anchor: RefObject<HTMLElement | null>; beside: boolean; guest: boolean; computersOn: number; onClose: (back?: boolean) => void }) {
  const card = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<CSSProperties>({ left: 8, top: 8 });
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const width = Math.min(WIDTH, window.innerWidth - 16);
      if (beside) {
        const bottom = Math.max(8, window.innerHeight - r.bottom);
        setAt({ width, left: r.right + 24, bottom, maxHeight: window.innerHeight - bottom - 8 });
      } else {
        const top = r.bottom + 12;
        setAt({ width, left: Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8)), top, maxHeight: window.innerHeight - top - 8 });
      }
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor, beside]);
  // a press anywhere else closes it, and ⌘K's full search takes its place
  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!card.current?.contains(t) && !anchor.current?.contains(t)) close.current();
    };
    window.addEventListener("mousedown", down);
    const off = useStore.subscribe((s, before) => s.paletteOpen && !before.paletteOpen && close.current());
    return () => {
      window.removeEventListener("mousedown", down);
      off();
    };
  }, [anchor]);
  return createPortal(
    // tabbing out of it closes it too
    <div ref={card} role="dialog" aria-label="Explore" style={{ ...at, position: "fixed" }} className={cx("explore-card", LAYER.menu)} onBlur={(e) => e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node) && onClose()}>
      <ExploreCard guest={guest} computersOn={computersOn} onClose={onClose} />
    </div>,
    document.body,
  );
}
