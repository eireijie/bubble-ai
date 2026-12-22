import { useRef, useState } from "react";
import { Loader2, Pencil } from "lucide-react";
import { BUBBLE_SHAPES } from "@bubble-ai/core/src/appearance.ts";
import { BUBBLE_DEFS, BubbleBody, bubbleShape } from "../../components/Bubble.tsx";
import type { Agent, GhostShape } from "@bubble-ai/core";
import type { GhostAppearance } from "@bubble-ai/core/src/appearance.ts";
import { FAMILY_COLORS } from "../../ghostFamily.ts";
import { useStore } from "../../store.ts";
import { unavailable } from "../../join.ts";
import { useConnections } from "../../models.ts";
import type { DeviceInfo } from "../../devices.ts";
import { agentInstructions, saveAnswers } from "../../onboardingV3.ts";
import { SetupLink, SetupProblem } from "../../components/SetupShell.tsx";
import { BubbleSlot } from "./Stage.tsx";
import { AGENT_TYPES } from "./agentTypes.ts";
import { lookOf, makeNamedAgent, renameNamedAgent, type AgentShape } from "./firstAgent.ts";
import { foundOn } from "./AIStep.tsx";

const SHAPES: GhostShape[] = ["classic", "round", "tall", "sheet", "wisp"];
const NAME_POOL = ["Juno", "Atlas", "Pip", "Nova", "Milo", "Iris", "Otto", "Wren", "Remy", "Luna"];
/** The hub keeps a role to this many characters. */
const ROLE_MAX = 60;

/** What an agent can be for, as suggestions inside the one field: "Keep my days on track", "Help with my code"… */
export const JOBS = AGENT_TYPES.filter((t) => t.role).map((t) => t.role.replace(/\.$/, ""));

/** A name to start with: the first of the pool that isn't the person's own or one of their agents'. */
export function suggestedName(person: string, taken: readonly string[] = []): string {
  const not = new Set([person.trim().split(/\s+/)[0] ?? "", ...taken].map((n) => n.toLowerCase()));
  return NAME_POOL.find((n) => !not.has(n.toLowerCase())) ?? NAME_POOL[0];
}

/** Another look, never the one it has: a new colour and shape from the first run's set; anything else it wears stays. */
export function nextLook(look: GhostAppearance, random: () => number = Math.random): GhostAppearance {
  const any = <T,>(xs: readonly T[], not: T) => {
    const rest = xs.filter((x) => x !== not);
    return rest[Math.floor(random() * rest.length)] ?? not;
  };
  return { ...look, color: any<string>(FAMILY_COLORS, look.color), color2: undefined, shape: any(SHAPES, look.shape), bubble: look.bubble ?? "round" };
}

/** What Continue saves: the agent's name, its one line, its look and the start of its instructions. */
export function shapeOf(name: string, role: string, look: GhostAppearance, person: string): AgentShape {
  const n = name.trim();
  const r = role.trim().slice(0, ROLE_MAX);
  return { name: n, role: r, appearance: look, instructions: agentInstructions(n, person, r, [], "") };
}

/**
 * "Your agent" → Continue. The agent exists when this resolves: made now (holding its hello until
 * its AI is chosen), or, when it was made on an earlier visit, renamed and re-dressed to match.
 * Returns its id; throws when the hub wouldn't make it, so nothing moves on without an agent.
 */
export async function saveNamedAgent(o: { workspaceId: string; existing: Pick<Agent, "id" | "name" | "handle" | "settings"> | undefined; shape: AgentShape; harness: string; device: DeviceInfo | undefined; agents: Pick<Agent, "id" | "handle">[] }): Promise<string> {
  const { existing, shape } = o;
  if (existing) {
    const same = existing.name === shape.name && (existing.settings.role ?? "") === shape.role && JSON.stringify(existing.settings.appearance ?? null) === JSON.stringify(shape.appearance);
    if (!same) await renameNamedAgent(existing, shape, o.agents);
    return existing.id;
  }
  const agent = await makeNamedAgent(shape, o.harness, o.device, o.agents);
  saveAnswers(o.workspaceId, { agentId: agent.id });
  return agent.id;
}

/**
 * The first run's "Your agent": its bubble (on the stage above; a click there or a colour here
 * gives it another colour), its name, already filled in. Continue makes the agent.
 */
export function AgentStep({ workspaceId, person, device, existing, look, onLook, onContinue, onLeave }: { workspaceId: string; person: string; device: DeviceInfo | undefined; existing?: Pick<Agent, "id" | "name" | "handle" | "settings">; look: GhostAppearance; onLook: (l: GhostAppearance) => void; onContinue: (agentId: string, name: string) => void; onLeave?: () => void }) {
  const { connections } = useConnections();
  // the agent Continue made, kept even if the list of agents hasn't caught up: pressing Continue again never makes a second one
  const made = useRef<Pick<Agent, "id" | "name" | "handle" | "settings"> | null>(null);
  // the name starts empty so it's plain that it's yours to pick; the suggestion is the placeholder, and is used if left blank
  const [suggested] = useState(() => suggestedName(person, useStore.getState().agents.map((a) => a.name)));
  const [typed, setName] = useState(() => existing?.name ?? "");
  const name = typed.trim() ? typed : suggested;
  const [role] = useState(() => existing?.settings.role ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const called = name.trim() || "your agent";
  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const st = useStore.getState();
      const harness = foundOn(device, connections ?? [])?.harness ?? device?.harnesses?.[0]?.id ?? "claude-code";
      const shape = shapeOf(name, role, look, person);
      const id = await saveNamedAgent({ workspaceId, existing: existing ?? made.current ?? undefined, shape, harness, device, agents: st.agents });
      made.current = { id, name: shape.name, handle: (existing ?? made.current)?.handle ?? "", settings: { role: shape.role || undefined, appearance: shape.appearance } };
      await st.refreshAgents().catch(() => {});
      onContinue(id, shape.name);
    } catch (e) {
      setError(unavailable(e, called));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex w-full max-w-[420px] flex-col items-center"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h1 className="ob-title sr-only">Make your agent</h1>
      <BubbleSlot size={176} />
      <label htmlFor="ob-agent-name" className="mt-5 text-[13px] text-muted">
        Name your agent
      </label>
      {/* the pencil sits outside the text's box so the name stays centred under the bubble */}
      <div className="group relative mt-1 w-full max-w-[240px] border-b border-line focus-within:border-ink">
        <input
          id="ob-agent-name"
          value={typed}
          onChange={(e) => setName(e.target.value)}
          maxLength={40}
          autoComplete="off"
          autoFocus
          placeholder={suggested}
          className="w-full bg-transparent px-7 pb-1.5 text-center text-[26px]! font-semibold leading-9 tracking-[-0.01em] text-ink outline-none placeholder:font-semibold placeholder:text-muted/60"
        />
        <Pencil size={14} aria-hidden className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-faint group-focus-within:text-ink" />
      </div>
      <div className="mt-6 text-[13px] text-muted" id="ob-shape">
        Shape
      </div>
      <div role="radiogroup" aria-labelledby="ob-shape" className="mt-2 flex flex-wrap justify-center gap-2">
        {BUBBLE_SHAPES.map((sh) => (
          <button
            key={sh}
            type="button"
            role="radio"
            aria-checked={bubbleShape(look) === sh}
            aria-label={BUBBLE_DEFS[sh].name}
            title={BUBBLE_DEFS[sh].name}
            onClick={() => onLook({ ...look, bubble: sh })}
            className="ob-tile grid size-11 place-items-center p-2"
          >
            <span className={`bub bub-small bub-${sh} size-6`}>
              <BubbleBody shape={sh} color={look.color} />
            </span>
          </button>
        ))}
      </div>
      <div className="mt-5 text-[13px] text-muted" id="ob-colour">
        Colour
      </div>
      <div role="radiogroup" aria-labelledby="ob-colour" className="mt-2 flex gap-3">
        {FAMILY_COLORS.map((c) => (
          <button key={c} type="button" role="radio" aria-checked={look.color === c} aria-label={c} className="ob-swatch" style={{ background: c }} onClick={() => onLook({ ...look, color: c, color2: undefined })} />
        ))}
      </div>
      <button type="submit" disabled={!name.trim() || busy} className="ob-primary mt-10 w-full max-w-[280px]">
        {busy && <Loader2 size={16} className="animate-spin" aria-hidden />}
        Continue
      </button>
      {/* the hub wouldn't make the agent: nobody is kept here, and the agent step stays open */}
      {error && onLeave && <SetupLink onClick={onLeave}>Not now</SetupLink>}
      <SetupProblem>{error}</SetupProblem>
    </form>
  );
}
