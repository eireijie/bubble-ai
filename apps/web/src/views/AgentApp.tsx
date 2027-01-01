import { Suspense, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { harnessInfo, harnessLabel, type Agent } from "@bubble-ai/core";
import { api } from "../api.ts";
import type { DeviceInfo } from "../devices.ts";
import type { ShellTarget } from "../components/TerminalPane.tsx";
import { lazyView } from "../lazy.tsx";
import { appBlock } from "./AgentThinking.tsx";

// the terminal is a big file that only this page needs
const TerminalPane = lazyView(() => import("../components/TerminalPane.tsx").then((m) => m.TerminalPane));

/**
 * The app itself (Claude Code, Codex…): its own settings screen, in a terminal on the device the agent
 * runs on, on this agent's account and sign-in. What it runs is always from Bubble AI's list
 * (HARNESSES[].settings), and only the device's owner gets in; its screen code still applies.
 */
export function AppScreen({ agent, device }: { agent: Agent; device: DeviceInfo | undefined }) {
  const [target, setTarget] = useState<ShellTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  // closing the terminal ends the app there; it starts again fresh
  const [n, setN] = useState(0);
  const why = appBlock(agent, device);
  const url = `/api/nodes/${agent.nodeId}/harness-terminal/${agent.harness}`;
  useEffect(() => {
    // a new page for another agent or computer starts clean
    setTarget(null);
    setError(null);
    if (why) return;
    let live = true;
    // which computer it opens on, and whether that asks for a code first
    api<{ target: ShellTarget }>("POST", url, { look: true, agentId: agent.id }).then(
      (r) => live && setTarget(r.target),
      (e) => live && setError((e as Error).message),
    );
    return () => {
      live = false;
    };
  }, [url, agent.id, why]);
  if (why || error) return <p className="as-note text-muted">{why ? `${why}.` : error}</p>;
  return (
    <div className="as-term" aria-label={`${harnessLabel(agent.harness)}, as ${agent.name}`} role="group">
      <div className="flex h-[30px] shrink-0 items-center px-3.5 font-mono text-[11.5px] text-white/50">
        {harnessInfo(agent.harness)?.settings} · {device?.name}
      </div>
      {!target && !why && !error && (
        <p role="status" className="flex items-center gap-2 px-3.5 font-mono text-[11.5px] text-white/50">
          <Loader2 size={12} className="animate-spin" aria-hidden />
          Opening
        </p>
      )}
      {target && (
        <Suspense fallback={null}>
          <TerminalPane key={n} bare focused target={target} session={`${agent.harness}-setup`} launch={agent.harness} label="settings" onFocus={() => {}} onClose={() => setN((x) => x + 1)} open={(code) => api<{ url: string }>("POST", url, { agentId: agent.id, ...(code ? { code } : {}) })} />
        </Suspense>
      )}
    </div>
  );
}
