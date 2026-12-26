import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AudioLines, ChevronLeft, Ellipsis, Hand, Image as ImageIcon, Loader2, Maximize2, Settings2, Video, X } from "lucide-react";
import type { Agent } from "@bubble-ai/core";
import { defaultAppearance, type GhostAppearance } from "@bubble-ai/core/src/appearance.ts";
import { api } from "../api.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { BackButton } from "../components/BackButton.tsx";
import { go, href, type AgentTab } from "../router.ts";
import { useFeature } from "../features.ts";
import { useAgentBackground } from "../chatBackground.ts";
import { isTopOverlay, toBody, useOverlay } from "../overlays.ts";
import { inControl, useComputerState, useGiveBack } from "./computerState.ts";
import { LiveScreen, ScreenThumb } from "../components/Screen.tsx";
import { Ghost } from "../components/Ghost.tsx";
import { KitCard, PillButton, Seg } from "../components/kit.tsx";
import { AgentAvatar, Menu, cx } from "../components/ui.tsx";
import { useVoiceName } from "./AgentProfile.tsx";
import { Group, ICON, Line, Problem } from "./AgentSections.tsx";
import { DescribeLook, LookEditor, withParts } from "./LookEditor.tsx";
import { BOARD_COLORS } from "./lookWords.ts";
import { mergeLook, uploadFace } from "../components/lookPhoto.tsx";
import { isSharedComputer } from "../devices.ts";
import type { ComputerNow } from "./agentHooks.ts";
import "../round11-agent.css";
import "./agent-settings.css";

const to = (agent: Agent, t: AgentTab) => href({ view: "agents", agentId: agent.id, tab: t });

/** Its window or computer: what it's called, and whether there's something to open now. `now`: the hub's word when it has none set. */
export function computerRow(agent: Pick<Agent, "name">, c: Pick<ComputerInfo, "name" | "kind" | "config" | "online" | "arriving" | "paused" | "status"> | undefined, now?: ComputerNow | null): { label: string; value?: string } {
  if (!c) return now?.kind === "shared" ? { label: "Shared computer", value: now.status === "pending" ? "Not yet" : "Off" } : now?.kind === "device" && now.name ? { label: now.name, value: "Its files" } : { label: "Computer", value: now === undefined || now ? "None" : undefined };
  const label = isSharedComputer(c) ? "Shared computer" : c.kind === "window" ? `${agent.name}'s window` : c.kind === "vm" ? `${agent.name}'s computer` : c.name;
  return { label, value: !c.online ? (c.arriving ? "Connecting" : "Offline") : c.paused ? "Off for agents" : c.status === "starting" ? "Starting" : c.status === "stopped" ? "Off" : c.status === "error" ? "Didn't start" : "Open" };
}

/** Look: its bubble (picked right here), its chat's background and its voice. */
export function LookTab({ agent, canEdit }: { agent: Agent; canEdit: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const bg = useAgentBackground(agent.id);
  const voice = useVoiceName(agent);
  const background = !bg ? "Default" : bg.kind === "none" ? "None" : bg.kind === "photo" ? "Photo" : "Colour";
  return (
    <>
      {canEdit && (
        <Group>
          <BubbleLook agent={agent} onError={setError} />
          <Problem text={error} />
        </Group>
      )}
      <Group>
        <KitCard>
          <Line icon={<ImageIcon {...ICON} />} label="Chat background" value={background} to={canEdit ? to(agent, "wallpaper") : undefined} />
          <Line icon={<AudioLines {...ICON} />} label="Voice" value={voice} to={canEdit ? to(agent, "voice") : undefined} />
        </KitCard>
      </Group>
    </>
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
  // its bubble at the top of the profile is the preview
  return <BubblePicker look={look} onChange={pick} name={agent.name} onReset={() => pick({ ...fallback, photo: undefined })} start={saved.photo ? "photo" : "colour"} size={0} />;
}

/** Colour · Describe · Style · Photo, a big preview (none at `size` 0), and the pick. */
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
      {!size && <div className="h-3" />}
      {mode !== "style" && size > 0 && (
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
  const mine = inControl(c, me?.user.id, agent.id);
  const someoneElse = !!c.controller && c.controller.id !== me?.user.id;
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
    void api("POST", `/api/computers/${c.id}/control`, { take: true, still: true, ...(c.screens ? { agent: agent.id } : {}) }).catch(() => {});
  };
  useGiveBack(c.id, mine);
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
