import { useEffect, useState, type ReactNode } from "react";
import type { DeviceKind, WorkspaceKind } from "@bubble-ai/core";
import { ChevronRight } from "lucide-react";
import { api } from "../../api.ts";
import { href } from "../../router.ts";
import { RoleIcon } from "../deviceBits.tsx";
import { Card, Segmented } from "./parts.tsx";
import { WORKSPACE_KIND_OPTIONS } from "../../components/OrgSwitcher.tsx";
import { kindLabel } from "../../orgs.ts";

/** GET /api/workspace/overview */
export interface Overview {
  id: string;
  name: string;
  kind: WorkspaceKind;
  agents: number;
  devices: { id: string; name: string; kind: DeviceKind | null; effectiveKind: DeviceKind; online: boolean }[];
  sharedComputers: { id: string; name: string; nodeId: string | null; status: string; default: boolean }[];
  vault: { primary: boolean };
}

export function useOverview(): [Overview | null, (o: Overview) => void] {
  const [o, setO] = useState<Overview | null>(null);
  useEffect(() => {
    let live = true;
    api<Overview>("GET", "/api/workspace/overview").then((r) => live && setO(r), () => {});
    return () => {
      live = false;
    };
  }, []);
  return [o, setO];
}

/** Personal or Business: an owner changes it, anyone else just reads it. */
export function KindRow({ kind, owner, onChange }: { kind: WorkspaceKind; owner: boolean; onChange: (k: WorkspaceKind) => void }) {
  return (
    <div className="flex min-h-[52px] items-center gap-4 px-4">
      <span className="shrink-0 text-body">Kind</span>
      <span className="ml-auto">{owner ? <Segmented label="Workspace kind" value={kind} options={WORKSPACE_KIND_OPTIONS} onChange={onChange} /> : <span className="text-body text-muted">{kindLabel(kind)}</span>}</span>
    </div>
  );
}

function GlanceRow({ label, to, children }: { label: string; to: string; children: ReactNode }) {
  return (
    <a href={to} className="flex min-h-[52px] items-center gap-3 px-4 text-body hover:bg-hover">
      <span className="shrink-0">{label}</span>
      <span className="ml-auto flex min-w-0 items-center gap-2 text-muted">{children}</span>
      <ChevronRight size={15} className="shrink-0 text-faint" aria-hidden />
    </a>
  );
}

/** Agents, devices (with role icons) and shared computers: one bordered list, each row opens its page. */
export function AtAGlance({ overview: o }: { overview: Overview }) {
  const roles = [...new Set(o.devices.map((d) => d.effectiveKind))];
  return (
    <Card>
      <GlanceRow label="Agents" to={href({ view: "agents", agentId: null })}>
        {o.agents}
      </GlanceRow>
      <GlanceRow label="Devices" to={href({ view: "settings", page: "devices" })}>
        {roles.map((k) => (
          <RoleIcon key={k} kind={k} size={14} />
        ))}
        {o.devices.length}
      </GlanceRow>
      <GlanceRow label="Shared computers" to={href({ view: "computers", computerId: null })}>
        {o.sharedComputers.length}
      </GlanceRow>
    </Card>
  );
}
