import { useRef, useState } from "react";
import { ChevronsUpDown } from "lucide-react";
import { COMPUTER_LEVELS, levelOn, type Agent, type ComputerLevel, type LevelHere } from "@bubble-ai/core";
import { api } from "../api.ts";
import { inOwnComputer } from "../agentPages.ts";
import { useStore } from "../store.ts";
import type { ThisComputer } from "../thisComputer.ts";
import { SayYesAt } from "../components/FullAccessCard.tsx";
import { KitRow, PillButton } from "../components/kit.tsx";
import { AgentAvatar, Menu, cx } from "../components/ui.tsx";
import type { NodeInfo } from "./deviceBits.tsx";
import { wordFor } from "./RemoteApps.tsx";

const WORD: Record<ComputerLevel, string> = { none: "Nothing", "read-only": "Look only", edit: "Change files", full: "Full access" };
const words = (level: ComputerLevel, platform: string | undefined): string => ({ none: `Can't use this ${wordFor(platform)}`, "read-only": "Finds and reads your files", edit: "Asks before deleting", full: "Any file, any command" })[level];

export interface LevelRow extends LevelHere {
  agent: Agent;
  runsHere: boolean;
}

/** Every agent, with what it may do on this computer: the ones that run on it first, then whoever may do most. */
export function levelRows(agents: Agent[], n: Pick<NodeInfo, "id" | "capabilities">): LevelRow[] {
  return agents
    .map((agent) => {
      const runsHere = agent.nodeId === n.id && !inOwnComputer(agent);
      return { agent, runsHere, ...levelOn(agent, n.id, n.capabilities, runsHere) };
    })
    .sort((a, b) => Number(b.runsHere) - Number(a.runsHere) || COMPUTER_LEVELS.indexOf(b.level) - COMPUTER_LEVELS.indexOf(a.level) || a.agent.name.localeCompare(b.agent.name));
}

/** "Scout has full access", for the computer's page; undefined when nobody does. */
export function fullAccessLine(rows: LevelRow[]): string | undefined {
  const who = rows.filter((r) => r.level === "full").map((r) => r.agent.name);
  if (!who.length) return undefined;
  return who.length === 1 ? `${who[0]} has full access` : who.length === 2 ? `${who[0]} and ${who[1]} have full access` : `${who.length} agents have full access`;
}

/**
 * What agents may do on one computer, a level each. Lowering works from anywhere, at once. Full access is
 * a yes in the app's own question at that computer; from elsewhere the row says where to go.
 */
export function ComputerLevels({ node: n, here, refresh }: { node: NodeInfo; here: ThisComputer | null; refresh: () => Promise<void> }) {
  const agents = useStore((s) => s.agents);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [goThere, setGoThere] = useState<string | null>(null);
  // the order it opened in: a row doesn't move away while its level is being changed
  const order = useRef<string[]>([]);
  const rows = levelRows(agents, n);
  for (const r of rows) if (!order.current.includes(r.agent.id)) order.current.push(r.agent.id);
  rows.sort((a, b) => order.current.indexOf(a.agent.id) - order.current.indexOf(b.agent.id));

  const act = async (agentId: string, fn: () => Promise<unknown>) => {
    setBusy(agentId);
    setError(null);
    try {
      await fn();
      await Promise.all([useStore.getState().refreshAgents(), refresh()]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const set = (r: LevelRow, level: ComputerLevel) => act(r.agent.id, () => api("PUT", `/api/nodes/${n.id}/levels/${r.agent.id}`, { level }));
  const pick = (r: LevelRow, level: ComputerLevel) => {
    setGoThere(null);
    if (level === r.level && r.until !== "job") return;
    // it's on for every agent there, or for this one: nothing to ask again
    if (level !== "full" || n.capabilities?.fullAccess) return void set(r, level);
    const give = here?.giveFullAccess;
    if (!give) return setGoThere(r.agent.id);
    // the computer tells the hub itself; that takes it about a second
    void act(r.agent.id, async () => (await give({ agentId: r.agent.id, name: r.agent.name })) && new Promise((done) => setTimeout(done, 1500)));
  };

  if (!rows.length) return <p className="cp-foot">No agents yet.</p>;
  return (
    <>
      <div className="kit-card">
        {rows.map((r) => (
          <div key={r.agent.id}>
            <KitRow
              icon={<AgentAvatar agent={r.agent} size={30} />}
              label={r.agent.name}
              sub={r.until === "job" ? "Until this job is done" : undefined}
              end={
                <span className="flex shrink-0 items-center gap-2">
                  {r.until === "job" && (
                    <PillButton disabled={busy === r.agent.id} onClick={() => void set(r, r.agent.settings.access === "read-only" ? "read-only" : r.options.includes("edit") ? "edit" : "none")}>
                      Stop
                    </PillButton>
                  )}
                  <Menu
                    align="right"
                    trigger={(open, toggle) => (
                      <PillButton aria-haspopup="menu" aria-expanded={open} aria-label={`What ${r.agent.name} may do: ${WORD[r.level]}`} disabled={busy === r.agent.id} onClick={toggle} className={cx("!pr-2.5", r.level === "full" && "text-st-needs")}>
                        {WORD[r.level]}
                        <ChevronsUpDown size={13} className="text-muted" aria-hidden />
                      </PillButton>
                    )}
                    items={r.options.map((level) => ({
                      label: level === "full" && r.level !== "full" ? `${WORD.full}…` : WORD[level],
                      sub: words(level, n.capabilities?.platform),
                      checked: level === r.level,
                      ...(level === "full" ? { tone: "needs" as const } : {}),
                      onSelect: () => pick(r, level),
                    }))}
                  />
                </span>
              }
            />
            {goThere === r.agent.id && (
              <div role="status" className="px-4 pb-3 pl-[59px]">
                <SayYesAt name={n.name} platform={n.capabilities?.platform} handle={r.agent.handle} cli={n.capabilities?.cli} />
              </div>
            )}
          </div>
        ))}
      </div>
      {error && (
        <p role="alert" className="cp-error">
          {error}
        </p>
      )}
    </>
  );
}
