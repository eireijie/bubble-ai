import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppWindow, Brain, CalendarClock, ChevronLeft, Ellipsis, Eye, Gauge, Hand, Laptop, Loader2, Maximize2, Monitor, Plug, Settings2, ShieldCheck, Sparkles, Video, X } from "lucide-react";
import { harnessLabel, type Agent, type Connector, type Routine, type Skill } from "@bubble-ai/core";
import { defaultAppearance, type GhostAppearance } from "@bubble-ai/core/src/appearance.ts";
import { api } from "../api.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { BackButton } from "../components/BackButton.tsx";
import { closePopup, go, goBack, href, type AgentTab } from "../router.ts";
import { useFeature, useFeatures } from "../features.ts";
import { openDm } from "../openDm.ts";
import { isTopOverlay, toBody, useOverlay } from "../overlays.ts";
import { useComputerState } from "./computerState.ts";
import { LiveScreen, ScreenThumb } from "../components/Screen.tsx";
import { Ghost } from "../components/Ghost.tsx";
import { useNarrow } from "../components/SetupShell.tsx";
import { KitRow, Label, PillButton, RoundButton, Seg } from "../components/kit.tsx";
import { AgentAvatar, Menu, cx } from "../components/ui.tsx";
import { setupNextStep } from "../components/AgentPanel.tsx";
import { ICON, Problem } from "./AgentSections.tsx";
import { DescribeLook, LookEditor, withParts } from "./LookEditor.tsx";
import { BOARD_COLORS } from "./lookWords.ts";
import { mergeLook, uploadFace } from "../components/lookPhoto.tsx";
import { openSessions, useAgentSessions } from "../sessions.ts";
import { ModelRow } from "../components/ModelMenu.tsx";
import { agentReadiness, isSharedComputer, useDevices, type DeviceInfo } from "../devices.ts";
import { EFFORTS_IN_PANEL, count, effortWord, fromOutside, heldBy, modeValue, modelValue, offered, ownNote, watchingCount } from "../agentPages.ts";
import { useAgentModels, useAgentSave, useComputerNow, type ComputerNow } from "./agentHooks.ts";
import { useWatching } from "./AgentWatches.tsx";
import "../round11-agent.css";
import "./agent-settings.css";

const to = (agent: Agent, t: AgentTab) => href({ view: "agents", agentId: agent.id, tab: t });

/** Closing the panel (desktops) or going back a page (phones). */
function CloseOrBack({ phone }: { phone: boolean }) {
  if (phone) return <RoundButton icon={<ChevronLeft size={20} aria-hidden />} label="Back" onClick={() => goBack({ view: "agents", agentId: null })} />;
  return <RoundButton size={32} icon={<X size={17} strokeWidth={1.8} aria-hidden />} label="Close" title="Close (Esc)" onClick={closePopup} />;
}

/** Its window or computer: what it's called, and whether there's something to open now. `now`: the hub's word when it has none set. */
export function computerRow(agent: Pick<Agent, "name">, c: Pick<ComputerInfo, "name" | "kind" | "config" | "online" | "arriving" | "paused" | "status"> | undefined, now?: ComputerNow | null): { label: string; value?: string } {
  if (!c) return now?.kind === "shared" ? { label: "Shared computer", value: now.status === "pending" ? "Not yet" : "Off" } : now?.kind === "device" && now.name ? { label: now.name, value: "Its files" } : { label: "Computer", value: now === undefined || now ? "None" : undefined };
  const label = isSharedComputer(c) ? "Shared computer" : c.kind === "window" ? `${agent.name}'s window` : c.kind === "vm" ? `${agent.name}'s computer` : c.name;
  return { label, value: !c.online ? (c.arriving ? "Connecting" : "Offline") : c.paused ? "Off for agents" : c.status === "starting" ? "Starting" : c.status === "stopped" ? "Off" : c.status === "error" ? "Didn't start" : "Open" };
}

/** How many notes, apps and skills, routines it has, and what it watches: only what the hub says. */
export function useAgentCounts(agent: Agent) {
  const features = useFeatures();
  const routinesVersion = useStore((s) => s.routinesVersion);
  const skillsVersion = useStore((s) => s.skillsVersion);
  const memoryVersion = useStore((s) => s.memoryVersion);
  const [usable, setUsable] = useState<number | null>(null);
  const [routines, setRoutines] = useState<number | null>(null);
  const [notes, setNotes] = useState<number | null>(null);
  const [watching] = useWatching(agent.id);
  useEffect(() => {
    let on = true;
    const has = (i: { agentIds: string[]; allAgents?: boolean }) => !!i.allAgents || i.agentIds.includes(agent.id);
    Promise.all([api<Connector[]>("GET", "/api/connectors").catch(() => []), api<Skill[]>("GET", "/api/skills").catch(() => [])]).then(([apps, skills]) => on && setUsable(apps.filter(has).length + skills.filter(has).length));
    return () => {
      on = false;
    };
  }, [agent.id, skillsVersion]);
  useEffect(() => {
    let on = true;
    if (features.routines) api<Routine[]>("GET", `/api/routines?agent=${agent.id}`).then((r) => on && setRoutines(r.filter((x) => x.enabled).length), () => on && setRoutines(null));
    return () => {
      on = false;
    };
  }, [agent.id, features.routines, routinesVersion]);
  useEffect(() => {
    let on = true;
    api<{ path: string }[]>("GET", "/api/vault/notes").then(
      (n) => on && setNotes(n.filter((x) => ownNote(agent.id, x.path)).length),
      () => on && setNotes(null),
    );
    return () => {
      on = false;
    };
  }, [agent.id, memoryVersion]);
  return { usable: usable || undefined, routines: routines || undefined, notes: count(notes, "note"), watching: watchingCount(watching), hasRoutines: features.routines };
}

/**
 * An agent's profile (board Profile, 2026-12-23): who it is and which app it runs on, what it thinks
 * with, where it works and what it knows. Beside its chat on desktops, a page on phones. The effort
 * and model change right here; Permissions and All settings open its settings, a pop-up on desktops.
 */
export function ShortProfile({ agent: saved, nodes }: { agent: Agent; nodes: DeviceInfo[] }) {
  const phone = useNarrow("(max-width: 767px)");
  const devices = useDevices() ?? nodes;
  const device = devices.find((d) => d.id === saved.nodeId);
  const guest = useStore((s) => s.me?.role === "guest");
  const canEdit = !guest && !heldBy(saved, device);
  const { now: agent, save, error } = useAgentSave(saved);
  const { info, loaded } = useAgentModels(saved, device);
  const computer = useStore((s) => s.computers.find((c) => c.id === agent.computerId));
  const counts = useAgentCounts(saved);
  const outside = fromOutside(agent.harness);
  const { efforts, effort: usual } = offered(info, agent.model);
  const effort = agent.settings.effort && efforts.includes(agent.settings.effort) ? agent.settings.effort : usual;
  const switchHere = canEdit && efforts.length <= EFFORTS_IN_PANEL;
  const ready = agentReadiness(agent, devices);
  const fix = setupNextStep(agent, devices);
  const where = computerRow(agent, computer, useComputerNow(saved));
  return (
    <div className="ap">
      {phone && (
        <div className="pb-2">
          <CloseOrBack phone />
        </div>
      )}
      <header className="ap-head">
        <span className="ap-face">
          <AgentAvatar agent={agent} size={68} live hero />
        </span>
        <div className="min-w-0 flex-1">
          <h2>{agent.name}</h2>
          <p className="ap-app truncate">{harnessLabel(agent.harness)}</p>
        </div>
        {!phone && <CloseOrBack phone={false} />}
      </header>
      <div className="ap-do">
        <PillButton main onClick={() => void openDm(agent.id)}>
          Message
        </PillButton>
        {!guest && <SessionsPill agentId={agent.id} />}
        {canEdit && <PillButton onClick={() => go({ view: "agents", agentId: agent.id, tab: "settings" })}>Edit</PillButton>}
      </div>
      {!ready.ready && (
        <p className="ap-why">
          {ready.problem}.{" "}
          {fix && !guest && <a href={fix.href}>{fix.action}</a>}
        </p>
      )}
      <Label as="h3">Thinking</Label>
      {canEdit && !outside ? <ModelRow agent={agent} info={info} loaded={loaded} save={save} icon={<Sparkles {...ICON} />} /> : <KitRow icon={<Sparkles {...ICON} />} label="Model" value={agent.model || loaded || outside ? modelValue(agent, info) : undefined} href={to(agent, "model")} />}
      {!outside && efforts.length > 0 && (switchHere ? <KitRow icon={<Gauge {...ICON} />} label="Effort" /> : <KitRow icon={<Gauge {...ICON} />} label="Effort" value={effort ? effortWord(effort) : "Default"} href={to(agent, "model")} />)}
      {!outside && efforts.length > 0 && switchHere && (
        <div className="as-effort as-effort-in">
          <Seg fill label="Effort" value={effort} options={efforts.map((e) => [e, effortWord(e)] as const)} onChange={(e) => e !== agent.settings.effort && void save({ settings: { effort: e } })} />
        </div>
      )}
      <Problem text={error} />
      <KitRow icon={<ShieldCheck {...ICON} />} label="Permissions" value={loaded ? modeValue(agent, info?.catalog) : undefined} href={to(agent, "permissions")} />
      <Label as="h3">Where it works</Label>
      <KitRow icon={computer?.kind === "window" ? <AppWindow {...ICON} /> : <Monitor {...ICON} />} label={where.label} value={where.value} href={to(agent, computer ? "screen" : "computer")} />
      {!outside && <KitRow icon={<Laptop {...ICON} />} label="Runs on" value={device?.name ?? (agent.nodeId ? undefined : "Nothing yet")} href={to(agent, "computer")} />}
      <KitRow icon={<Eye {...ICON} />} label="Watching" value={counts.watching} href={to(agent, "watches")} />
      <Label as="h3">What it knows</Label>
      <KitRow icon={<Brain {...ICON} />} label="Memory" value={counts.notes} href={to(agent, "notes")} />
      <KitRow icon={<Plug {...ICON} />} label="Apps and skills" value={counts.usable} href={to(agent, "apps")} />
      {counts.hasRoutines && <KitRow icon={<CalendarClock {...ICON} />} label="Routines" value={counts.routines} href={to(agent, "routines")} />}
      <div className="ap-line" />
      <KitRow icon={<Settings2 {...ICON} />} label="All settings" href={to(agent, "more")} />
    </div>
  );
}

/** Its sessions, with how many are going on. */
function SessionsPill({ agentId }: { agentId: string }) {
  const count = useAgentSessions(agentId).going.length;
  return (
    <PillButton onClick={() => void openSessions(agentId)} aria-label={count ? `Sessions, ${count} going on` : "Sessions"}>
      Sessions
      {count > 0 && (
        <span className="ap-count" aria-hidden>
          {count}
        </span>
      )}
    </PillButton>
  );
}

type LookMode = "colour" | "describe" | "style" | "photo";

/**
 * Its bubble: Colour (twelve swatches), Describe (a few words give four bubbles to pick from), Style
 * (every part: shape, eyes and the rest) or Photo (a picture in a circle instead of the bubble, the
 * same as the iPhone). A pick is saved as it's made, over what's saved, keeping other fields.
 */
export function BubbleLook({ agent, onError }: { agent: Agent; onError: (why: string | null) => void }) {
  const fallback = useMemo(() => withParts(defaultAppearance(agent.handle), agent.handle), [agent.handle]);
  const saved = useMemo(() => (agent.settings.appearance ? withParts(agent.settings.appearance, agent.handle) : fallback), [agent.settings.appearance, agent.handle, fallback]);
  const [look, setLook] = useState<GhostAppearance>(saved);
  // a colour being dragged changes many times a second: the last one is what's saved
  const waiting = useRef<{ look: GhostAppearance; timer: ReturnType<typeof setTimeout> } | null>(null);
  const latest = useRef({ agent, saved });
  latest.current = { agent, saved };
  const send = async () => {
    const next = waiting.current;
    if (!next) return;
    clearTimeout(next.timer);
    waiting.current = null;
    try {
      // laid over what's saved, so fields this page doesn't show are kept (mergeLook)
      await api("PATCH", `/api/agents/${agent.id}`, { settings: { appearance: mergeLook(latest.current.agent.settings.appearance, next.look) } });
      await useStore.getState().refreshAgents();
    } catch (e) {
      onError((e as Error).message);
      setLook(latest.current.saved);
    }
  };
  // leaving the page saves the pick it was about to
  useEffect(() => () => void send(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (next: GhostAppearance) => {
    onError(null);
    setLook(next);
    if (waiting.current) clearTimeout(waiting.current.timer);
    waiting.current = { look: next, timer: setTimeout(() => void send(), 250) };
  };
  return <BubblePicker look={look} onChange={pick} name={agent.name} onReset={() => pick({ ...fallback, photo: undefined })} start={saved.photo ? "photo" : "colour"} />;
}

/** Colour · Describe · Style · Photo, a big preview, and the pick. */
export function BubblePicker({ look, onChange, name, onReset, start = "colour", size = 120 }: { look: GhostAppearance; onChange: (look: GhostAppearance) => void; name: string; onReset?: () => void; start?: LookMode; size?: number }) {
  const [mode, setMode] = useState<LookMode>(start);
  const modes: [LookMode, string][] = [
    ["colour", "Colour"],
    ["describe", "Describe"],
    ["style", "Style"],
    ["photo", "Photo"],
  ];
  // picking a bubble (a colour, a described look, a style) puts the bubble back, as on the iPhone
  const bubble = (l: GhostAppearance) => onChange({ ...l, photo: undefined });
  return (
    <div className="flex flex-col">
      <Seg fill label="How to pick its look" value={mode} options={modes} onChange={setMode} />
      {mode !== "style" && (
        <div className="flex justify-center pt-6 pb-[22px]">
          <Ghost look={look} size={size} label={`${name}'s bubble`} />
        </div>
      )}
      {mode === "colour" && (
        <div className="as-pick">
          <div role="radiogroup" aria-label="Colour" className="grid grid-cols-6 gap-x-4 gap-y-3.5 max-md:gap-2.5">
            {BOARD_COLORS.map((c) => (
              <button
                key={c.hex}
                type="button"
                role="radio"
                aria-checked={look.color?.toLowerCase() === c.hex}
                aria-label={c.name}
                title={c.name}
                onClick={() => bubble({ ...look, color: c.hex, color2: undefined })}
                className="r11-sw"
                style={{ background: `radial-gradient(circle at 34% 28%, color-mix(in srgb, ${c.hex} 35%, white), ${c.hex} 70%)` }}
              />
            ))}
          </div>
          {onReset && (
            <button type="button" onClick={onReset} className="as-link">
              Back to its first look
            </button>
          )}
        </div>
      )}
      {mode === "describe" && (
        <div className="as-pick block!">
          <DescribeLook look={look} onPick={bubble} hint={false} />
        </div>
      )}
      {mode === "photo" && <PhotoPick look={look} onChange={onChange} />}
      {mode === "style" && (
        <div className="flex justify-center pt-5">
          <LookEditor value={look} onChange={bubble} name={name} onReset={onReset} />
        </div>
      )}
    </div>
  );
}

/**
 * Photo (board 12, the same as the iPhone): a picture shown in a circle instead of the bubble. It's
 * cropped to a square of at most 512px and uploaded through the usual file upload; the bubble comes
 * back with "Use the bubble instead" (or by picking a colour, a described look or a style).
 */
function PhotoPick({ look, onChange }: { look: GhostAppearance; onChange: (look: GhostAppearance) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      onChange({ ...look, photo: await uploadFace(file) });
    } catch (e) {
      setError((e as Error).message || "That photo didn't upload.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="as-pick">
      <input ref={input} type="file" aria-label="A photo for it" accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp" hidden onChange={(e) => (void pick(e.target.files?.[0]), (e.target.value = ""))} />
      <PillButton main disabled={busy} onClick={() => input.current?.click()}>
        {busy ? "Uploading…" : look.photo ? "Choose another photo" : "Choose a photo"}
      </PillButton>
      {look.photo && !busy && (
        <button type="button" onClick={() => onChange({ ...look, photo: undefined })} className="as-link">
          Use the bubble instead
        </button>
      )}
      <Problem text={error} />
    </div>
  );
}

// --- Computer (board 13) --------------------------------------------------------------------------

/**
 * An agent's computer (board 13): black, and watch first. Opening says Starting… then Connecting…;
 * Watching shows the screen, one line on what the agent is doing, and Take control; once you have
 * it, only "Give back to <name>" shows. The "…" holds the rest (full window, teach a task, its
 * computer's settings). `full`: it fills the window, and Escape or X closes it.
 */
export function ComputerStage({ agent, computer: given, full = false, onClose }: { agent: Agent; computer?: ComputerInfo; full?: boolean; onClose?: () => void }) {
  const own = useStore((s) => s.computers.find((c) => c.id === agent.computerId));
  // a computer handed in (a help request on a shared one) is followed live from the store
  const fresh = useStore((s) => (given ? s.computers.find((c) => c.id === given.id) : undefined));
  const computer = given ? (fresh ?? given) : own;
  const [big, setBig] = useState(false);
  const header = (right?: ReactNode) => (
    <header className="relative z-10 flex shrink-0 items-center justify-between px-3.5 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2">
      {full ? (
        <button type="button" onClick={onClose} className="r11-stage-btn r11-circle" aria-label="Exit full window" title="Exit full window (Esc)">
          <X size={18} strokeWidth={2} />
        </button>
      ) : (
        <BackButton fallback={{ view: "agents", agentId: agent.id, tab: "overview" }} className="r11-stage-btn r11-circle">
          <ChevronLeft size={19} strokeWidth={2} />
        </BackButton>
      )}
      <span className="pointer-events-none absolute inset-x-16 flex items-center justify-center gap-[7px] truncate font-semibold">
        <AgentAvatar agent={agent} size={26} />
        <span className="truncate">{agent.name}'s computer</span>
      </span>
      {right ?? <span className="size-10" />}
    </header>
  );
  if (!computer)
    return (
      <div className="r11-stage flex min-h-full flex-1 flex-col">
        {header()}
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <p className="text-[14px] text-white/75">{agent.name} has no computer yet</p>
          <a href={to(agent, "computer")} className="r11-stage-btn r11-take">
            Give it a computer
          </a>
        </div>
      </div>
    );
  return (
    <>
      <Stage agent={agent} computer={computer} full={full} onClose={onClose} header={header} onBig={full ? undefined : () => setBig(true)} />
      {big && <ComputerWindow agent={agent} computer={computer} onClose={() => setBig(false)} />}
    </>
  );
}

/** The stage in a window of its own, over everything. */
export function ComputerWindow({ agent, computer, onClose }: { agent: Agent; computer: ComputerInfo; onClose: () => void }) {
  return toBody(
    <div className="r11-stage fixed inset-0 win:top-(--wc-h) z-50 flex flex-col" role="dialog" aria-modal="true" aria-label={`${agent.name}'s computer`}>
      <ComputerStage agent={agent} computer={computer} full onClose={onClose} />
    </div>,
  );
}

function Stage({ agent, computer: c, full, onClose, header, onBig }: { agent: Agent; computer: ComputerInfo; full: boolean; onClose?: () => void; header: (right?: ReactNode) => ReactNode; onBig?: () => void }) {
  const me = useStore((s) => s.me);
  const state = useComputerState(c);
  const teach = useFeature("teach");
  const members = useStore((s) => s.members);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = !!me && c.controller?.id === me.user.id;
  const someoneElse = !!c.controller && !mine;
  const canControl = me?.role !== "guest" && c.online && !c.paused && !someoneElse;
  const live = c.online && !c.paused && c.status !== "stopped" && c.status !== "starting";
  const ownScreenDown = !!c.screens && !c.screens.includes(agent.id);
  const touched = useRef(0);
  const mineRef = useRef(mine);
  mineRef.current = mine;
  const control = async (take: boolean) => {
    setError(null);
    setBusy(true);
    try {
      await api("POST", `/api/computers/${c.id}/control`, { take, ...(c.screens ? { agent: agent.id } : {}) });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const wake = async () => {
    setError(null);
    setBusy(true);
    try {
      await api("POST", `/api/computers/${c.id}/start`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // while you use it, tell the hub now and then that you're still there (the screen's input skips the hub)
  const activity = () => {
    if (Date.now() - touched.current < 15_000) return;
    touched.current = Date.now();
    void api("POST", `/api/computers/${c.id}/control`, { take: true, ...(c.screens ? { agent: agent.id } : {}) }).catch(() => {});
  };
  // leaving gives it back, so the agent isn't stuck waiting on a closed view
  useEffect(
    () => () => {
      if (mineRef.current) void api("POST", `/api/computers/${c.id}/control`, { take: false }).catch(() => {});
    },
    [c.id],
  );
  const overlayId = useRef(Symbol("screen")).current;
  useOverlay(overlayId, "screen", full);
  useEffect(() => {
    if (!full) return;
    const k = (e: KeyboardEvent) => {
      // while in control, Escape belongs to the remote computer
      if (e.key === "Escape" && !mineRef.current && isTopOverlay(overlayId)) onClose?.();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [full, onClose, overlayId]);

  const someone = c.controller ? (members.find((m) => m.id === c.controller!.id)?.name ?? "Someone") : null;
  const line = c.help && c.help.agentId === agent.id ? `${agent.name} needs you: ${c.help.request}` : someoneElse ? `${someone} is using it` : state.working && c.activity?.text ? `${agent.name}: ${c.activity.text}` : state.working ? `${agent.name} is working` : `${agent.name} isn't using it right now`;
  const menu = [
    ...(onBig && live ? [{ label: "Full window", icon: <Maximize2 size={15} />, onSelect: onBig }] : []),
    ...(teach && canControl ? [{ label: "Teach a task", icon: <Video size={15} />, onSelect: () => go({ view: "computers", computerId: c.id, teach: agent.id }) }] : []),
    { label: "Computer settings", icon: <Settings2 size={15} />, onSelect: () => go({ view: "agents", agentId: agent.id, tab: "computer" }) },
  ];
  const more = (
    <Menu
      align="right"
      items={menu}
      trigger={(open, toggle) => (
        <button type="button" onClick={toggle} aria-expanded={open} className="r11-stage-btn r11-circle" aria-label="More">
          <Ellipsis size={19} strokeWidth={2} />
        </button>
      )}
    />
  );

  return (
    <div className={cx("r11-stage relative flex flex-1 flex-col", full ? "h-full" : "min-h-full")}>
      {!mine && header(more)}
      <div className={cx("relative flex min-h-0 flex-1 items-center justify-center", mine ? "absolute inset-0" : "")}>
        {live ? (
          ownScreenDown ? (
            <div className="relative aspect-[16/10] w-full">
              <ScreenThumb computer={c} agentId={agent.id} quiet className="h-full w-full rounded-none" />
            </div>
          ) : (
            <div className="relative h-full w-full">
              <LiveScreen computer={c} control={mine} noRing compact={!full} onActivity={activity} agentId={c.screens ? agent.id : undefined} />
            </div>
          )
        ) : c.status === "starting" ? (
          <div className="flex flex-col items-center gap-2.5" role="status">
            <span className="r11-spin" aria-hidden />
            <span className="text-[14px] text-white/75">{c.statusText && !/^starting/i.test(c.statusText) ? c.statusText : "Starting the computer…"}</span>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 p-6 text-center">
            <Ghost look={c.online && !c.paused ? (agent.settings.appearance ?? defaultAppearance(agent.handle)) : { ...(agent.settings.appearance ?? defaultAppearance(agent.handle)), color: "#8d8d8d", color2: undefined }} size={52} mood="asleep" ambient={false} label="asleep" />
            <p className="text-[14px] text-white/75">{!c.online ? `${c.name} is offline` : c.paused ? `${c.name} is off for agents` : "The computer is off"}</p>
            {c.online && !c.paused && me?.role !== "guest" && (
              <button type="button" onClick={() => void wake()} disabled={busy} className="r11-stage-btn r11-take">
                {busy ? <Loader2 size={15} className="animate-spin" /> : null} Turn it on
              </button>
            )}
          </div>
        )}
      </div>
      {live && (
        <div className={cx("relative z-10 flex shrink-0 items-center gap-3 px-4 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]", mine ? "absolute inset-x-0 bottom-0 justify-end" : "justify-between")}>
          {!mine && <span className="min-w-0 truncate text-[13px] text-white/70">{line}</span>}
          {mine ? (
            <button type="button" onClick={() => void control(false)} disabled={busy} className="r11-take r11-giveback">
              Give back to {agent.name}
            </button>
          ) : (
            canControl &&
            !ownScreenDown && (
              <button type="button" onClick={() => void control(true)} disabled={busy} className="r11-stage-btn r11-take">
                {busy ? <Loader2 size={15} className="animate-spin" /> : <Hand size={15} strokeWidth={2} aria-hidden />} Take control
              </button>
            )
          )}
        </div>
      )}
      {error && <p className="relative z-10 shrink-0 px-4 pb-3 text-center text-[13px] text-[#ff8a80]">{error}</p>}
    </div>
  );
}
