import { useState } from "react";
import { AlignLeft, EyeOff, Gauge, Globe, Hourglass, ListTree, LogIn, PenLine, Settings, Shrink, SlidersHorizontal, Sparkles, SquareTerminal, UserRound, UsersRound, Wifi, Zap, type LucideIcon } from "lucide-react";
import { HARNESSES, VM_HARNESSES, harnessInfo, harnessLabel, providerLabel, runsInVm, type Agent, type HarnessOption } from "@bubble-ai/core";
import { go, href } from "../router.ts";
import type { DeviceInfo } from "../devices.ts";
import { effortName } from "../components/EffortSlider.tsx";
import { ModelCard, ModelList } from "../components/ModelMenu.tsx";
import { HarnessLogo } from "../components/HarnessLogo.tsx";
import { HarnessOptionControl } from "../components/HarnessOption.tsx";
import { KitCard, Switch } from "../components/kit.tsx";
import { fromOutside, inOwnComputer, modelList, modelValue, modelWord, offered } from "../agentPages.ts";
import { runsOnDevice } from "./AgentComputer.tsx";
import { CreateAgent } from "./CreateAgent.tsx";
import { Group, ICON, Line, PickRow, Problem, SELECT } from "./AgentSections.tsx";
import { useAgentModels, useAgentSave } from "./agentHooks.ts";

/** A setting of the app's own, in plainer words where its name needs them. */
const OPTION_WORDS: Record<string, { label?: string; sub?: string | null }> = {
  alwaysThinkingEnabled: { label: "Think before every answer", sub: null },
};
const OPTION_ICON: Record<string, LucideIcon> = {
  alwaysThinkingEnabled: Hourglass,
  outputStyle: PenLine,
  autoCompactEnabled: Shrink,
  includeCoAuthoredBy: UsersRound,
  model_verbosity: AlignLeft,
  model_reasoning_summary: ListTree,
  web_search: Globe,
  "sandbox_workspace_write.network_access": Wifi,
  hide_agent_reasoning: EyeOff,
  "shell_environment_policy.inherit": SquareTerminal,
};
/** The ones about how it thinks sit with the app it runs on; the rest are its own group. */
const SPEED = new Set(["alwaysThinkingEnabled"]);

/**
 * Model: the card with its effort and fast mode, the models under it, the app's own settings, which app
 * it runs on, and a way into the app itself for the rest. All of it is what the app reports where the
 * agent runs; what it hasn't said isn't shown.
 */
export function ThinksWith({ agent: saved, nodes, canEdit = true }: { agent: Agent; nodes: DeviceInfo[]; canEdit?: boolean }) {
  const device = nodes.find((n) => n.id === saved.nodeId);
  const { info, loaded } = useAgentModels(saved, device);
  const { now: agent, save, error } = useAgentSave(saved);
  const app = harnessLabel(agent.harness);
  if (fromOutside(agent.harness))
    return (
      <Group label="Model">
        <KitCard>
          <Line label={`Set in ${app}`} />
          <Line icon={<HarnessLogo harness={agent.harness} size={18} />} label="Runs on" value={app} to={href({ view: "agents", agentId: agent.id, tab: "harness" })} />
        </KitCard>
      </Group>
    );
  const catalog = info?.catalog;
  const models = modelList(info);
  const { model: running, efforts, effort: usual } = offered(info, agent.model);
  const mine = agent.settings.effort;
  const effort = mine && efforts.includes(mine) ? mine : usual;
  const options = catalog?.options ?? [];
  const value = (o: HarnessOption) => agent.settings.harnessSettings?.[o.id];
  const option = (o: HarnessOption, icons: boolean) => {
    const words = OPTION_WORDS[o.id];
    const Icon = OPTION_ICON[o.id];
    const about = { icon: icons && Icon ? <Icon {...ICON} /> : undefined, label: words?.label ?? o.label, sub: words?.sub === null ? undefined : (words?.sub ?? o.description) };
    if (!canEdit) {
      const v = value(o) ?? o.default;
      return <Line key={o.id} {...about} value={v === undefined || v === null ? "Default" : typeof v === "boolean" ? (v ? "On" : "Off") : (o.choices?.find((c) => c.value === v)?.label ?? String(v))} />;
    }
    return (
      <Line key={o.id} {...about}>
        <HarnessOptionControl option={{ ...o, label: words?.label ?? o.label }} value={value(o)} onSet={(v) => void save({ settings: { harnessSettings: { [o.id]: v } as never } })} Switch={Switch} selectClass={SELECT} />
      </Line>
    );
  };
  const quick = options.filter((o) => SPEED.has(o.id));
  const rest = options.filter((o) => !SPEED.has(o.id));
  // rows get icons when every one of them has its own
  const drawn = rest.every((o) => OPTION_ICON[o.id]);

  return (
    <>
      <div className="as-group">
        {canEdit ? (
          <div className="mp-page">
            <ModelCard agent={agent} info={info} loaded={loaded} save={save} />
          </div>
        ) : (
          <KitCard>
            <Line icon={<Sparkles {...ICON} />} label="Model" value={modelValue(agent, info)} />
            {efforts.length > 0 && <Line icon={<Gauge {...ICON} />} label="Effort" value={effort ? effortName(effort) : "Automatic"} />}
            {running?.fast && <Line icon={<Zap {...ICON} />} label="Fast mode" value={agent.settings.fast ? "On" : "Off"} />}
          </KitCard>
        )}
        {!!mine && efforts.length > 0 && !efforts.includes(mine) && <p className="as-note text-st-needs">{`${running ? modelWord(info, running.id) : "This model"} has no "${effortName(mine)}", so it uses its usual one.`}</p>}
        {loaded && !models.length && <p className="as-note text-faint">{!agent.nodeId ? "Its models show once it has a computer to run on." : info?.device && !info.device.online ? `${info.device.name} is offline, so its other models can't be shown.` : `${info?.device?.name ?? "Its computer"} hasn't said which models ${app} has.`}</p>}
      </div>
      {canEdit && (
        <Group>
          <ModelList agent={agent} info={info} loaded={loaded} save={save} />
        </Group>
      )}
      <Problem text={error} />
      <Group>
        <KitCard>
          <Line icon={<HarnessLogo harness={agent.harness} size={18} />} label="Runs on" value={app} to={href({ view: "agents", agentId: agent.id, tab: "harness" })} />
          {quick.map((o) => option(o, true))}
          {canEdit && <OwnSettings agent={agent} device={device} />}
        </KitCard>
      </Group>
      {rest.length > 0 && (
        <Group label={`More in ${app}`}>
          <KitCard>{rest.map((o) => option(o, drawn))}</KitCard>
        </Group>
      )}
    </>
  );
}

// --- the app itself -------------------------------------------------------------------------------

/** Why the app can't be opened from here as this agent, or null when it can. */
export function appBlock(agent: Pick<Agent, "harness" | "nodeId" | "computerId" | "settings" | "name">, device: Pick<DeviceInfo, "name" | "online" | "paused" | "mine" | "ownerName" | "harnesses"> | undefined): string | null {
  const app = harnessLabel(agent.harness);
  if (!harnessInfo(agent.harness)?.settings) return `${app} has no settings of its own to open`;
  if (!agent.nodeId || !device) return "It has no computer to run on yet";
  if (inOwnComputer(agent)) return `It runs inside ${agent.name}'s own computer`;
  if (!device.mine) return `Only ${device.ownerName ?? "its owner"} can open it, on ${device.name}`;
  if (!device.online) return `${device.name} is offline`;
  if (device.paused) return `${device.name} is off for agents`;
  if (device.harnesses?.length && !device.harnesses.some((h) => h.id === agent.harness)) return `${app} isn't installed on ${device.name}`;
  return null;
}

/** The way into everything else the app can be set to: the app itself, on this agent's sign-in. */
function OwnSettings({ agent, device }: { agent: Agent; device: DeviceInfo | undefined }) {
  const app = harnessLabel(agent.harness);
  const why = appBlock(agent, device);
  return (
    <Line icon={<SlidersHorizontal {...ICON} />} label={`Everything else in ${app}`} sub={why ?? `Opens ${app} itself, as ${agent.name}`} onClick={why ? undefined : () => go({ view: "agents", agentId: agent.id, tab: "app" })} />
  );
}

/**
 * The harnesses an agent can switch to: the ones installed where it runs (its device, or the computer it
 * runs inside), and the one it has now. Agents that join from outside keep theirs.
 */
export function harnessChoices(agent: Pick<Agent, "harness" | "computerId" | "settings">, device: Pick<DeviceInfo, "harnesses" | "vmSignIns"> | undefined): string[] {
  const inVm = runsInVm(agent.harness) && agent.settings.runIn === "computer" && !!agent.computerId;
  const vm = inVm ? Object.keys(device?.vmSignIns?.[agent.computerId!] ?? {}) : [];
  const here = inVm ? (vm.length ? vm : VM_HARNESSES) : (device?.harnesses ?? []).map((h) => h.id);
  const list = [...new Set([agent.harness, ...here])].filter((id) => id === agent.harness || runsOnDevice(id));
  // the order Bubble AI lists them in everywhere, then any a device declared itself
  const order = HARNESSES.map((h) => h.id);
  return list.sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
}

/** The app it runs on, a page inside Model: which one, and its account or key. How full its chat is sits on Activity. */
export function AppPart({ agent: saved, nodes, canEdit }: { agent: Agent; nodes: DeviceInfo[]; canEdit: boolean }) {
  const device = nodes.find((n) => n.id === saved.nodeId);
  const { info } = useAgentModels(saved, device);
  const { now: agent, save, error } = useAgentSave(saved);
  const [bringIn, setBringIn] = useState(false);
  const app = harnessLabel(agent.harness);
  const outside = fromOutside(agent.harness);
  const choices = harnessChoices(agent, device);
  // a new app starts on its own default model and effort; its memory, skills and chats stay
  const switchTo = (id: string) => id !== agent.harness && void save({ harness: id, model: null, settings: { effort: null, fast: false } });

  const acct = device?.harnesses?.find((h) => h.id === agent.harness);
  const acctId = acct?.agentAccounts?.[agent.id] ?? "default";
  const signed = acct?.accounts?.[acctId];
  const conn = info?.connection;
  const account = conn ? (conn.kind === "key" ? `${providerLabel(conn.provider)} key` : (conn.account ?? `${providerLabel(conn.provider)} sign-in`)) : signed === false ? "Not signed in" : signed === true ? (acctId === "default" ? "Signed in" : acctId) : undefined;
  const accountSub = conn ? (conn.plan ?? undefined) : acctId !== "default" && signed === true ? "Signed in" : undefined;
  return (
    <>
      <Group label="App">
        {canEdit && choices.length > 1 ? (
          <div role="radiogroup" aria-label="The app it runs on" className="kit-card">
            {choices.map((id) => (
              <PickRow key={id} on={agent.harness === id} label={harnessLabel(id)} icon={<HarnessLogo harness={id} size={18} />} onPick={() => switchTo(id)} />
            ))}
          </div>
        ) : (
          <KitCard>
            <Line icon={<HarnessLogo harness={agent.harness} size={18} />} label={app} sub={canEdit && !outside && device?.harnesses ? `The only one on ${device.name}` : undefined} />
          </KitCard>
        )}
      </Group>
      <Problem text={error} />
      {!outside && (
        <Group label="Account">
          <KitCard>
            <Line icon={<UserRound {...ICON} />} label="Account" sub={accountSub} value={account} to={canEdit ? href({ view: "settings", page: "harnesses" }) : undefined} />
            {canEdit && device?.mine && <Line icon={<Settings {...ICON} />} label={`${app} on ${device.name}`} sub="For every agent there" to={href({ view: "settings", page: "harnesses", item: `${device.id}/${agent.harness}` })} />}
          </KitCard>
        </Group>
      )}
      {canEdit && (
        <Group>
          <KitCard>
            <Line icon={<LogIn {...ICON} />} label="Bring in an agent you already have" onClick={() => setBringIn(true)} />
          </KitCard>
        </Group>
      )}
      {bringIn && <CreateAgent nodes={nodes} bringIn onClose={() => setBringIn(false)} />}
    </>
  );
}
