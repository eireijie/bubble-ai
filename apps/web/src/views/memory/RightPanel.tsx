import { useEffect, useMemo, useState } from "react";
import { History, Link2, ListTree } from "lucide-react";
import { api } from "../../api.ts";
import { useStore } from "../../store.ts";
import { go } from "../../router.ts";
import { cx } from "../../components/ui.tsx";
import { MemoryGraph, neighbourhood, type GraphData } from "../../components/MemoryGraph.tsx";
import { Blame, HistoryList, Segmented, type BlameBlock, type Commit } from "./NoteView.tsx";
import { type NoteInfo } from "./NotePane.tsx";
import { formatVaultRef } from "@bubble-ai/core";
import { LinkedItems } from "./LinkedItems.tsx";
import { outline } from "./vaultLogic.ts";

export type RightTab = "links" | "outline" | "history";

interface Mention {
  path: string;
  title: string;
  snippets: string[];
}

/** A line of a note, safe to show, with links in it lit up. */
function snippetHtml(s: string): string {
  const esc = s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  return esc
    .replace(/!?\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_m, t: string, a?: string) => `<mark class="rounded-[3px] bg-accent-soft px-0.5 text-[color:var(--vault-link)]">${a ?? t}</mark>`)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
}

/**
 * Beside the open note, as Obsidian's right sidebar: what links here (with the line it's in), what
 * mentions it without a link, what it links to and a small graph; its outline; and its history.
 */
export function RightPanel({ info, graph, tab, setTab, readOnly, onOpen, onWrite, onChanged, sheet }: { sheet?: boolean; info: NoteInfo | null; graph: GraphData | null; tab: RightTab; setTab: (t: RightTab) => void; readOnly?: boolean; onOpen: (path: string, fresh: boolean) => void; onWrite?: (title: string) => void; onChanged: () => void }) {
  const seg = "grid h-7 flex-1 place-items-center rounded-[6px] text-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/40 aria-pressed:bg-chip aria-pressed:text-ink";
  return (
    <aside aria-label="About this note" className={cx("flex shrink-0 flex-col", sheet ? "h-full w-full" : "w-[300px] border-l border-line")}>
      <div className="flex h-11 shrink-0 items-center gap-1 px-2.5">
        <button className={seg} aria-pressed={tab === "links"} onClick={() => setTab("links")} aria-label="Links" title="Links">
          <Link2 size={16} />
        </button>
        <button className={seg} aria-pressed={tab === "outline"} onClick={() => setTab("outline")} aria-label="Outline" title="Outline">
          <ListTree size={16} />
        </button>
        <button className={seg} aria-pressed={tab === "history"} onClick={() => setTab("history")} aria-label="History" title="History">
          <History size={16} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {!info ? (
          <p className="px-1 pt-2 text-[13px] text-muted">Open a note to see its links.</p>
        ) : tab === "links" ? (
          <Links key={info.note.path} info={info} graph={graph} readOnly={readOnly} onOpen={onOpen} onWrite={onWrite} onChanged={onChanged} />
        ) : tab === "outline" ? (
          <Outline content={info.content} />
        ) : (
          <NoteHistory key={info.note.path} info={info} readOnly={readOnly} onChanged={onChanged} />
        )}
      </div>
    </aside>
  );
}

const head = "flex h-8 items-center gap-1.5 px-1 text-[12px] font-semibold text-muted";

function Links({ info, graph, readOnly, onOpen, onWrite, onChanged }: { info: NoteInfo; graph: GraphData | null; readOnly?: boolean; onOpen: (path: string, fresh: boolean) => void; onWrite?: (title: string) => void; onChanged: () => void }) {
  const path = info.note.path;
  const [mentions, setMentions] = useState<{ linked: Mention[]; unlinked: Mention[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const memoryVersion = useStore((s) => s.memoryVersion);
  useEffect(() => {
    let live = true;
    api<{ linked: Mention[]; unlinked: Mention[] }>("GET", `/api/vault/mentions?path=${encodeURIComponent(path)}`).then(
      (m) => live && setMentions(m),
      // an older hub: the backlinks, without the lines they're in
      () => live && setMentions({ linked: info.note.backlinks.map((p) => ({ path: p, title: p.split("/").pop()!.replace(/\.md$/i, ""), snippets: [] })), unlinked: [] }),
    );
    return () => {
      live = false;
    };
  }, [path, memoryVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  const local = useMemo(() => (graph ? neighbourhood(graph, path, 1) : null), [graph, path]);
  const titleOf = (p: string) => graph?.nodes.find((n) => n.path === p)?.title ?? p.split("/").pop()!.replace(/\.md$/i, "");
  const out = [...new Map((info.note.outgoing ?? []).map((o) => [o.path ?? `new:${o.target.toLowerCase()}`, { path: o.path, title: o.path ? titleOf(o.path) : o.target }])).values()];
  const linkIt = async (m: Mention) => {
    setBusy(m.path);
    try {
      await api("POST", "/api/vault/link-mention", { path: m.path, target: path });
      onChanged();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const card = "block w-full rounded-[8px] bg-card p-2.5 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/40";

  return (
    <div>
      <div className={head}>
        Linked mentions<span className="ml-auto font-normal tabular-nums">{mentions?.linked.length ?? ""}</span>
      </div>
      <div className="space-y-1.5">
        {mentions?.linked.map((m) => (
          <button key={m.path} className={card} onClick={(e) => onOpen(m.path, e.metaKey || e.ctrlKey)}>
            <div className="truncate text-[13px] font-semibold">{m.title}</div>
            {m.snippets.map((s, i) => (
              <div key={i} className="mt-1 line-clamp-3 text-[12px] leading-[18px] text-muted" dangerouslySetInnerHTML={{ __html: snippetHtml(s) }} />
            ))}
          </button>
        ))}
        {mentions && !mentions.linked.length && <p className="px-1 text-[12px] text-faint">No notes link here yet.</p>}
      </div>

      {!!mentions?.unlinked.length && (
        <>
          <div className={cx(head, "mt-4")}>
            Unlinked mentions<span className="ml-auto font-normal tabular-nums">{mentions.unlinked.length}</span>
          </div>
          <div className="space-y-1.5">
            {mentions.unlinked.map((m) => (
              <div key={m.path} className="rounded-[8px] bg-card p-2.5">
                <div className="flex items-center gap-2">
                  <button className="min-w-0 flex-1 truncate text-left text-[13px] font-semibold hover:underline" onClick={(e) => onOpen(m.path, e.metaKey || e.ctrlKey)}>
                    {m.title}
                  </button>
                  {!readOnly && (
                    <button disabled={busy === m.path} onClick={() => linkIt(m)} className="h-6 shrink-0 rounded-[6px] bg-chip px-2 text-[12px] hover:bg-line2 disabled:opacity-50">
                      Link
                    </button>
                  )}
                </div>
                {m.snippets.slice(0, 1).map((s, i) => (
                  <div key={i} className="mt-1 line-clamp-2 text-[12px] leading-[18px] text-muted" dangerouslySetInnerHTML={{ __html: snippetHtml(s) }} />
                ))}
              </div>
            ))}
          </div>
        </>
      )}

      {out.length > 0 && (
        <>
          <div className={cx(head, "mt-4")}>
            Links to<span className="ml-auto font-normal tabular-nums">{out.length}</span>
          </div>
          <div>
            {out.map((o) =>
              o.path ? (
                <button key={o.path} onClick={(e) => onOpen(o.path!, e.metaKey || e.ctrlKey)} className="flex h-7 max-md:h-10 w-full items-center rounded-[6px] px-1.5 text-left text-[13px] max-md:text-[15px] hover:bg-hover">
                  <span className="truncate">{o.title}</span>
                </button>
              ) : (
                <button key={`new:${o.title}`} disabled={readOnly || !onWrite} onClick={() => onWrite?.(o.title)} className="flex h-7 max-md:h-10 w-full items-center gap-2 rounded-[6px] px-1.5 text-left text-[13px] max-md:text-[15px] text-muted hover:bg-hover">
                  <span className="truncate underline decoration-dotted underline-offset-[3px]">{o.title}</span>
                  <span className="ml-auto shrink-0 text-[11px]">{readOnly || !onWrite ? "not written" : "Write it"}</span>
                </button>
              ),
            )}
          </div>
        </>
      )}

      <div className="mt-4">
        <LinkedItems itemRef={formatVaultRef("note", path)} canEdit={!readOnly} onOpen={(tab) => (tab.startsWith("@") ? go({ view: "vault", path: tab }) : onOpen(tab, false))} />
      </div>

      {local && local.nodes.length > 1 && (
        <>
          <div className={cx(head, "mt-4")}>Local graph</div>
          <div className="relative h-48 overflow-hidden rounded-[8px] bg-card">
            <MemoryGraph graph={local} variant="local" active={path} onOpen={(n) => n.path && onOpen(n.path, false)} className="absolute inset-0" label={`${local.nodes.length - 1} notes linked with this one`} />
          </div>
        </>
      )}
    </div>
  );
}

function Outline({ content }: { content: string }) {
  const heads = useMemo(() => outline(content), [content]);
  if (!heads.length) return <p className="px-1 pt-2 text-[13px] text-muted">No headings in this note.</p>;
  const min = Math.min(...heads.map((h) => h.level));
  const jump = (i: number) => {
    const all = document.querySelectorAll<HTMLElement>(".vault-note :is(h1,h2,h3,h4,h5,h6)");
    all[i]?.scrollIntoView({ block: "start" });
  };
  return (
    <nav aria-label="Outline" className="pt-1">
      {heads.map((h) => (
        <button key={h.index} onClick={() => jump(h.index)} className="flex h-7 max-md:h-10 w-full items-center rounded-[6px] pr-1.5 text-left text-[13px] max-md:text-[15px] hover:bg-hover" style={{ paddingLeft: 6 + (h.level - min) * 14 }}>
          <span className="truncate">{h.text}</span>
        </button>
      ))}
    </nav>
  );
}

function NoteHistory({ info, readOnly, onChanged }: { info: NoteInfo; readOnly?: boolean; onChanged: () => void }) {
  const path = info.note.path;
  const [mode, setMode] = useState<"read" | "authors">("read");
  const [history, setHistory] = useState<Commit[] | null>(null);
  const [blame, setBlame] = useState<BlameBlock[] | null>(null);
  const [viewing, setViewing] = useState<{ commit: Commit; content: string } | null>(null);
  const canEdit = !readOnly && (info.note.access === "edit" || info.note.access === "manage");
  useEffect(() => {
    api<Commit[]>("GET", `/api/vault/history?path=${encodeURIComponent(path)}`).then(setHistory, () => setHistory([]));
  }, [path, info.note.editedAt]);
  useEffect(() => {
    if (mode === "authors") api<BlameBlock[]>("GET", `/api/vault/blame?path=${encodeURIComponent(path)}`).then(setBlame, () => setBlame([]));
  }, [mode, path, info.note.editedAt]);
  const restore = async (c: Commit) => {
    try {
      const old = await api<{ content: string }>("GET", `/api/vault/at?path=${encodeURIComponent(path)}&rev=${c.hash}`);
      await api("PUT", "/api/vault/note", { path, content: old.content, message: `Restore the version from ${new Date(c.date).toLocaleString()}` });
      setViewing(null);
      onChanged();
    } catch (e) {
      alert((e as Error).message);
    }
  };
  return (
    <div className="space-y-3 pt-1">
      <Segmented mode={mode} setMode={setMode} labels={["Versions", "Who wrote what"]} />
      {mode === "authors" ? (
        <Blame blocks={blame} />
      ) : (
        <>
          <HistoryList history={history} viewing={viewing} canEdit={canEdit} onView={async (c, current) => (current ? setViewing(null) : setViewing({ commit: c, content: (await api<{ content: string }>("GET", `/api/vault/at?path=${encodeURIComponent(path)}&rev=${c.hash}`)).content }))} onRestore={restore} />
          {viewing && <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-[8px] bg-card p-3 font-mono text-[12px] leading-[18px]">{viewing.content}</pre>}
        </>
      )}
    </div>
  );
}
