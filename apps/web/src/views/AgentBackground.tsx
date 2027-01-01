import { useEffect, useRef, useState } from "react";
import { Bell, CalendarDays, ChartColumn, ChevronRight, Gauge, MessageCircleQuestion, Moon, RefreshCw, ScanEye, Smartphone, Sparkles, Timer, X } from "lucide-react";
import type { Agent, BackgroundSource, BackgroundUsage, BackgroundWork, ChatLoop, Followup } from "@bubble-ai/core";
import { modelNames } from "@bubble-ai/core/src/model-name.ts";
import { api } from "../api.ts";
import { usePrefs, useStore } from "../store.ts";
import { go, href } from "../router.ts";
import { pushOnHere } from "../push.ts";
import { tokensText, useAllowance } from "../changes.ts";
import type { DeviceInfo } from "../devices.ts";
import { effortWord, modelList, modelWord, offered } from "../agentPages.ts";
import { setChannelPrefs } from "../components/Channels.tsx";
import { KitCard, PillButton, Switch } from "../components/kit.tsx";
import { Menu, agentColor, cx, timeAgo } from "../components/ui.tsx";
import { PickTime, changeFollowup, useReminderItems, whenText } from "../components/Loops.tsx";
import { Group, ICON, Line, Problem, SELECT } from "./AgentSections.tsx";
import { useAgentModels } from "./agentHooks.ts";

/** Whether it may tell you things at all: a row on Info. */
export function TellMe({ agent }: { agent: Agent }) {
  const dm = useStore((s) => s.channels.find((c) => c.kind === "dm" && c.name.endsWith(`:${agent.id}`)));
  return (
    <Line icon={<Bell {...ICON} />} label="Tell me" sub={`When ${agent.name} finishes or needs you`} value={dm ? undefined : "Nothing to tell yet"}>
      {dm && <Switch label={`Notifications from ${agent.name}`} on={dm.notify !== "mute"} onChange={(v) => void setChannelPrefs(dm, { notify: v ? "default" : "mute" })} />}
    </Line>
  );
}

/** Its checks on its own, when that's added here; else the way to add it. */
export function BackgroundPart({ agent, nodes, added, canEdit, onDirty, active }: { agent: Agent; nodes: DeviceInfo[]; /** the Background agents item is added */ added: boolean; canEdit: boolean; onDirty?: (dirty: boolean) => void; active: boolean }) {
  const owner = useStore((s) => s.me?.role === "owner");
  if (added) return <BackgroundPanel agent={agent} device={nodes.find((n) => n.id === agent.nodeId)} active={active} canEdit={canEdit} onDirty={onDirty} />;
  return (
    <Group label="Background checks">
      <KitCard>
        <Line icon={<RefreshCw {...ICON} />} label="Background agents" sub={owner ? "Add it first" : "Not added here yet"} to={owner ? href({ view: "marketplace", app: "m:background" }) : undefined} />
      </KitCard>
    </Group>
  );
}

const PACES = [
  [15, "every 15 minutes"],
  [30, "every 30 minutes"],
  [60, "every hour"],
  [120, "every 2 hours"],
  [240, "every 4 hours"],
] as const;

const CAPS = [6, 12, 24, 48, 96] as const;

/** 38,400 → "38k", 2,100,000 → "2.1M" */
const tokens = (n: number) => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

const at = (iso: string) => {
  const d = new Date(iso);
  const today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString([], today ? { hour: "numeric", minute: "2-digit" } : { weekday: "short", hour: "numeric", minute: "2-digit" });
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "10pm", "7:30am" */
const clock = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""}${h < 12 ? "am" : "pm"}`;
};

/**
 * An agent working in the background for you: it checks in on its own, looks at what it can
 * reach, and writes to you only when something needs you. The switch and how the last check went,
 * what it looks at, when, how much, and what it's keeping track of.
 */
export function BackgroundPanel({ agent, device, active, canEdit = true, onDirty }: { agent: Agent; device?: DeviceInfo; active: boolean; canEdit?: boolean; onDirty?: (dirty: boolean) => void }) {
  const timezone = useStore((s) => s.me?.user.timezone);
  const version = useStore((s) => s.backgroundVersion);
  const offline = useStore((s) => s.agents.find((a) => a.id === agent.id)?.status === "offline");
  const [allowance] = useAllowance();
  const [state, setState] = useState<{ background: BackgroundWork | null; followups: Followup[]; loops: ChatLoop[]; checkback: boolean; notAllowed: string | null; sources: BackgroundSource[]; usage: BackgroundUsage; defaultDailyCap: number } | null>(null);
  const { info } = useAgentModels(agent, device);
  const [focus, setFocus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dirty = focus !== null && focus !== (state?.background?.focus ?? "");
  useEffect(() => { onDirty?.(dirty); }, [dirty, onDirty]);
  // only the newest answer counts: a late one for an agent it has moved off is ignored
  const seq = useRef(0);
  const load = () => {
    const n = ++seq.current;
    return api<NonNullable<typeof state>>("GET", `/api/agents/${agent.id}/background`).then(
      (r) => void (seq.current === n && setState(r)),
      (e) => void (seq.current === n && setError((e as Error).message)),
    );
  };
  useEffect(() => {
    setState(null);
    setError(null);
    seq.current++;
  }, [agent.id]);
  useEffect(() => {
    if (active) void load();
  }, [active, agent.id, version]);

  const save = async (patch: Partial<Pick<BackgroundWork, "enabled" | "everyMinutes" | "focus" | "quietStart" | "quietEnd" | "model" | "effort" | "dailyCap">>) => {
    setError(null);
    // it shows at once, and goes back when it didn't save
    setState((s) => (s?.background ? { ...s, background: { ...s.background, ...patch } } : s));
    try {
      await api("PUT", `/api/agents/${agent.id}/background`, patch);
      await load();
      return true;
    } catch (e) {
      await load();
      setError((e as Error).message);
      return false;
    }
  };
  const checkNow = async () => {
    setError(null);
    await api("POST", `/api/agents/${agent.id}/background/check`).catch((e) => setError((e as Error).message));
    await load();
  };
  const cancel = async (f: Followup) => {
    await changeFollowup(f.id, { status: "cancelled" }).catch((e) => setError((e as Error).message));
    await load();
  };
  const setCheckback = async (enabled: boolean) => {
    setState((s) => (s ? { ...s, checkback: enabled } : s));
    await api("PUT", `/api/agents/${agent.id}/checkback`, { enabled }).catch((e) => setError((e as Error).message));
    await load();
  };
  // what's written is kept until it's saved, even when saving fails
  const saveFocus = async () => {
    if (focus === null) return;
    const submitted = focus;
    if (await save({ focus: submitted })) setFocus((current) => (current === submitted ? null : current));
  };

  const b = state?.background;
  const { efforts } = offered(info, b?.model && b.model !== "agent" ? b.model : agent.model);
  const models = modelList(info);
  const on = !!b?.enabled;
  const every = b?.everyMinutes ?? 60;
  const quietStart = b?.quietStart ?? "22:00";
  const quietEnd = b?.quietEnd ?? "07:00";
  const quiet = quietStart !== quietEnd;
  const mine = allowance?.agents.find((a) => a.agentId === agent.id);
  const failed = !!b?.lastNote && /fail|error|isn't signed in|can't/i.test(b.lastNote);
  const share = allowance?.dailyTokens && mine ? Math.round((mine.tokens / allowance.dailyTokens) * 100) : null;
  const tracking = (state?.followups.length ?? 0) + (state?.loops ?? []).length;
  const pace = cap(PACES.find(([m]) => m === every)?.[1] ?? `every ${every} minutes`);
  const next = !on || !b || b.checking || !b.nextAt ? null : b.nextReason === "nothing to watch yet" ? "Nothing to watch yet" : b.nextReason === "trying again later" ? `Trying again ${at(b.nextAt)}` : `Next ${at(b.nextAt)}${b.nextReason === "quiet lately" ? ", quiet lately" : ""}`;
  const last = !b ? null : b.checking ? (offline ? "Waiting for its computer" : "Checking now") : b.lastAt ? `Checked ${timeAgo(b.lastAt)}` : on ? "Hasn't checked yet" : null;
  const how = [last, next].filter(Boolean).join(" \u00b7 ");

  if (!state)
    return error ? (
      <>
        <Problem text={error} />
        <button type="button" className="as-link" onClick={() => (setError(null), void load())}>Try again</button>
      </>
    ) : (
      <p role="status" className="sr-only">Loading</p>
    );
  if (state.notAllowed)
    return (
      <Group label="Background checks">
        <KitCard>
          <Line icon={<RefreshCw {...ICON} />} label="Off for you" sub={`${state.notAllowed}.`} />
        </KitCard>
      </Group>
    );
  return (
    <>
      <Problem text={error} />
      <Group label="Background checks" end={canEdit && b && (on || b.lastAt) ? <button type="button" className="as-link" onClick={() => void checkNow()} disabled={b.checking}>Check now</button> : undefined}>
        <KitCard>
          <Line icon={<RefreshCw {...ICON} />} label="Checks in by itself" sub={how ? <span className={failed || (b?.checking && offline) ? "text-st-needs" : undefined}>{how}</span> : undefined} value={canEdit ? undefined : on ? "On" : "Off"}>
            {canEdit && <Switch label={`${agent.name} checks in by itself`} on={on} onChange={(v) => void save({ enabled: v })} />}
          </Line>
          <div>
            <Line icon={<ScanEye {...ICON} />} label="Looks at" value={canEdit ? undefined : (b?.focus ?? "").trim() || "Everything it can reach"} />
            {canEdit && (
              <div className="as-wide">
                <textarea rows={2} aria-label="What it looks at" data-draft={dirty || undefined} placeholder="Everything it can reach. Or: my inbox, and anything from my landlord" value={focus ?? b?.focus ?? ""} onChange={(e) => setFocus(e.target.value)} className="as-text bg-(--kit-well)! rounded-[10px]! px-3! py-2.5!" />
                {dirty && (
                  <div className="mt-2 flex justify-end gap-2">
                    <PillButton onClick={() => setFocus(null)}>Discard</PillButton>
                    <PillButton main onClick={() => void saveFocus()}>
                      Save
                    </PillButton>
                  </div>
                )}
              </div>
            )}
          </div>
          <Line icon={<Timer {...ICON} />} label="How often" value={canEdit ? undefined : pace}>
            {canEdit && (
              <select aria-label="How often" className={SELECT} value={every} onChange={(e) => void save({ everyMinutes: Number(e.target.value) })}>
                {!PACES.some(([m]) => m === every) && <option value={every}>{pace}</option>}
                {PACES.map(([m, label]) => (
                  <option key={m} value={m}>
                    {cap(label)}
                  </option>
                ))}
              </select>
            )}
          </Line>
          <div>
            <Line icon={<Moon {...ICON} />} label="Quiet hours" sub={quiet && !timezone ? <a className="underline" href={href({ view: "settings", page: "profile" })}>Set your time zone (now UTC)</a> : undefined} value={canEdit ? undefined : quiet ? `${clock(quietStart)} to ${clock(quietEnd)}` : "None"}>
              {canEdit && <Switch label="Quiet hours" on={quiet} onChange={(v) => void save(v ? { quietStart: "22:00", quietEnd: "07:00" } : { quietEnd: quietStart })} />}
            </Line>
            {canEdit && quiet && (
              <div className="as-wide flex items-center justify-end gap-2.5 text-[13.5px] text-muted">
                <input type="time" className={SELECT} value={quietStart} onChange={(e) => e.target.value && void save({ quietStart: e.target.value })} aria-label="Quiet from" />
                to
                <input type="time" className={SELECT} value={quietEnd} onChange={(e) => e.target.value && void save({ quietEnd: e.target.value })} aria-label="Quiet until" />
              </div>
            )}
          </div>
          <Line icon={<CalendarDays {...ICON} />} label="Most checks a day" value={canEdit ? undefined : (b ? b.dailyCap : state.defaultDailyCap) ?? "No limit"}>
            {canEdit && (
              <select aria-label="Most checks a day" className={SELECT} value={b ? (b.dailyCap ?? "") : state.defaultDailyCap} onChange={(e) => void save({ dailyCap: e.target.value ? Number(e.target.value) : null })}>
                {[...new Set<number>([...CAPS, ...(b?.dailyCap ? [b.dailyCap] : [])])]
                  .sort((x, y) => x - y)
                  .map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                <option value="">No limit</option>
              </select>
            )}
          </Line>
          <Line icon={<MessageCircleQuestion {...ICON} />} label="Check back when a chat stops">
            <Switch label="Check back when a chat stops" on={state.checkback ?? true} onChange={(v) => void setCheckback(v)} />
          </Line>
          {/* the agent's own model and effort, unless one was picked for checks: then it shows, to change or put back */}
          {b?.model && canEdit && (
            <Line icon={<Sparkles {...ICON} />} label="Model for checks">
              <select aria-label="Model for checks" className={SELECT} value={b.model} onChange={(e) => void save({ model: e.target.value || null, effort: null })}>
                <option value="agent">The same as always</option>
                {[...modelNames(models)].map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
                {b.model !== "agent" && !models.some((m) => m.id === b.model) && <option value={b.model}>{modelWord(info, b.model)}</option>}
              </select>
            </Line>
          )}
          {b?.effort && canEdit && (
            <Line icon={<Gauge {...ICON} />} label="Effort for checks">
              <select aria-label="Effort for checks" className={SELECT} value={b.effort} onChange={(e) => void save({ effort: e.target.value || null })}>
                <option value="">Automatic</option>
                {efforts.map((x) => (
                  <option key={x} value={x}>
                    {effortWord(x)}
                  </option>
                ))}
              </select>
            </Line>
          )}
          {allowance && (
            <div>
              <Line icon={<ChartColumn {...ICON} />} label="Used today" sub={usageText(state.usage, b?.dailyCap ?? null) || undefined} value={share !== null ? `${share}% of the most it may` : mine ? tokensText(mine.tokens) : "Nothing yet"} to={href({ view: "settings", page: "usage" })} />
              {!!share && (
                <div className="as-wide">
                  <div className="as-bar" aria-hidden>
                    <span style={{ width: `${Math.min(100, share)}%`, background: agentColor(agent) }} />
                  </div>
                </div>
              )}
            </div>
          )}
          {on && !pushOnHere() && <Line icon={<Smartphone {...ICON} />} label="Get its messages on my phone" to={href({ view: "settings", page: "notifications" })} />}
        </KitCard>
        {b && !b.checking && b.lastNote && <p className={cx("as-note line-clamp-2", failed ? "text-st-needs" : "text-faint")}>{b.lastNote}</p>}
      </Group>
      {tracking > 0 && (
        <Group label="Keeping track of">
          <KitCard>
            {(state.loops ?? []).map((l) => (
              <button key={l.channelId} type="button" onClick={() => go({ view: "chat", channelId: l.channelId, threadId: null })} className="kit-row is-press">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] leading-5">{cap(l.summary || "An open question")}</span>
                  <span className="block text-[12.5px] leading-[17px] text-faint">{l.nudges ? "No answer yet, last try soon" : "Waiting on you"}</span>
                </span>
                <ChevronRight size={15} strokeWidth={2} className="shrink-0 text-faint" aria-hidden />
              </button>
            ))}
            {state.followups.map((f) => (
              <TrackRow key={f.id} f={f} agentName={agent.name} onCancel={() => void cancel(f)} onChanged={() => void load()} />
            ))}
          </KitCard>
        </Group>
      )}
    </>
  );
}

/** One thing the agent keeps track of: what, whose move it is and when, with Change and stop. */
function TrackRow({ f, agentName, onCancel, onChanged }: { f: Followup; agentName: string; onCancel: () => void; onChanged: () => void }) {
  const { clock } = usePrefs();
  const [picking, setPicking] = useState(false);
  const items = useReminderItems(f.id, () => setPicking(true));
  const when = whenText(f.dueAt, new Date(), clock);
  const sub = f.waitingOn === "person" ? `You said you would · nudge ${/^\d/.test(when) ? `at ${when}` : when}` : f.label ? `${agentName} said it would · ${when}` : when;
  return (
    <div className="kit-row">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] leading-5">{f.label ?? f.note}</span>
        <span className="block truncate text-[12.5px] leading-[17px] text-faint">{sub}</span>
      </span>
      <Menu
        align="right"
        items={items}
        trigger={(open, toggle) => (
          <PillButton aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
            Change
          </PillButton>
        )}
      />
      <button type="button" className="as-more" onClick={onCancel} aria-label="Stop keeping track of this" title="Stop keeping track">
        <X size={15} aria-hidden />
      </button>
      {picking && <PickTime title={f.label ?? "Reminder"} dueAt={f.dueAt} onClose={() => setPicking(false)} onPick={(d) => void changeFollowup(f.id, { dueAt: d.toISOString() }).then(onChanged)} />}
    </div>
  );
}

/** What the checks used, in plain words, as far as the harness says: "3 checks today · 410k tokens today". Empty when there's nothing to say. */
export function usageText(usage: BackgroundUsage, cap: number | null): string {
  const parts = [
    usage.checksToday > 0 && `${usage.checksToday}${cap ? ` of ${cap}` : ""} ${usage.checksToday === 1 && !cap ? "check" : "checks"} today`,
    usage.todayTokens !== null && `${tokens(usage.todayTokens)} tokens today`,
    usage.weekTokens !== null && `${tokens(usage.weekTokens)} this week`,
  ].filter(Boolean);
  return parts.join(" · ");
}
