import { useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { Archive, Folder, Network, Plus, Shield, Users, X } from "lucide-react";
import type { AccessRule, Agent } from "@bubble-ai/core";
import { api } from "../../api.ts";
import { Label, PillButton, Switch } from "../../components/kit.tsx";
import { type GraphData } from "../../components/MemoryGraph.tsx";
import { AgentAvatar, UserAvatar, agentColor } from "../../components/ui.tsx";
import { useStore } from "../../store.ts";
import { Switcher, useWhere } from "./LeftPanes.tsx";
import { type NoteMeta } from "./Sidebar.tsx";
import { agentReads, canManage, isAgentsNote, startWith, stopStarting, type AgentReads, type Start } from "./agentStarts.ts";
import { fileName, placeOfNote } from "./graphLayout.ts";
import { bodyOnly } from "./logic.ts";
import { VaultGraph, type GraphNote, type GraphPlace, type GraphView } from "./VaultGraph.tsx";
import { neighbours, plainSnippet } from "./vaultLogic.ts";
import "./notes.css";

/** What the graph shows, from its settings. Everything starts on but notes nobody has written. */
export interface GraphShows {
  hidden: string[];
  unwritten: boolean;
  lonely: boolean;
  /** only this note and what's linked with it */
  around: boolean;
}
export const SHOW_ALL: GraphShows = { hidden: [], unwritten: false, lonely: true, around: false };

const line = { size: 18, strokeWidth: 1.8 } as const;
/** the app's own colours, softened; an agent brings its own */
const soft = (color: string) => `color-mix(in oklab, ${color} 78%, var(--ink))`;

/** What agents that were removed left behind sits together. */
const GONE = "agents/";
/** The place a note is drawn in. */
const placeIn = (path: string, agents: { id: string }[]): string => {
  const key = placeOfNote(path);
  return key.startsWith("agents/") && !agents.some((a) => key === `agents/${a.id}`) ? GONE : key;
};

/** Every place in the picture: Shared, you, each agent, then whoever else's notes you can see. */
export function usePlaces(notes: { path: string }[]): GraphPlace[] {
  const me = useStore((s) => s.me);
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  const held = useMemo(() => [...new Set(notes.map((n) => placeIn(n.path, agents)))].sort().join("\n"), [notes, agents]);
  return useMemo(() => {
    const has = new Set(held ? held.split("\n") : []);
    if (notes.length && notes.some((n) => placeOfNote(n.path) === "")) has.add("");
    const guest = me?.role === "guest";
    const round = (inside: ReactNode) => <span className="vg-round">{inside}</span>;
    const out: GraphPlace[] = [];
    const put = (p: GraphPlace) => {
      out.push(p);
      has.delete(p.key);
    };
    if (!guest || has.has("shared")) put({ key: "shared", name: "Shared", face: round(<Users {...line} />), color: soft("var(--muted)"), hint: "look closer" });
    const mine = `people/${me?.user.id}`;
    if (me && (!guest || has.has(mine))) put({ key: mine, name: "You", face: round(<UserAvatar name={me.user.name} id={me.user.id} size={38} />), color: soft("var(--kind-groups)"), hint: "look closer" });
    // an agent with nothing saved yet still has its place, unless there are too many to fit
    const roomy = agents.length <= 12;
    for (const a of agents) if (has.has(`agents/${a.id}`) || (roomy && !guest)) put({ key: `agents/${a.id}`, name: a.name, face: <AgentAvatar agent={a} size={40} interactive={false} />, color: soft(agentColor(a)), hint: "what it knows" });
    for (const key of [...has].sort()) {
      const [top, id] = key.split("/");
      if (top === "people") {
        const p = members.find((m) => m.id === id);
        put({ key, name: p?.name ?? "Someone", face: round(<UserAvatar name={p?.name ?? "?"} id={id} size={38} />), color: soft("var(--kind-people)"), hint: "look closer" });
      } else if (top === "agents") put({ key, name: "Removed agents", face: round(<Archive {...line} />), color: soft("var(--kind-other)"), hint: "look closer" });
      else if (top === "teams") put({ key, name: id ?? "Teams", face: round(<Network {...line} />), color: soft("var(--kind-teams)"), hint: "look closer" });
      else if (top === "groups") put({ key, name: id ?? "Groups", face: round(<Shield {...line} />), color: soft("var(--kind-teams)"), hint: "look closer" });
      else put({ key, name: top || "Other notes", face: round(<Folder {...line} />), color: soft("var(--kind-other)"), hint: "look closer" });
    }
    return out;
  }, [held, agents, members, me]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** What one agent can open and starts with, from the server's own rules; null until they're in. */
export function useAgentReads(agentId: string | null, paths: string[], rules: AccessRule[]): { view: AgentReads | null; rules: AccessRule[]; reload: () => void } {
  const [got, setGot] = useState<{ id: string; rules: AccessRule[] } | null>(null);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!agentId) return;
    let live = true;
    api<{ rules: AccessRule[] }>("GET", `/api/access/agents/${agentId}`).then((r) => live && setGot({ id: agentId, rules: r.rules }), () => {});
    return () => {
      live = false;
    };
  }, [agentId, again, rules]);
  const its = got && got.id === agentId ? got.rules : null;
  const view = useMemo(() => (its && agentId ? agentReads(agentId, its, paths) : null), [its, agentId, paths]);
  return { view, rules: its ?? [], reload: () => setAgain((n) => n + 1) };
}

/**
 * The graph with what goes over it: the card of the note that's picked, or of the agent. The
 * pictures, the tree and the search all drive the same picks, which live a level up.
 */
export function NotesGraph({
  graph,
  notes,
  rules,
  shows,
  picked,
  agent,
  found,
  around,
  view,
  onPick,
  onAgent,
  onOpen,
  onWrite,
  onPlace,
  onChanged,
}: {
  graph: GraphData | null;
  notes: NoteMeta[] | null;
  /** the rules people set (GET /api/access/rules) */
  rules: AccessRule[];
  shows: GraphShows;
  picked: string | null;
  agent: string | null;
  /** what the search found: the rest dims */
  found: Set<string> | null;
  /** the note "only around" goes by */
  around: string | null;
  view: MutableRefObject<GraphView | null>;
  onPick: (id: string | null) => void;
  onAgent: (id: string | null) => void;
  onOpen: (path: string, edit?: boolean) => void;
  onWrite?: (title: string) => void;
  onPlace: (key: string) => void;
  onChanged: () => Promise<void> | void;
}) {
  const agents = useStore((s) => s.agents);
  const all = useMemo(() => notes ?? [], [notes]);
  const paths = useMemo(() => all.map((n) => n.path), [all]);
  const places = usePlaces(all);
  const who = agents.find((a) => a.id === agent) ?? null;
  const reads = useAgentReads(who?.id ?? null, paths, rules);

  const drawn = useMemo(() => {
    const nodes = new Map((graph?.nodes ?? []).map((n) => [n.id, n]));
    // the graph leaves out what runs an agent rather than holding notes: its SOUL.md belongs in the picture, skills don't
    const list: GraphNote[] = all.filter((n) => nodes.has(n.path) || /^agents\/[^/]+\/SOUL\.md$/i.test(n.path)).map((n) => ({ id: n.path, path: n.path, title: n.title, place: placeIn(n.path, agents), links: nodes.get(n.path)?.links ?? 0 }));
    const edges = graph?.edges ?? [];
    if (shows.unwritten) {
      const from = new Map(edges.map((e) => [e.target, e.source]));
      for (const n of nodes.values()) if (!n.path && from.has(n.id)) list.push({ id: n.id, path: null, title: n.title, place: placeIn(from.get(n.id)!, agents), links: n.links });
    }
    const near = shows.around && around ? neighbours(edges, around, 2) : null;
    const hidden = new Set(shows.hidden);
    const kept = list.filter((n) => !hidden.has(n.place) && (shows.lonely || n.links > 0) && (!near || near.has(n.id)));
    return { notes: kept, links: edges, places: places.filter((p) => !hidden.has(p.key) && (!near || kept.some((n) => n.place === p.key))) };
  }, [graph, all, places, shows, around, agents]);

  const lit = who ? (reads.view?.reads ?? null) : found;
  const ringed = useMemo(() => (who && reads.view ? new Set(reads.view.starts.map((s) => s.path)) : null), [who, reads.view]);
  const node = picked ? drawn.notes.find((n) => n.id === picked) : undefined;
  const real = picked ? all.find((n) => n.path === picked) : undefined;

  // Escape puts the card away
  useEffect(() => {
    if (!picked && !agent) return;
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || (e.target as Element).closest?.("[role=dialog],[role=menu],input,textarea")) return;
      if (picked) onPick(null);
      else onAgent(null);
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [picked, agent]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      {notes && graph && (
        <VaultGraph
          notes={drawn.notes}
          links={drawn.links}
          places={drawn.places}
          picked={picked}
          lit={lit}
          ringed={ringed}
          view={view}
          chosen={who ? `agents/${who.id}` : null}
          onPick={(id) => {
            // pressing nothing puts away the note's card first, then the agent
            if (id || picked) onPick(id);
            else onAgent(null);
          }}
          onOpen={(id) => {
            const n = drawn.notes.find((x) => x.id === id);
            if (n?.path) onOpen(n.path);
            else if (n) onWrite?.(n.title);
          }}
          onPlace={onPlace}
          label={`Everyone's notes, grouped by whose they are: ${drawn.places.map((p) => `${p.name} ${drawn.notes.filter((n) => n.place === p.key).length}`).join(", ")}. The list beside it has them all.`}
        />
      )}
      {real ? (
        <NoteCard key={real.path} note={real} view={view} onOpen={onOpen} />
      ) : node && !node.path ? (
        <CardBox label={node.title} about={{ note: node.id }} view={view}>
          <p className="truncate text-[13px] leading-[18px] text-faint">Not written yet</p>
          <p className="mt-1.5 text-[14px] leading-5">{node.title}</p>
          {onWrite && (
            <div className="mt-3 flex gap-2">
              <PillButton main className="md:h-[30px]!" onClick={() => onWrite(node.title)}>
                Write it
              </PillButton>
            </div>
          )}
        </CardBox>
      ) : (
        who && reads.view && <AgentCard agent={who} view={reads.view} graph={view} rules={reads.rules} custom={rules} notes={all} onOpen={(p) => onPick(p)} onChanged={async () => (reads.reload(), await onChanged())} />
      )}
    </>
  );
}

/** What sits at the bottom of the graph. Whatever it's about is kept in sight over it. */
function CardBox({ label, about, view, children }: { label: string; about: { note?: string | null; place?: string | null }; view: MutableRefObject<GraphView | null>; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tell = () => view.current?.clear(about, box.current!.getBoundingClientRect());
    tell();
    // it grows as what's in it arrives
    const size = new ResizeObserver(tell);
    size.observe(box.current!);
    return () => {
      size.disconnect();
      view.current?.clear({}, null);
    };
  }, [about.note, about.place]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div ref={box} className="vg-card" role="region" aria-label={label}>
      {children}
    </div>
  );
}

/** The picked note: where it is, how it starts, Open and Edit. */
function NoteCard({ note, view, onOpen }: { note: NoteMeta; view: MutableRefObject<GraphView | null>; onOpen: (path: string, edit?: boolean) => void }) {
  const where = useWhere();
  const [got, setGot] = useState<{ content: string; access: string } | null>(null);
  const memoryVersion = useStore((s) => s.memoryVersion);
  useEffect(() => {
    let live = true;
    api<{ content: string; access: string }>("GET", `/api/vault/note?path=${encodeURIComponent(note.path)}`).then((n) => live && setGot(n), () => live && setGot({ content: "", access: "none" }));
    return () => {
      live = false;
    };
  }, [note.path, memoryVersion]);
  const words = got ? firstWords(got.content, note.title) : null;
  const at = where(note.path);
  return (
    <CardBox label={fileName(note.path)} about={{ note: note.path }} view={view}>
      <p className="truncate text-[13px] leading-[18px] text-faint">{`${at === "Top folder" ? "" : `${at} / `}${fileName(note.path)}`}</p>
      <p className="mt-1.5 line-clamp-3 min-h-5 break-words text-[14px] leading-5">{words === null ? "" : words || <span className="text-faint">Nothing in it yet</span>}</p>
      <div className="mt-3 flex gap-2">
        <PillButton main className="md:h-[30px]!" onClick={() => onOpen(note.path)}>
          Open
        </PillButton>
        {(got?.access === "edit" || got?.access === "manage") && (
          <PillButton className="md:h-[30px]!" onClick={() => onOpen(note.path, true)}>
            Edit
          </PillButton>
        )}
      </div>
    </CardBox>
  );
}

/** A note's first words, as plain text: no title, properties or link marks. */
export function firstWords(content: string, title: string): string {
  const body = bodyOnly(content, title)
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .slice(0, 6)
    .join(" ");
  return plainSnippet(body).replace(/(\*\*|__|`)/g, "").slice(0, 240);
}

/** The picked agent: what it starts every chat with, and how much more it can open. */
function AgentCard({ agent, view, graph, rules, custom, notes, onOpen, onChanged }: { agent: Agent; view: AgentReads; graph: MutableRefObject<GraphView | null>; rules: AccessRule[]; custom: AccessRule[]; notes: NoteMeta[]; onOpen: (path: string) => void; onChanged: () => Promise<void> | void }) {
  const me = useStore((s) => s.me);
  const meId = me?.user.id;
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const may = useMemo(() => (me ? canManage({ id: me.user.id, role: me.role }, custom) : () => false), [me, custom]);
  const has = new Set(view.starts.map((s) => s.path));
  // notes it can open already: adding one here never opens a note to an agent that couldn't read it
  const more = useMemo(() => notes.filter((n) => view.reads.has(n.path) && !/\/skills\/[^/]+\/SKILL\.md$/i.test(n.path) && !has.has(n.path) && may(n.path)), [notes, view, may]); // eslint-disable-line react-hooks/exhaustive-deps
  const change = async (c: ReturnType<typeof startWith>) => {
    setBusy(true);
    setFailed(null);
    try {
      await api(c.method, c.path, c.body);
      await onChanged();
    } catch (e) {
      setFailed((e as Error).message);
    }
    setBusy(false);
  };
  const from = (s: Start): string => {
    if (s.why === "everyone") return "Everyone";
    if (s.why === "own") return "Its own";
    if (typeof s.why === "object") return s.why.group || "Its team";
    const [top, id] = placeOfNote(s.path).split("/");
    if (top === "shared") return "Shared";
    if (top === "agents") return id === agent.id ? "Its own" : (agents.find((a) => a.id === id)?.name ?? "Removed agent");
    if (top === "people") return id === meId ? "Only you" : (members.find((m) => m.id === id)?.name ?? "Someone");
    return id ?? top ?? "";
  };
  return (
    <CardBox label={`What ${agent.name} knows`} about={{ place: `agents/${agent.id}` }} view={graph}>
      <div className="mb-3 flex items-center gap-[11px]">
        <AgentAvatar agent={agent} size={30} interactive={false} />
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-[650]">{agent.name}</h2>
        {more.length > 0 && (
          <PillButton className="md:h-[30px]!" icon={<Plus size={15} strokeWidth={1.8} aria-hidden />} disabled={busy} aria-label={`Add a note ${agent.name} starts with`} onClick={() => setAdding(true)}>
            Add
          </PillButton>
        )}
      </div>
      <Label as="h3" className="px-0! pb-0.5">
        Starts every chat with
      </Label>
      <ul className="max-h-[min(204px,30vh)] overflow-y-auto">
        {view.starts.map((s) => (
          <li key={s.path} className="vg-starts">
            <span className="vg-ring" aria-hidden />
            <button type="button" onClick={() => onOpen(s.path)} className="min-w-0 flex-1 truncate rounded-[5px] text-left outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11">
              {isAgentsNote(s.path) ? "AGENTS.md" : fileName(s.path)}
            </button>
            <span className="shrink-0 text-[12.5px] text-faint">{from(s)}</span>
            {s.rule && may(s.path) && (
              <button type="button" disabled={busy} onClick={() => void change(stopStarting(agent.id, rules, s.rule!))} aria-label={`Stop starting with ${fileName(s.path)}`} title="Stop starting with it" className="-mr-1.5 grid size-[26px] shrink-0 place-items-center rounded-full text-muted outline-none hover:bg-(--kit-hover) hover:text-ink focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 max-md:size-11">
                <X size={14} strokeWidth={1.8} aria-hidden />
              </button>
            )}
          </li>
        ))}
        {!view.starts.length && <li className="vg-starts text-muted">Nothing yet</li>}
      </ul>
      {failed && (
        <p role="alert" className="pt-1 text-[13px] text-bad">
          {failed}
        </p>
      )}
      <div className="mb-[11px] mt-[9px] h-px bg-line" />
      <p className="flex text-[13.5px] leading-[19px]">
        <span className="flex-1">Opens when it needs to</span>
        <span className="text-muted">
          {view.later} {view.later === 1 ? "note" : "notes"}
        </span>
      </p>
      {adding && <Switcher notes={more} label={`Add a note ${agent.name} starts with`} placeholder="Find a note" onOpen={(p) => void change(startWith(agent.id, rules, p))} onClose={() => setAdding(false)} />}
    </CardBox>
  );
}

/** The graph's settings: whose notes are in it, and which of the rest. */
export function GraphSettings({ places, shows, onShows, around, onAll, onClose }: { places: GraphPlace[]; shows: GraphShows; onShows: (s: GraphShows) => void; around: string | null; /** nothing hidden, all of it in view */ onAll: () => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    const away = (e: PointerEvent) => {
      const at = e.target as Element;
      if (!box.current?.contains(at) && !at.closest?.("[data-graph-settings]")) onClose();
    };
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
      before?.focus();
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", k, true);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", k, true);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const row = (text: string, on: boolean, set: (on: boolean) => void, color?: string, disabled?: string, key = text) => (
    <div key={key} className="flex min-h-9 items-center gap-2.5 text-[13.5px] max-md:min-h-11">
      {color && <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: color }} />}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{text}</span>
        {disabled && <span className="block text-[12.5px] text-faint">{disabled}</span>}
      </span>
      <Switch label={text} on={on} disabled={!!disabled} onChange={set} />
    </div>
  );
  return (
    <div ref={box} role="dialog" aria-label="Graph settings" className="absolute right-[18px] top-[56px] z-20 w-[268px] max-w-[calc(100%-24px)] rounded-[16px] border border-line bg-panel p-4 shadow-float max-md:right-3 max-md:top-[64px]">
      <Label as="h3" className="px-0! pb-1">
        Whose notes
      </Label>
      <div className="max-h-[min(288px,40vh)] overflow-y-auto">
        {places.map((p) => row(p.name, !shows.hidden.includes(p.key), (on) => onShows({ ...shows, hidden: on ? shows.hidden.filter((k) => k !== p.key) : [...shows.hidden, p.key] }), p.color, undefined, p.key))}
      </div>
      <div className="my-2.5 h-px bg-line" />
      {row("Notes with no links", shows.lonely, (lonely) => onShows({ ...shows, lonely }))}
      {row("Notes not written yet", shows.unwritten, (unwritten) => onShows({ ...shows, unwritten }))}
      {row(around ? `Only around ${fileName(around)}` : "Only around one note", shows.around && !!around, (a) => onShows({ ...shows, around: a }), undefined, around ? undefined : "Pick a note first")}
      <PillButton className="mt-3 w-full" onClick={onAll}>
        Show everything
      </PillButton>
    </div>
  );
}
