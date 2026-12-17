import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check } from "lucide-react";
import { type AccessRule } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useStore } from "../store.ts";
import { go } from "../router.ts";
import { AgentAvatar } from "../components/ui.tsx";
import { AccessDialog, folderPaths } from "../components/AccessDialog.tsx";
import { type GraphData } from "../components/MemoryGraph.tsx";
import { type Change } from "./MemoryHome.tsx";
import { StorageDialog } from "./memory/Storage.tsx";
import { DeleteFolderDialog, NewNoteDialog, RenameFolderDialog } from "./memory/NoteDialogs.tsx";
import { MemoryLanding } from "./memory/MemoryLanding.tsx";
import { Workspace } from "./memory/Workspace.tsx";
import { PhoneFiles, PhoneGraph, PhoneNote } from "./memory/PhoneVault.tsx";
import { GRAPH_TAB } from "./memory/vaultLogic.ts";
import { type NoteMeta } from "./memory/Sidebar.tsx";
import { MemoryDialog, Cards, folderSteps, isNotePath, keepMine, useIsPhone } from "./memory/parts.tsx";

const norm = (s: string) => s.trim().replace(/\.md$/i, "").toLowerCase();
const base = (p: string) => p.split("/").pop()!.replace(/\.md$/i, "");
/** A link's key with case, spaces, dashes and underscores not mattering. */
const loose = (s: string) =>
  norm(s)
    .split("/")
    .map((x) => x.replace(/[\s_-]+/g, " ").trim())
    .join("/");

/**
 * Memory, laid out like Obsidian. On a desktop: a ribbon, the file tree, notes in tabs and their
 * links beside them (Workspace). On a phone: the files screen, then a note with a bar of its links,
 * outline and history along the bottom.
 */
export function VaultView({ path, onBack }: { path: string | null; onBack?: () => void }) {
  const phone = useIsPhone();
  const [fileTools, setFileTools] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notes, setNotes] = useState<NoteMeta[] | null>(null);
  const [everything, setEverything] = useState<NoteMeta[] | null>(null);
  const [graph, setGraph] = useState<GraphData | null>(null);
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [creating, setCreating] = useState<{ dir: string; name?: string } | null>(null);
  const [sharing, setSharing] = useState<{ path: string; folder: boolean } | null>(null);
  const [folderDialog, setFolderDialog] = useState<{ kind: "rename" | "delete"; path: string } | null>(null);
  const [storageOpen, setStorageOpen] = useState(false);
  const [pickingAs, setPickingAs] = useState(false);
  // owners can look at memory the way one agent sees it
  const [viewAs, setViewAs] = useState<string | null>(null);
  const [rules, setRules] = useState<AccessRule[]>([]);
  // a note just created here opens straight into editing; the note remounts per path, so the intent lives here
  const pendingEdit = useRef<string | null>(null);
  const meId = useStore((s) => s.me?.user.id);
  const agents = useStore((s) => s.agents);
  const isOwner = useStore((s) => s.me?.role === "owner");
  // notes changed in Obsidian (or pushed from another computer): reload the list
  const memoryVersion = useStore((s) => s.memoryVersion);
  const asAgent = agents.find((a) => `agent:${a.id}` === viewAs);

  const refresh = useCallback(async () => {
    const as = viewAs ? `?as=${encodeURIComponent(viewAs)}` : "";
    const [list, rules, links, all, feed] = await Promise.all([
      api<NoteMeta[]>("GET", `/api/vault/notes${as}`),
      api<AccessRule[]>("GET", "/api/access/rules").catch(() => []),
      api<GraphData>("GET", `/api/vault/graph${as}`).catch(() => null),
      viewAs ? api<NoteMeta[]>("GET", "/api/vault/notes").catch(() => null) : Promise.resolve(null),
      // who changed what, newest first
      api<Change[]>("GET", "/api/vault/changes?limit=100").catch(() => []),
    ]);
    setNotes(list);
    setEverything(all ?? list);
    setGraph(links);
    setRules(rules);
    setChanges(feed);
  }, [viewAs]);
  useEffect(() => {
    void refresh().then(() => setLoadError(null), () => setLoadError("Couldn’t load memory. Your notes have not been changed."));
  }, [refresh, memoryVersion]);
  // edits made outside Bubble AI (Obsidian, a git pull) are picked up as the page opens; after that the hub says when memory changes
  useEffect(() => {
    api<{ changed: number }>("POST", "/api/vault/sync").then((r) => void (r.changed && refresh()), () => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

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
  const folders = useMemo(() => (everything ? folderPaths(everything) : []), [everything]);
  const canNew = !viewAs;

  return (
    <section className="flex-1 min-w-0 min-h-0 flex flex-col" aria-label="Memory">
      {loadError && <p role="alert" className="p-3 text-sm text-bad">{loadError}{" "}<button className="underline" onClick={() => void refresh().then(() => setLoadError(null), () => {})}>Retry</button></p>}
      {!path && fileTools && <button className="self-start px-5 py-2 text-sm underline" onClick={() => setFileTools(false)}>Back to recent memories</button>}
      <div className="flex-1 min-h-0 min-w-0 flex">
        {!path && !fileTools && !viewAs ? <MemoryLanding notes={notes} onNew={() => setCreating({ dir: keepMine(meId) })} onTools={() => setFileTools(true)} onBack={onBack} /> : !phone ? (
          <Workspace
            path={path}
            notes={notes ?? []}
            all={everything ?? notes ?? []}
            graph={graph}
            changes={changes}
            readOnly={!!viewAs}
            seeAs={asAgent ?? null}
            onStopSeeAs={() => setViewAs(null)}
            onSeeAs={isOwner && agents.length > 0 ? () => setPickingAs(true) : undefined}
            refresh={refresh}
            resolve={resolve}
            folders={folders}
            pendingEdit={pendingEdit}
            onNewNote={(dir, name) => canNew && setCreating({ dir: dir || keepMine(meId), name })}
            onWrite={viewAs ? undefined : writeMissing}
            onShare={(p, folder) => setSharing({ path: p, folder })}
            onRenameFolder={(dir) => setFolderDialog({ kind: "rename", path: dir })}
            onDeleteFolder={(dir) => setFolderDialog({ kind: "delete", path: dir })}
            onStorage={() => setStorageOpen(true)}
          />
        ) : path === GRAPH_TAB ? (
          <PhoneGraph graph={graph} onWrite={viewAs ? undefined : writeMissing} />
        ) : isNote ? (
          <PhoneNote
            path={path!}
            all={everything ?? notes ?? []}
            graph={graph}
            resolve={resolve}
            readOnly={!!viewAs}
            pendingEdit={pendingEdit}
            onWrite={viewAs ? undefined : writeMissing}
            onShare={() => setSharing({ path: path!, folder: false })}
            onStorage={() => setStorageOpen(true)}
            refresh={refresh}
          />
        ) : (
          <PhoneFiles
            notes={notes ?? []}
            changes={changes}
            readOnly={!!viewAs}
            folders={folders}
            onBack={onBack}
            onNewNote={(dir) => canNew && setCreating({ dir: dir || keepMine(meId) })}
            onShare={(p, folder) => setSharing({ path: p, folder })}
            onRenameFolder={(dir) => setFolderDialog({ kind: "rename", path: dir })}
            onDeleteFolder={(dir) => setFolderDialog({ kind: "delete", path: dir })}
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
          notes={everything ?? []}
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
          notes={everything ?? []}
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
      {pickingAs && <ViewAsDialog viewAs={viewAs} onClose={() => setPickingAs(false)} onPick={(v) => (setViewAs(v), setPickingAs(false))} />}
    </section>
  );
}

/** Pick an agent to see memory the way it does. The chip under the search says who, and its x ends it. */
function ViewAsDialog({ viewAs, onClose, onPick }: { viewAs: string | null; onClose: () => void; onPick: (v: string | null) => void }) {
  const agents = useStore((s) => s.agents);
  return (
    <MemoryDialog title="See as an agent" onClose={onClose}>
      <Cards>
        {agents.map((a) => (
          <button key={a.id} onClick={() => onPick(`agent:${a.id}`)} aria-pressed={viewAs === `agent:${a.id}`} className="w-full min-h-12 px-4 flex items-center gap-3 text-left hover:bg-hover/60">
            <AgentAvatar agent={a} size={30} interactive={false} />
            <span className="flex-1 text-body">{a.name}</span>
            {viewAs === `agent:${a.id}` && <Check size={16} className="text-muted" aria-hidden />}
          </button>
        ))}
      </Cards>
    </MemoryDialog>
  );
}
