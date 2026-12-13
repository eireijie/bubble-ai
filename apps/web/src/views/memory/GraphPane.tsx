import { useMemo, useRef, useState } from "react";
import { Maximize2, Search, X } from "lucide-react";
import { Button, cx } from "../../components/ui.tsx";
import { GRAPH_KINDS, MemoryGraph, kindColor, kindLabel, neighbourhood, type GraphData, type GraphKind, type GraphNode } from "../../components/MemoryGraph.tsx";
import { matchesNote, parseQuery } from "./vaultLogic.ts";

/**
 * The graph as a tab, like Obsidian's: a filter that takes search terms (tag:, path:, file:), colours
 * by folder that switch on and off, whether to show notes not written yet and notes with no links,
 * and either everything or just what's around the note last open.
 */
export function GraphPane({ graph, around, where, onOpen, onWrite }: { graph: GraphData | null; around: string | null; where: (p: string) => string; onOpen: (path: string, fresh: boolean) => void; onWrite?: (title: string) => void }) {
  const [query, setQuery] = useState("");
  const [hidden, setHidden] = useState<Set<GraphKind>>(new Set());
  const [ghosts, setGhosts] = useState(true);
  const [lonely, setLonely] = useState(true);
  const [local, setLocal] = useState(false);
  const [picked, setPicked] = useState<GraphNode | null>(null);
  const zoom = useRef<((how: "in" | "out" | "fit") => void) | null>(null);

  const counts = useMemo(() => {
    const c = new Map<GraphKind, number>();
    for (const n of graph?.nodes ?? []) c.set(n.kind, (c.get(n.kind) ?? 0) + 1);
    return c;
  }, [graph]);

  const shown = useMemo<GraphData>(() => {
    if (!graph) return { nodes: [], edges: [] };
    const base = local && around ? neighbourhood(graph, around, 2) : graph;
    const q = parseQuery(query);
    const filtering = query.trim().length > 0;
    let nodes = base.nodes.filter((n) => !hidden.has(n.kind) && (ghosts || n.path) && (!filtering || (n.path ? matchesNote({ path: n.path, title: n.title, tags: n.tags }, q) : false)));
    let ids = new Set(nodes.map((n) => n.id));
    const edges = base.edges.filter((e) => ids.has(e.source) && ids.has(e.target));
    if (!lonely) {
      const linked = new Set(edges.flatMap((e) => [e.source, e.target]));
      nodes = nodes.filter((n) => linked.has(n.id) || n.id === around);
      ids = new Set(nodes.map((n) => n.id));
    }
    return { nodes, edges: edges.filter((e) => ids.has(e.source) && ids.has(e.target)) };
  }, [graph, query, hidden, ghosts, lonely, local, around]);

  const toggle = (k: GraphKind) => {
    const next = new Set(hidden);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    setHidden(next);
  };
  const seg = "h-8 rounded-[8px] px-3 text-[13px] text-muted hover:text-ink aria-pressed:bg-chip aria-pressed:text-ink";
  const realNotes = graph?.nodes.filter((n) => n.path).length ?? 0;
  const shownNotes = shown.nodes.filter((n) => n.path).length;

  return (
    <div className="flex h-full min-h-0">
      <div className="relative min-w-0 flex-1 bg-bg/40">
        {graph && shown.nodes.length > 0 && (
          <MemoryGraph
            graph={shown}
            selected={picked?.id}
            active={around}
            zoom={zoom}
            onSelect={setPicked}
            onOpen={(n) => (n.path ? onOpen(n.path, false) : onWrite?.(n.title))}
            className="absolute inset-0"
            label={`Graph of ${shown.nodes.length} notes and ${shown.edges.length} links`}
          />
        )}
        {graph && !shown.nodes.length && <p className="absolute inset-0 grid place-items-center text-[13px] text-muted">{graph.nodes.length ? "No notes match" : "No notes yet"}</p>}
        <div className="absolute left-4 top-4 flex items-center gap-2">
          <label className="flex h-9 w-[300px] max-md:w-[calc(100vw-120px)] items-center gap-2 rounded-[8px] border border-line bg-panel px-3 text-[13px] shadow-sm">
            <Search size={14} className="shrink-0 text-muted" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter: words, tag:#x, path:shared/" aria-label="Filter the graph" className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-faint" />
            {query && (
              <button onClick={() => setQuery("")} aria-label="Clear filter" className="text-muted hover:text-ink">
                <X size={13} />
              </button>
            )}
          </label>
          <span className="text-[12px] text-muted">
            {shownNotes === realNotes ? `${realNotes} notes` : `${shownNotes} of ${realNotes} notes`}
          </span>
        </div>
        <div className="absolute bottom-4 left-4 flex items-center gap-1 rounded-[10px] border border-line bg-panel p-1 shadow-sm">
          <button className={seg} aria-pressed={!local} onClick={() => setLocal(false)}>
            All notes
          </button>
          <button className={seg} aria-pressed={local} disabled={!around} onClick={() => setLocal(true)} title={around ? undefined : "Open a note first"}>
            Around this note
          </button>
          <button className="grid size-8 place-items-center rounded-[8px] text-muted hover:bg-hover hover:text-ink" onClick={() => zoom.current?.("fit")} aria-label="Fit everything in view" title="Fit everything in view">
            <Maximize2 size={14} />
          </button>
        </div>
        {picked && (
          <div className="absolute bottom-4 right-4 w-72 rounded-[12px] border border-line bg-panel p-3 shadow-float">
            <div className="flex items-start gap-2">
              <span className="mt-1.5 size-2.5 shrink-0 rounded-full" style={{ background: kindColor(picked.kind) }} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[14px] font-semibold">{picked.title}</div>
                <div className="truncate text-[12px] text-muted">{picked.path ? where(picked.path) : "Not written yet"}</div>
              </div>
              <button onClick={() => setPicked(null)} className="text-muted hover:text-ink" aria-label="Close">
                <X size={14} />
              </button>
            </div>
            <div className="mt-2.5 flex justify-end">
              {picked.path ? (
                <Button variant="primary" className="h-8" onClick={() => onOpen(picked.path!, false)}>
                  Open note
                </Button>
              ) : (
                onWrite && (
                  <Button variant="primary" className="h-8" onClick={() => onWrite(picked.title)}>
                    Write it
                  </Button>
                )
              )}
            </div>
          </div>
        )}
      </div>
      <aside aria-label="Graph settings" className="max-md:hidden w-[240px] shrink-0 overflow-y-auto border-l border-line px-3 py-3">
        <h3 className="px-1 pb-1 text-[12px] font-semibold text-muted">Colour by folder</h3>
        {GRAPH_KINDS.filter((k) => k !== "ghost" && counts.get(k)).map((k) => (
          <button key={k} aria-pressed={!hidden.has(k)} onClick={() => toggle(k)} className={cx("flex h-8 w-full items-center gap-2.5 rounded-[6px] px-1.5 text-[13px] hover:bg-hover", hidden.has(k) && "opacity-45")}>
            <span className="size-2.5 shrink-0 rounded-full" style={{ background: kindColor(k) }} />
            <span className="flex-1 text-left">{kindLabel(k)}</span>
            <span className="text-[11px] tabular-nums text-faint">{counts.get(k)}</span>
          </button>
        ))}
        <div className="my-3 h-px bg-line" />
        <h3 className="px-1 pb-1 text-[12px] font-semibold text-muted">Show</h3>
        <label className="flex h-8 items-center gap-2.5 px-1.5 text-[13px]">
          <input type="checkbox" checked={ghosts} onChange={(e) => setGhosts(e.target.checked)} className="accent-[color:var(--vault-link)]" />
          Notes not written yet
        </label>
        <label className="flex h-8 items-center gap-2.5 px-1.5 text-[13px]">
          <input type="checkbox" checked={lonely} onChange={(e) => setLonely(e.target.checked)} className="accent-[color:var(--vault-link)]" />
          Notes with no links
        </label>
      </aside>
    </div>
  );
}
