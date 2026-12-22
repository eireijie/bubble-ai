import { useEffect, useState } from "react";
import { Info } from "lucide-react";
import { api } from "../../api.ts";
import { go } from "../../router.ts";
import type { Hit, NoteMeta } from "./Sidebar.tsx";
import { useWhere } from "./LeftPanes.tsx";
import { shortWhen } from "./logic.ts";

/** The vault's front door; editing, folders and graphs remain in the existing workspace. */
export function MemoryLanding({ notes, onNew, onTools, onBack }: { notes: NoteMeta[] | null; onNew: () => void; onTools: () => void; onBack?: () => void }) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAccess, setShowAccess] = useState(false);
  const where = useWhere();
  useEffect(() => {
    let live = true;
    setHits(null); setError(null);
    if (!query.trim()) return;
    const timer = setTimeout(() => {
      api<Hit[]>("GET", `/api/vault/search?q=${encodeURIComponent(query.trim())}&limit=30`)
        .then(value => { if (live) setHits(value); }, () => { if (live) setError("Couldn’t search memory. Try changing your search or reopening Memory."); });
    }, 150);
    return () => { live = false; clearTimeout(timer); };
  }, [query]);
  const recent = [...notes ?? []].filter(n => !/\/skills\/|\/(SOUL|First chat)\.md$/i.test(n.path)).sort((a,b) => b.updatedAt - a.updatedAt);
  const rows = query.trim() ? hits : recent.slice(0, 30);
  const updated = new Map((notes ?? []).map(n => [n.path, n.updatedAt] as const));
  // the folder only when it isn't the default Shared one, then when it last changed
  const caption = (path: string) => {
    const folder = path.split("/").slice(0, -1).join("/").toLowerCase() === "shared" ? "" : where(path);
    const when = shortWhen(updated.get(path) ?? 0);
    return [folder, when && `Updated ${when}`].filter(Boolean).join(" · ");
  };
  return <div className="min-h-0 flex-1 overflow-y-auto px-5 py-7 sm:px-8">
    <div className="mx-auto max-w-2xl space-y-5">
      {onBack && <button className="text-sm underline" onClick={onBack}>Back</button>}
      <div>
        <div className="flex items-center gap-2"><h1 className="t-title">Memory</h1><button type="button" className="ibtn" aria-expanded={showAccess} aria-label="Who can see notes?" title="Who can see notes?" onClick={() => setShowAccess(v => !v)}><Info size={16} /></button></div>
        {showAccess && <p className="mt-2 text-xs leading-5 text-muted">What your agents remember is shared across their AI tools. Shared notes and your notes are open to agents by default; use Sharing on a note to restrict it. New note shows its access before you save, and you can inspect, edit and undo what gets saved.</p>}
      </div>
      <label className="block"><span className="sr-only">Search memory</span><input className="w-full rounded-xl border border-line bg-card p-3 text-base outline-none focus:border-ring" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search memory: a person, preference or project" /></label>
      <div className="flex flex-wrap gap-3"><button className="rounded-lg bg-ink px-4 py-2 text-sm text-panel" onClick={onNew}>New note</button><button className="rounded-lg border border-line px-4 py-2 text-sm" onClick={onTools}>Files, graph & history</button></div>
      {error ? <p role="alert" className="text-sm text-bad">{error}</p> : !notes || !rows ? <p role="status" className="text-sm text-muted">{query ? "Searching memory…" : "Loading memory…"}</p> : rows.length ? <section aria-label={query ? "Search results" : "Recent memories"} className="divide-y divide-line rounded-xl border border-line">
        {rows.map(note => <button key={note.path} className="block w-full px-4 py-3 text-left hover:bg-hover" onClick={() => go({ view: "vault", path: note.path })}><span className="block break-words text-sm font-semibold">{note.title || note.path.split("/").pop()}</span>{caption(note.path) && <span className="block text-xs text-muted">{caption(note.path)}</span>}</button>)}
      </section> : <p className="rounded-xl border border-dashed border-line p-5 text-sm text-muted">{query ? "No matching memories. Try another word." : "No memories yet. Tell your agent something worth keeping, or add a note yourself."}</p>}
    </div>
  </div>;
}
