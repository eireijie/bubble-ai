import { useEffect, useState } from "react";
import { MoreHorizontal, Plus, Search } from "lucide-react";
import { api } from "../api.ts";
import { useStore } from "../store.ts";
import { liveShape } from "../liveShape.ts";
import { href, type AgentTab } from "../router.ts";
import { AgentAppPop, AgentDetail, type NodeInfo } from "./AgentSettings.tsx";
import { useInPopup } from "../components/SettingsDialog.tsx";
import { agentReadiness, useDevices, type DeviceInfo } from "../devices.ts";
import { workingLine } from "../components/agentActivity.ts";
import { AgentAvatar, StatusDot, harnessLabel, cx } from "../components/ui.tsx";
import { prettyModel } from "../models.ts";
import { PlaceTop } from "../components/Places.tsx";
import { openDm } from "../openDm.ts";

import { CreateAgent } from "./CreateAgent.tsx";
import { NewAgentSheet } from "./NewAgentSheet.tsx";
export { freeHandle, importFound } from "./CreateAgent.tsx";

type ListAgent = ReturnType<typeof useStore.getState>["agents"][number];

/**
 * An agent's one line on the list: what is wrong when something is (in the warning colour), what
 * it is doing while it works, otherwise what it does (its AI when it has no line of its own).
 */
export function agentListLine(a: Pick<ListAgent, "id" | "status" | "harness" | "nodeId" | "computerId" | "settings"> & Partial<Pick<ListAgent, "signIn">>, devices: DeviceInfo[] | null, run?: { last?: { name?: string } | null; text?: string | null } | null): { text: string; warn: boolean; working: boolean } {
  const readiness = agentReadiness(a, devices);
  if (!readiness.ready) return { text: readiness.problem ?? "Setup incomplete", warn: true, working: false };
  if (a.status !== "offline" && a.signIn) return { text: `Needs sign-in on ${a.signIn.where}`, warn: true, working: false };
  if (run) return { text: workingLine(run.last?.name, !!run.text), warn: false, working: true };
  if (a.status === "busy") return { text: "Working", warn: false, working: true };
  if (a.status === "offline") return { text: "Offline", warn: false, working: false };
  return { text: a.settings.role || harnessLabel(a.harness), warn: false, working: false };
}

/** Agents: one row each (ghost, name, one line). The row opens its chat; the "…" at its end opens its page. */
export function AgentsView({ agentId, tab, onBack }: { agentId: string | null; tab: AgentTab | null; /** phones, from the list */ onBack?: () => void }) {
  const agents = useStore((s) => s.agents);
  const live = useStore(liveShape);
  const me = useStore((s) => s.me);
  const [creating, setCreating] = useState(false);
  const [bringing, setBringing] = useState(false);
  // "New agent" from the + menu or ⌘K opens it here
  const newAgentOpen = useStore((s) => s.newAgentOpen);
  useEffect(() => {
    if (!newAgentOpen) return;
    useStore.setState({ newAgentOpen: false });
    if (me?.role !== "guest") setCreating(true);
  }, [newAgentOpen, me?.role]);
  const [nodes, setNodes] = useState<NodeInfo[]>([]);
  const devices = useDevices();
  const [q, setQ] = useState("");
  useEffect(() => {
    let live = true;
    // a failed fetch keeps the list it had; a late answer after a newer one is ignored
    api<NodeInfo[]>("GET", "/api/nodes").then((n) => live && setNodes(n), () => {});
    return () => {
      live = false;
    };
  }, [agents]);
  // opened on an agent (a link) before the agents have come in: wait for them, don't say there are none
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!agentId || agents.length) return;
    void useStore.getState().refreshAgents().catch(() => {}).finally(() => setAsked(true));
  }, [agentId, agents.length]);
  const selected = agents.find((a) => a.id === agentId);
  // desktops: one agent is the panel beside the chat; only the app it runs on is a pop-up
  const popup = !!useInPopup();
  const canEdit = me?.role !== "guest";

  const newSheets = (
    <>
      {creating && <NewAgentSheet onClose={() => setCreating(false)} />}
    </>
  );

  if (selected)
    return (
      <>
        {popup ? <AgentAppPop agent={selected} nodes={nodes} /> : <AgentDetail key={selected.id} agent={selected} nodes={nodes} tab={tab} />}
        {newSheets}
      </>
    );

  if (agentId && !asked && agents.length === 0) return <p role="status" className="px-6 py-8 text-[13px] text-muted">Loading</p>;

  const needle = q.trim().toLowerCase();
  const shown = agents.filter((a) => !needle || a.name.toLowerCase().includes(needle) || a.handle.toLowerCase().includes(needle));

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <PlaceTop place="agents" on="agents" onBack={onBack} />
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[640px] px-5 pb-[max(2rem,env(safe-area-inset-bottom))] max-md:px-3">
          <div className="mb-3 flex items-center gap-2">
            <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[10px] bg-card px-3 text-faint">
              <Search size={15} strokeWidth={2} className="shrink-0" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search agents" className="min-w-0 flex-1 bg-transparent text-[16px] text-ink outline-none placeholder:text-faint" />
            </label>
            {canEdit && (
              <button onClick={() => setCreating(true)} className="circle shrink-0" aria-label="New agent">
                <Plus size={18} strokeWidth={2} />
              </button>
            )}
          </div>

          <ul data-stagger>
            {shown.map((a) => {
              const line = agentListLine(a, devices, Object.values(live).find((r) => r.agentId === a.id));
              return (
                <li key={a.id} className="group relative flex h-[76px] items-center gap-3 rounded-[12px] px-2 transition-colors duration-150 hover:bg-side-active">
                  <button type="button" onClick={() => void openDm(a.id)} aria-label={`Message ${a.name}`} className="flex min-w-0 flex-1 items-center gap-3.5 text-left after:absolute after:inset-0 after:rounded-[12px]">
                    <AgentAvatar agent={a} size={58} live />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className="truncate text-[17px] font-semibold leading-6">{a.name}</span>
                        <span className="flex shrink-0 items-center gap-1.5 text-[14px] text-faint">
                          <StatusDot status={a.status} needsSignIn={!!a.signIn} className="size-1.5" />
                          {harnessLabel(a.harness)}
                          {a.model ? ` · ${prettyModel(a.model)}` : ""}
                        </span>
                      </span>
                      <span className={cx("block truncate text-[15px] leading-[22px]", line.warn ? "text-st-needs" : line.working ? "text-wisp-strong" : "text-muted")}>
                        <span className={cx(line.working && "shimmer-text")}>{line.text}</span>
                      </span>
                    </span>
                  </button>
                  <a href={href({ view: "agents", agentId: a.id, tab: "overview" })} aria-label={`${a.name}'s settings`} className="circle circle-sm relative z-10 shrink-0 text-muted opacity-70 transition-opacity duration-150 hover:text-ink group-hover:opacity-100">
                    <MoreHorizontal size={16} />
                  </a>
                </li>
              );
            })}
          </ul>
          {agents.length > 0 && shown.length === 0 && <p className="px-2 py-3 text-[13px] text-muted">No matches</p>}
          {agents.length === 0 && <p className="px-2 py-3 text-[13px] text-muted">No agents yet</p>}
          {canEdit && (
            <div className="mt-3 flex flex-wrap gap-x-1">
              <a href={href({ view: "marketplace", section: "agents" })} className="inline-flex h-9 items-center px-2 text-[13px] text-muted hover:text-ink">
                Start from a template
              </a>
              <button type="button" onClick={() => setBringing(true)} className="inline-flex h-9 items-center px-2 text-[13px] text-muted hover:text-ink">
                Bring in an agent
              </button>
            </div>
          )}
        </div>
      </div>
      {newSheets}
      {bringing && <CreateAgent bringIn nodes={nodes} onClose={() => setBringing(false)} />}
    </div>
  );
}
