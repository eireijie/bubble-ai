import { useState, type ReactNode } from "react";
import { Building2, Check, Link2, Plus, User } from "lucide-react";
import type { WorkspaceKind } from "@bubble-ai/core";
import { Segmented } from "../views/settings/parts.tsx";
import { mayLeave } from "../router.ts";
import { useStore } from "../store.ts";
import { createOrg, joinOrg, kindLabel, orgSummary, switchOrg, type Org } from "../orgs.ts";
import { Button, Field, Input, Modal, Popover, cx } from "./ui.tsx";

/** An organization's tile: a neutral rounded square with a line person (personal) or building (business), never a colored letter. */
export function OrgTile({ org, size = 36 }: { org?: Pick<Org, "id" | "name"> & { kind?: WorkspaceKind }; home?: boolean; size?: number; round?: boolean }) {
  const Icon = org?.kind === "personal" ? User : Building2;
  return (
    <span className="shrink-0 grid place-items-center bg-chip text-muted" style={{ width: size, height: size, borderRadius: size * 0.3 }} aria-hidden>
      <Icon size={size * 0.55} strokeWidth={1.7} />
    </span>
  );
}

/** Your organizations and which one is open; the first one the hub lists is your own. */
export function useOrgs(): { orgs: Org[]; current: Org | null; homeId: string | null } {
  const orgs = useStore((s) => s.orgs) ?? [];
  const me = useStore((s) => s.me);
  const current = orgs.find((o) => o.current) ?? orgs.find((o) => o.id === me?.workspace.id) ?? null;
  return { orgs, current, homeId: orgs[0]?.id ?? null };
}

const ROLE = { owner: "Owner", member: "Member", guest: "Guest" } as const;

/**
 * Every organization you're in (the open one has a blue check), New organization, and a field to
 * join one with an invite link or code. Shown as a popover beside the rail on desktops and as a
 * sheet on phones.
 */
/** Your workspaces, then New workspace and Join. `plain` draws it as part of a page (the Workspace page), not a menu. */
export function OrgList({ onDone, onNewOrg, plain }: { onDone: () => void; onNewOrg?: () => void; plain?: boolean }) {
  const me = useStore((s) => s.me)!;
  const { orgs } = useOrgs();
  const [busy, setBusy] = useState<string | null>(null);
  const [newOrg, setNewOrg] = useState(false);
  const [code, setCode] = useState("");
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // a hub without organizations lists none: then it's just this one
  const list: Pick<Org, "id" | "name" | "role" | "current" | "unread" | "kind">[] = orgs.length ? orgs : [{ id: me.workspace.id, name: me.workspace.name, role: me.role, current: true, unread: false }];

  const pick = async (o: (typeof list)[number]) => {
    if (o.current || o.id === me.workspace.id) return onDone();
    // asked while it can still be called off: afterwards this page has the other workspace's sign-in
    if (!mayLeave("#/")) return;
    setBusy(o.id);
    try {
      await switchOrg(o.id);
    } catch (e) {
      setBusy(null);
      alert(`Couldn't switch: ${(e as Error).message}`);
    }
  };
  const join = async () => {
    if (!code.trim() || joining || !mayLeave("#/")) return;
    setJoining(true);
    setError(null);
    try {
      await joinOrg(code);
    } catch (e) {
      setJoining(false);
      setError((e as Error).message);
    }
  };

  const row = "w-full flex items-center gap-3 min-h-11 px-3.5 rounded-xl text-left text-body hover:bg-hover";
  // a menu takes Escape and arrow keys; on a page it is just rows (a menu there would keep Escape from closing the pop-up)
  const item = plain ? undefined : "menuitem";
  return (
    <div role={plain ? "group" : "menu"} aria-label="Switch workspace" className="py-1.5">
      <div className="px-3.5 pt-1 pb-1.5 text-xs font-medium uppercase tracking-wide text-faint">Workspaces</div>
      {list.map((o) => {
        const isCurrent = o.current || o.id === me.workspace.id;
        return (
          <button key={o.id} role={item} disabled={!!busy} onClick={() => void pick(o)} className={cx(row, "min-h-[54px] disabled:opacity-60")}>
            <span className="relative">
              <OrgTile org={o} size={36} />
              {o.unread && !isCurrent && <span className="absolute -top-1 -right-1 size-2.5 rounded-full bg-badge ring-2 ring-panel" aria-label="New messages" />}
            </span>
            <span className="flex-1 min-w-0">
              <span className="block font-medium truncate">{o.name}</span>
              <span className="block text-xs text-faint truncate">{busy === o.id ? "Switching…" : `${kindLabel(o.kind)} · ${ROLE[o.role]}`}</span>
            </span>
            {isCurrent && <Check size={18} strokeWidth={2.2} className="shrink-0 text-badge" aria-label="Current" />}
          </button>
        );
      })}
      <div className="h-px bg-line mx-2 my-1.5" />
      {me.hubOwner !== false && (
        <button role={item} onClick={() => (onNewOrg ? onNewOrg() : setNewOrg(true))} className={row}>
          <Plus size={20} strokeWidth={1.7} className="text-muted" />
          <span className="flex-1">New workspace</span>
        </button>
      )}
      <div className={cx(row, "hover:bg-transparent pointer-events-none")}>
        <Link2 size={20} strokeWidth={1.7} className="text-muted" />
        <span className="flex-1">Join with an invite link</span>
      </div>
      <form
        className="px-2.5 pb-1.5 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void join();
        }}
      >
        <input value={code} onChange={(e) => setCode(e.target.value)} aria-label="Invite link or code" placeholder="https://…/#/join/…" className="flex-1 min-w-0 h-10 rounded-[8px] bg-chip px-4 text-sm outline-none placeholder:text-faint border border-control-line focus:border-ring" />
        <button disabled={!code.trim() || joining} className="h-10 px-5 rounded-[8px] bg-accent text-accent-ink text-sm font-medium disabled:opacity-50">
          {joining ? "Joining…" : "Join"}
        </button>
      </form>
      {error && <p className="px-3.5 pb-2 text-sm text-bad">{error}</p>}
      {newOrg && <NewOrgDialog onClose={() => setNewOrg(false)} />}
    </div>
  );
}

/** The popover version, for the Bubble AI ghost at the top of the desktop rail. */
export function OrgSwitcher({ trigger }: { trigger: (open: boolean, toggle: () => void) => ReactNode }) {
  // The dialog lives beside the popover, not in it: it is portaled to <body>, so a click in it would count as outside the popover and close it.
  const [newOrg, setNewOrg] = useState(false);
  return (
    <>
      <Popover up={false} className="w-[22rem] max-w-[calc(100vw-1rem)] !rounded-xl" trigger={trigger}>
        {(close) => (
          <OrgList
            onDone={close}
            onNewOrg={() => {
              close();
              setNewOrg(true);
            }}
          />
        )}
      </Popover>
      {newOrg && <NewOrgDialog onClose={() => setNewOrg(false)} />}
    </>
  );
}

/** Personal / Business, for a segmented control. */
export const WORKSPACE_KIND_OPTIONS: [WorkspaceKind, ReactNode][] = [
  ["personal", "Personal"],
  ["business", "Business"],
];

/** Name it, make it, and you're in it. */
export function NewOrgDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<WorkspaceKind>("business");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal title="New workspace" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim() || !mayLeave("#/")) return;
          setBusy(true);
          setError(null);
          try {
            await createOrg(name, undefined, kind);
          } catch (err) {
            setBusy(false);
            setError((err as Error).message);
          }
        }}
      >
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme Studio" maxLength={60} />
        </Field>
        <Field label="Kind">
          <Segmented label="Workspace kind" value={kind} onChange={setKind} options={WORKSPACE_KIND_OPTIONS} />
        </Field>
        {error && <p className="text-sm text-bad">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!name.trim() || busy}>
            {busy ? "Creating…" : "Create"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Paste the link someone sent you (or just its code). */
export function JoinOrgDialog({ onClose }: { onClose: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal title="Join with an invite link" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!code.trim() || !mayLeave("#/")) return;
          setBusy(true);
          setError(null);
          try {
            await joinOrg(code);
          } catch (err) {
            setBusy(false);
            setError((err as Error).message);
          }
        }}
      >
        <p className="text-sm text-muted">Paste the invite link someone sent you, or its code. You'll keep the workspaces you're already in.</p>
        <Field label="Invite link or code">
          <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="https://…/#/join/…" />
        </Field>
        {error && <p className="text-sm text-bad">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!code.trim() || busy}>
            {busy ? "Joining…" : "Join"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
