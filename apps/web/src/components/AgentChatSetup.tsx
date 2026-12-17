import { Suspense, lazy, useState } from "react";
import { Monitor } from "lucide-react";
import type { Agent } from "@bubble-ai/core";
import { agentReadiness, useDevices } from "../devices.ts";
import { useStore } from "../store.ts";
import { setupNextStep } from "./AgentPanel.tsx";
import { SignInNeededBar } from "./HarnessSignInButton.tsx";
import { SuggestionBanner } from "./SuggestionBanner.tsx";
import { SetupTour } from "./onboarding/SetupTour.tsx";
import { FirstChatExtras } from "./onboarding/FirstChat.tsx";

const AddDeviceDialog = lazy(() => import("./AddDevice.tsx").then(m => ({ default: m.AddDeviceDialog })));

/** Resolve execution setup before asking for optional phone, app or notification setup. */
export function AgentChatSetup({ agent, channelId, workspaceId }: { agent: Agent; channelId: string; workspaceId: string }) {
  const devices = useDevices();
  const guest = useStore(s => s.me?.role === "guest");
  const refreshAgents = useStore(s => s.refreshAgents);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = agentReadiness(agent, devices).ready;
  const next = setupNextStep(agent, devices);
  const noDevice = !agent.nodeId;
  const desktop = typeof window === "undefined" ? undefined : window.wispDesktop;

  const connect = async () => {
    if (!desktop) { setAdding(true); return; }
    setBusy(true);
    setError(null);
    try {
      await desktop.connectDevice();
      await refreshAgents();
    } catch (e) {
      setError((e as Error).message || "Couldn't connect this computer. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {!ready && !agent.signIn && next && (
        <SuggestionBanner label="Agent setup needed" stackOnSmallScreens icon={<Monitor size={17} />} text={noDevice ? `${agent.name} needs a connected computer to answer. Your messages will wait here.` : next.text}>
          {!guest && (
            <span className="flex min-w-0 flex-wrap items-center gap-2 max-sm:w-full max-sm:pl-7">
              {noDevice && <button type="button" disabled={busy} onClick={() => void connect()} className="h-8 rounded-lg bg-ink px-3 text-[13px] font-medium text-panel disabled:opacity-50">{busy ? "Connecting…" : desktop ? "Use this computer" : "Connect a computer"}</button>}
              <a href={next.href} className="text-[13px] font-medium text-ink hover:underline">{next.action}</a>
              {error && <span role="alert" className="text-xs text-bad">{error}</span>}
            </span>
          )}
        </SuggestionBanner>
      )}
      {agent.signIn && <SignInNeededBar agent={agent} />}
      {ready && <SetupTour key={`tour:${channelId}`} agent={agent} channelId={channelId} />}
      {ready && <FirstChatExtras agent={agent} channelId={channelId} workspaceId={workspaceId} />}
      {adding && <Suspense fallback={null}><AddDeviceDialog start="computer" onClose={() => setAdding(false)} /></Suspense>}
    </>
  );
}
