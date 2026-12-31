import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Copy, ExternalLink, Loader2, SquareTerminal } from "lucide-react";
import { HARNESSES, MODEL_PROVIDER_INFO, harnessInfo, harnessLabel, oneTapInstall, providerLabel, type ModelConnection, type ModelProvider } from "@bubble-ai/core";
import { api } from "../../api.ts";
import { go } from "../../router.ts";
import { useStore } from "../../store.ts";
import { loadAnswers, saveAnswers } from "../../onboardingV3.ts";
import { unavailable } from "../../join.ts";
import { ConnectModel } from "../../components/ConnectModel.tsx";
import { HarnessLogo, ProviderLogo } from "../../components/HarnessLogo.tsx";
import { TerminalPane, type ShellTarget } from "../../components/TerminalPane.tsx";
import { SetupProblem } from "../../components/SetupShell.tsx";
import { BubbleSlot } from "./Stage.tsx";
import { canUse, connectionModelList, latestModels, prettyModel, readyConnection, signInProvider, useConnections, type ConnectionModelList } from "../../models.ts";
import { EffortSlider, effortName } from "../../components/EffortSlider.tsx";
import type { DeviceInfo } from "../../devices.ts";
import { copyText } from "../../clipboard.ts";
import { Popover, cx } from "../../components/ui.tsx";
import "./ai.css";
import { pointAgentAt } from "./firstAgent.ts";
import { AdvancedSetup } from "./AdvancedSetup.tsx";

/** The harnesses a connection is tried on, best first: the one the provider makes, then the open ones. */
const PREFERRED = ["claude-code", "codex", "hermes", "opencode", "goose"];

/** The best harness for a provider and kind of connection, from the shared support table. */
export function harnessFor(provider: ModelProvider, kind: "oauth" | "key", support: Parameters<typeof canUse>[0]): string {
  const own = MODEL_PROVIDER_INFO[provider].signIn?.[0]?.harness;
  if (kind === "oauth" && own) return own;
  return PREFERRED.find((h) => canUse(support, h, { provider, kind }) && support.length) ?? own ?? "hermes";
}

/** What's already set to go on the person's computer, best first: a connection Bubble AI keeps, then a harness signed in there. */
export type Found = { harness: string; connectionId: string | null; share?: boolean };
/** With `only`, just that harness: each AI row says "Signed in" for its own sign-in, not only the best one. */
export function foundOn(device: DeviceInfo | undefined, connections: ModelConnection[], only?: string): Found | null {
  const wanted = (h: string) => !only || only === h;
  // a key or sign-in Bubble AI keeps for it (any app, when asked about that one)
  for (const h of only && only !== "claude-code" && only !== "codex" ? [only] : ["claude-code", "codex"]) {
    const c = wanted(h) ? readyConnection(h, connections) : undefined;
    if (c) return { harness: h, connectionId: c.id };
  }
  const signedIn = (id: string) => wanted(id) && device?.harnesses?.find((x) => x.id === id)?.accounts?.default === true;
  if (signedIn("claude-code")) return { harness: "claude-code", connectionId: null };
  // Codex's own sign-in is shared with Bubble AI ("Use this sign-in"), so it works on every computer
  if (signedIn("codex")) return { harness: "codex", connectionId: null, share: true };
  for (const h of HARNESSES) if (h.protocol !== "mcp" && signedIn(h.id)) return { harness: h.id, connectionId: null };
  return null;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The agent's chat, once it has one (its hello starts it). */
export async function chatOf(agentId: string, alive: () => boolean): Promise<string | null> {
  for (let i = 0; i < 8 && alive(); i++) {
    await useStore.getState().refreshChannels().catch(() => {});
    const id = useStore.getState().channels.find((c) => c.kind === "dm" && c.name.endsWith(`:${agentId}`))?.id ?? null;
    if (id) return id;
    await wait(1000);
  }
  return null;
}

/** How trying an AI ended: it answered, or it didn't and why (`resign`: that harness needs signing in again). */
export type Checked = { ok: true } | { ok: false; problem: string; resign?: string };

/**
 * Wait until the agent's AI can really answer: signed in where it runs, then its hello said (the
 * hello is its first real run; a status check can call a session signed in that can't refresh).
 * Anything else is a failure with one line saying what went wrong. Null when nobody is waiting any more.
 */
export async function checkAI(
  o: { agentId: string; harness: string; connectionId: string | null; deviceName: string },
  live: () => boolean = () => true,
  onStage: (s: "signin" | "hello") => void = () => {},
  io: { api: typeof api; wait: (ms: number) => Promise<unknown>; now: () => number } = { api, wait, now: Date.now },
): Promise<Checked | null> {
  const label = harnessLabel(o.harness);
  const again: Checked = { ok: false, problem: `${label} needs signing in again.`, resign: o.harness };
  const deadline = io.now() + 3 * 60_000;
  onStage("signin");
  while (live() && io.now() < deadline) {
    const r = await io.api<{ signedIn: boolean | null; inComputer?: boolean }>("GET", `/api/agents/${o.agentId}/harness`).catch(() => null);
    if (r && (r.signedIn === true || (r.signedIn === null && !o.connectionId && !r.inComputer))) {
      onStage("hello");
      // the first ask tries for real again when the hello there isn't this AI's own
      let retry = true;
      while (live() && io.now() < deadline) {
        // signed out since (its run failed on sign-in): sign in again before anything else runs
        const now = await io.api<{ signedIn: boolean | null }>("GET", `/api/agents/${o.agentId}/harness`).catch(() => null);
        if (now?.signedIn === false) return again;
        const g = await io.api<{ status: string; verified?: boolean; problem?: string }>("POST", `/api/agents/${o.agentId}/greet`, { retry }).catch(() => null);
        if (g) retry = false;
        if (g?.status === "signin") return again;
        // Bubble AI said hello for it: the AI itself didn't answer, and this is why
        if (g?.problem) return live() ? { ok: false, problem: g.problem } : null;
        if (g?.status === "already" || g?.status === "sent") return live() ? { ok: true } : null;
        await io.wait(1500);
      }
      break;
    }
    if (r?.signedIn === false) return { ok: false, problem: `${label} isn't signed in on ${o.deviceName} yet.` };
    await io.wait(2000);
  }
  return live() ? { ok: false, problem: `${label} took too long to start.` } : null;
}

/** The order the apps show in: the ones most people already use first. */
export const AI_ORDER = ["claude-code", "codex", "hermes", "gemini", "copilot", "pi", "opencode", "cursor", "goose", "qwen", "kimi", "droid", "vibe", "openclaw"];
/** What each runs, in a few words, under its name on its setup page. */
const RUNS: Record<string, string> = {
  "claude-code": "Runs Claude",
  codex: "Runs ChatGPT",
  hermes: "Runs Claude, ChatGPT, Grok or Gemini",
};
/** Bubble AI keeps the sign-in for these (any computer can use it); the rest sign in on the computer itself. */
export const KEPT: Record<string, ModelProvider> = { "claude-code": "anthropic", codex: "openai" };
/** Apps whose own sign-in runs on the computer and shows its link and code here (no terminal). */
const OWN_LOGIN = ["kimi", "copilot"];
/** Who makes each AI, under its name. */
const MAKER: Partial<Record<ModelProvider, string>> = { anthropic: "Anthropic", openai: "OpenAI", google: "Google", xai: "xAI", mistral: "Mistral AI", openrouter: "Many AIs with one key", custom: "DeepSeek, Ollama, LM Studio or any other" };
/** Who makes each app, under its name. */
const APP_MAKER: Record<string, string> = { "claude-code": "Anthropic", codex: "OpenAI", hermes: "Nous Research", gemini: "Google", copilot: "GitHub", pi: "Open source", opencode: "Open source", cursor: "Cursor", goose: "Block", qwen: "Alibaba", kimi: "Moonshot AI", droid: "Factory", vibe: "Mistral AI", openclaw: "Open source" };
/** The AIs on the first page, the ones most people have first. */
const MODELS: ModelProvider[] = ["anthropic", "openai", "google", "xai", "mistral", "openrouter", "custom"];
/** What Hermes can think with: each is a sign-in or a key Bubble AI keeps. */
const HERMES_MODELS: ModelProvider[] = ["anthropic", "openai", "xai", "google", "openrouter"];
/**
 * Installs under way, by computer and app: they go on whatever page the person is on, so coming back
 * joins the one already running. One that finished is kept a moment, until the device list says so too.
 */
const installs = new Map<string, { job: Promise<unknown>; done: boolean }>();
const installKey = (device: DeviceInfo, harness: string) => `${device.id}/${harness}`;
function installOn(device: DeviceInfo, harness: string): Promise<unknown> {
  const key = installKey(device, harness);
  const running = installs.get(key);
  if (running) return running.job;
  const entry = { job: Promise.resolve() as Promise<unknown>, done: false };
  installs.set(key, entry);
  entry.job = (async () => {
    try {
      await api("POST", `/api/nodes/${device.id}/install`, { harness });
      await api("POST", `/api/nodes/${device.id}/refresh`).catch(() => {});
      entry.done = true;
      setTimeout(() => installs.delete(key), 15_000);
    } catch (e) {
      installs.delete(key);
      throw e;
    }
  })();
  return entry.job;
}
type Phase = "idle" | "checking" | "failed";
type Stage = "install" | "signin" | "hello" | "opening";

/**
 * "Which AI runs it?" (2026-12-08, owner: the old tiles looked ugly, left apps out and stopped at "run
 * this on the device"). Every app, as icons. Picking one opens its own setup, which does it all here:
 * installs it on this computer, signs it in (a subscription or a key Bubble AI keeps, or the app's own
 * sign-in relayed onto this page), then the agent says hello; its chat opens once it really answered.
 */
export function AIStep({ agentId, device, simple, onDone, onBack, onBusy }: { agentId: string; device: DeviceInfo | undefined; simple?: boolean; onDone: (channelId: string | null) => void; onBack?: () => void; onBusy?: (busy: boolean) => void }) {
  const agent = useStore((s) => s.agents.find((a) => a.id === agentId));
  const workspaceId = useStore((s) => s.me?.workspace.id ?? "");
  const { connections, support, reload } = useConnections();
  const [sel, setSel] = useState<string | null>(null);
  // page 1: which AI (a provider, or "own": an app's own account); page 2: which app runs it
  // Advanced starts at the apps: how one signs in is its own Connect page (AdvancedSetup)
  const [ai, setAi] = useState<ModelProvider | "own" | null>(simple ? null : "own");
  const [connecting, setConnecting] = useState<ModelProvider | null>(null);
  // Other AI: which of the person's own (they may have several: Ollama, DeepSeek…), and whether they're choosing one
  const [otherId, setOtherId] = useState<string | null>(null);
  const [choosingOther, setChoosingOther] = useState(false);
  const [model, setModel] = useState<ModelProvider>("anthropic");
  const [phase, setPhase] = useState<Phase>("idle");
  const [stage, setStage] = useState<Stage>("signin");
  const [problem, setProblem] = useState<string | null>(null);
  // its AI said "signed in" but its first run couldn't sign in (an expired session): sign in again
  const [resign, setResign] = useState<string | null>(null);
  const [last, setLast] = useState<(() => void) | null>(null);
  const [leaving, setLeaving] = useState(false);
  // installed here a moment ago, before the device list has caught up
  const [justInstalled, setJustInstalled] = useState<string[]>([]);
  // the AI is ready: which of its models, and how hard it thinks (owner, 2026-12-15: "idk what jerry is using")
  const [picking, setPicking] = useState<{ harness: string; connectionId: string; list: ConnectionModelList } | null>(null);
  const run = useRef(0);
  // goes up each time the person goes back, so nothing they left carries on from there
  const visit = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const name = agent?.name ?? "your agent";
  const checking = phase === "checking";
  useEffect(() => onBusy?.(checking), [checking]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onBusy?.(false), []); // eslint-disable-line react-hooks/exhaustive-deps

  const fail = (text: string, re?: string) => {
    setResign(re ?? null);
    setProblem(text);
    setPhase("failed");
  };

  /** Point the agent at this AI, then wait until it has answered; only then does its chat open. */
  const tryIt = async (h: string, connectionId: string | null, pick?: { model: string; effort: string }) => {
    if (!device) return fail("Add a device first. No computer is connected.");
    const n = ++run.current;
    const live = () => alive.current && run.current === n;
    setPhase("checking");
    setStage("hello");
    setProblem(null);
    setResign(null);
    setLast(() => () => void tryIt(h, connectionId, pick));
    try {
      const st = useStore.getState();
      const a = st.agents.find((x) => x.id === agentId);
      if (!a) throw new Error(`${name} is gone. Go back and make it again.`);
      await pointAgentAt(a, device, h, connectionId, st.computers);
      if (!live()) return;
      // the model and effort picked; none picked leaves the harness's own (a sign-in without a list)
      if (pick) await api("PATCH", `/api/agents/${agentId}`, { model: pick.model, settings: { effort: pick.effort || null } });
      await Promise.allSettled([st.refreshAgents(), st.refreshComputers()]);
      const r = await checkAI({ agentId, harness: h, connectionId, deviceName: device.name }, live, () => live() && setStage("hello"));
      if (!r || !live()) return;
      if (!r.ok) return fail(r.problem, r.resign);
      setStage("opening");
      const channelId = await chatOf(agentId, live);
      if (live()) onDone(channelId);
    } catch (e) {
      if (live()) fail(unavailable(e, harnessLabel(h)));
    }
  };

  /** The AI is ready: its models to pick from first, when it lists them; else straight on to its hello. */
  const choose = async (h: string, connectionId: string | null) => {
    if (!connectionId) return void tryIt(h, null);
    const here = visit.current;
    const list = await connectionModelList(connectionId, h, agentId).catch(() => null);
    if (!alive.current || visit.current !== here) return;
    if (!list?.models.length) return void tryIt(h, connectionId);
    setPicking({ harness: h, connectionId, list });
  };

  /** Use the sign-in already on this computer (Codex's is shared with Bubble AI, so it works everywhere). */
  const takeFound = async (f: Found | null) => {
    if (!f || !device) return;
    if (!f.share) return void choose(f.harness, f.connectionId);
    setPhase("checking");
    setStage("hello");
    const here = visit.current;
    try {
      const c = await api<ModelConnection>("POST", "/api/model-connections/import", { provider: signInProvider(f.harness), nodeId: device.id });
      reload();
      if (visit.current !== here) return;
      setPhase("idle");
      void choose(f.harness, c.id);
    } catch {
      if (visit.current === here) void tryIt(f.harness, null);
    }
  };

  /** Install it on this computer, with progress, and stay (its sign-in comes next). */
  const install = async (id: string) => {
    const n = ++run.current;
    setProblem(null);
    setLast(() => () => void install(id));
    if (!device) return fail("Add a device first. No computer is connected.");
    setPhase("checking");
    setStage("install");
    try {
      await installOn(device, id);
      setJustInstalled((s) => [...s, id]);
      if (run.current === n) setPhase("idle");
    } catch (e) {
      if (run.current === n) fail(unavailable(e, harnessLabel(id)));
    }
  };

  /** A key or sign-in made here: this app runs it unless it can't, then another that can. */
  const connected = async (connectionId: string | null, h: string) => {
    reload();
    const here = visit.current;
    const all = await api<{ connections: ModelConnection[] }>("GET", "/api/model-connections").catch(() => null);
    if (visit.current !== here) return;
    const c = connectionId ? all?.connections.find((x) => x.id === connectionId) : undefined;
    if (c) return void choose(canUse(support, h, { provider: c.provider, kind: c.kind }) ? h : harnessFor(c.provider, c.kind, support), c.id);
    const ready = foundOn(device, all?.connections ?? []);
    if (ready) return void choose(ready.harness, ready.connectionId);
    fail("That didn't connect. Try again.");
  };

  /** "Set up later": the agent stays as it is and says hello anyway (saying what it still needs). */
  const later = async () => {
    const n = ++run.current;
    const live = () => alive.current && run.current === n;
    setLeaving(true);
    setProblem(null);
    setPhase("checking");
    setStage("opening");
    if (device) {
      const a = useStore.getState().agents.find((x) => x.id === agentId);
      const ready = foundOn(device, connections ?? []);
      const here = HARNESSES.find((h) => h.protocol !== "mcp" && device.harnesses?.some((x) => x.id === h.id))?.id;
      const harness = ready?.harness ?? here ?? a?.harness;
      const patch = { ...(harness && harness !== a?.harness ? { harness } : {}), ...(a && !a.nodeId ? { nodeId: device.id } : {}), ...(ready?.connectionId ? { settings: { connectionId: ready.connectionId } } : {}) };
      if (Object.keys(patch).length) await api("PATCH", `/api/agents/${agentId}`, patch).catch(() => {});
      await useStore.getState().refreshAgents().catch(() => {});
    }
    if (!live()) return;
    await api("POST", `/api/agents/${agentId}/greet`).catch(() => {});
    const channelId = await chatOf(agentId, live);
    if (live()) onDone(channelId);
  };

  const installed = (id: string) => justInstalled.includes(id) || !!(device && installs.get(installKey(device, id))?.done) || !!device?.harnesses?.some((x) => x.id === id);
  const installing = (id: string) => !!device && installs.get(installKey(device, id))?.done === false;
  const signedIn = (id: string) => !!foundOn(device, connections ?? [], id);
  const apps = [...AI_ORDER, ...HARNESSES.filter((h) => h.protocol !== "mcp" && !AI_ORDER.includes(h.id)).map((h) => h.id)].filter((id) => harnessInfo(id));

  const open = (h: string) => {
    if (checking) return;
    run.current++;
    if (ai && ai !== "own" && HERMES_MODELS.includes(ai)) setModel(ai);
    setSel(h);
    setPhase("idle");
    setProblem(null);
    setResign(null);
    // not here yet and Bubble AI can install it: start right away
    if (simple && device && !installed(h) && oneTapInstall(h)) void install(h);
  };
  /** Stop following whatever is under way (an install carries on at the computer). */
  const drop = () => {
    run.current++;
    visit.current++;
    setPhase("idle");
    setProblem(null);
    setResign(null);
  };
  const close = () => {
    drop();
    setSel(null);
  };
  /** Back to the page before this one, from the first part of this one. */
  const leave = () => {
    drop();
    setLeaving(false);
    onBack?.();
  };

  /** The person's connection to the picked AI that this app can run on, or the app's own sign-in for it on the computer. */
  const viaAI = (h: string): { connectionId: string | null; how: string } | null => {
    if (!ai || ai === "own") return null;
    const c = (connections ?? []).find((x) => x.provider === ai && x.mine && !x.lastError && x.harnesses.includes(h) && (ai !== "custom" || !otherId || x.id === otherId));
    if (c) return { connectionId: c.id, how: `Uses your ${providerLabel(ai)} ${c.kind === "oauth" ? "sign-in" : "key"}` };
    if (signInProvider(h) === ai && device?.harnesses?.find((x) => x.id === h)?.accounts?.default === true) return { connectionId: null, how: `Signed in on ${device.name}` };
    return null;
  };
  /** Whether an AI is connected already: a key or sign-in Bubble AI keeps, or an app signed in to it on the computer. */
  const hasAI = (p: ModelProvider) =>
    (connections ?? []).some((x) => x.provider === p && x.mine && !x.lastError) || !!device?.harnesses?.some((x) => signInProvider(x.id) === p && x.accounts?.default === true);

  // an AI was picked and this app can use it: once it's installed, straight on to its hello
  const ready = sel ? viaAI(sel) : null;
  const readyNow = !!sel && !!ready && installed(sel) && phase === "idle" && !problem;
  useEffect(() => {
    if (readyNow && sel && ready) void choose(sel, ready.connectionId);
  }, [readyNow, sel]); // eslint-disable-line react-hooks/exhaustive-deps

  // --- Simple: an app that's missing is installed by itself ---------------------------------------------------------
  // only on the person's own computer (the hub refuses anyone else's), and the one the agent runs on
  const canInstallHere = simple && !!device?.mine && device.online && !device.paused && !!device.harnesses && (!agent?.nodeId || agent.nodeId === device.id);
  /** The apps that can run an AI: with its connection, or (not connected yet) with any way of connecting it. */
  const runners = (p: ModelProvider) => apps.filter((id) => support.some((s) => s.harness === id && s.provider === p));
  /**
   * Which app to install for an AI, if none that runs it is here. Not connected yet, only for one with a
   * sign-in: the sign-in runs in that app, so without it there'd be nothing to connect with.
   */
  const missing = (p: ModelProvider): string | null => {
    if (!canInstallHere || !connections) return null;
    const c = connections.find((x) => x.provider === p && x.mine && !x.lastError && (p !== "custom" || !otherId || x.id === otherId));
    const own = MODEL_PROVIDER_INFO[p].signIn?.[0]?.harness;
    if (!c && (!own || hasAI(p))) return null;
    const can = c ? apps.filter((id) => c.harnesses.includes(id)) : runners(p);
    if (can.some(installed)) return null;
    const best = c ? harnessFor(c.provider, c.kind, support) : own!;
    return [best, ...PREFERRED, ...can].find((id) => can.includes(id) && oneTapInstall(id)) ?? null;
  };
  useEffect(() => {
    if (!ai || ai === "own" || connecting || choosingOther || sel || leaving || !device || !support.length) return;
    const h = missing(ai);
    if (!h) return;
    // once for each AI picked, remembered: going back to the apps, or a reload, doesn't start it again
    const key = `${agentId}/${device.id}/${ai === "custom" ? (otherId ?? "custom") : ai}`;
    const done = loadAnswers(workspaceId).autoInstalled ?? [];
    if (done.includes(key)) return;
    saveAnswers(workspaceId, { autoInstalled: [...done, key] });
    open(h);
  }, [ai, connecting, choosingOther, sel, leaving, device, support, connections]); // eslint-disable-line react-hooks/exhaustive-deps

  const myOthers = (connections ?? []).filter((x) => x.provider === "custom" && x.mine);
  /** Other AI picked: straight on with the only one, a choice between several, or connect one. */
  const pickOther = () => {
    const ok = myOthers.filter((x) => !x.lastError);
    if (myOthers.length > 1) return setChoosingOther(true);
    if (ok.length === 1) return (setOtherId(ok[0].id), setAi("custom"));
    setConnecting("custom");
  };

  // --- which of its models, and its effort ------------------------------------------------------------------------
  if (picking)
    return (
      <ModelReady
        key={`m-${picking.connectionId}`}
        harness={picking.harness}
        provider={(connections ?? []).find((x) => x.id === picking.connectionId)?.provider ?? "custom"}
        via={(() => {
          const c = (connections ?? []).find((x) => x.id === picking.connectionId);
          return c ? `Uses your ${providerLabel(c.provider)} ${c.kind === "oauth" ? "sign-in" : "key"}` : "";
        })()}
        list={picking.list}
        onBack={() => setPicking(null)}
        onPick={(m) => {
          const p = picking;
          setPicking(null);
          void tryIt(p.harness, p.connectionId, m);
        }}
      />
    );

  // --- which Other AI, when there are several ---------------------------------------------------------------------
  if (choosingOther && !connecting)
    return (
      <div key="others" className="ai-page flex w-full max-w-[440px] flex-col items-center">
        <button type="button" onClick={() => setChoosingOther(false)} className="ob-quiet -mt-2 mb-3 inline-flex items-center gap-1 self-start" aria-label="Models">
          <ChevronLeft size={15} aria-hidden />
          Models
        </button>
        <h1 className="ob-title text-center">Choose a model</h1>
        <ul role="list" aria-label="Your other AIs" className="ai-list mt-7 w-full">
          {myOthers.map((c) => (
            <li key={c.id}>
              <Row
                onClick={() => (setOtherId(c.id), setAi("custom"), setChoosingOther(false))}
                logo={<ProviderLogo provider="custom" size={22} />}
                title={c.label}
                sub={[c.model, c.address?.replace(/^https?:\/\//, "")].filter((x) => x && x !== c.label).join(" · ")}
                end={c.lastError ? <span className="text-[12.5px] font-medium text-bad">Not working</span> : null}
                label={`${c.label}${c.lastError ? ", not working" : ""}`}
              />
            </li>
          ))}
        </ul>
        <button type="button" onClick={() => setConnecting("custom")} className="ob-quiet mt-4">
          Connect another
        </button>
      </div>
    );

  // --- page 1: which AI (a list, owner 2026-12-08: the icon grid looked ugly) ---------------------------------------
  if (!ai && !connecting)
    return (
      <div key="ais" className="ai-page flex w-full max-w-[440px] flex-col items-center">
        {onBack ? (
          <button type="button" onClick={leave} className="ob-quiet -mt-2 mb-3 inline-flex items-center gap-1 self-start">
            <ChevronLeft size={15} aria-hidden />
            Back
          </button>
        ) : null}
        <BubbleSlot size={56} />
        <h1 className="ob-title mt-4 text-center">Choose a model</h1>
        <ul role="list" aria-label="Models" className="ai-list mt-7 w-full">
          {MODELS.map((p) => {
            const on = hasAI(p);
            return (
              <li key={p}>
                <Row onClick={() => (p === "custom" ? pickOther() : on || missing(p) ? setAi(p) : setConnecting(p))} logo={<ProviderLogo provider={p} size={22} />} title={providerLabel(p)} sub={MAKER[p] ?? ""} end={on ? <span className="text-[12.5px] font-medium text-ok">Connected</span> : null} label={`${providerLabel(p)}${on ? ", connected" : ""}`} />
              </li>
            );
          })}
        </ul>
        {/* Simple's first page; Advanced starts at the apps, each signing in on its own Connect page */}
        {!leaving ? (
          <button type="button" onClick={() => void later()} className="ob-quiet mt-4">
            Set up later
          </button>
        ) : (
          <Loader2 size={16} className="mt-3 animate-spin text-muted" aria-label="Opening" />
        )}
      </div>
    );

  // --- connecting one AI: its sign-in or key, kept by Bubble AI for every agent ----------------------------------------
  if (connecting) {
    const here = visit.current;
    return (
      <div key={`c-${connecting}`} className="ai-page flex w-full max-w-[440px] flex-col items-center">
        <button type="button" onClick={() => (visit.current++, setConnecting(null))} className="ob-quiet -mt-2 mb-3 inline-flex items-center gap-1 self-start" aria-label="Models">
          <ChevronLeft size={15} aria-hidden />
          Models
        </button>
        <ProviderLogo provider={connecting} size={36} />
        <h1 className="ob-title mt-4 text-center">{connecting === "custom" ? "Connect a model" : `Connect ${providerLabel(connecting)}`}</h1>
        <div className="mt-7 w-full">
          <ConnectModel
            key={connecting}
            bare
            provider={connecting}
            onDone={(cid) => {
              reload();
              // a key still being checked when they went back doesn't bring them forward again
              if (visit.current !== here) return;
              if (connecting === "custom") (setOtherId(cid), setChoosingOther(false));
              setAi(connecting);
              setConnecting(null);
            }}
          />
        </div>
      </div>
    );
  }

  // an Other AI goes by its own name (DeepSeek, Ollama…)
  const aiName = ai && ai !== "own" ? (ai === "custom" ? (myOthers.find((x) => x.id === otherId)?.label ?? myOthers[0]?.label ?? "it") : providerLabel(ai)) : null;
  // picked but not connected yet: its app is being installed so it can sign in
  const unconnected = !!ai && ai !== "own" && !hasAI(ai);
  const usable = (id: string) => !aiName || !!viaAI(id) || (unconnected && support.some((s) => s.harness === id && s.provider === ai));

  // page 2: which app runs it, as a list; the ones that can't use the AI picked are left out (Other shows them all)
  const fits = apps.filter(usable);
  const others = apps.length - fits.length;
  if (!sel)
    return (
      <div key="apps" className="ai-page flex w-full max-w-[440px] flex-col items-center">
        {simple ? (
          <button type="button" onClick={() => (setAi(null), ai === "custom" && myOthers.length > 1 && setChoosingOther(true))} className="ob-quiet -mt-2 mb-3 inline-flex items-center gap-1 self-start" aria-label="Choose another AI">
            <ChevronLeft size={15} aria-hidden />
            {aiName ?? "Models"}
          </button>
        ) : (
          <BubbleSlot size={56} />
        )}
        <h1 className={`ob-title text-center ${simple ? "" : "mt-4"}`}>Choose a harness</h1>
        <ul role="list" aria-label="Harnesses" className="ai-list mt-7 w-full">
          {fits.map((id) => {
            const here = installed(id);
            const on = aiName ? here && !unconnected : signedIn(id);
            return (
              <li key={id}>
                <Row
                  onClick={() => open(id)}
                  logo={<HarnessLogo harness={id} size={22} />}
                  title={harnessLabel(id)}
                  sub={APP_MAKER[id] ?? ""}
                  end={installing(id) ? <span className="text-[12.5px] text-muted">Installing</span> : on ? <span className="text-[12.5px] font-medium text-ok">Ready</span> : here ? <span className="text-[12.5px] text-muted">Installed</span> : <span className="text-[12.5px] text-muted">Install</span>}
                  label={`${harnessLabel(id)}${installing(id) ? ", installing" : on ? ", ready" : here ? ", installed" : ""}`}
                />
              </li>
            );
          })}
        </ul>
        {aiName && others > 0 ? (
          <p className="mt-3 text-center text-[12.5px] text-muted">
            {others} more can't run {aiName}.{" "}
            <button type="button" onClick={() => setAi("own")} className="font-medium text-ink underline-offset-2 hover:underline">
              Show all
            </button>
          </p>
        ) : null}
        {!device ? (
          <div className="mt-6 flex flex-col items-center gap-2 text-center" role="status">
            <p className="text-[13px] text-muted">No computer is connected yet.</p>
            <button type="button" className="ob-primary h-9 px-4" onClick={() => go({ view: "settings", page: "devices" })}>
              Add a device
            </button>
          </div>
        ) : null}
        {!leaving ? (
          <button type="button" onClick={() => void later()} className="ob-quiet mt-5">
            Set up later
          </button>
        ) : (
          <Loader2 size={16} className="mt-5 animate-spin text-muted" aria-label="Opening" />
        )}
      </div>
    );

  // --- Advanced: its Connect page, then its own screen (board "Advanced onboarding", round 3) ---------------------
  if (!simple && device)
    return <AdvancedSetup key={sel} agentId={agentId} harness={sel} device={device} connections={connections ?? []} support={support} reload={reload} onBack={() => setSel(null)} onBusy={onBusy} onDone={onDone} />;

  // --- one app's setup: install → sign in → hello -------------------------------------------------------------
  const info = harnessInfo(sel);
  const where = device?.name ?? "this computer";
  const isIn = installed(sel);
  const on = signedIn(sel);
  const at: Stage | "done" = checking ? stage : !isIn ? "install" : "signin";
  const failedAt = phase === "failed" ? (isIn ? (stage === "install" ? "signin" : stage) : "install") : null;
  const state = (s: "install" | "signin" | "hello"): StepState => {
    const order = ["install", "signin", "hello"];
    const now = at === "opening" ? "hello" : at;
    if (failedAt === s) return "failed";
    if (s === "install" && isIn) return "done";
    if (order.indexOf(s) < order.indexOf(now as string)) return "done";
    if (s === now) return checking ? "busy" : "now";
    return "todo";
  };
  const kept = KEPT[sel];
  const via = viaAI(sel);
  const retry = () => (resign ? (setPhase("idle"), setProblem(null), setResign(null)) : last ? last() : setPhase("idle"));

  return (
    <div key={sel} className="ai-page flex w-full max-w-[440px] flex-col items-center">
      <button type="button" onClick={close} className="ob-quiet -mt-2 mb-3 inline-flex items-center gap-1 self-start" aria-label="Harnesses">
        <ChevronLeft size={15} aria-hidden />
        Harnesses
      </button>
      <span className="ai-icon grid size-[76px] place-items-center rounded-[20px]">
        <HarnessLogo harness={sel} size={40} />
      </span>
      <h1 className="ob-title mt-5 text-center">Set up {harnessLabel(sel)}</h1>
      <p className="mt-1.5 text-center text-[14px] text-muted">{RUNS[sel] ?? info?.blurb ?? ""}</p>

      <ol className="mt-7 w-full" aria-label={`Setting up ${harnessLabel(sel)}`}>
        <Step n={1} state={state("install")} title={isIn ? `On ${where}` : `Install on ${where}`}>
          {failedAt === "install" ? (
            <Problem text={problem} onRetry={retry} />
          ) : !isIn && !oneTapInstall(sel) ? (
            <ManualInstall harness={sel} where={where} />
          ) : !isIn && !checking ? (
            <button type="button" className="ob-primary h-9 px-4" onClick={() => void install(sel)}>
              Install
            </button>
          ) : state("install") === "busy" ? (
            <p className="text-[13px] text-muted">Takes about a minute.</p>
          ) : null}
        </Step>
        <Step n={2} state={state("signin")} title="Sign in">
          {state("signin") === "failed" ? (
            <Problem text={problem} onRetry={retry} again={!!resign} />
          ) : state("signin") === "now" ? (
            via ? (
              <p className="text-[13.5px] text-muted">{via.how}</p>
            ) : sel === "hermes" ? (
              <div className="flex flex-col gap-3">
                <div role="radiogroup" aria-label="Model" className="ob-seg flex-wrap">
                  {HERMES_MODELS.map((p) => (
                    <button key={p} type="button" role="radio" aria-checked={model === p} onClick={() => setModel(p)}>
                      {MODEL_PROVIDER_INFO[p].label}
                    </button>
                  ))}
                </div>
                <ConnectModel key={model} bare provider={model} onDone={(cid) => void connected(cid, "hermes")} />
              </div>
            ) : on && !unconnected ? (
              <div className="flex items-center justify-between gap-3">
                <span className="text-[13.5px] text-muted">{readyConnection(sel, connections ?? []) ? `Your ${providerLabel(readyConnection(sel, connections ?? [])!.provider)} ${readyConnection(sel, connections ?? [])!.kind === "oauth" ? "sign-in" : "key"} is connected` : `Signed in on ${where}`}</span>
                <button type="button" className="ob-primary h-9 px-4" onClick={() => void takeFound(foundOn(device, connections ?? [], sel))}>
                  Use it
                </button>
              </div>
            ) : kept ? (
              <div className="flex flex-col gap-2">
                {sel === "claude-code" && device?.capabilities?.platform === "win32" && <p className="text-[13px] leading-5 text-muted">Not on Windows yet. Use an API key.</p>}
                <ConnectModel key={kept} bare provider={kept} onDone={(cid) => (reload(), void choose(sel, cid))} />
              </div>
            ) : device ? (
              <AppSignIn harness={sel} prefer={ai} device={device} support={support} onOwn={() => void tryIt(sel, null)} onKey={(cid) => void connected(cid, sel)} />
            ) : null
          ) : null}
        </Step>
        <Step n={3} state={state("hello")} title={`${name} says hello`} last>
          {state("hello") === "failed" ? <Problem text={problem} onRetry={retry} again={!!resign} /> : state("hello") === "busy" ? <p className="text-[13px] text-muted">{stage === "opening" ? "Opening your chat" : "Its first answer, to check it works."}</p> : null}
        </Step>
      </ol>
      {/* the app's own setup or settings screen, in a terminal on the device (owner, 2026-12-08) */}
      {isIn && device && info?.settings ? <Advanced key={sel} harness={sel} device={device} /> : null}
    </div>
  );
}

/** Advanced: a terminal on the device running the app's own settings command (HARNESSES[].settings). */
function Advanced({ harness, device }: { harness: string; device: DeviceInfo }) {
  const [target, setTarget] = useState<ShellTarget | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = `/api/nodes/${device.id}/harness-terminal/${harness}`;
  const show = async () => {
    setError(null);
    try {
      setTarget((await api<{ target: ShellTarget }>("POST", url, { look: true })).target);
      setOpen(true);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  if (!open || !target)
    return (
      <div className="mt-6 flex flex-col items-center gap-1.5">
        <button type="button" onClick={() => void show()} className="ob-quiet inline-flex items-center gap-1.5">
          <SquareTerminal size={14} aria-hidden />
          Advanced settings
        </button>
        {error && <p className="text-center text-[12.5px] text-bad">{error}</p>}
      </div>
    );
  return (
    <div className="ai-body mt-6 flex w-[min(640px,92vw)] flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className="text-[13px] text-muted">
          <code className="text-ink">{harnessInfo(harness)?.settings}</code> on {device.name}
        </span>
        <button type="button" onClick={() => setOpen(false)} className="ob-quiet">
          Done
        </button>
      </div>
      <div className="h-[340px] overflow-hidden rounded-xl bg-[#0c0c0e] p-1.5">
        <TerminalPane
          bare
          focused
          target={target}
          session={`${harness}-settings`}
          launch={harness}
          label="settings"
          onFocus={() => {}}
          onClose={() => setOpen(false)}
          open={(code) => api<{ url: string }>("POST", url, code ? { code } : {})}
        />
      </div>
    </div>
  );
}

/**
 * The AI is ready: its newest model already picked, shown as a chip, the way chat apps show theirs.
 * The chip opens a short menu: the newest of each line (older ones behind "Older models"), then
 * an effort slider. Continue says hello on that model.
 */
function ModelReady({ harness, provider, via, list, onBack, onPick }: { harness: string; provider: string; via: string; list: ConnectionModelList; onBack: () => void; onPick: (p: { model: string; effort: string }) => void }) {
  const latest = latestModels(list.models);
  const first = latest.find((m) => m.id === list.defaultModel) ?? latest[0] ?? list.models[0];
  const [model, setModel] = useState(first.id);
  const [older, setOlder] = useState(false);
  const m = list.models.find((x) => x.id === model) ?? first;
  const levels = m.efforts?.length ? m.efforts : list.efforts;
  const [effort, setEffort] = useState(m.defaultEffort ?? (levels.includes("medium") ? "medium" : (levels[0] ?? "")));
  const pickModel = (id: string) => {
    const next = list.models.find((x) => x.id === id);
    setModel(id);
    // the effort stays when the new model offers it, else its own default
    const offered = next?.efforts?.length ? next.efforts : list.efforts;
    if (!offered.includes(effort)) setEffort(next?.defaultEffort ?? offered[0] ?? "");
  };
  const models = older ? list.models : list.models.filter((x) => latest.includes(x) || x.id === model);
  const item = "flex w-full items-center gap-2 rounded-[7px] px-2.5 py-[7px] text-left text-[13.5px] text-ink outline-none hover:bg-hover focus-visible:bg-hover";
  return (
    <div className="ai-page flex w-full max-w-[440px] flex-col items-center">
      <button type="button" onClick={onBack} className="ob-quiet -mt-2 mb-3 inline-flex items-center gap-1 self-start">
        <ChevronLeft size={15} aria-hidden />
        {harnessLabel(harness)}
      </button>
      <span className="relative">
        <span className="ai-icon grid size-[76px] place-items-center rounded-[20px]">
          <HarnessLogo harness={harness} size={40} />
        </span>
        <span className="ready-badge absolute -bottom-1 -right-1 grid size-6 place-items-center rounded-full text-white">
          <Check size={14} strokeWidth={3} aria-hidden />
        </span>
      </span>
      <h1 className="ob-title mt-5 text-center">{harnessLabel(harness)} is ready</h1>
      {via ? <p className="mt-1.5 text-center text-[14px] text-muted">{via}</p> : null}
      {/* above Continue, so the open menu covers it; the menu centred under the chip */}
      <div className="relative z-20 mt-6">
        <Popover
          inline
          up={false}
          className="!left-1/2 -ml-[120px] w-[240px] p-[5px]"
          trigger={(open, toggle) => (
            <button type="button" onClick={toggle} aria-haspopup="dialog" aria-expanded={open} aria-label={`Model: ${prettyModel(m.label)}${levels.length > 1 ? `, ${effortName(effort)} effort` : ""}`} className="model-chip inline-flex h-9 items-center gap-2 rounded-full pl-3 pr-3 text-[13.5px] outline-none">
              <ProviderLogo provider={provider} size={15} />
              <span className="font-medium text-ink">{prettyModel(m.label)}</span>
              {levels.length > 1 ? <span className="text-muted">· {effortName(effort)}</span> : null}
              <ChevronDown size={14} className="text-muted" aria-hidden />
            </button>
          )}
        >
          {() => (
            <div>
              <div role="radiogroup" aria-label="Models">
                {models.map((x) => (
                  <button key={x.id} type="button" role="radio" aria-checked={x.id === model} onClick={() => pickModel(x.id)} className={item}>
                    <span className="min-w-0 flex-1 truncate">{prettyModel(x.label)}</span>
                    {x.id === model ? <Check size={15} strokeWidth={2.4} className="shrink-0 text-wisp" aria-hidden /> : null}
                  </button>
                ))}
              </div>
              {!older && models.length < list.models.length ? (
                <button type="button" onClick={() => setOlder(true)} className={cx(item, "text-muted")}>
                  <span className="flex-1">Older models</span>
                  <ChevronRight size={14} aria-hidden />
                </button>
              ) : null}
              {levels.length > 1 ? (
                <>
                  <div className="-mx-[5px] my-1 h-px bg-line" />
                  <div className="flex items-baseline justify-between px-2.5 pb-2 pt-1 text-[12px]">
                    <span className="text-muted">Effort</span>
                    <span className="font-medium text-ink">{effortName(effort)}</span>
                  </div>
                  <div className="px-2.5 pb-2">
                    <EffortSlider levels={levels} value={effort} onChange={setEffort} label="Effort" size="sm" tone="wisp" />
                  </div>
                </>
              ) : null}
            </div>
          )}
        </Popover>
      </div>
      <button type="button" onClick={() => onPick({ model, effort: levels.length ? effort : "" })} className="ob-primary mt-8 w-full max-w-[280px]">
        Continue
      </button>
    </div>
  );
}

/** One choice in a list: its logo, name, who makes it, and where it stands. */
function Row({ onClick, logo, title, sub, end, label }: { onClick: () => void; logo: ReactNode; title: string; sub: string; end: ReactNode; label: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} className="ai-row flex w-full items-center gap-3 px-3.5 py-2.5 text-left outline-none">
      <span className="ai-icon grid size-9 shrink-0 place-items-center rounded-[10px]">{logo}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14.5px] font-medium leading-5 text-ink">{title}</span>
        {sub ? <span className="block truncate text-[12.5px] leading-4 text-muted">{sub}</span> : null}
      </span>
      {end}
      <ChevronRight size={15} className="shrink-0 text-faint" aria-hidden />
    </button>
  );
}

type StepState = "todo" | "now" | "busy" | "done" | "failed";

/** One step of an app's setup: a number (or a tick, or a spinner), its title, and what it needs, opened under it. */
function Step({ n, state, title, last, children }: { n: number; state: StepState; title: string; last?: boolean; children?: ReactNode }) {
  return (
    <li className="ai-step relative flex gap-3.5" data-state={state}>
      {!last && <span aria-hidden className="ai-rail absolute bottom-0 left-[13px] top-8 w-px" />}
      <span aria-hidden className="ai-dot relative z-[1] grid size-[27px] shrink-0 place-items-center rounded-full text-[12.5px] font-semibold">
        {state === "done" ? <Check size={13} strokeWidth={3.2} /> : state === "busy" ? <Loader2 size={14} className="animate-spin" /> : n}
      </span>
      <div className={cx("min-w-0 flex-1", last ? "pb-1" : "pb-6")}>
        <p className={cx("flex h-[27px] items-center text-[15px]", state === "todo" ? "text-muted" : "font-medium text-ink")}>{title}</p>
        {children ? <div className="ai-body mt-2">{children}</div> : null}
      </div>
    </li>
  );
}

function Problem({ text, onRetry, again }: { text: string | null; onRetry: () => void; again?: boolean }) {
  return (
    <div className="flex flex-col items-start gap-2.5">
      <SetupProblem>{text ?? "That didn't work."}</SetupProblem>
      <button type="button" className="h-8 rounded-lg px-3.5 text-[13.5px] font-medium shadow-[inset_0_0_0_1px_var(--line2)] hover:bg-hover" onClick={onRetry}>
        {again ? "Sign in again" : "Try again"}
      </button>
    </div>
  );
}

/** One Bubble AI can't install by itself (Cursor publishes nothing to pin): its own install line to copy. */
export function ManualInstall({ harness, where }: { harness: string; where: string }) {
  const i = harnessInfo(harness)?.install;
  const [copied, setCopied] = useState(false);
  if (!i?.command) return <p className="text-[13px] text-muted">Install it on {where}, then come back.</p>;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[13px] text-muted">Run this in Terminal on {where}:</p>
      <div className="flex items-center gap-2 rounded-lg bg-card px-3 py-2 shadow-[inset_0_0_0_1px_var(--line2)]">
        <code className="min-w-0 flex-1 truncate font-mono text-[12px]">{i.command}</code>
        <button type="button" className="shrink-0 text-muted hover:text-ink" aria-label="Copy" onClick={() => void copyText(i.command!).then(() => setCopied(true))}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </div>
    </div>
  );
}

/**
 * How an app signs in, all on this page: its own sign-in where it has one we can show (a link and a
 * code), else a key from a provider it can use, which Bubble AI keeps; picking which when there's more than one.
 */
function AppSignIn({ harness, prefer, device, support, onOwn, onKey }: { harness: string; /** the AI picked, to start on */ prefer?: string | null; device: DeviceInfo; support: Parameters<typeof canUse>[0]; onOwn: () => void; onKey: (connectionId: string | null) => void }) {
  const keys = [...new Set(support.filter((s) => s.harness === harness && s.kind === "key").map((s) => s.provider as ModelProvider))];
  const ways = [...(OWN_LOGIN.includes(harness) ? ["own"] : []), ...keys];
  const [way, setWay] = useState(ways.find((w) => w === prefer) ?? ways[0] ?? "own");
  // nothing it can use here: its own sign-in, as it is (a command to run when it only signs in in its own screen)
  if (!ways.length) return <DeviceLogin key={harness} harness={harness} device={device} onDone={onOwn} />;
  return (
    <div className="flex flex-col gap-3">
      {ways.length > 1 && (
        <div role="radiogroup" aria-label="How to sign in" className="ob-seg flex-wrap">
          {ways.map((w) => (
            <button key={w} type="button" role="radio" aria-checked={way === w} onClick={() => setWay(w)}>
              {w === "own" ? harnessLabel(harness) : MODEL_PROVIDER_INFO[w as ModelProvider].label}
            </button>
          ))}
        </div>
      )}
      {way === "own" ? <DeviceLogin key={harness} harness={harness} device={device} onDone={onOwn} /> : <ConnectModel key={way} bare provider={way as ModelProvider} keyOnly onDone={onKey} />}
    </div>
  );
}

type Login = { id: string; status: "running" | "done" | "failed"; url?: string | null; code?: string | null; output?: string; error?: string | null };

/**
 * An app's own sign-in, run on the computer and relayed here: its link to open, then its code to enter
 * there, or the code the page shows to paste back. Apps that only sign in inside their own screen say so.
 */
function DeviceLogin({ harness, device, onDone }: { harness: string; device: DeviceInfo; onDone: () => void }) {
  const label = harnessLabel(harness);
  const [login, setLogin] = useState<Login | null>(null);
  const [manual, setManual] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const act = <T,>(body: unknown) => api<T>("POST", `/api/nodes/${device.id}/harness-accounts/${harness}`, body);
  const start = async () => {
    setError(null);
    setLogin(null);
    try {
      const r = await act<Login | { manual: string }>({ op: "login", account: "default" });
      if ("manual" in r) setManual(r.manual);
      else setLogin(r);
    } catch (e) {
      setError(unavailable(e, label));
    }
  };
  useEffect(() => {
    void start();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!login || login.status !== "running") return;
    const t = setInterval(async () => {
      const next = await act<Login>({ op: "login_status", loginId: login.id }).catch(() => null);
      if (!next) return;
      setLogin(next);
      if (next.status === "done") onDone();
    }, 1500);
    return () => clearInterval(t);
  }, [login?.id, login?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!login || !code.trim()) return;
    setLogin(await act<Login>({ op: "login_input", loginId: login.id, text: code.trim() }));
    setCode("");
  };
  if (error || login?.status === "failed")
    return (
      <div className="flex flex-col items-start gap-2.5">
        <SetupProblem>{error ?? login?.error ?? "The sign-in didn't finish."}</SetupProblem>
        <button type="button" className="h-8 rounded-lg px-3.5 text-[13.5px] font-medium shadow-[inset_0_0_0_1px_var(--line2)] hover:bg-hover" onClick={() => void start()}>
          Try again
        </button>
      </div>
    );
  if (manual)
    return (
      <div className="flex flex-col gap-2">
        <p className="text-[13px] text-muted">
          {label} signs in on its own screen. In Terminal on {device.name}, run:
        </p>
        <code className="rounded-lg bg-card px-3 py-2 font-mono text-[12px] shadow-[inset_0_0_0_1px_var(--line2)]">{manual}</code>
      </div>
    );
  if (!login?.url)
    return (
      <p className="flex items-center gap-2 text-[13px] text-muted">
        <Loader2 size={13} className="animate-spin" aria-hidden /> Starting {label}'s sign-in
      </p>
    );
  return (
    <div className="flex flex-col gap-3">
      <a href={login.url} target="_blank" rel="noreferrer" className="ob-primary h-9 self-start px-4">
        Open sign-in page <ExternalLink size={14} aria-hidden />
      </a>
      {login.code ? (
        <div className="flex items-center gap-3">
          <span className="text-[13px] text-muted">Enter this code there</span>
          <button type="button" onClick={() => void copyText(login.code!).then(() => setCopied(true))} className="inline-flex items-center gap-2 rounded-lg bg-card px-3 py-1.5 font-mono text-[15px] font-semibold tracking-wider shadow-[inset_0_0_0_1px_var(--line2)]">
            {login.code}
            {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden className="text-muted" />}
          </button>
        </div>
      ) : (
        <form onSubmit={(e) => void send(e)} className="flex items-center gap-2">
          <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Paste the code it shows" aria-label="Code from the sign-in page" autoComplete="off" spellCheck={false} className="h-9 min-w-0 flex-1 rounded-lg bg-card px-3 text-[13.5px] outline-none shadow-[inset_0_0_0_1px_var(--line2)] focus:shadow-[inset_0_0_0_1.5px_var(--ink)]" />
          <button type="submit" disabled={!code.trim()} className="ob-primary h-9 px-4">
            Send
          </button>
        </form>
      )}
      <p className="flex items-center gap-1.5 text-[12px] text-faint">
        <Loader2 size={11} className="animate-spin" aria-hidden /> Waiting for you to finish
      </p>
    </div>
  );
}
