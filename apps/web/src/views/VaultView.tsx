import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type AccessRule } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useStore } from "../store.ts";
import { go } from "../router.ts";
import { AccessDialog, folderPaths } from "../components/AccessDialog.tsx";
import { type GraphData } from "../components/MemoryGraph.tsx";
import { type Change } from "./MemoryHome.tsx";
import { StorageDialog } from "./memory/Storage.tsx";
import { DeleteFolderDialog, NewNoteDialog, RenameFolderDialog } from "./memory/NoteDialogs.tsx";
import { followKept } from "./memory/noteSaver.ts";
import { Workspace } from "./memory/Workspace.tsx";
import { PhoneFiles, PhoneGraph, PhoneNote } from "./memory/PhoneVault.tsx";
import { GRAPH_TAB } from "./memory/vaultLogic.ts";
import { type NoteMeta } from "./memory/Sidebar.tsx";
import { folderSteps, isNotePath, keepMine, useIsPhone } from "./memory/parts.tsx";
import { keep, recall } from "./vault/kept.ts";

const NO_RULES: AccessRule[] = [];
const norm = (s: string) => s.trim().replace(/\.md$/i, "").toLowerCase();
const base = (p: string) => p.split("/").pop()!.replace(/\.md$/i, "");
/** A link's key with case, spaces, dashes and underscores not mattering. */
const loose = (s: string) =>
  norm(s)
    .split("/")
    .map((x) => x.replace(/[\s_-]+/g, " ").trim())
    .join("/");

/** What the page draws from, kept so coming back from Files or Passwords shows it at once. */
interface Got {
  notes: NoteMeta[];
  graph: GraphData | null;
  rules: AccessRule[];
  changes: Change[];
}

/**
 * The Vault's notes. On a desktop: the tree beside everyone's notes as one picture, or beside the
 * note that's open (Workspace). On a phone: the tree, then a note with a bar of its links, outline
 * and history along the bottom.
 */
export function VaultView({ path, onBack }: { path: string | null; onBack?: () => void }) {
  const phone = useIsPhone();
  const [loadError, setLoadError] = useState<string | null>(null);
  const [got, setGot] = useState<Got | null>(() => recall<Got>("notes") ?? null);
  const { notes = null, graph = null, changes = null } = got ?? {};
  const rules = got?.rules ?? NO_RULES;
  const [creating, setCreating] = useState<{ dir: string; name?: string } | null>(null);
  const [sharing, setSharing] = useState<{ path: string; folder: boolean } | null>(null);
  const [folderDialog, setFolderDialog] = useState<{ kind: "rename" | "delete"; path: string } | null>(null);
  const [storageOpen, setStorageOpen] = useState(false);
  // a note just created here opens straight into editing; the note remounts per path, so the intent lives here
  const pendingEdit = useRef<string | null>(null);
  const meId = useStore((s) => s.me?.user.id);
  // guests read shared notes and change none
  const readOnly = useStore((s) => s.me?.role === "guest");
  // notes changed in Obsidian (or pushed from another computer): reload the list
  const memoryVersion = useStore((s) => s.memoryVersion);
  const asked = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const [notes, rules, graph, changes] = await Promise.all([
      api<NoteMeta[]>("GET", "/api/vault/notes"),
      api<AccessRule[]>("GET", "/api/access/rules").catch(() => []),
      api<GraphData>("GET", "/api/vault/graph").catch(() => ({ nodes: [], edges: [] })),
      // who changed what, newest first
      api<Change[]>("GET", "/api/vault/changes?limit=100").catch(() => []),
    ]);
    if (mine === asked.current) setGot(keep("notes", { notes, rules, graph, changes }));
  }, []);
  useEffect(() => {
    void refresh().then(() => setLoadError(null), () => setLoadError("Couldn’t load your notes. Nothing was changed."));
  }, [refresh, memoryVersion]);
  // edits made outside Bubble AI (Obsidian, a git pull) are picked up as the page opens; after that the hub says when memory changes
  useEffect(() => {
    api<{ changed: number }>("POST", "/api/vault/sync").then((r) => void (r.changed && refresh()), () => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // words typed on this device that never got to the server find their note again, when it was moved meanwhile
  const workspaceId = useStore((s) => s.me?.workspace.id);
  const listed = !!notes;
  useEffect(() => {
    if (notes && workspaceId && meId && !readOnly) void followKept(workspaceId, meId, notes.map((n) => n.path), path);
  }, [listed, workspaceId, meId]); // eslint-disable-line react-hooks/exhaustive-deps

  const isNote = !!path && isNotePath(path);

  /**
   * Obsidian-style resolution, as the hub's linkResolver does it: exact path, then exact file name,
   * then the same ignoring case, spaces, dashes and underscores ([[Cloudflare Pages]] finds
   * cloudflare-pages.md), then the note's title. Among several, the linking note's own scope wins.
   */
  const resolve = useCallback(
    (target: string, from?: string | null): string | null => {
      if (!notes) return null;
      const t = norm(target);
      if (!t) return null;
      const exact = notes.find((n) => norm(n.path) === t);
      if (exact) return exact.path;
      const scope = from?.split("/").slice(0, from.startsWith("shared/") ? 1 : 2).join("/");
      const pick = (found: NoteMeta[]) => (found.length ? (scope && found.find((n) => n.path.startsWith(scope + "/"))?.path) || found[0].path : null);
      const k = loose(t);
      if (t.includes("/")) return pick(notes.filter((n) => norm(n.path).endsWith("/" + t))) ?? pick(notes.filter((n) => loose(n.path) === k || loose(n.path).endsWith("/" + k)));
      return pick(notes.filter((n) => norm(base(n.path)) === t)) ?? pick(notes.filter((n) => loose(base(n.path)) === k)) ?? pick(notes.filter((n) => !!n.title?.trim() && loose(n.title) === k));
    },
    [notes],
  );

  const newNoteDir = isNote ? path!.split("/").slice(0, -1).join("/") : keepMine(meId);
  /** A note that's linked to but not written yet: write it next to the first note that links to it. */
  const writeMissing = (title: string) => {
    const from = graph?.edges.find((e) => e.target === `ghost:${title}`)?.source;
    setCreating({ dir: from ? from.split("/").slice(0, -1).join("/") : newNoteDir, name: title });
  };
  const folders = useMemo(() => (notes ? folderPaths(notes) : []), [notes]);
  const newNote = (dir: string, name?: string) => !readOnly && setCreating({ dir: dir || keepMine(meId), name });

  return (
    <section className="flex-1 min-w-0 min-h-0 flex flex-col" aria-label="Notes">
      {loadError && (
        <p role="alert" className="flex items-center gap-3 px-5 py-2.5 text-sm text-bad">
          {loadError}
          <button type="button" className="kit-pill" onClick={() => void refresh().then(() => setLoadError(null), () => {})}>
            Try again
          </button>
        </p>
      )}
      <div className="flex-1 min-h-0 min-w-0 flex">
        {!phone ? (
          <Workspace
            path={path}
            notes={notes}
            graph={graph}
            changes={changes}
            rules={rules}
            readOnly={readOnly}
            refresh={refresh}
            resolve={resolve}
            folders={folders}
            pendingEdit={pendingEdit}
            onNewNote={newNote}
            onWrite={readOnly ? undefined : writeMissing}
            onShare={(p, folder) => setSharing({ path: p, folder })}
            onRenameFolder={(dir) => setFolderDialog({ kind: "rename", path: dir })}
            onDeleteFolder={(dir) => setFolderDialog({ kind: "delete", path: dir })}
            onStorage={() => setStorageOpen(true)}
          />
        ) : path === GRAPH_TAB ? (
          <PhoneGraph graph={graph} notes={notes} rules={rules} pendingEdit={pendingEdit} onWrite={readOnly ? undefined : writeMissing} refresh={refresh} />
        ) : isNote ? (
          <PhoneNote
            path={path!}
            all={notes ?? []}
            graph={graph}
            resolve={resolve}
            readOnly={readOnly}
            pendingEdit={pendingEdit}
            onWrite={readOnly ? undefined : writeMissing}
            onShare={() => setSharing({ path: path!, folder: false })}
            onStorage={() => setStorageOpen(true)}
            refresh={refresh}
          />
        ) : (
          <PhoneFiles
            notes={notes ?? []}
            loaded={!!notes}
            changes={changes}
            rules={rules}
            readOnly={readOnly}
            folders={folders}
            reveal={path}
            pendingEdit={pendingEdit}
            onBack={onBack}
            onNewNote={newNote}
            onShare={(p, folder) => setSharing({ path: p, folder })}
            onRenameFolder={(dir) => setFolderDialog({ kind: "rename", path: dir })}
            onDeleteFolder={(dir) => setFolderDialog({ kind: "delete", path: dir })}
            onStorage={() => setStorageOpen(true)}
            refresh={refresh}
          />
        )}
      </div>

      {creating !== null && (
        <NewNoteDialog
          initial={creating.dir}
          initialName={creating.name}
          folders={folders}
          onClose={() => setCreating(null)}
          onCreated={async (p, hasBody) => {
            setCreating(null);
            await refresh();
            if (!hasBody) pendingEdit.current = p;
            go({ view: "vault", path: p });
          }}
        />
      )}
      {sharing && <AccessDialog path={sharing.path} folder={sharing.folder} onClose={() => setSharing(null)} onChanged={refresh} />}
      {folderDialog?.kind === "rename" && (
        <RenameFolderDialog
          path={folderDialog.path}
          notes={notes ?? []}
          rules={rules}
          onClose={() => setFolderDialog(null)}
          onChanged={refresh}
          onDone={async (to) => {
            setFolderDialog(null);
            await refresh();
            go({ view: "vault", path: to });
          }}
        />
      )}
      {folderDialog?.kind === "delete" && (
        <DeleteFolderDialog
          path={folderDialog.path}
          notes={notes ?? []}
          rules={rules}
          onClose={() => setFolderDialog(null)}
          onChanged={refresh}
          onDone={async () => {
            const up = folderSteps(folderDialog.path).slice(0, -1).join("/") || null;
            setFolderDialog(null);
            await refresh();
            go({ view: "vault", path: up });
          }}
        />
      )}
      {storageOpen && <StorageDialog onClose={() => setStorageOpen(false)} />}
    </section>
  );
}
