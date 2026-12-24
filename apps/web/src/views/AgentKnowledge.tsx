import { useEffect, useState } from "react";
import { Brain, CalendarClock, Eye, FolderOpen, KeyRound, Plug } from "lucide-react";
import type { Agent, VaultGrant } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useStore } from "../store.ts";
import { href, type AgentTab } from "../router.ts";
import { KitCard } from "../components/kit.tsx";
import { useAgentCounts } from "./AgentShort.tsx";
import { Group, ICON, Line } from "./AgentSections.tsx";

/** How many saved sign-ins and keys it may use (null: not known, or none of the person's business). */
function useSignIns(agentId: string, may: boolean): number | null {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    if (!may) return;
    let live = true;
    // a one-time yes that ran out doesn't count
    const mine = (x: { grants: VaultGrant[] }) => x.grants.some((g) => g.agentId === agentId && (!g.until || Date.parse(g.until) > Date.now()));
    api<{ items?: { grants: VaultGrant[] }[]; logins?: { grants: VaultGrant[] }[] }>("GET", "/api/vault/items").then((r) => live && setN([...(r.items ?? []), ...(r.logins ?? [])].filter(mine).length), () => {});
    return () => {
      live = false;
    };
  }, [agentId, may]);
  return n;
}

/** Knowledge: what it remembers, what it can use and what it keeps up with, each a page of its own. */
export function KnowledgePart({ agent }: { agent: Agent }) {
  const guest = useStore((s) => s.me?.role === "guest");
  const counts = useAgentCounts(agent);
  const signIns = useSignIns(agent.id, !guest);
  const to = (tab: AgentTab) => href({ view: "agents", agentId: agent.id, tab });
  return (
    <Group>
      <KitCard>
        <Line icon={<Brain {...ICON} />} label="Memory" value={counts.notes} to={to("notes")} />
        <Line icon={<Plug {...ICON} />} label="Apps and skills" value={counts.usable} to={to("apps")} />
        <Line icon={<FolderOpen {...ICON} />} label="Files" to={to("library")} />
        {!guest && <Line icon={<KeyRound {...ICON} />} label="Passwords it may use" value={signIns || undefined} to={href({ view: "passwords", itemId: null })} />}
        {counts.hasRoutines && <Line icon={<CalendarClock {...ICON} />} label="Routines" value={counts.routines} to={to("routines")} />}
        <Line icon={<Eye {...ICON} />} label="Watching" value={counts.watching} to={to("watches")} />
      </KitCard>
    </Group>
  );
}
