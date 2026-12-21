import { useEffect, useState } from "react";
import type { Agent, GhostAppearance } from "@bubble-ai/core";
import { completeSetupStep, setDismissed, setReadyItem, stepsFinished, welcomeReturn, type StepId } from "../onboarding.ts";
import { usableDevices, useDevices } from "../devices.ts";
import { useStore } from "../store.ts";
import { go } from "../router.ts";
import { loadAnswers, saveAnswers } from "../onboardingV3.ts";
import { api } from "../api.ts";
import { FAMILY_COLORS } from "../ghostFamily.ts";
import { AgentStep, nextLook } from "./onboarding/AgentStep.tsx";
import { AIStep } from "./onboarding/AIStep.tsx";
import { introMessage, SETUP_GOALS, WhereStep, YoursStep, yoursInstructions, type CheckIn, type SetupPath, type SetupWhere, type Talk } from "./onboarding/BubbleSetup.tsx";
import { AdvancedStep } from "./onboarding/AdvancedStep.tsx";
import { lookOf } from "./onboarding/firstAgent.ts";
import { Stage } from "./onboarding/Stage.tsx";
export { askableOn, makeFirstAgent, NO_NODE } from "./onboarding/firstAgent.ts";

export type WelcomeScreen = "mac" | "agent" | "start" | "where" | "ai" | "away" | "goals" | "controls";

export function firstRunAgent<A extends Pick<Agent, "id" | "createdAt" | "settings">>(savedId: string | null | undefined, agents: readonly A[], userId: string): A | undefined {
  // one it made and that has since been removed is not replaced by another: "Your agent" makes a new one
  if (savedId) return agents.find((a) => a.id === savedId);
  return agents.filter((a) => a.settings.createdBy === userId).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0];
}

/**
 * Which screen shows. "Its AI" only ever shows for an agent that exists: with none, whatever was
 * asked for, it is "Your agent". A new setup and "See the welcome again" (`intro`) start there too.
 */
export function welcomeScreen(wanted: WelcomeScreen | null, o: { intro?: boolean; hasAgent: boolean; mac?: boolean }): WelcomeScreen {
  // in the desktop app on a Mac, first: let agents use this Mac (once)
  if (o.mac && (wanted ?? "mac") === "mac") return "mac";
  if (!o.hasAgent) return "agent";
  return wanted ?? (o.intro ? "agent" : "ai");
}

/**
 * What ending the first run marks done: the address and the agent once it exists; never the agent
 * step without one. Away from home is its own page now, done when it is on or skipped, so it is never ticked off here.
 */
export function finishedSteps(hasAgent: boolean): StepId[] {
  return hasAgent ? ["address", ...stepsFinished(true)] : [];
}

/** Both modes edit one durable agent. Optional configuration never resets workspace features. */
export const welcomeSteps = (path: SetupPath, owner: boolean): WelcomeScreen[] => path === "simple" ? ["agent", "ai"] : ["agent", "ai", ...(owner ? ["where" as const] : []), "controls", "goals"];

export function WelcomeView({ intro }: { intro?: boolean }) {
  const me = useStore(s => s.me)!;
  const agents = useStore(s => s.agents);
  const devices = useDevices(3000);
  const usable = usableDevices(devices ?? []).filter(d => d.online && !d.paused);
  const ws = me.workspace.id;
  const [agentId, setAgentId] = useState<string | null>(() => loadAnswers(ws).agentId ?? null);
  const agent = firstRunAgent(agentId, agents, me.user.id);
  const device = usable.find(d => d.id === agent?.nodeId) ?? usable.find(d => d.mine) ?? usable[0];
  const [path, setPathState] = useState<SetupPath>(() => loadAnswers(ws).path ?? "simple");
  const steps = welcomeSteps(path, me.role === "owner");
  const [wanted, setWanted] = useState<WelcomeScreen | null>(() => {
    const saved = loadAnswers(ws);
    return !saved.firstRunComplete && saved.setupScreen ? saved.setupScreen : null;
  });
  const proposed = welcomeScreen(wanted, { intro, hasAgent: !!agent });
  const screen = steps.includes(proposed) ? proposed : "agent";
  useEffect(() => {
    if (!history.state?.bubbleSetup) history.replaceState({ ...history.state, bubbleSetup: { workspace: ws, step: screen, previous: null } }, "");
    const back = () => {
      const state = history.state?.bubbleSetup;
      if (state?.workspace !== ws || !welcomeSteps(path, me.role === "owner").includes(state.step)) return;
      setDir(-1); setWanted(state.step);
      saveAnswers(ws, { setupScreen: state.step });
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [ws, path, me.role]);
  const [dir, setDir] = useState<1 | -1>(1);
  const goTo = (next: WelcomeScreen, replace = false) => {
    setDir(steps.indexOf(next) >= steps.indexOf(screen) ? 1 : -1);
    saveAnswers(ws, { setupScreen: next, firstRunComplete: false });
    // A settings panel can return via a new hash entry with no state. Anchor it before advancing.
    history.replaceState({ ...history.state, bubbleSetup: { workspace: ws, step: screen, previous: history.state?.bubbleSetup?.previous ?? null } }, "");
    history[replace ? "replaceState" : "pushState"]({ ...history.state, bubbleSetup: { workspace: ws, step: next, previous: replace ? null : screen } }, "");
    setWanted(next);
  };
  const setPath = (value: SetupPath) => {
    setPathState(value);
    saveAnswers(ws, { path: value });
  };
  const [look, setLook] = useState<GhostAppearance>(() => agent?.settings.appearance ?? { ...lookOf(FAMILY_COLORS[0], "classic"), bubble: "round" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chatId, setChatId] = useState<string | null>(null);
  const [goals, setGoals] = useState<string[]>(() => (loadAnswers(ws).setupGoals ?? []).filter(g => SETUP_GOALS.some(x => x.id === g)));
  const [about, setAbout] = useState(() => loadAnswers(ws).introAbout ?? "");
  const [talk, setTalk] = useState<Talk>(() => loadAnswers(ws).introTalk ?? "friendly");
  const [when, setWhen] = useState<CheckIn>(() => loadAnswers(ws).introWhen ?? "needed");
  const [where, setWhere] = useState<SetupWhere>(() => agent?.computerId ? "shared" : "none");
  const sharedOk = usable.some(d => d.role !== "headless" && d.role !== "screen" && !!d.capabilities?.vm.ok);
  const called = agent?.name ?? "your agent";
  const finish = async (channelId = chatId) => {
    if (!agent) return;
    setBusy(true); setError(null);
    try {
      await useStore.getState().setPrefs({ experience: path });
      // Resolve navigation before marking completion so a failed DM can be retried here.
      if (!channelId) {
        const dm = await api<{ id: string }>("POST", `/api/dm/${agent.id}`);
        channelId = dm.id;
      }
      for (const step of finishedSteps(true)) completeSetupStep(ws, step);
      setReadyItem(ws, "started", true);
      saveAnswers(ws, { firstRunComplete: true, setupScreen: undefined });
      setDismissed(true);
      go({ view: "chat", channelId, threadId: null });
    } catch (e) { setError((e as Error).message || "Couldn't open the chat. Try again."); }
    finally { setBusy(false); }
  };
  const nextAfterAI = (channelId: string | null) => {
    setChatId(channelId);
    if (path === "simple") void finish(channelId);
    else goTo(me.role === "owner" ? "where" : "controls");
  };
  const place = async () => {
    if (!agent) return;
    setBusy(true); setError(null);
    try {
      await api("POST", `/api/agents/${agent.id}/where`, { where });
      await useStore.getState().refreshAgents();
      goTo("controls");
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const saveIntro = async () => {
    if (!agent) return;
    setBusy(true); setError(null);
    try {
      const person = me.user.preferredName || me.user.name;
      await api("PATCH", `/api/agents/${agent.id}`, { instructions: yoursInstructions(called, person, goals, talk, when, about) });
      await api("POST", `/api/agents/${agent.id}/setup-picks`, { text: introMessage(called, person, goals, about, talk, when), goals });
      await finish();
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  const at = Math.max(0, steps.indexOf(screen));
  const from = welcomeReturn();
  const back = busy ? null : at > 0 ? () => {
    if (history.state?.bubbleSetup?.step === screen && history.state.bubbleSetup.previous) history.back();
    else goTo(steps[at - 1], true);
  } : from ? () => { location.hash = from; } : null;
  const edit = (route: Parameters<typeof go>[0]) => {
    saveAnswers(ws, { setupScreen: screen, firstRunComplete: false });
    go(route);
  };
  let page;
  if (screen === "ai" && agent) page = <AIStep agentId={agent.id} device={device} simple={path === "simple"} onBusy={setBusy} onDone={nextAfterAI} />;
  else if (screen === "where" && agent) page = <>
    <WhereStep name={called} where={where} onWhere={setWhere} sharedOk={sharedOk} onNext={() => void place()} busy={busy} />
    <button type="button" className="ob-quiet mt-3" onClick={() => edit({ view: "agents", agentId: agent.id, tab: "device" })}>Choose execution device</button>
    <button type="button" className="ob-quiet mt-1" disabled={busy} onClick={() => goTo("controls")}>Keep current workspace</button>
  </>;
  else if (screen === "controls" && agent) page = <AdvancedStep agent={agent} onOpen={edit} onNext={() => goTo("goals")} />;
  else if (screen === "goals" && agent) page = <>
    <YoursStep name={called} person={me.user.preferredName || me.user.name} goals={goals} onGoals={g => { setGoals(g); saveAnswers(ws, { setupGoals: g }); }} about={about} onAbout={v => { setAbout(v); saveAnswers(ws, { introAbout: v }); }} talk={talk} onTalk={v => { setTalk(v); saveAnswers(ws, { introTalk: v }); }} when={when} onWhen={v => { setWhen(v); saveAnswers(ws, { introWhen: v }); }} onNext={() => void saveIntro()} busy={busy} />
    <button type="button" className="ob-quiet mt-2" disabled={busy} onClick={() => void finish()}>Skip and open chat</button>
  </>;
  else page = <AgentStep workspaceId={ws} person={me.user.name} device={device} existing={agent} look={look} onLook={setLook} path={path} onPath={setPath} onContinue={id => { saveAnswers(ws, { agentId: id }); setAgentId(id); goTo("ai"); }} />;
  return <Stage page={screen} dir={dir} look={screen === "agent" ? look : agent?.settings.appearance ?? look} seed={agent?.id} mood={busy ? "working" : "awake"} progress={(at + 1) / (steps.length + 1)} onBack={back} onBubble={screen === "agent" ? () => setLook(nextLook) : undefined}>
    {page}
    {error && <p role="alert" className="mt-4 max-w-lg text-center text-sm text-bad">{error}</p>}
  </Stage>;
}
