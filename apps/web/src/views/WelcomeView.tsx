import { useEffect, useRef, useState } from "react";
import type { Agent } from "@bubble-ai/core";
import { completeSetupStep, featuresForExperience, firstRunEnded, setDismissed, setReadyItem, stepsFinished, welcomeReturn, type StepId } from "../onboarding.ts";
import { usableDevices, useDevices } from "../devices.ts";
import { useStore } from "../store.ts";
import { go } from "../router.ts";
import { openDm } from "../openDm.ts";
import { loadAnswers, resumeAt, saveAnswers } from "../onboardingV3.ts";
import type { GhostAppearance } from "@bubble-ai/core/src/appearance.ts";
import { api } from "../api.ts";
import { setFeatures } from "../features.ts";
import { FAMILY_COLORS } from "../ghostFamily.ts";
import { AgentStep } from "./onboarding/AgentStep.tsx";
import { AIStep } from "./onboarding/AIStep.tsx";
import { AppleAppsStep, DeviceStep } from "./onboarding/DeviceSteps.tsx";
import { AppsStep } from "./onboarding/AppsStep.tsx";
import { MacAccessStep } from "./onboarding/MacAccess.tsx";
import type { MacPermission } from "../desktop.ts";
import type { AccessLevel, AppleApp } from "@bubble-ai/core";
import { helloMessage, StartStep, YoursStep, yoursInstructions, type SetupPath, type SetupWhere } from "./onboarding/BubbleSetup.tsx";
import { CanStep, WhereStep } from "./onboarding/AdvancedSteps.tsx";
import { lookOf } from "./onboarding/firstAgent.ts";
import { Stage } from "./onboarding/Stage.tsx";
import { macStepWanted, ThisMacStep } from "./onboarding/ThisMacStep.tsx";
import { AwayStep, awayStepWanted } from "./onboarding/AwayStep.tsx";
import { useAccess, useAccessStore } from "../access.ts";
import { startSetupTour, type SetupTourState } from "../components/onboarding/SetupTour.tsx";
export { askableOn, makeFirstAgent, NO_NODE } from "./onboarding/firstAgent.ts";

/** The first run's screens after the account ("You", which AuthScreen shows before anyone is signed in). */
export type WelcomeScreen = "mac" | "agent" | "start" | "where" | "device" | "access" | "apple" | "ai" | "can" | "away" | "goals" | "apps";

/**
 * The agent this first run is about: the one it made (remembered in this browser), else, coming
 * back from somewhere else, the oldest one this person made. None yet: "Your agent" makes it.
 */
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

/** The pages in order, for the progress line and which way a page slides. */
const ORDER: WelcomeScreen[] = ["mac", "agent", "start", "where", "device", "access", "apple", "ai", "can", "away", "goals", "apps"];

/**
 * The first run after the account, all on one stage (Stage.tsx) that never unmounts: Your agent →
 * How it starts → Which AI app → Away from home (Tailscale; not for cloud servers), then for Advanced, Introduce yourself, then its chat, where the picks are
 * the person's first message and the agent answers with the apps it suggests connecting. The agent
 * is made when "Your agent" is continued, so it exists whatever happens next.
 */
export function WelcomeView({ intro }: { intro?: boolean }) {
  const me = useStore((s) => s.me)!;
  const agents = useStore((s) => s.agents);
  const devices = useDevices(3000);
  const ws = me.workspace.id;
  const usable = usableDevices(devices ?? []).filter((d) => d.online && !d.paused);
  const [agentId, setAgentId] = useState<string | null>(() => loadAnswers(ws).agentId ?? null);
  const agent = firstRunAgent(agentId, agents, me.user.id);
  // where its AI runs: the device it's on, else the Bubble server's own (an owner's agents run there);
  // the computer someone sets up from is only a fallback when there's no server device at all
  const home = me.role === "owner" ? devices?.find((d) => d.home) : undefined;
  const device = devices?.find((d) => !!agent?.nodeId && d.id === agent.nodeId) ?? home ?? usable.find((d) => d.mine) ?? usable[0];
  // quit halfway: go on where it was
  const [wanted, setWanted] = useState<WelcomeScreen | null>(() => resumeAt(loadAnswers(ws)) ?? null);
  // only an owner's first run on their Mac; done once per workspace in this app
  // 2026-12-06: the Mac's permissions moved onto "Let it use this computer?", so the old first page never shows
  const mac = false;
  const screen = welcomeScreen(wanted, { intro, hasAgent: !!agent, mac });
  const [dir, setDir] = useState<1 | -1>(1);
  useEffect(() => {
    if (!firstRunEnded(ws) && !loadAnswers(ws).firstRunComplete) saveAnswers(ws, { setupScreen: screen });
  }, [ws, screen]);
  const goTo = (s: WelcomeScreen) => (setDir(ORDER.indexOf(s) >= ORDER.indexOf(screen) ? 1 : -1), s === "access" && setAccessAt(null), setWanted(s));
  // the macOS permission pages are one step, a slide each: which one is showing
  const [accessAt, setAccessAt] = useState<MacPermission | null>(null);
  const [look, setLook] = useState<GhostAppearance>(() => agent?.settings.appearance ?? { ...lookOf(FAMILY_COLORS[0], "classic"), bubble: "round" });
  const [name, setName] = useState(agent?.name ?? "");
  const called = agent?.name ?? (name || "your agent");
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  // away from home: asked once the AI is picked, unless this hub already has an address (cloud, domain, Tailscale on)
  useAccess(0);
  const reach = useAccessStore((s) => s.info);
  const reachFailed = useAccessStore((s) => s.failed);
  const [awayKept, setAwayKept] = useState(false);
  const away = awayKept || awayStepWanted({ owner: me.role === "owner", info: reach, failed: reachFailed });

  const finish = (channelId: string | null) => {
    saveAnswers(ws, { firstRunComplete: true });
    for (const step of finishedSteps(!!agent)) completeSetupStep(ws, step);
    // what's left (phone, apps, away from home, getting to know you) stays under "Finish setup"
    if (agent) setReadyItem(ws, "started", true);
    setDismissed(true);
    if (channelId) go({ view: "chat", channelId, threadId: null });
    else if (agent) void openDm(agent.id).catch(() => go({ view: "dashboard" }));
    else go({ view: "dashboard" });
  };

  const [path, setPathState] = useState<SetupPath>(() => loadAnswers(ws).path ?? "advanced");
  const setPath = (p: SetupPath) => (setPathState(p), saveAnswers(ws, { path: p }));
  const [about, setAbout] = useState("");
  // what the person's other AI knows about them, pasted in on Introduce yourself: saved to memory about them
  const [known, setKnown] = useState("");
  const person = me.user.preferredName || me.user.name;
  // the chat the AI step opened, kept while Advanced asks the rest
  const [chatId, setChatId] = useState<string | null>(null);
  const toChat = (tour: Omit<SetupTourState, "agentId">) => {
    if (agent) startSetupTour({ agentId: agent.id, ...tour });
    finish(chatId);
  };
  /** Simple or Advanced also sets the organization's features (an owner's choice; it changes nothing for a member). */
  const startNext = () => {
    if (busy) return;
    if (me.role === "owner") void setFeatures(featuresForExperience(path)).catch(() => {});
    // Advanced asks where it works first (an owner's choice); Simple puts it on the shared desktop
    if (adv) return goTo("where");
    // no computer of yours here (the web, a phone): nothing to ask, the shared desktop is set and on to its AI
    if (mine) goTo("device");
    else void deviceDone(false);
  };
  /** Advanced: where it works, saved now. On this computer, "use this computer?" is already answered. */
  const whereNext = async () => {
    if (agent) {
      setBusy(true);
      await api("POST", `/api/agents/${agent.id}/where`, where === "device" && mine ? { where, nodeId: mine.id } : { where: where === "device" ? "shared" : where }).catch(() => {});
      setBusy(false);
    }
    if (where === "device" && mine) goTo(macApp ? "access" : macHere ? "apple" : "ai");
    else if (mine) goTo("device");
    else void deviceDone(false);
  };
  // where it works: every agent gets the shared desktop, without a question (an owner's agent; the hub
  // keeps it waiting with a reason when the server can't run it yet). The device pages only ask about
  // the computer the person is on: add it, let the agent use it, and on a Mac its Apple apps.
  const owner = me.role === "owner";
  const mine = usable.find((d) => d.mine);
  // Advanced's own pages are an owner's (the hub places only an owner's agents)
  const adv = path === "advanced" && owner;
  const [where, setWhere] = useState<SetupWhere>("shared");
  const [access, setAccess] = useState<AccessLevel>(() => agent?.settings.access ?? "edit");
  const [deviceName, setDeviceName] = useState<string | null>(null);
  const deviceLabel = deviceName ?? mine?.name ?? "this computer";
  const macHere = !!mine && owner && mine.capabilities?.platform === "darwin";
  // in the Mac app on that Mac: macOS's own permissions are asked right after Allow
  const macApp = macHere && typeof window !== "undefined" && window.wispDesktop?.platform === "darwin" && !!window.wispDesktop?.permissions;
  /** Allow adds this computer for agents (under the name given) and lets the agent use it, telling you
   *  as it goes; a Mac then offers its Apple apps. Not now: the shared desktop only. */
  const deviceDone = async (allow: boolean, name?: string) => {
    if (agent) {
      setBusy(true);
      // Advanced already saved where it works
      if (owner && !adv) await api("POST", `/api/agents/${agent.id}/where`, { where: "shared" }).catch(() => {});
      if (allow && mine) await api("PATCH", `/api/agents/${agent.id}`, { settings: { useDevices: { [mine.id]: "tell" } } }).catch(() => {});
      setBusy(false);
    }
    if (allow && mine && name) {
      if (name !== mine.name) void api("PATCH", `/api/nodes/${mine.id}`, { name }).catch(() => {});
      setDeviceName(name);
    }
    // on a Mac, its own apps next (owner, 2026-12-15), whether or not the agent may use the Mac itself
    goTo(allow && macApp ? "access" : macHere ? "apple" : "ai");
  };
  /** The picked Apple apps, added on this Mac for every agent; macOS then asks for each. */
  const appleDone = async (apps: AppleApp[]) => {
    if (apps.length && mine) {
      setBusy(true);
      await api("POST", "/api/apple/add", { apps }).catch(() => {});
      await api("PUT", "/api/apple/settings", { macNodeId: mine.id }).catch(() => {});
      setBusy(false);
    }
    goTo("ai");
  };
  /** An Apple app the agent suggested, added: Apple answers from this Mac (macOS then asks for each). */
  const appleOn = async (_app: AppleApp) => {
    if (mine) await api("PUT", "/api/apple/settings", { macNodeId: mine.id }).catch(() => {});
  };
  /** what the other AI knew, as it was remembered: coming back and going on again doesn't remember it twice */
  const [kept, setKept] = useState("");
  // the introduction as sent, for the last page to find the agent's answer to it
  const [sent, setSent] = useState<{ channelId: string; messageId: string } | null>(null);
  /** Introduce yourself: the agent's instructions, then the message the page showed goes to it as the person's first message; it answers in the chat with the apps to connect. */
  const saveYours = async () => {
    if (busy) return;
    setBusy(true);
    if (agent) {
      await api("PATCH", `/api/agents/${agent.id}`, { instructions: yoursInstructions(agent.name, person, [], "friendly", "needed", about) }).catch(() => {});
      const broughtIn = known.trim() && known.trim() !== kept
        ? !!(await api("POST", "/api/memory/remember", { kind: "detail", about: me.user.id, title: "What my other AI knew about me", text: known.trim(), force: true }).catch(() => null))
        : !!kept && known.trim() === kept;
      if (broughtIn) setKept(known.trim());
      // sent once; coming back to this page later doesn't send them again
      const r = await api<{ channelId: string; messageId: string }>("POST", `/api/agents/${agent.id}/setup-picks`, { text: helloMessage(called, person, about, broughtIn), goals: [], ...(macHere ? { mac: true } : {}) }).catch(() => null);
      if (r) setSent({ channelId: r.channelId, messageId: r.messageId });
    }
    setBusy(false);
    // last: the apps the agent picked from what you told it (owner, 2026-12-13); a Mac's own were chosen on their page
    goTo("apps");
  };

  /** After the AI (and away from home): Advanced introduces itself; Simple goes to the chat. */
  // 2026-12-06: Simple now introduces itself too (what was Advanced); Advanced will go deeper
  const afterAway = (_channelId: string | null) => goTo("goals");
  /** After the AI says hello: Advanced asks what it may do alone, then away from home (when wanted). */
  const afterAI = (channelId: string | null) => {
    if (away) {
      setAwayKept(true);
      goTo("away");
    } else afterAway(channelId);
  };
  const canNext = async () => {
    if (agent && access !== (agent.settings.access ?? "edit")) {
      setBusy(true);
      await api("PATCH", `/api/agents/${agent.id}`, { settings: { access } }).catch(() => {});
      setBusy(false);
    }
    afterAI(chatId);
  };

  const onMine = adv && where === "device" && !!mine;
  const steps = ORDER.filter((s) => (mac || s !== "mac") && (away || s !== "away") && (!!mine && !onMine || s !== "device") && (macApp || s !== "access") && (macHere || s !== "apple") && (adv || (s !== "where" && s !== "can")));
  const at = Math.max(0, steps.indexOf(screen));
  const back: Partial<Record<WelcomeScreen, WelcomeScreen>> = { ...(mac ? { agent: "mac" as const } : {}), start: "agent", where: "start", device: adv ? "where" : "start", access: onMine ? "where" : "device", apple: macApp ? "access" : onMine ? "where" : "device", apps: "goals", ai: macHere ? "apple" : mine && !onMine ? "device" : adv ? "where" : "start", can: "ai", away: adv ? "can" : "ai", goals: away ? "away" : adv ? "can" : "ai" };
  // the first screen goes back to the page it was opened from (the chats list, Settings), when it was opened from one
  const from = welcomeReturn();
  const leave = screen === "agent" && from ? () => (saveAnswers(ws, { firstRunComplete: true }), void (location.hash = from)) : null;
  const onBack = busy ? null : back[screen] ? () => goTo(back[screen]!) : leave;

  // a page left stays up while it slides away: nothing it finishes may move the person on from where they went
  const screenNow = useRef(screen);
  screenNow.current = screen;

  let page;
  if (screen === "mac")
    page = (
      <ThisMacStep
        onDone={() => {
          saveAnswers(ws, { macReady: true });
          goTo("agent");
        }}
      />
    );
  else if (screen === "goals" && agent)
    page = <YoursStep name={called} about={about} onAbout={setAbout} known={known} onKnown={setKnown} onNext={() => void saveYours()} busy={busy} />;
  else if (screen === "start" && agent) page = <StartStep name={called} path={path} onPath={setPath} onNext={startNext} busy={busy} />;
  else if (screen === "device" && agent && mine) page = <DeviceStep name={called} device={deviceLabel} code={agent.nodeId === mine.id} onAnswer={(allow, name) => void deviceDone(allow, name)} busy={busy} />;
  else if (screen === "access" && agent) page = <MacAccessStep name={called} id={accessAt} onPage={(p) => (setDir(1), setAccessAt(p))} onDone={() => goTo(macHere ? "apple" : "ai")} busy={busy} />;
  else if (screen === "apple" && agent) page = <AppleAppsStep name={called} device={deviceLabel} onDone={(apps) => void appleDone(apps)} busy={busy} />;
  else if (screen === "apps" && agent) page = <AppsStep name={called} channelId={sent?.channelId ?? chatId ?? agent.settings.setup?.channelId ?? null} after={sent?.messageId ?? agent.settings.setup?.picks?.messageId ?? null} onApple={appleOn} onReading={setReading} onDone={() => toChat({ path, on: [], off: [] })} />;
  else if (screen === "ai" && agent)
    page = (
      <AIStep
        key={agent.id}
        agentId={agent.id}
        device={device}
        simple={path === "simple"}
        onBusy={setBusy}
        onBack={() => goTo(back.ai!)}
        onDone={(channelId) => {
          if (screenNow.current !== "ai") return;
          setChatId(channelId);
          if (adv) goTo("can");
          else afterAI(channelId);
        }}
      />
    );
  else if (screen === "where" && agent) page = <WhereStep name={called} where={where} onWhere={setWhere} device={mine ? deviceLabel : null} onNext={() => void whereNext()} busy={busy} />;
  else if (screen === "can" && agent) page = <CanStep name={called} access={access} onAccess={setAccess} onNext={() => void canNext()} busy={busy} />;
  else if (screen === "away" && agent) page = <AwayStep advanced={adv} onDone={() => afterAway(chatId)} />;
  else
    page = (
      <AgentStep
        workspaceId={ws}
        person={me.user.name}
        device={device}
        existing={agent}
        look={look}
        onLook={setLook}
        onContinue={(id, n) => {
          saveAnswers(ws, { agentId: id });
          setAgentId(id);
          setName(n);
          goTo("start");
        }}
        // only offered after the hub wouldn't make the agent: leave, with the agent step still open
        onLeave={() => finish(null)}
      />
    );

  return (
    <Stage
      page={screen === "access" ? `access-${accessAt ?? "first"}` : screen}
      dir={dir}
      look={screen === "agent" ? look : (agent?.settings.appearance ?? look)}
      seed={agent?.id}
      mood={busy || reading ? "working" : "awake"}
      progress={(at + 1) / (steps.length + 1)}
      onBack={onBack}
      onBubble={screen === "agent" ? () => {} : undefined}
    >
      {page}
    </Stage>
  );
}
