import { useCallback, useEffect, useState } from "react";
import { Building2, Plus, User, X } from "lucide-react";
import type { Agent } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useStore } from "../store.ts";
import type { Org } from "../orgs.ts";
import { ACCESS_LABEL, ACCESS_SCOPE } from "../visitors.ts";
import { cx } from "../components/ui.tsx";

/** GET /api/agents/:id/grants */
export interface Grant {
  agentId: string;
  workspaceId: string;
  workspaceName: string | null;
  access: "read" | "edit";
}

const CARD = "overflow-hidden rounded-[12px] bg-card divide-y divide-line";
const ROW = "flex min-h-[46px] items-center gap-3 px-3.5 text-[14px]";
const INLINE_SELECT = "-ml-1 h-6 max-w-full cursor-pointer rounded-[6px] border-0 bg-transparent px-1 text-[13px] text-muted hover:text-ink max-sm:h-11";
const SELECT = "h-9 shrink-0 rounded-[8px] border border-control-line bg-control px-2 text-[13px] max-sm:h-11";

/** The workspaces an owner could let this agent into: ones they own, other than its own, not already granted. */
export function grantTargets(orgs: Org[] | null, agentWorkspace: string, grants: Grant[]): Org[] {
  return (orgs ?? []).filter((o) => o.role === "owner" && o.id !== agentWorkspace && !grants.some((g) => g.workspaceId === o.id));
}

/**
 * Agent → Who can ask it → Other workspaces: where an owner of both lets this agent work, and how far
 * (read: chats and shared notes there; read and post: also posting and writing shared notes). Each row
 * changes or takes back one grant. Shown to owners of the agent's workspace who own another workspace,
 * or when it already has a grant.
 */
export function OtherWorkspaces({ agent }: { agent: Agent }) {
  const me = useStore((s) => s.me);
  const orgs = useStore((s) => s.orgs);
  const owner = me?.role === "owner";
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<Grant[]>("GET", `/api/agents/${agent.id}/grants`).then(setGrants, () => setGrants([])), [agent.id]);
  useEffect(() => {
    if (owner) void load();
  }, [owner, load]);
  if (!owner || !grants) return null;
  const targets = grantTargets(orgs, agent.workspaceId, grants);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <GrantList
      agentName={agent.name}
      home={me?.workspace.name ?? "this workspace"}
      grants={grants}
      targets={targets}
      personal={new Set((orgs ?? []).filter((o) => o.kind === "personal").map((o) => o.id))}
      error={error}
      onGrant={(workspaceId, a) => run(() => api("POST", `/api/agents/${agent.id}/grants`, { workspaceId, access: a }))}
      onRevoke={(workspaceId) => run(() => api("DELETE", `/api/agents/${agent.id}/grants/${workspaceId}`))}
    />
  );
}

/** The list itself: one row per workspace the agent was let into, and one to let it into another. Nothing when there's neither. */
export function GrantList({ agentName, home, grants, targets, personal, error, onGrant, onRevoke, startAdding = false }: { agentName: string; home: string; grants: Grant[]; targets: Org[]; personal: Set<string>; error: string | null; onGrant: (workspaceId: string, access: Grant["access"]) => Promise<unknown>; onRevoke: (workspaceId: string) => Promise<unknown>; startAdding?: boolean }) {
  const [adding, setAdding] = useState(startAdding);
  const [target, setTarget] = useState("");
  const [access, setAccess] = useState<Grant["access"]>("read");
  if (!grants.length && !targets.length) return null;
  const kindIcon = (id: string) => (personal.has(id) ? User : Building2);
  return (
    <section aria-label="Other workspaces" className="space-y-2">
      <div className="px-1">
        <h3 className="text-[13px] font-medium text-muted">Other workspaces</h3>
        <p className="text-[13px] text-muted">
          {agentName} from {home} · {ACCESS_SCOPE.toLowerCase()}
        </p>
      </div>
      <div className={CARD}>
        {grants.map((g) => {
          const Icon = kindIcon(g.workspaceId);
          const name = g.workspaceName ?? "A workspace";
          return (
            <div key={g.workspaceId} className={cx(ROW, "py-1.5")}>
              <Icon size={16} strokeWidth={1.7} className="shrink-0 text-muted" aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{name}</div>
                {/* how far, as a quiet line under the name: the name keeps the room */}
                <select aria-label={`What ${agentName} can do in ${name}`} value={g.access} onChange={(e) => void onGrant(g.workspaceId, e.target.value as Grant["access"])} className={INLINE_SELECT}>
                  <option value="read">{ACCESS_LABEL.read}</option>
                  <option value="edit">{ACCESS_LABEL.edit}</option>
                </select>
              </div>
              <button type="button" onClick={() => void onRevoke(g.workspaceId)} aria-label={`Remove ${agentName} from ${name}`} title="Remove" className="-mr-1.5 grid size-8 shrink-0 place-items-center rounded-[8px] text-muted hover:bg-hover hover:text-ink max-sm:size-11">
                <X size={15} />
              </button>
            </div>
          );
        })}
        {adding && targets.length > 0 ? (
          <form
            className={cx(ROW, "flex-wrap py-2")}
            onSubmit={(e) => {
              e.preventDefault();
              void onGrant(target || targets[0].id, access).then(() => setAdding(false));
            }}
          >
            <select aria-label="Workspace" value={target || targets[0].id} onChange={(e) => setTarget(e.target.value)} className={cx(SELECT, "min-w-0 flex-1")}>
              {targets.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
            <select aria-label="What it can do there" value={access} onChange={(e) => setAccess(e.target.value as Grant["access"])} className={SELECT}>
              <option value="read">{ACCESS_LABEL.read}</option>
              <option value="edit">{ACCESS_LABEL.edit}</option>
            </select>
            <button type="submit" className="h-9 shrink-0 rounded-[8px] bg-accent px-3 text-[13px] font-medium text-accent-ink max-sm:h-11">
              Add
            </button>
          </form>
        ) : (
          targets.length > 0 && (
            <button type="button" onClick={() => setAdding(true)} className={cx(ROW, "w-full text-left text-muted hover:bg-hover hover:text-ink")}>
              <Plus size={16} strokeWidth={1.7} className="shrink-0" aria-hidden />
              Let into another workspace
            </button>
          )
        )}
      </div>
      {error && <p className="px-1 text-[13px] text-bad">{error}</p>}
    </section>
  );
}
