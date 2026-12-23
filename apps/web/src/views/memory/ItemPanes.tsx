import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Copy, Download, Eye, EyeOff, FileText, KeyRound, KeySquare, MoreHorizontal, Paperclip, Pencil, Plus, Search, StickyNote, Trash2 } from "lucide-react";
import { formatVaultRef, type VaultItemSummary, type VaultItemType } from "@bubble-ai/core";
import { api, fileUrl } from "../../api.ts";
import { useStore } from "../../store.ts";
import { copyText } from "../../clipboard.ts";
import { cx, Menu, timeAgo } from "../../components/ui.tsx";
import { SAVE_WORDS, useSave } from "../../components/FilePreview.tsx";
import { fileKind } from "../../components/fileKind.ts";
import { PaneHead } from "./LeftPanes.tsx";
import { LinkedItems } from "./LinkedItems.tsx";
import { ConfirmCard, MemoryDialog, pill } from "./parts.tsx";
import { PasswordForm, type PasswordDraft } from "./PasswordForm.tsx";
import { ExportDialog, ImportDialog } from "./PasswordTransfer.tsx";
import { PASSWORDS_TAB } from "./vaultLogic.ts";

/** A file somebody uploaded, as GET /api/files lists it. */
export interface SharedFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  uploaderKind: string;
  uploaderId: string;
  createdAt: string;
}

/** How long a revealed password stays on screen before it's masked again. */
export const REVEAL_MS = 30_000;
const MASK = "••••••••";

export const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

const TYPE_LABEL: Record<VaultItemType, string> = { login: "Login", credential: "Credential", note: "Secret note" };
const TYPE_ICON: Record<VaultItemType, (p: { size: number; className?: string }) => ReactNode> = {
  login: (p) => <KeyRound {...p} />,
  credential: (p) => <KeySquare {...p} />,
  note: (p) => <StickyNote {...p} />,
};

const row = "flex min-h-[44px] w-full items-center gap-2.5 rounded-[6px] px-2 py-1.5 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/40";

/** The filter box at the top of a list. */
function Filter({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="px-2.5 pb-2">
      <label className="flex h-8 items-center gap-2 rounded-[8px] bg-chip px-2.5 text-[13px] text-faint focus-within:text-muted">
        <Search size={14} className="shrink-0" />
        <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={label} aria-label={label} className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-faint" />
      </label>
    </div>
  );
}

/** Load a list once, and again when memory changes. */
function useList<T>(path: string, pick: (r: unknown) => T[], again = 0): T[] | null {
  const [list, setList] = useState<T[] | null>(null);
  const memoryVersion = useStore((s) => s.memoryVersion);
  const pickRef = useRef(pick);
  pickRef.current = pick;
  useEffect(() => {
    let on = true;
    api<unknown>("GET", path).then(
      (r) => on && setList(pickRef.current(r)),
      () => on && setList([]),
    );
    return () => {
      on = false;
    };
  }, [path, memoryVersion, again]);
  return list;
}

/** The files whose name has the filter's words in it, newest first. */
export function filterFiles(files: SharedFile[], q: string): SharedFile[] {
  const t = q.trim().toLowerCase();
  return files.filter((f) => !t || f.name.toLowerCase().includes(t)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
/** The passwords whose name, site or username has the filter in it. */
export function filterPasswords(items: VaultItemSummary[], q: string): VaultItemSummary[] {
  const t = q.trim().toLowerCase();
  return items.filter((i) => !t || `${i.name} ${i.site ?? ""} ${i.username ?? ""}`.toLowerCase().includes(t));
}
/** What's revealed for this item: a value shown for another item counts as nothing. */
export const revealedFor = <T,>(shown: { id: string; data: T } | null, id: string): T | null => (shown && shown.id === id ? shown.data : null);

/** Left pane: the files people and agents uploaded, newest first, with a filter. */
export function FilesPane({ active, onOpen }: { active: string | null; onOpen: (tab: string) => void }) {
  const files = useList<SharedFile>("/api/files", (r) => (Array.isArray(r) ? (r as SharedFile[]) : []));
  const [q, setQ] = useState("");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PaneHead title="Files" />
      <Filter value={q} onChange={setQ} label="Filter files" />
      <FileRows files={files} q={q} active={active} onOpen={onOpen} />
    </div>
  );
}

/** The file rows (and the empty line) of the Files pane. */
export function FileRows({ files, q, active, onOpen }: { files: SharedFile[] | null; q: string; active: string | null; onOpen: (tab: string) => void }) {
  const shown = useMemo(() => filterFiles(files ?? [], q), [files, q]);
  return (
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {files && !files.length && <p className="px-2 text-[13px] text-muted">No files yet</p>}
        {files && files.length > 0 && !shown.length && <p className="px-2 text-[13px] text-muted">No match</p>}
        {shown.map((f) => (
          <button key={f.id} className={cx(row, active === `@file/${f.id}` && "bg-chip")} onClick={() => onOpen(`@file/${f.id}`)}>
            <Paperclip size={15} className="shrink-0 text-muted" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px]">{f.name}</span>
              <span className="block truncate text-[11px] text-faint">
                {sizeText(f.size)} · {timeAgo(f.createdAt)}
              </span>
            </span>
          </button>
        ))}
      </div>
  );
}

/** Left pane: the Vault's passwords by name, with a filter. Never any value. */
export function PasswordsPane({ active, onOpen }: { active: string | null; onOpen: (tab: string) => void }) {
  const [again, setAgain] = useState(0);
  const items = useList<VaultItemSummary>("/api/vault/items", (r) => ((r as { items?: VaultItemSummary[] })?.items ?? []), again);
  const [q, setQ] = useState("");
  const isOwner = useStore((s) => s.me?.role === "owner");
  const [adding, setAdding] = useState(false);
  const [transfer, setTransfer] = useState<"import" | "export" | null>(null);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PaneHead title="Passwords">
        {isOwner && (
          <>
            <button className={small} aria-label="New password" title="New password" onClick={() => setAdding(true)}>
              <Plus size={15} />
            </button>
            <Menu
              align="right"
              trigger={(_open, toggle) => (
                <button className={small} aria-label="More" title="More" onClick={toggle}>
                  <MoreHorizontal size={15} />
                </button>
              )}
              items={[
                { label: "Import passwords…", onSelect: () => setTransfer("import") },
                { label: "Export passwords…", onSelect: () => setTransfer("export") },
              ]}
            />
          </>
        )}
      </PaneHead>
      {adding && (
        <NewPasswordDialog
          onClose={() => setAdding(false)}
          onCreated={(item) => {
            setAdding(false);
            setAgain((n) => n + 1);
            onOpen(`@password/${item.id}`);
          }}
        />
      )}
      {transfer === "import" && <ImportDialog onClose={() => setTransfer(null)} onImported={() => setAgain((n) => n + 1)} />}
      {transfer === "export" && <ExportDialog onClose={() => setTransfer(null)} />}
      <Filter value={q} onChange={setQ} label="Filter passwords" />
      <PasswordRows items={items} q={q} active={active} onOpen={onOpen} />
    </div>
  );
}

/** "New password": the empty form in a dialog; it opens the new item when saved. */
export function NewPasswordDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (item: VaultItemSummary) => void }) {
  return (
    <MemoryDialog title="New password" onClose={onClose}>
      <PasswordForm original={null} onSaved={onCreated} onCancel={onClose} />
    </MemoryDialog>
  );
}

/** The password rows (and the empty line) of the Passwords pane. */
export function PasswordRows({ items, q, active, onOpen }: { items: VaultItemSummary[] | null; q: string; active: string | null; onOpen: (tab: string) => void }) {
  const shown = useMemo(() => filterPasswords(items ?? [], q), [items, q]);
  return (
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {items && !items.length && <p className="px-2 text-[13px] text-muted">No passwords yet</p>}
        {items && items.length > 0 && !shown.length && <p className="px-2 text-[13px] text-muted">No match</p>}
        {shown.map((i) => (
          <button key={i.id} className={cx(row, active === `@password/${i.id}` && "bg-chip")} onClick={() => onOpen(`@password/${i.id}`)}>
            <span className="shrink-0 text-muted">{(TYPE_ICON[i.type] ?? TYPE_ICON.credential)({ size: 15 })}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px]">{i.name}</span>
              {(i.site || i.username) && <span className="block truncate text-[11px] text-faint">{i.site || i.username}</span>}
            </span>
          </button>
        ))}
      </div>
  );
}

// ---- the center views --------------------------------------------------------------------------

const page = "mx-auto h-full w-full max-w-[632px] overflow-y-auto px-5 pb-10 pt-8 max-md:px-4 max-md:pt-4";
const label = "text-[12px] text-muted";
const value = "min-w-0 flex-1 truncate text-[14px]";
const factRow = "flex min-h-[40px] items-center gap-3 border-b border-line py-1.5";

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className={factRow}>
      <span className={cx(label, "w-[84px] shrink-0")}>{name}</span>
      {children}
    </div>
  );
}

const small = "grid size-7 shrink-0 place-items-center rounded-[6px] text-muted outline-none hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50";

/** A copy button that says Copied for a moment. */
function CopyBtn({ text, get, aria }: { text?: string; get?: () => Promise<string | null>; aria: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(t);
  }, [done]);
  return (
    <button
      className={small}
      aria-label={aria}
      title={aria}
      onClick={async () => {
        try {
          const v = get ? await get() : text;
          if (v == null) return;
          await copyText(v);
          setDone(true);
        } catch {}
      }}
    >
      {done ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}

/** One uploaded file: what it is, a preview for pictures, Download, and what it's linked to. */
export function FileItem({ id, onOpen }: { id: string; onOpen?: (tab: string) => void }) {
  const [file, setFile] = useState<SharedFile | null | undefined>(undefined);
  const role = useStore((s) => s.me?.role);
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  useEffect(() => {
    let on = true;
    setFile(undefined);
    api<SharedFile[]>("GET", "/api/files").then(
      (l) => on && setFile(l.find((f) => f.id === id) ?? null),
      () => on && setFile(null),
    );
    return () => {
      on = false;
    };
  }, [id]);
  const [saved, save] = useSave(id, file?.name ?? "file");
  const image = !!file && fileKind(file.name) === "image";
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    setSrc(null);
    if (!image) return;
    let url: string | null = null;
    let gone = false;
    fileUrl(id).then(
      (u) => (gone ? URL.revokeObjectURL(u) : setSrc((url = u))),
      () => {},
    );
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, image]);
  if (file === undefined) return <div className={page} />;
  if (!file) return <div className={page}><p className="text-[13px] text-muted">This file isn't here any more</p></div>;
  const by = file.uploaderKind === "agent" ? agents.find((a) => a.id === file.uploaderId)?.name : members.find((m) => m.id === file.uploaderId)?.name;
  return (
    <div className={page}>
      <div className="flex items-start gap-3">
        <Paperclip size={20} className="mt-1 shrink-0 text-muted" />
        <h1 className="min-w-0 flex-1 break-words text-[20px] font-semibold">{file.name}</h1>
        <button className={cx(pill, "h-9 text-[13px]")} onClick={() => void save()} disabled={saved === "busy"}>
          <Download size={15} /> {saved && saved !== "busy" ? SAVE_WORDS[saved] : "Download"}
        </button>
      </div>
      <div className="mt-5">
        <Fact name="Type"><span className={value}>{file.mime || "Unknown"}</span></Fact>
        <Fact name="Size"><span className={value}>{sizeText(file.size)}</span></Fact>
        <Fact name="Uploaded"><span className={value}>{timeAgo(file.createdAt)}{by ? ` by ${by}` : ""}</span></Fact>
      </div>
      {image && src && <img src={src} alt={file.name} className="mt-5 max-h-[420px] max-w-full rounded-[8px] border border-line object-contain" />}
      {image && !src && <div className="mt-5 grid h-[120px] place-items-center rounded-[8px] bg-hover text-faint"><FileText size={24} strokeWidth={1.6} /></div>}
      <div className="mt-8">
        <LinkedItems itemRef={formatVaultRef("file", id)} canEdit={role !== "guest"} onOpen={onOpen} />
      </div>
    </div>
  );
}

/** What POST /api/vault/items/:id/reveal sends back. */
export interface Revealed {
  password?: string;
  notes?: string;
  totp?: string;
  values?: Record<string, string>;
  body?: string;
}

/** The site as a link, only when it's an http(s) address; otherwise plain text. */
function Site({ site }: { site: string }) {
  const url = /^https?:\/\//i.test(site) ? site : null;
  let safe: string | null = null;
  if (url) {
    try {
      const u = new URL(url);
      if (u.protocol === "http:" || u.protocol === "https:") safe = u.href;
    } catch {}
  }
  return safe ? (
    <a href={safe} target="_blank" rel="noopener noreferrer" className={cx(value, "text-[color:var(--vault-link)] hover:underline")}>
      {site}
    </a>
  ) : (
    <span className={value}>{site}</span>
  );
}

/**
 * One password: its name, type, site and username. The secret stays masked until the owner presses
 * Show (or Copy); it's kept only in this component's state, tied to the item, so opening another item
 * or tab masks it again. It clears itself after 30 seconds and when the pane closes.
 */
export function PasswordItem({ id, onOpen }: { id: string; onOpen?: (tab: string) => void }) {
  const isOwner = useStore((s) => s.me?.role === "owner");
  const [item, setItem] = useState<VaultItemSummary | null | undefined>(undefined);
  const [shown, setShown] = useState<{ id: string; data: Revealed } | null>(null);
  const [failed, setFailed] = useState(false);
  /** null: not editing; "loading": fetching the values to fill in; else the values the form starts from */
  const [editing, setEditing] = useState<null | "loading" | PasswordDraft>(null);
  const [asking, setAsking] = useState(false);
  const [saved, setSaved] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setShown(null);
  }, []);
  // another item (or leaving): masked again
  useEffect(() => {
    setFailed(false);
    setEditing(null);
    setSaved(false);
    return clear;
  }, [id, clear]);
  useEffect(() => {
    let on = true;
    setItem(undefined);
    api<{ items?: VaultItemSummary[] }>("GET", "/api/vault/items").then(
      (r) => on && setItem(r.items?.find((i) => i.id === id) ?? null),
      () => on && setItem(null),
    );
    return () => {
      on = false;
    };
  }, [id]);

  const fetchSecret = async (): Promise<Revealed | null> => {
    try {
      return await api<Revealed>("POST", `/api/vault/items/${encodeURIComponent(id)}/reveal`);
    } catch {
      setFailed(true);
      return null;
    }
  };
  const show = async () => {
    const data = await fetchSecret();
    if (!data) return;
    setFailed(false);
    setShown({ id, data });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(clear, REVEAL_MS);
  };
  const open = revealedFor(shown, id);

  /** one audited reveal ("to edit") fills the form; nothing from it stays once the form closes */
  const edit = async () => {
    if (!item || editing) return;
    setEditing("loading");
    setSaved(false);
    clear();
    try {
      const r = await api<Revealed>("POST", `/api/vault/items/${encodeURIComponent(id)}/reveal`, { why: "edit" });
      setEditing(draftOf(item, r));
    } catch {
      setEditing(null);
      setFailed(true);
    }
  };
  const remove = async () => {
    await api("DELETE", `/api/vault/items/${encodeURIComponent(id)}`);
    useStore.setState((s) => ({ memoryVersion: s.memoryVersion + 1 }));
    onOpen?.(PASSWORDS_TAB);
  };

  if (item === undefined) return <div className={page} />;
  if (!item) return <div className={page}><p className="text-[13px] text-muted">This password isn't here any more</p></div>;
  if (editing && editing !== "loading") {
    return (
      <div className={page}>
        <h1 className="mb-5 break-words text-[20px] font-semibold">Edit password</h1>
        <PasswordForm
          item={item}
          original={editing}
          onCancel={() => setEditing(null)}
          onSaved={(next) => {
            setItem(next);
            setEditing(null);
            setSaved(true);
            useStore.setState((s) => ({ memoryVersion: s.memoryVersion + 1 }));
          }}
        />
      </div>
    );
  }
  return (
    <>
      <PasswordView id={id} item={item} open={open} isOwner={isOwner} failed={failed} saved={saved} editing={editing === "loading"} onEdit={() => void edit()} onDelete={() => setAsking(true)} onShow={() => void show()} onHide={clear} secret={fetchSecret} onOpen={onOpen} />
      {asking && <DeletePasswordDialog name={item.name} onClose={() => setAsking(false)} onDelete={remove} />}
    </>
  );
}

/** The values the edit form starts from: what's saved plus what /reveal returned. */
export function draftOf(item: VaultItemSummary, r: Revealed): PasswordDraft {
  return { name: item.name, username: item.username ?? "", password: r.password ?? "", url: item.url ?? "", notes: r.notes ?? "", tags: item.tags ?? [] };
}

/** Are you sure? Deleting a password can't be undone. */
export function DeletePasswordDialog({ name, onClose, onDelete }: { name: string; onClose: () => void; onDelete: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <ConfirmCard
      icon={<Trash2 size={22} />}
      title={`Delete ${name}?`}
      action="Delete password"
      busy={busy}
      onClose={onClose}
      onAction={async () => {
        setBusy(true);
        try {
          await onDelete();
        } catch (e) {
          setError((e as Error).message);
          setBusy(false);
        }
      }}
    >
      <p>This can't be undone.</p>
      {error && <p className="mt-2 text-bad">{error}</p>}
    </ConfirmCard>
  );
}

/** The password page itself: masked unless `open` holds what Show fetched. */
export function PasswordView({ id, item, open, isOwner, failed, saved, editing, onEdit, onDelete, onShow, onHide, secret, onOpen }: { id: string; item: VaultItemSummary; open: Revealed | null; isOwner: boolean; failed?: boolean; saved?: boolean; editing?: boolean; onEdit?: () => void; onDelete?: () => void; onShow: () => void; onHide: () => void; secret: () => Promise<Revealed | null>; onOpen?: (tab: string) => void }) {
  const clear = onHide;
  const icon = (TYPE_ICON[item.type] ?? TYPE_ICON.credential)({ size: 20, className: "mt-1 shrink-0 text-muted" });
  const toggle = (
    <button className={small} aria-label={open ? "Hide" : "Show"} title={open ? "Hide" : "Show"} onClick={() => (open ? clear() : onShow())}>
      {open ? <EyeOff size={14} /> : <Eye size={14} />}
    </button>
  );
  /** copy without keeping it on screen */
  const copying = (pick: (r: Revealed) => string | undefined) => async () => pick(open ?? (await secret()) ?? {}) ?? null;

  return (
    <div className={page}>
      <div className="flex items-start gap-3">
        {icon}
        <h1 className="min-w-0 flex-1 break-words text-[20px] font-semibold">{item.name}</h1>
        {isOwner && item.type === "login" && onEdit && (
          <>
            <button className={cx(pill, "h-9 text-[13px]")} onClick={onEdit} disabled={editing}>
              <Pencil size={15} /> Edit
            </button>
            {onDelete && (
              <button className={cx(small, "size-9")} aria-label="Delete password" title="Delete password" onClick={onDelete}>
                <Trash2 size={15} />
              </button>
            )}
          </>
        )}
      </div>
      <div className="mt-5">
        <Fact name="Type"><span className={value}>{TYPE_LABEL[item.type] ?? item.type}</span></Fact>
        {item.site && <Fact name="Site"><Site site={item.site} /></Fact>}
        {item.url && item.url !== item.site && <Fact name="URL"><Site site={item.url} /></Fact>}
        {item.username && (
          <Fact name="Username">
            <span className={value}>{item.username}</span>
            <CopyBtn text={item.username} aria="Copy username" />
          </Fact>
        )}
        {item.type === "login" && (
          <Fact name="Password">
            <span className={cx(value, "font-mono")}>{open ? (open.password ?? "") : MASK}</span>
            {isOwner && (
              <>
                {toggle}
                <CopyBtn get={copying((r) => r.password)} aria="Copy password" />
              </>
            )}
          </Fact>
        )}
        {item.type === "login" && item.hasNotes && (
          <Fact name="Notes">
            <span className={cx(value, open ? "whitespace-pre-wrap break-words" : "font-mono")}>{open ? (open.notes ?? "") : MASK}</span>
            {isOwner && <CopyBtn get={copying((r) => r.notes)} aria="Copy notes" />}
          </Fact>
        )}
        {item.tags?.length > 0 && (
          <Fact name="Tags">
            <span className="flex min-w-0 flex-1 flex-wrap gap-1.5">
              {item.tags.map((t) => (
                <span key={t} className="inline-flex h-6 items-center rounded-[6px] bg-chip px-2 text-[12px]">{t}</span>
              ))}
            </span>
          </Fact>
        )}
        {item.type === "credential" &&
          item.keys.map((k) => (
            <Fact key={k} name={k}>
              <span className={cx(value, "font-mono")}>{open ? (open.values?.[k] ?? "") : MASK}</span>
              {isOwner && <CopyBtn get={copying((r) => r.values?.[k])} aria={`Copy ${k}`} />}
            </Fact>
          ))}
        {item.type === "note" && (
          <Fact name="Note">
            <span className={cx(value, open ? "whitespace-pre-wrap break-words" : "font-mono")}>{open ? (open.body ?? "") : MASK}</span>
            {isOwner && <CopyBtn get={copying((r) => r.body)} aria="Copy note" />}
          </Fact>
        )}
      </div>
      {isOwner && item.type !== "login" && (
        <div className="mt-3">
          <button className={cx(pill, "h-9 text-[13px]")} onClick={() => (open ? clear() : onShow())}>
            {open ? <EyeOff size={15} /> : <Eye size={15} />} {open ? "Hide" : "Show"}
          </button>
        </div>
      )}
      {failed && <p className="mt-3 text-[13px] text-bad">Couldn't open it</p>}
      {saved && (
        <p role="status" className="mt-3 text-[12px] text-muted">
          Saved · Edited {timeAgo(item.updatedAt)}
        </p>
      )}
      <div className="mt-8">
        <LinkedItems itemRef={formatVaultRef("password", id)} canEdit={isOwner} onOpen={onOpen} />
      </div>
    </div>
  );
}
