import { useEffect, useState } from "react";
import { Clock, Gauge, Laptop, Network, Puzzle, Shield, Sparkles, Zap } from "lucide-react";
import { appleAgentAllowed, harnessLabel, type Agent, type AppleView, type BackgroundWork, type Connector, type Routine, type Skill } from "@bubble-ai/core";
import { describeCron } from "@bubble-ai/core/src/schedule.ts";
import { api } from "../api.ts";
import { fromOutside, modelList, modelValue, modelWord, offered, ownNote, permissionWord } from "../agentPages.ts";
import { effortName } from "../components/EffortSlider.tsx";
import { HarnessLogo } from "../components/HarnessLogo.tsx";
import { ModelRows } from "../components/ModelMenu.tsx";
import { KitCard } from "../components/kit.tsx";
import { isSharedComputer, type DeviceInfo } from "../devices.ts";
import { useFeatures } from "../features.ts";
import { href, type AgentTab } from "../router.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { Group, ICON, KIND_ICON, Line, Problem } from "./AgentSections.tsx";
import { useAgentModels, useAgentSave, useComputerNow, type ComputerNow } from "./agentHooks.ts";

/**
 * Setup (board "A. Three tabs", 2026-12-28): how it runs, a row each. The model and effort change right
 * here; everything with more to it says what it's set to and opens its page. All of it is what the app
 * reports where the agent runs; what it hasn't said isn't shown.
 */
export function SetupTab({ agent: saved, nodes, canEdit = true, active = true, unsaved = false }: { agent: Agent; nodes: DeviceInfo[]; canEdit?: boolean; /** it's what shows: the counts on its rows are read again */ active?: boolean; /** what its checks look at was typed and not saved */ unsaved?: boolean }) {
  const device = nodes.find((n) => n.id === saved.nodeId);
  const { info, loaded } = useAgentModels(saved, device);
  const { now: agent, save, error } = useAgentSave(saved);
  const to = (tab: AgentTab) => href({ view: "agents", agentId: agent.id, tab });
  const app = harnessLabel(agent.harness);
  const outside = fromOutside(agent.harness);
  const models = modelList(info);
  const { model: running, efforts, effort: usual } = offered(info, agent.model);
  const mine = agent.settings.effort;
  const effort = mine && efforts.includes(mine) ? mine : usual;
  const runsOn = <Line icon={<HarnessLogo harness={agent.harness} size={18} />} label="Runs on" value={app} to={to("harness")} />;
  return (
    <>
      <div className="as-group">
        {canEdit && !outside ? (
          <ModelRows agent={agent} info={info} loaded={loaded} save={save}>
            {runsOn}
          </ModelRows>
        ) : (
          <KitCard>
            <Line icon={<Sparkles {...ICON} />} label="Model" value={modelValue(agent, info)} />
            {!outside && efforts.length > 0 && <Line icon={<Gauge {...ICON} />} label="Effort" value={effort ? effortName(effort) : "Automatic"} />}
            {!outside && running?.fast && <Line icon={<Zap {...ICON} />} label="Fast mode" value={agent.settings.fast ? "On" : "Off"} />}
            {runsOn}
          </KitCard>
        )}
        {!!mine && efforts.length > 0 && !efforts.includes(mine) && <p className="as-note text-st-needs">{`${running ? modelWord(info, running.id) : "This model"} has no "${effortName(mine)}", so it uses its usual one.`}</p>}
        {!outside && loaded && !models.length && <p className="as-note text-faint">{!agent.nodeId ? "Its models show once it has a computer to run on." : info?.device && !info.device.online ? `${info.device.name} is offline, so its other models can't be shown.` : `${info?.device?.name ?? "Its computer"} hasn't said which models ${app} has.`}</p>}
      </div>
      <Problem text={error} />
      <Group>
        <KitCard>
          <ComputerRow agent={agent} device={device} to={to("computer")} />
          <Line icon={<Shield {...ICON} />} label="Permissions" value={loaded ? permissionWord(agent, info?.catalog, device) : undefined} to={to("permissions")} />
        </KitCard>
      </Group>
      <Group>
        <KitCard>
          <AppsRow agent={agent} active={active} to={to("apps")} />
          <RoutinesRow agent={agent} active={active} unsaved={unsaved} to={to("routines")} />
          <MemoryRow agent={agent} active={active} to={to("memory")} />
        </KitCard>
      </Group>
    </>
  );
}

/** Where it works, in a few words: the shared computer, its own, or the device it answers from. `now`: the hub's word when it has none set. */
export function worksOn(computer: Pick<ComputerInfo, "name" | "kind" | "config"> | undefined, now: ComputerNow | null, device: Pick<DeviceInfo, "name"> | undefined): string {
  if (computer) return isSharedComputer(computer) ? "Shared computer" : computer.kind === "window" ? "Its own window" : computer.kind === "vm" ? "Its own computer" : computer.name;
  if (now?.kind === "shared") return "Shared computer";
  if (now?.kind === "unknown") return "Unavailable";
  return device?.name ?? "None yet";
}

function ComputerRow({ agent, device, to }: { agent: Agent; device: DeviceInfo | undefined; to: string }) {
  const computer = useStore((s) => s.computers.find((c) => c.id === agent.computerId));
  const now = useComputerNow(agent);
  // with none set the hub says whether it gets the shared one (guests aren't told): nothing is claimed before it has
  const asking = useStore((s) => s.me?.role !== "guest") && !computer && !now;
  const Icon = KIND_ICON[device?.effectiveKind ?? "personal"] ?? Laptop;
  return <Line icon={<Icon {...ICON} />} label="Computer" value={asking ? undefined : worksOn(computer, now, device)} to={to} />;
}

/** Ask the hub again each time the tab shows, and whenever `version` moves; what it said last stays until then. */
function useAsk<T>(active: boolean, key: string, ask: () => Promise<T>): T | null {
  const [got, setGot] = useState<T | null>(null);
  useEffect(() => {
    if (!active) return;
    let live = true;
    ask().then((v) => live && setGot(v), () => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key says everything that changes the answer
  }, [active, key]);
  return got;
}

type Has = { agentIds: string[]; allAgents?: boolean };

/** How many apps and skills are on for it, as their page's switches show them. */
function AppsRow({ agent, active, to }: { agent: Agent; active: boolean; to: string }) {
  const version = useStore((s) => s.skillsVersion);
  const { apple } = useFeatures();
  const on = useAsk(active, `${agent.id}|${version}|${apple}`, async () => {
    const [skills, apps, mac] = await Promise.all([api<Skill[]>("GET", "/api/skills"), api<Connector[]>("GET", "/api/connectors"), apple ? api<AppleView>("GET", "/api/apple").catch(() => null) : null]);
    return [...skills, ...apps].filter((x: Has) => x.allAgents || x.agentIds.includes(agent.id)).length + (mac && appleAgentAllowed(mac.settings, agent.id) ? 1 : 0);
  });
  return <Line icon={<Puzzle {...ICON} />} label="Apps and skills" value={on === null ? undefined : on ? `${on} on` : "None"} to={to} />;
}

/** When it works by itself: its one routine's time, how many when there are more, or how often it checks in. */
export function routinesWord(routines: Pick<Routine, "schedule" | "enabled">[], checks: Pick<BackgroundWork, "enabled"> | null | undefined): string {
  const on = routines.filter((r) => r.enabled);
  if (on.length > 1) return `${on.length} on`;
  if (on[0]) return on[0].schedule ? describeCron(on[0].schedule) : "When asked";
  if (checks?.enabled) return "Checks in by itself";
  return routines.length ? "Paused" : "None";
}

function RoutinesRow({ agent, active, unsaved, to }: { agent: Agent; active: boolean; unsaved: boolean; to: string }) {
  const version = useStore((s) => `${s.routinesVersion}|${s.backgroundVersion}`);
  const { routines, background } = useFeatures();
  const word = useAsk(active, `${agent.id}|${version}|${routines}|${background}`, async () => {
    const [list, checks] = await Promise.all([routines ? api<Routine[]>("GET", `/api/routines?agent=${agent.id}`) : [], background ? api<{ background: BackgroundWork | null }>("GET", `/api/agents/${agent.id}/background`).catch(() => null) : null]);
    return routinesWord(list, checks?.background);
  });
  return <Line icon={<Clock {...ICON} />} label="Routines" value={unsaved ? <span className="text-st-needs">Not saved</span> : (word ?? undefined)} to={to} />;
}

function MemoryRow({ agent, active, to }: { agent: Agent; active: boolean; to: string }) {
  const version = useStore((s) => s.memoryVersion);
  const notes = useAsk(active, `${agent.id}|${version}`, async () => (await api<{ path: string }[]>("GET", "/api/vault/notes")).filter((n) => ownNote(agent.id, n.path)).length);
  return <Line icon={<Network {...ICON} />} label="Memory" value={notes === null ? undefined : notes ? `${notes} ${notes === 1 ? "note" : "notes"}` : "None yet"} to={to} />;
}
