import { useEffect, useRef, useState } from "react";
import { FileText, KeyRound, Link2, Paperclip, Search, X } from "lucide-react";
import { type LinkedItem, type VaultLinks, type VaultRefKind } from "@bubble-ai/core";
import { api, ApiError } from "../../api.ts";
import { useStore } from "../../store.ts";
import { go } from "../../router.ts";
import { cx } from "../../components/ui.tsx";
import { MemoryDialog } from "./parts.tsx";
import { tabForRef } from "./vaultLogic.ts";

const KIND_ICON = { note: FileText, file: Paperclip, password: KeyRound } as const;
const KIND_LABEL: Record<VaultRefKind, string> = { note: "note", file: "file", password: "password" };

function KindIcon({ kind }: { kind: VaultRefKind }) {
  const Icon = KIND_ICON[kind];
  return <Icon size={15} className="shrink-0 text-muted" aria-hidden />;
}

const head = "flex h-8 items-center gap-1.5 px-1 text-[12px] font-semibold text-muted";

/**
 * The vault items linked with one item (a note, file or password): what it links to and what links
 * to it, with the ones named in a note's own text marked "in text". Links made here can be removed;
 * "Link to…" adds one.
 */
export function LinkedItems({ itemRef, canEdit, onOpen }: { itemRef: string; canEdit: boolean; onOpen?: (tab: string) => void }) {
  const memoryVersion = useStore((s) => s.memoryVersion);
  const [data, setData] = useState<VaultLinks | null>(null);
  const [gone, setGone] = useState(false);
  const [failed, setFailed] = useState(false);
  const [picking, setPicking] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let live = true;
    api<VaultLinks>("GET", `/api/vault/links?ref=${encodeURIComponent(itemRef)}`).then(
      (d) => {
        if (!live) return;
        setData(d);
        setGone(false);
        setFailed(false);
      },
      (e) => {
        if (!live) return;
        setData(null);
        if (e instanceof ApiError && e.status === 404) setGone(true);
        else setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [itemRef, memoryVersion, version]);

  const open = (item: LinkedItem) => {
    if (item.missing) return;
    const tab = tabForRef(item.ref);
    if (!tab) return;
    if (onOpen) onOpen(tab);
    else go({ view: "vault", path: tab });
  };
  const remove = async (item: LinkedItem) => {
    try {
      await api("DELETE", "/api/vault/links", { from: itemRef, to: item.ref });
      setVersion((v) => v + 1);
    } catch (e) {
      alert((e as Error).message);
    }
  };

  if (gone) return <p className="px-1 text-[12px] text-faint">This item is gone.</p>;
  if (failed) return <p className="px-1 text-[12px] text-faint">Couldn’t load linked items.</p>;

  const rows = (list: LinkedItem[], direction: "linked" | "backlinks", empty: string) => (
    <ul className="m-0 list-none p-0">
      {list.map((it) => (
        <li key={it.ref} className="group flex items-center">
          <button
            onClick={() => open(it)}
            disabled={it.missing}
            aria-label={it.missing ? `${it.title} (deleted)` : `Open ${KIND_LABEL[it.kind]} ${it.title}`}
            className={cx("flex min-h-8 max-md:min-h-10 min-w-0 flex-1 items-center gap-2 rounded-[6px] px-1.5 py-1 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none", it.missing && "opacity-50")}
          >
            <KindIcon kind={it.kind} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] max-md:text-[15px]">{it.title}</span>
              {it.subtitle && <span className="block truncate text-[11px] text-faint">{it.subtitle}</span>}
            </span>
            {it.via === "text" && <span className="shrink-0 rounded-[4px] bg-chip px-1.5 text-[11px] leading-[18px] text-muted">in text</span>}
          </button>
          {canEdit && direction === "linked" && it.via === "link" && (
            <button onClick={() => remove(it)} aria-label={`Remove link to ${it.title}`} title="Remove link" className="ml-0.5 grid size-7 max-md:size-10 shrink-0 place-items-center rounded-[6px] text-muted outline-none hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/40">
              <X size={14} />
            </button>
          )}
        </li>
      ))}
      {data && !list.length && <li className="px-1 text-[12px] text-faint">{empty}</li>}
    </ul>
  );

  return (
    <div>
      <div className={head}>
        Linked items<span className="ml-auto font-normal tabular-nums">{data?.linked.length ?? ""}</span>
      </div>
      {rows(data?.linked ?? [], "linked", "Nothing linked yet.")}
      {canEdit && (
        <button onClick={() => setPicking(true)} className="mt-1 flex h-7 max-md:h-10 items-center gap-1.5 rounded-[6px] bg-chip px-2 text-[12px] max-md:text-[14px] outline-none hover:bg-line2 focus-visible:ring-2 focus-visible:ring-ring/40">
          <Link2 size={13} aria-hidden />
          Link to…
        </button>
      )}
      <div className={cx(head, "mt-3")}>
        Backlinks<span className="ml-auto font-normal tabular-nums">{data?.backlinks.length ?? ""}</span>
      </div>
      {rows(data?.backlinks ?? [], "backlinks", "Nothing links here.")}
      {picking && (
        <LinkPicker
          from={itemRef}
          onClose={() => setPicking(false)}
          onLinked={() => {
            setPicking(false);
            setVersion((v) => v + 1);
          }}
        />
      )}
    </div>
  );
}

type Filter = "all" | VaultRefKind;
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "note", label: "Notes" },
  { id: "file", label: "Files" },
  { id: "password", label: "Passwords" },
];

/**
 * Pick a vault item to link `from` to: search with an All / Notes / Files / Passwords filter, arrow
 * keys and Enter. Picking links them (POST /api/vault/links), or hands the item to `onPick` when given.
 */
export function LinkPicker({ from, onClose, onLinked, onPick }: { from?: string; onClose: () => void; onLinked?: () => void; onPick?: (item: LinkedItem) => void }) {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<Filter>("all");
  const [items, setItems] = useState<LinkedItem[] | null>(null);
  const [sel, setSel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q: q.trim() });
      if (kind !== "all") params.set("kind", kind);
      api<LinkedItem[]>("GET", `/api/vault/link-targets?${params}`).then(
        (r) => live && setItems(r.filter((i) => i.ref !== from)),
        () => live && setItems([]),
      );
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q, kind, from]);
  useEffect(() => setSel(0), [q, kind]);

  const rows = items ?? [];
  const choose = async (item: LinkedItem | undefined) => {
    if (!item || busy) return;
    if (onPick) return onPick(item);
    if (!from) return;
    setBusy(true);
    setError(null);
    try {
      await api("POST", "/api/vault/links", { from, to: item.ref });
      onLinked?.();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const move = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") (e.preventDefault(), setSel((s) => Math.min(s + 1, rows.length - 1)));
    else if (e.key === "ArrowUp") (e.preventDefault(), setSel((s) => Math.max(s - 1, 0)));
    else if (e.key === "Enter") (e.preventDefault(), choose(rows[sel]));
  };

  return (
    <MemoryDialog title="Link to…" onClose={onClose}>
      <div onKeyDown={move}>
        <label className="flex h-10 items-center gap-2 rounded-[8px] border border-control-line bg-control px-3 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30">
          <Search size={15} className="text-muted" aria-hidden />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search notes, files and passwords" className="min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint" />
        </label>
        <div role="tablist" aria-label="Kind" className="mt-2 flex gap-0.5 rounded-[8px] bg-side-active p-[2px]">
          {FILTERS.map((f) => (
            <button key={f.id} role="tab" aria-selected={kind === f.id} onClick={() => setKind(f.id)} className={cx("h-8 flex-1 rounded-[6px] text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/40", kind === f.id ? "bg-panel text-ink shadow-[0_1px_2px_rgba(0,0,0,.1),0_0_0_0.5px_var(--line2)]" : "text-muted hover:text-ink")}>
              {f.label}
            </button>
          ))}
        </div>
        <div role="listbox" aria-label="Items" className="mt-2 max-h-[46vh] overflow-y-auto">
          {rows.map((it, i) => (
            <button key={it.ref} role="option" aria-selected={i === sel} disabled={busy} onMouseEnter={() => setSel(i)} onClick={() => choose(it)} className={cx("flex min-h-11 w-full items-center gap-2.5 rounded-[8px] px-3 py-1.5 text-left text-[14px] outline-none", i === sel && "bg-accent-soft")}>
              <KindIcon kind={it.kind} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{it.title}</span>
                {it.subtitle && <span className="block truncate text-[12px] text-muted">{it.subtitle}</span>}
              </span>
            </button>
          ))}
          {items && !rows.length && <p className="px-3 py-2 text-[13px] text-muted">Nothing found.</p>}
        </div>
        {error && (
          <p role="alert" className="px-3 pt-2 text-[13px] text-bad">
            {error}
          </p>
        )}
      </div>
    </MemoryDialog>
  );
}
