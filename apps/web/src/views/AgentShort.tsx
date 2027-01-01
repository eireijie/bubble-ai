import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AudioLines, ChevronLeft, Image as ImageIcon } from "lucide-react";
import type { Agent } from "@bubble-ai/core";
import { defaultAppearance, type GhostAppearance } from "@bubble-ai/core/src/appearance.ts";
import { api } from "../api.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { BackButton } from "../components/BackButton.tsx";
import { href, type AgentTab } from "../router.ts";
import { useAgentBackground } from "../chatBackground.ts";
import { BarNote, ComputerBar } from "../computer/ComputerBar.tsx";
import { ComputerScreen } from "../computer/ComputerScreen.tsx";
import { useFloat } from "../computer/float.ts";
import { openFull } from "../computer/fullView.ts";
import { liveOne } from "../computer/liveOne.ts";
import { KeysRow, SidePanel } from "../computer/Panels.tsx";
import { useViewer } from "../computer/useViewer.tsx";
import { Ghost } from "../components/Ghost.tsx";
import { useNarrow } from "../components/SetupShell.tsx";
import { KitCard, PillButton, Seg } from "../components/kit.tsx";
import { AgentAvatar } from "../components/ui.tsx";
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
  if (!c && now?.kind === "unknown") return { label: "Computer", value: "Unavailable" };
  if (!c) return now?.kind === "shared" ? { label: "Shared computer", value: now.status === "pending" ? "Not yet" : "Off" } : now?.kind === "device" && now.name ? { label: now.name, value: "Its files" } : { label: "Computer", value: now === undefined || now ? "None" : undefined };
  const label = isSharedComputer(c) ? "Shared computer" : c.kind === "window" ? `${agent.name}'s window` : c.kind === "vm" ? `${agent.name}'s computer` : c.name;
  return { label, value: !c.online ? (c.arriving ? "Connecting" : "Offline") : c.paused ? "Off for agents" : c.status === "starting" ? "Starting" : c.status === "stopped" ? "Off" : c.status === "error" ? "Didn't start" : "Open" };
}

/** Look and voice: its bubble (picked right here), its chat's background and its voice. */
export function LookPage({ agent, canEdit }: { agent: Agent; canEdit: boolean }) {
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
  return <BubblePicker look={look} onChange={pick} name={agent.name} onReset={() => pick({ ...fallback, photo: undefined })} start={saved.photo ? "photo" : "colour"} />;
}

/** Colour · Describe · Style · Photo, its bubble as it is now (Style draws its own), and the pick. */
function BubblePicker({ look, onChange, name, onReset, start }: { look: GhostAppearance; onChange: (look: GhostAppearance) => void; name: string; onReset: () => void; start: LookMode }) {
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
        <div className="flex justify-center py-5">
          <Ghost look={look} size={96} label={`${name}'s bubble`} />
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
          <button type="button" onClick={onReset} className="as-link">
            Back to its first look
          </button>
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
 * An agent's computer (board 13): black, and watch first, with the one bar (computer/ComputerBar.tsx)
 * under the screen. It stays on the computer it opened with, so it never changes under your pointer:
 * if the agent goes on to another, the bar offers "Show it".
 */
export function ComputerStage({ agent }: { agent: Agent }) {
  const own = useStore((s) => s.computers.find((c) => c.id === agent.computerId));
  const pinned = useRef(own?.id);
  pinned.current ??= own?.id;
  const found = useStore((s) => s.computers.find((c) => c.id === pinned.current));
  // one that's been removed stays as it was, and says it's offline (as the full view does)
  const last = useRef(found);
  last.current = found ?? last.current;
  const computer = found ?? (last.current && { ...last.current, online: false });
  const header = (
    <header className="relative z-10 flex shrink-0 items-center justify-between px-3.5 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2">
      <BackButton fallback={{ view: "agents", agentId: agent.id, tab: "overview" }} className="r11-stage-btn r11-circle">
        <ChevronLeft size={19} strokeWidth={2} />
      </BackButton>
      <span className="pointer-events-none absolute inset-x-16 flex items-center justify-center gap-[7px] truncate font-semibold">
        <AgentAvatar agent={agent} size={26} />
        <span className="truncate">{agent.name}'s computer</span>
      </span>
      <span className="size-10" />
    </header>
  );
  if (!computer)
    return (
      <div className="r11-stage flex min-h-full flex-1 flex-col">
        {header}
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <p className="text-[14px] text-white/75">{agent.name} has no computer yet</p>
          <a href={to(agent, "computer")} className="r11-stage-btn r11-take">
            Give it a computer
          </a>
        </div>
      </div>
    );
  return <Stage key={computer.id} agent={agent} computer={computer} header={header} />;
}

function Stage({ agent, computer: c, header }: { agent: Agent; computer: ComputerInfo; header: ReactNode }) {
  // a side panel on a desktop, a page of its own on a phone
  const phone = useNarrow("(max-width: 767px)");
  const v = useViewer({ computer: c, agent, where: "page" });
  const float = useFloat(v);
  // while this is up, no card in the chat beside it is live
  useEffect(() => liveOne.big(), []);
  return (
    <div className="r11-stage cv-dark safe-bottom relative flex min-h-full flex-1 flex-col">
      {header}
      <ComputerScreen viewer={v} className="flex-1" />
      <ComputerBar viewer={v} size={phone ? "normal" : "small"} float={float} full={{ label: "Full screen", onSelect: () => openFull({ computerId: c.id, agentId: agent.id }) }} />
      <BarNote viewer={v} />
      <SidePanel viewer={v} />
      <KeysRow viewer={v} />
    </div>
  );
}
