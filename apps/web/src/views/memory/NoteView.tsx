/** A note's shape, and the pieces of its history the panel beside it shows. */
import { useStore } from "../../store.ts";
import { cx, timeAgo, agentColor } from "../../components/ui.tsx";
import { type MemoryLevel } from "@bubble-ai/core";
import { Cards, whoIs } from "./parts.tsx";

export interface Note {
  path: string;
  title: string;
  tags: string[];
  links: string[];
  updatedAt: number;
  content: string;
  frontmatter: Record<string, string | string[]>;
  backlinks: string[];
  access: MemoryLevel;
  editedBy: string | null;
  editedAt: string | null;
}
export interface BlameBlock {
  hash: string;
  author: string;
  date: string;
  lines: string[];
}
export interface Commit {
  hash: string;
  author: string;
  date: string;
  message: string;
}

/** Blame blocks minus the note's frontmatter, which is bookkeeping rather than writing. */
function withoutFrontmatter(blocks: BlameBlock[]): BlameBlock[] {
  const lines = blocks.flatMap((b) => b.lines);
  const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  if (end < 0) return blocks;
  let n = 0;
  return blocks
    .map((b) => {
      const keep = b.lines.filter((_, i) => n + i > end);
      n += b.lines.length;
      return { ...b, lines: keep };
    })
    .filter((b) => b.lines.length);
}

export function Segmented({ mode, setMode, labels }: { mode: "read" | "authors"; setMode: (m: "read" | "authors") => void; labels: [string, string] }) {
  return (
    <div role="tablist" className="p-[2px] rounded-[8px] bg-side-active flex gap-0.5">
      {(["read", "authors"] as const).map((m, i) => (
        <button key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)} className={cx("flex-1 h-8 rounded-[6px] text-[13.5px] font-medium transition-colors", mode === m ? "bg-panel text-ink shadow-[0_1px_2px_rgba(0,0,0,.1),0_0_0_0.5px_var(--line2)]" : "text-muted hover:text-ink")}>
          {labels[i]}
        </button>
      ))}
    </div>
  );
}

export function HistoryList({ history, viewing, canEdit, onView, onRestore }: { history: Commit[] | null; viewing: { commit: Commit } | null; canEdit: boolean; onView: (c: Commit, current: boolean) => void; onRestore: (c: Commit) => void }) {
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  if (!history) return <p className="text-sm text-muted px-1">Loading…</p>;
  if (!history.length) return <p className="text-sm text-muted px-1">Not saved yet.</p>;
  return (
    <Cards className="rounded-[12px]!">
        {history.map((c, i) => {
          const w = whoIs(c.author, agents, members, 28);
          const on = viewing?.commit.hash === c.hash;
          return (
            <div key={c.hash} className={cx("flex items-center gap-2.5 px-3 py-2.5", on && "bg-hover")}>
              {w.avatar}
              <button onClick={() => onView(c, i === 0)} className="flex-1 min-w-0 text-left" title="See this version">
                <span className="block truncate text-body font-medium">{c.message}</span>
                <span className="block text-xs text-muted">
                  {w.name} · {timeAgo(c.date)}
                </span>
              </button>
              {i === 0 ? (
                <span className="text-xs text-muted">Current</span>
              ) : (
                canEdit && (
                  <button onClick={() => confirm("Bring this version back as a new change? Nothing is lost.") && onRestore(c)} className="h-8 px-3 rounded-[8px] border border-control-line bg-control text-[13px] font-medium hover:bg-hover">
                    Restore
                  </button>
                )
              )}
            </div>
          );
        })}
    </Cards>
  );
}

/** Who wrote what: every stretch of the note beside the person or helper who wrote it. */
export function Blame({ blocks }: { blocks: BlameBlock[] | null }) {
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  if (!blocks) return <p className="text-sm text-muted px-1">Loading…</p>;
  const shown = withoutFrontmatter(blocks).filter((b) => b.lines.some((l) => l.trim()));
  if (!shown.length) return <p className="text-sm text-muted px-1">Not saved yet.</p>;
  const tone = (author: string) => {
    const w = whoIs(author, agents, members);
    return w.agent ? agentColor(w.agent) : "var(--faint)";
  };
  return (
    <div>
      <div className="rounded-[12px] bg-card overflow-hidden">
        {shown.map((b, i) => {
          const w = whoIs(b.author, agents, members, 18);
          return (
            <div key={i} className="flex gap-3 py-2.5 pr-4 border-l-[3px]" style={{ borderColor: tone(b.author) }}>
              <div className="w-24 shrink-0 pl-3 pt-0.5 flex items-start gap-1.5 text-xs text-muted" title={`${w.name} · ${timeAgo(b.date)}`}>
                {w.avatar}
                <span className="truncate">{w.name}</span>
              </div>
              <div className="flex-1 min-w-0 text-[14px] whitespace-pre-wrap break-words">{b.lines.join("\n").trim()}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
