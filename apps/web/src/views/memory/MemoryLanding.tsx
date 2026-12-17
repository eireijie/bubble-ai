import { useEffect, useState } from "react";
import { api } from "../../api.ts";
import { go } from "../../router.ts";
import type { Hit, NoteMeta } from "./Sidebar.tsx";
import { useWhere } from "./LeftPanes.tsx";

/** The vault's front door; editing, folders and graphs remain in the existing workspace. */
export function MemoryLanding({ notes, onNew, onTools, onBack }: { notes: NoteMeta[] | null; onNew: () => void; onTools: () => void; onBack?: () => void }) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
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
  return <div className="min-h-0 flex-1 overflow-y-auto px-5 py-7 sm:px-8">
    <div className="mx-auto max-w-2xl space-y-5">
      {onBack && <button className="text-sm underline" onClick={onBack}>Back</button>}
      <div><h1 className="text-2xl font-bold">Memory</h1><p className="mt-2 text-sm leading-6 text-muted">What your agents remember. Your agents share this vault across AI tools, with access rules on each note. You can inspect, edit and undo what gets saved.</p></div>
      <label className="block text-sm font-medium">Search memory<input className="mt-2 w-full rounded-xl border border-line bg-card p-3 text-base outline-none focus:border-ring" value={query} onChange={e => setQuery(e.target.value)} placeholder="A person, preference or past project…" /></label>
      <div className="flex flex-wrap gap-3"><button className="rounded-lg bg-ink px-4 py-2 text-sm text-panel" onClick={onNew}>New note</button><button className="rounded-lg border border-line px-4 py-2 text-sm" onClick={onTools}>Files, graph & history</button></div>
      {error ? <p role="alert" className="text-sm text-bad">{error}</p> : !notes || !rows ? <p role="status" className="text-sm text-muted">{query ? "Searching memory…" : "Loading memory…"}</p> : rows.length ? <section aria-label={query ? "Search results" : "Recent memories"} className="divide-y divide-line rounded-xl border border-line">
        {rows.map(note => <button key={note.path} className="block w-full px-4 py-3 text-left hover:bg-hover" onClick={() => go({ view: "vault", path: note.path })}><span className="block break-words text-sm font-semibold">{note.title || note.path.split("/").pop()}</span><span className="block text-xs text-muted">{where(note.path)}</span></button>)}
      </section> : <p className="rounded-xl border border-dashed border-line p-5 text-sm text-muted">{query ? "No matching memories. Try another word." : "No memories yet. Tell your agent something worth keeping, or add a note yourself."}</p>}
      <p className="text-xs leading-5 text-muted">Shared notes and your notes are open to agents by default. New note shows its effective access before you save. Use Sharing to restrict a note.</p>
    </div>
  </div>;
}
