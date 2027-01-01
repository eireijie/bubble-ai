import { Suspense, useEffect, useRef, useState } from "react";
import { ChartPie, File as FileIcon, FileText, Folder, Hourglass, Image as ImageIcon, Loader2, Network, Plus } from "lucide-react";
import type { Agent } from "@bubble-ai/core";
import { api, fileUrl } from "../api.ts";
import { colorGradient, setAgentBackground, shownColor, useAgentBackground, usePhotoSrc, type ChatBackground } from "../chatBackground.ts";
import { useStore } from "../store.ts";
import { go, href } from "../router.ts";
import { contextLine, planLeft, type AgentContext } from "../models.ts";
import { useAppearance } from "../theme.ts";
import { lazyView } from "../lazy.tsx";
import { FilePreview } from "../components/FilePreview.tsx";
import { fileKind } from "../components/fileKind.ts";
import { KitCard } from "../components/kit.tsx";
import { cx, timeAgo } from "../components/ui.tsx";
import { VoicePicker } from "../voice/VoicePicker.tsx";
import { findVoice } from "../voice/voices.ts";
import { deviceVoices, ELEVEN_VOICES, getVoiceSettings, type VoiceSettings } from "../voice/providers.ts";
import { MemoryGraph, type GraphData, type GraphNode } from "../components/MemoryGraph.tsx";
import { useBackgroundSheet } from "../components/BackgroundSheet.tsx";
import { distinct, ownNote } from "../agentPages.ts";
import { Group, ICON, Line, NotesAccess, Problem } from "./AgentSections.tsx";

/** What an agent has, on its profile: its Activity tab, and the pages for its memory, files, voice and chat background. */

// --- Activity -----------------------------------------------------------------

interface RunRow {
  id: string;
  status: string;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  channelId: string;
  threadId: string | null;
  channelName: string | null;
  channelKind: string | null;
  trigger: string | null;
  /** "background" for a check the agent made on its own; an empty trigger alone can also mean a DM the viewer can't see */
  kind?: string | null;
  /** a failure in plain words, when the hub recognised it (the harness needs signing in on its device) */
  hint?: string | null;
}

/** A run's status in plain words. */
export function runStatusLabel(status: string): string {
  const known: Record<string, string> = { queued: "Waiting to start", running: "Working", done: "Done", failed: "Didn't finish", cancelled: "Stopped" };
  return known[status] ?? status.charAt(0).toUpperCase() + status.slice(1);
}

/** A readable name for a run, from the body of the message that woke the agent ("" when there's no message to show). */
export function runTitle(trigger: string | null): string {
  const text = (trigger ?? "").trim();
  if (!text) return "";
  const body = text.replace(/^(?:@[\w.-]+\s*)+/, "");
  const task = body.match(/^New task \*\*(.+?)\*\*/);
  if (task) return `Task: ${task[1]}`;
  const routine = body.match(/^Run the routine \*\*(.+?)\*\*/);
  if (routine) return `Routine: ${routine[1]}`;
  const learn = body.match(/^I just showed you how to \*\*(.+?)\*\*/);
  if (learn) return `Learning: ${learn[1]}`;
  const line = (body.split("\n").find((l) => l.trim()) ?? "")
    .replace(/\*\*|`/g, "")
    .replace(/(^|\s)_+|_+(?=\s|$)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (!line) return "Message";
  return line.length > 80 ? `${line.slice(0, 80).trimEnd()}…` : line;
}

/** How long a run took, in words ("under a second", "12 seconds", "3 minutes"). */
export function tookFor(ms: number): string {
  const secs = Math.round(Math.max(0, ms) / 1000);
  if (secs < 1) return "under a second";
  if (secs < 60) return secs === 1 ? "1 second" : `${secs} seconds`;
  const mins = Math.round(secs / 60);
  return mins === 1 ? "1 minute" : `${mins} minutes`;
}

const RUN_DOT: Record<string, string> = { done: "var(--status-online)", failed: "var(--status-error)", running: "var(--status-working)", queued: "var(--status-paused)", cancelled: "var(--status-idle)" };


/** What its voice is called ("Automatic" until one is picked), for the engine that speaks here. */
export function useVoiceName(agent: Agent): string | undefined {
  const [engine, setEngine] = useState<VoiceSettings["speak"] | null>(null);
  // the device's voices arrive a moment after the app opens; read the name again when they do
  const [, setListed] = useState(0);
  useEffect(() => {
    const update = () => setListed((n) => n + 1);
    window.speechSynthesis?.addEventListener("voiceschanged", update);
    return () => window.speechSynthesis?.removeEventListener("voiceschanged", update);
  }, []);
  useEffect(() => {
    let alive = true;
    getVoiceSettings().then((s) => alive && setEngine(s.speak), () => {});
    return () => {
      alive = false;
    };
  }, []);
  if (!engine) return undefined;
  const id = agent.settings.voice?.[engine];
  if (!id) return "Automatic";
  if (engine === "device") return (findVoice(deviceVoices(), id)?.name ?? "Picked").replace(/\s*\(.*$/, "");
  if (engine === "elevenlabs") return ELEVEN_VOICES.find((v) => v.id === id)?.name ?? "Custom";
  return id.charAt(0).toUpperCase() + id.slice(1);
}

/** Activity: its recent work, its newest files, then how much room your chat with it has and what's left of its plan. */
export function ActivityTab({ agent }: { agent: Agent }) {
  return (
    <>
      <Group label="Recent work">
        <RecentRuns agent={agent} />
      </Group>
      <NewFiles agent={agent} />
      <AgentUse agent={agent} />
    </>
  );
}

/** The row about its chat's room: what's left of it, or what's used when its size isn't known. Nothing before the first reply. */
export function roomLine(ctx: Pick<AgentContext, "contextUsed" | "contextWindow">): { label: string; value: string } | null {
  if (ctx.contextUsed === null) return null;
  const c = contextLine(ctx);
  return c.pct === null ? { label: "Used in this chat", value: c.right } : { label: "Room left in this chat", value: `${Math.round(100 - c.pct)}%` };
}

/** How much room your chat with it has left, and how much of the plan it runs on. Nothing until it's known. */
function AgentUse({ agent }: { agent: Agent }) {
  const dm = useStore((s) => s.channels.find((c) => c.kind === "dm" && c.name.endsWith(`:${agent.id}`))?.id);
  const [ctx, setCtx] = useState<AgentContext | null>(null);
  useEffect(() => {
    if (!dm) return;
    let live = true;
    api<AgentContext>("GET", `/api/agents/${agent.id}/context?channel=${dm}`).then((c) => live && setCtx(c), () => {});
    return () => {
      live = false;
    };
  }, [dm, agent.id, agent.harness, agent.model, agent.settings.connectionId]);
  if (!ctx) return null;
  const room = roomLine(ctx);
  const plan = ctx.plan ? planLeft(ctx.plan) : null;
  if (!room && !plan) return null;
  return (
    <Group>
      <KitCard>
        {room && <Line icon={<ChartPie {...ICON} />} {...room} />}
        {plan && <Line icon={<Hourglass {...ICON} />} label="Plan" value={plan.text} to={href({ view: "settings", page: "usage" })} />}
      </KitCard>
    </Group>
  );
}

/** How much of its recent work shows before the rest is asked for. */
const FEW_RUNS = 5;

/** Its recent work, each opening the chat it was in; one that didn't finish has Try again. */
function RecentRuns({ agent }: { agent: Agent }) {
  const [all, setAll] = useState(false);
  const canEdit = useStore((s) => s.me?.role !== "guest");
  const [runs, setRuns] = useState<RunRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // only the newest answer counts: a late one for another agent is ignored
  const seq = useRef(0);
  const load = () => {
    const n = ++seq.current;
    return api<RunRow[]>("GET", `/api/agents/${agent.id}/runs?limit=50`).then(
      (r) => void (seq.current === n && (setRuns(r), setFailed(false))),
      () => void (seq.current === n && setFailed(true)),
    );
  };
  useEffect(() => {
    setRuns(null);
    setFailed(false);
    void load();
    return () => void seq.current++;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.id]);
  const retry = async (r: RunRow) => {
    setError(null);
    try {
      await api("POST", `/api/runs/${r.id}/retry`);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  if (runs === null && failed)
    return (
      <>
        <Problem text="Couldn't load its recent work." />
        <button type="button" className="as-link" onClick={() => (setFailed(false), void load())}>Try again</button>
      </>
    );
  if (runs === null) return <p role="status" className="sr-only">Loading</p>;
  if (runs.length === 0) return <p className="as-note text-faint">Nothing yet</p>;
  return (
    <>
      <KitCard>
        {(all ? runs : runs.slice(0, FEW_RUNS)).map((r) => {
          const why = r.hint || r.error;
          const took = r.finishedAt ? tookFor(new Date(r.finishedAt).getTime() - new Date(r.createdAt).getTime()) : null;
          const where = r.channelKind === "dm" ? "Chat" : r.channelName ? `#${r.channelName}` : "";
          const title = r.kind === "background" ? "Background check" : runTitle(r.trigger) || "Message";
          return (
            <div key={r.id} className="kit-row text-[14px]">
              <span className="min-w-0 flex-1">
                <a href={`#/c/${r.channelId}${r.threadId ? `/t/${r.threadId}` : ""}`} title={[where, took ? `took ${took}` : null, `run ${r.id}`].filter(Boolean).join(" · ")} className="block truncate outline-none after:absolute after:inset-0 hover:underline focus-visible:after:shadow-[inset_0_0_0_2px_var(--ring)]">
                  {title}
                </a>
                <span className="flex items-center gap-1.5 text-[12.5px] leading-[17px] text-faint">
                  <span className="size-1.5 shrink-0 rounded-full" style={{ background: RUN_DOT[r.status] ?? RUN_DOT.cancelled }} aria-hidden />
                  <span className={cx("min-w-0 truncate", why && "text-bad")}>{why ? why.replace(/`/g, "") : runStatusLabel(r.status)}</span>
                </span>
              </span>
              {r.status === "failed" && r.channelName !== null && canEdit && (
                <button type="button" className="as-link relative z-10 shrink-0" onClick={() => void retry(r)}>
                  Try again
                </button>
              )}
              <span className="shrink-0 text-right text-[13px] text-faint">{timeAgo(r.createdAt)}</span>
            </div>
          );
        })}
        {!all && runs.length > FEW_RUNS && <Line label="Show more" onClick={() => setAll(true)} />}
      </KitCard>
      <Problem text={error} />
    </>
  );
}

// --- Memory -------------------------------------------------------------------

/** Its own notes in the memory graph (its folder, not its personality), with the notes they link to so the lines show. */
export function agentGraph(agentId: string, graph: GraphData): GraphData {
  const own = (n: GraphNode) => !!n.path && ownNote(agentId, n.path);
  const keep = new Set(graph.nodes.filter(own).map((n) => n.id));
  if (keep.size === 0) return { nodes: [], edges: [] };
  for (const e of graph.edges) {
    if (keep.has(e.source)) keep.add(e.target);
    if (keep.has(e.target)) keep.add(e.source);
  }
  return { nodes: graph.nodes.filter((n) => keep.has(n.id)), edges: graph.edges.filter((e) => keep.has(e.source) && keep.has(e.target)) };
}

/** Memory: a small map of the notes it made or saved, the newest, the way to all of them, and what it can read. */
export function MemoryPage({ agent }: { agent: Agent }) {
  const [graph, setGraph] = useState<GraphData | null>(null);
  const [notes, setNotes] = useState<NoteRow[] | null>(null);
  useEffect(() => {
    let on = true;
    api<GraphData>("GET", "/api/vault/graph").then(
      (g) => on && setGraph(agentGraph(agent.id, g)),
      () => on && setGraph({ nodes: [], edges: [] }),
    );
    api<NoteRow[]>("GET", "/api/vault/notes").then(
      (n) => on && setNotes(n.filter((x) => ownNote(agent.id, x.path)).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))),
      () => on && setNotes([]),
    );
    return () => {
      on = false;
    };
  }, [agent.id]);
  const recent = (notes ?? []).slice(0, 5);
  return (
    <>
      <Group>
        <div className="kit-card relative h-[230px]">
          {graph && graph.nodes.length === 0 && <p className="grid h-full place-items-center px-6 text-center text-[13px] text-faint">{agent.name} hasn't saved any notes yet</p>}
          {!!graph?.nodes.length && <MemoryGraph graph={graph} variant="local" label={`${agent.name}'s notes and how they link`} onOpen={(n) => n.path && go({ view: "vault", path: n.path })} className="absolute inset-1.5" />}
        </div>
      </Group>
      <Group label={recent.length ? "Newest notes" : undefined}>
        <KitCard>
          {recent.map((n) => (
            <Line key={n.path} label={n.title || n.path.split("/").pop()!.replace(/\.md$/, "")} value={n.updatedAt ? timeAgo(new Date(n.updatedAt).toISOString()) : undefined} to={`#/vault/${n.path}`} />
          ))}
          <Line icon={<Network {...ICON} />} label={`Open all of ${agent.name}'s memory`} to={`#/vault/agents/${agent.id}`} />
        </KitCard>
      </Group>
      <NotesAccess agent={agent} />
    </>
  );
}

// --- Library ------------------------------------------------------------------

interface NoteRow {
  path: string;
  title?: string;
  updatedAt?: number;
}
interface SharedFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  uploaderKind: string;
  uploaderId: string;
  createdAt: string;
}
type LibraryItem = { kind: "note"; key: string; name: string; at: number; path: string } | { kind: "file"; key: string; name: string; at: number; id: string };

/** Its files: the notes in its memory folder (not its personality) and the files it sent in chats, newest first. */
export function libraryItems(agentId: string, notes: NoteRow[], files: SharedFile[]): LibraryItem[] {
  const own = notes
    .filter((n) => ownNote(agentId, n.path))
    .map((n): LibraryItem => ({ kind: "note", key: `n:${n.path}`, name: n.title || n.path.split("/").pop()!, at: n.updatedAt ?? 0, path: n.path }));
  const sent = files.filter((f) => f.uploaderKind === "agent" && f.uploaderId === agentId).map((f): LibraryItem => ({ kind: "file", key: `f:${f.id}`, name: f.name, at: Date.parse(f.createdAt) || 0, id: f.id }));
  return [...own, ...sent].sort((a, b) => b.at - a.at);
}

/** Its files, and opening one: a note in Memory, anything else in the `preview` to draw. */
function useLibrary(agentId: string) {
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [preview, setPreview] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    let on = true;
    Promise.all([api<NoteRow[]>("GET", "/api/vault/notes").catch(() => []), api<SharedFile[]>("GET", "/api/files").catch(() => [])]).then(([notes, files]) => on && setItems(libraryItems(agentId, notes, files)));
    return () => {
      on = false;
    };
  }, [agentId]);
  return {
    items,
    open: (it: LibraryItem) => (it.kind === "note" ? go({ view: "vault", path: it.path }) : setPreview({ id: it.id, name: it.name })),
    preview: preview && <FilePreview id={preview.id} name={preview.name} onClose={() => setPreview(null)} />,
  };
}

const fileName = (it: LibraryItem) => it.name.replace(/\.md$/, "");
const fileIcon = (it: LibraryItem) => (it.kind === "note" ? FileText : fileKind(it.name) === "image" ? ImageIcon : FileIcon);

/** Its newest files on Activity, and the way to all of them. */
function NewFiles({ agent }: { agent: Agent }) {
  const { items, open, preview } = useLibrary(agent.id);
  if (!items) return null;
  const few = items.slice(0, 3);
  // icons only when they tell the rows apart
  const drawn = distinct([...few.map(fileIcon), Folder]);
  return (
    <Group label="Files">
      <KitCard>
        {few.map((it) => {
          const Icon = fileIcon(it);
          return <Line key={it.key} icon={drawn ? <Icon {...ICON} /> : undefined} label={<span className="block truncate">{fileName(it)}</span>} value={it.at ? timeAgo(new Date(it.at).toISOString()) : undefined} onClick={() => open(it)} />;
        })}
        <Line icon={drawn ? <Folder {...ICON} /> : undefined} label="All its files" value={items.length || "None yet"} to={href({ view: "agents", agentId: agent.id, tab: "library" })} />
      </KitCard>
      {preview}
    </Group>
  );
}

/** Files: what's in its memory folder and what it shared in chats, as a grid. A click opens one. */
export function FilesPage({ agent }: { agent: Agent }) {
  const { items, open, preview } = useLibrary(agent.id);
  if (!items) return <p role="status" className="sr-only">Loading</p>;
  return (
    <>
      {items.length > 0 && (
        <div className="as-group grid grid-cols-2 gap-[9px] sm:grid-cols-3">
          {items.map((it) => (
            <button key={it.key} type="button" onClick={() => open(it)} className="as-tile">
              <Thumb item={it} />
              <span className="mt-2 block truncate text-[13px] leading-[18px]">{fileName(it)}</span>
              <span className="block truncate text-[12px] leading-4 text-faint">{it.at ? timeAgo(new Date(it.at).toISOString()) : it.kind === "note" ? "Note" : "File"}</span>
            </button>
          ))}
        </div>
      )}
      {items.length === 0 && <p className="as-note text-faint">No files yet</p>}
      <Group>
        <KitCard>
          <Line icon={<FileText {...ICON} />} label="All its notes" to={`#/vault/agents/${agent.id}`} />
        </KitCard>
      </Group>
      {preview}
    </>
  );
}

/** A tile's picture: an image file shows itself; anything else a plain line icon. */
function Thumb({ item }: { item: LibraryItem }) {
  const image = item.kind === "file" && fileKind(item.name) === "image";
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!image || item.kind !== "file") return;
    let url: string | null = null;
    let gone = false;
    fileUrl(item.id).then(
      (u) => (gone ? URL.revokeObjectURL(u) : setSrc((url = u))),
      () => {},
    );
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [image, item]);
  return (
    <span className="grid h-[84px] place-items-center overflow-hidden rounded-[8px] bg-hover text-faint">
      {src ? <img src={src} alt="" className="size-full object-cover" /> : image ? <ImageIcon size={24} strokeWidth={1.6} /> : <FileText size={24} strokeWidth={1.6} />}
    </span>
  );
}

// --- Voice --------------------------------------------------------------------

const CallOptions = lazyView(() => import("../voice/CallScreen.tsx").then((m) => m.CallOptions));

/** How it sounds: its voice (each with Listen), saved as you pick; then calls' language and speed. */
export function VoicePage({ agent }: { agent: Agent }) {
  const refreshAgents = useStore((s) => s.refreshAgents);
  const [voice, setVoice] = useState(agent.settings.voice ?? {});
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setVoice(agent.settings.voice ?? {}), [agent.settings.voice]);
  const pick = async (next: NonNullable<Agent["settings"]["voice"]>) => {
    setVoice(next);
    setError(null);
    try {
      await api("PATCH", `/api/agents/${agent.id}`, { settings: { voice: next } });
      await refreshAgents();
    } catch (e) {
      // show what is really saved, not the choice that didn't stick
      setVoice(useStore.getState().agents.find((a) => a.id === agent.id)?.settings.voice ?? {});
      // fetch's own message for a lost connection ("Failed to fetch") says nothing to a person
      setError(e instanceof TypeError ? "Couldn't save the voice. Check your connection and try again." : (e as Error).message);
    }
  };
  return (
    <>
      <VoicePicker agent={agent} value={voice} onChange={(v) => void pick(v)} onLevel={() => {}} bare />
      <Problem text={error} />
      <div className="mt-[26px]">
        <Group label="Calls">
          <div className="kit-card px-4 py-3.5">
            <Suspense fallback={null}>
              <CallOptions />
            </Suspense>
          </div>
        </Group>
      </div>
    </>
  );
}

// --- Background -----------------------------------------------------------------

/**
 * Its chat's background (board ProfileSide): None, Photo or Colour, the current one ringed. Photo
 * opens the file picker, then the preview sheet; Colour opens the sheet. Nothing is saved until Set.
 */
export function BackgroundPage({ agent }: { agent: Agent }) {
  // its own background, or null while it follows the person's default (Settings)
  const bg = useAgentBackground(agent.id);
  const photo = usePhotoSrc(bg);
  const dark = useAppearance().resolvedMode === "dark";
  const [error, setError] = useState<string | null>(null);
  const sheet = useBackgroundSheet({ agent, name: agent.name, current: bg, onSet: (next) => setAgentBackground(agent.id, next) });
  const save = async (next: ChatBackground | null) => {
    setError(null);
    try {
      await setAgentBackground(agent.id, next);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const kind = bg?.kind ?? null;
  const options = [
    { id: "none" as const, name: "None", style: undefined, face: "bg-hover", pick: () => void save({ kind: "none" }) },
    { id: "photo" as const, name: "Photo", style: photo ? { background: `center / cover no-repeat url("${photo}")` } : undefined, face: "bg-panel", pick: sheet.openPhoto },
    {
      id: "color" as const,
      name: "Colour",
      style: { background: bg?.kind === "color" ? colorGradient(shownColor(bg.color, dark), dark) : "conic-gradient(#74d0f7, #a98bf5, #de7699, #f4a582, #f8d97a, #bfe09a, #74d0f7)" },
      face: "",
      pick: sheet.openColour,
    },
  ];
  return (
    <div className="pt-1.5">
      <div className="flex justify-center gap-3.5" role="radiogroup" aria-label={`${agent.name}'s chat background`}>
        {options.map((o) => (
          <button key={o.id} type="button" role="radio" aria-checked={kind === o.id} onClick={o.pick} className="group flex flex-col items-center gap-[7px] outline-none">
            <span className={cx("grid size-[84px] place-items-center rounded-full text-muted transition-shadow", o.face, kind === o.id ? "shadow-[0_0_0_3px_var(--ink)]" : "shadow-[inset_0_0_0_1px_var(--line)] group-hover:shadow-[0_0_0_3px_var(--line)] group-focus-visible:shadow-[0_0_0_3px_var(--line)]")} style={o.style}>
              {o.id === "photo" && !photo && (sheet.busy ? <Loader2 size={22} className="animate-spin" /> : <Plus size={22} strokeWidth={1.8} />)}
            </span>
            <span className="text-[12.5px] font-medium text-ink">{o.name}</span>
          </button>
        ))}
      </div>
      {bg && (
        <p className="mt-4 text-center">
          <button type="button" onClick={() => void save(null)} className="as-link">
            Use the same as every chat
          </button>
        </p>
      )}
      <Problem text={error || sheet.error} />
      {sheet.node}
    </div>
  );
}
