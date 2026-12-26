import { useState, type ReactNode } from "react";
import { FolderOpen, Hand, MessageCircle, Puzzle, UserPen, UsersRound } from "lucide-react";
import { currentHarnessMode, harnessLabel, type AccessLevel, type Agent } from "@bubble-ai/core";
import { href } from "../router.ts";
import { useStore } from "../store.ts";
import { isSharedComputer, type DeviceInfo } from "../devices.ts";
import { SUB_AGENTS_LABEL, subAgentsChoice, subAgentsPatch, type SubAgentsChoice } from "../agentAdvanced.ts";
import { ACCESS_LABEL, fileReach, fromOutside, inOwnComputer, modeBlock, runsWith } from "../agentPages.ts";
import { KitCard, Switch } from "../components/kit.tsx";
import { SayYesAt } from "../components/FullAccessCard.tsx";
import { useThisComputer } from "../thisComputer.ts";
import { ASK, useAgentPolicy } from "./settings/workspace.tsx";
import { Group, ICON, Line, PickRow, Problem, SELECT, whoWord } from "./AgentSections.tsx";
import { useAgentModels, useAgentSave } from "./agentHooks.ts";
import { commandsNote } from "./commandsNote.ts";

/** Harnesses Bubble AI can keep the person's own plugins out of. */
const OWN_PLUGINS_HARNESSES = ["codex", "claude-code", "gemini"];
const ACCESS_WORDS: Record<AccessLevel, string> = { "read-only": "Looks at files, changes nothing", edit: "Changes files in its own folder", full: "Changes any file, runs any command" };

/**
 * Permissions: the app's own modes, by the app's own names and words, one picked; then what the agent
 * may do here. A mode the device doesn't allow says so, and how to turn it on (the device caps what
 * runs, whatever is saved). Each change saves at once.
 */
export function AgentPermissions({ agent: saved, nodes, canEdit }: { agent: Agent; nodes: DeviceInfo[]; canEdit: boolean }) {
  const device = nodes.find((n) => n.id === saved.nodeId);
  const { info, loaded } = useAgentModels(saved, device);
  const { now: agent, save, error } = useAgentSave(saved);
  const computer = useStore((s) => s.computers.find((c) => c.id === agent.computerId));
  const members = useStore((s) => s.members);
  const me = useStore((s) => s.me);
  const { p: policy } = useAgentPolicy();
  const [how, setHow] = useState<string | null>(null);
  const app = harnessLabel(agent.harness);
  const here = useThisComputer(device?.id);
  const catalog = info?.catalog;
  const modes = catalog?.modes ?? [];
  const mode = currentHarnessMode(agent.settings, catalog);
  const access = agent.settings.access ?? "edit";
  // what runs instead of a mode the device doesn't allow: "can edit files" is the most it gives
  const instead = modes.find((m) => m.id === catalog?.defaultMode && m.access === "edit") ?? modes.find((m) => m.access === "edit");
  const reach = fileReach(runsWith(access, agent, device), { device: device?.name, computer: isSharedComputer(computer) ? "shared" : computer?.kind === "vm" ? "own" : null, handle: agent.handle });
  const noCommands = commandsNote(access, agent.harness, device, inOwnComputer(agent));
  const asks = policy ? ASK.filter(([k]) => policy.askBefore.includes(k)).map(([, label]) => label.toLowerCase()) : null;

  const row = (id: string, label: string, words: string | undefined, level: AccessLevel, on: boolean, pick: () => void): ReactNode => {
    const why = modeBlock({ access: level }, agent, device);
    if (!canEdit) return on ? <Line key={id} label={label} sub={words} /> : null;
    if (!why) return <PickRow key={id} on={on} label={label} sub={words} onPick={pick} />;
    return (
      <div key={id}>
        <PickRow on={on} label={label} sub={on && instead ? `${why}, so it runs as ${instead.label}` : why} tone={on ? "needs" : undefined} expanded={how === id} onPick={() => (here?.giveFullAccess ? void here.giveFullAccess({ agentId: agent.id, name: agent.name }).then((until) => until && pick()) : setHow(how === id ? null : id))} />
        {how === id && (
          <div className="as-wide">
            <SayYesAt name={device!.name} platform={device!.capabilities?.platform} handle={agent.handle} />
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <Group label={modes.length ? `How ${app} asks` : "Files and commands"}>
        {loaded && (
          <div role={canEdit ? "radiogroup" : undefined} aria-label={canEdit ? "Permissions" : undefined} className="kit-card">
            {modes.length
              ? modes.map((m) => row(m.id, m.label, m.description, m.access, mode?.id === m.id, () => mode?.id !== m.id && void save({ settings: { mode: m.id, access: m.access } })))
              : (Object.keys(ACCESS_LABEL) as AccessLevel[]).map((a) => row(a, ACCESS_LABEL[a], ACCESS_WORDS[a], a, access === a, () => access !== a && void save({ settings: { access: a } })))}
          </div>
        )}
      </Group>
      {access === "full" && !modeBlock({ access }, agent, device) && <p className="as-note text-st-needs">It can change anything{device ? ` on ${device.name}` : ""}.</p>}
      {noCommands && <p className="as-note text-st-needs">{noCommands}</p>}
      <Problem text={error} />
      <Group label="What it may do here">
        <KitCard>
          <Line icon={<Hand {...ICON} />} label="Asks you first to" sub={asks ? (asks.length ? asks.join(", ").replace(/^./, (c) => c.toUpperCase()) : "Nothing") : undefined} value="Every agent" to={me?.role === "guest" ? undefined : href({ view: "settings", page: "agents", item: "asks" })} />
          <Line icon={<MessageCircle {...ICON} />} label="Who it answers" value={whoWord(agent, device, me ? { id: me.user.id, role: me.role } : null, members)} to={href({ view: "agents", agentId: agent.id, tab: "access" })} />
          {!fromOutside(agent.harness) && <Line icon={<FolderOpen {...ICON} />} label="Files it can change" sub={reach.where} value={reach.value} />}
          <Line icon={<UserPen {...ICON} />} label="Change who it is" sub="Rewrites its own SOUL.md" value={canEdit ? undefined : agent.settings.soulLocked ? "Off" : "On"}>
            {canEdit && <Switch label={`Let ${agent.name} change who it is`} on={!agent.settings.soulLocked} onChange={(v) => void save({ settings: { soulLocked: !v } })} />}
          </Line>
          <Line icon={<UsersRound {...ICON} />} label="Make helpers of its own" value={canEdit ? undefined : SUB_AGENTS_LABEL[subAgentsChoice(agent)]}>
            {canEdit && (
              <select aria-label="Make helpers of its own" value={subAgentsChoice(agent)} onChange={(e) => void save(subAgentsPatch(e.target.value as SubAgentsChoice))} className={SELECT}>
                {(Object.keys(SUB_AGENTS_LABEL) as SubAgentsChoice[]).map((c) => (
                  <option key={c} value={c}>
                    {SUB_AGENTS_LABEL[c]}
                  </option>
                ))}
              </select>
            )}
          </Line>
          {OWN_PLUGINS_HARNESSES.includes(agent.harness) && (
            <Line icon={<Puzzle {...ICON} />} label={`Use your own ${app} plugins`} sub={agent.settings.ownPlugins ? <span className="text-st-needs">They can skip asking you</span> : "They can skip asking you"} value={canEdit ? undefined : agent.settings.ownPlugins ? "On" : "Off"}>
              {canEdit && <Switch label={`Use your own ${app} plugins`} on={!!agent.settings.ownPlugins} onChange={(v) => void save({ settings: { ownPlugins: v } })} />}
            </Line>
          )}
        </KitCard>
      </Group>
    </>
  );
}
