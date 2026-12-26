import { useState } from "react";
import { X } from "lucide-react";
import { api } from "../../api.ts";
import { useStore } from "../../store.ts";
import { ACCESS_LABEL, ACCESS_SCOPE, loadVisitors, useVisitors, type Visitor } from "../../visitors.ts";
import { Ghost } from "../../components/Ghost.tsx";
import { Card, Section } from "./parts.tsx";

/**
 * Settings → Workspace: agents from other workspaces that were let into this one, where they're
 * from and how far they can go. An owner here can take any of them back.
 */
export function VisitingAgents() {
  const me = useStore((s) => s.me);
  const visitors = useVisitors();
  const [error, setError] = useState<string | null>(null);
  if (!visitors.length || !me) return null;
  const owner = me.role === "owner";
  const revoke = async (v: Visitor) => {
    setError(null);
    try {
      await api("DELETE", `/api/agents/${v.agentId}/grants/${me.workspace.id}`);
      await loadVisitors(me.workspace.id);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Section title="Agents from other workspaces">
      <Card>
        {visitors.map((v) => (
          <div key={v.agentId} className="flex min-h-[52px] items-center gap-3 px-4">
            <span className="shrink-0" aria-hidden>
              <Ghost look={v.appearance ?? undefined} seed={v.agentId} size={26} animate={false} trackPointer={false} ambient={false} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-body">{v.name}</div>
              {/* origin and reach on their own lines at phone width: nothing here is cut off */}
              <div className="text-[13px] text-muted">
                From {v.fromWorkspace.name} · <span className="whitespace-nowrap">{ACCESS_LABEL[v.access]}</span>
                <span className="max-sm:block"><span className="max-sm:hidden"> · </span>{ACCESS_SCOPE}</span>
              </div>
            </div>
            {owner && (
              <button type="button" onClick={() => void revoke(v)} aria-label={`Remove ${v.name} from ${me.workspace.name}`} title="Remove" className="-mr-1.5 grid size-8 shrink-0 place-items-center rounded-[8px] text-muted hover:bg-hover hover:text-ink max-sm:size-11">
                <X size={15} />
              </button>
            )}
          </div>
        ))}
      </Card>
      {error && <p className="mt-2 px-1 text-sm text-bad">{error}</p>}
    </Section>
  );
}
