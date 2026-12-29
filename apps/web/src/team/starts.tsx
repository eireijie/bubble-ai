import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight, Clock, Copy, Link2, MessageSquare, Play, Trash2, Zap } from "lucide-react";
import { WATCH_APP_NAMES, WATCH_START_CHOICES, WATCH_START_SERVICES, watchStartLabel, type ChannelTeam, type TeamStartsState, type TeamStep, type WatchService } from "@bubble-ai/core";
import { api } from "../api.ts";
import { shareOrigin, useAccess, useAccessStore } from "../access.ts";
import { copyText } from "../clipboard.ts";
import { useStore } from "../store.ts";
import { cx } from "../components/ui.tsx";
import { FieldBox } from "./parts.tsx";
import { whenText } from "./ScheduleForm.tsx";
import { Toggle } from "./StepForm.tsx";
import { stepById, updating } from "./flow.ts";

// A team's starts: "A message comes in" (always), plus schedules, app starts and web links. They sit
// in a stack left of the first steps (top of the flow at phone width); "+ Start" adds one.

export type StartKind = "schedule" | "watch" | "hook";
/** What "+ Start" adds: the kind, and for an app start the app and what it waits for. */
export type StartPick = { kind: StartKind; patch?: Partial<TeamStep> };

export function StartIcon({ kind, size = 14 }: { kind: StartKind | "message"; size?: number }) {
  const p = { size, strokeWidth: 1.9, "aria-hidden": true } as const;
  if (kind === "schedule") return <Clock {...p} />;
  if (kind === "watch") return <Zap {...p} />;
  if (kind === "hook") return <Link2 {...p} />;
  return <MessageSquare {...p} />;
}

export const appName = (s: WatchService | undefined) => (s && WATCH_APP_NAMES[s]) || "An app";

/** What a start's chip says: "Every Monday at 9:00 AM", "GitHub · A review is asked of you", "Web link". */
export function startText(s: TeamStep): string {
  if (s.enabled === false) return `${s.kind === "schedule" ? "Schedule" : s.kind === "watch" ? appName(s.watchService) : "Web link"} · Off`;
  if (s.kind === "schedule") return whenText(s);
  if (s.kind === "watch") return `${appName(s.watchService)} · ${watchStartLabel(s)}`;
  return "Web link";
}

/** The teams that hand their work to this one: they start it too (set from their own steps). */
export function useIncomingTeams(channelId: string | undefined): { id: string; name: string }[] {
  const channels = useStore((s) => s.channels);
  if (!channelId) return [];
  return channels.filter((c) => c.kind === "channel" && !c.archivedAt && c.id !== channelId && c.settings.team?.steps?.some((s) => s.kind === "handoff" && s.handoffTo === channelId)).map((c) => ({ id: c.id, name: c.name }));
}

/** How the team's saved starts stand: web links' paths, app starts' problems, the outside door. */
export function useStartsState(channelId: string | undefined, team: ChannelTeam): { state: TeamStartsState | null; refresh: () => void } {
  const [state, setState] = useState<TeamStartsState | null>(null);
  const has = (team.steps ?? []).some((s) => s.kind === "hook" || s.kind === "watch");
  const refresh = useCallback(() => {
    if (!channelId) return;
    api<TeamStartsState>("GET", `/api/channels/${channelId}/starts`)
      .then(setState)
      .catch(() => {});
  }, [channelId]);
  useEffect(() => {
    if (has) refresh();
  }, [has, refresh]);
  return { state, refresh };
}

// --- "+ Start" ---------------------------------------------------------------------------------

const row = "flex min-h-9 w-full items-center gap-2.5 rounded-[10px] px-2.5 text-left text-[14px] hover:bg-hover focus-visible:bg-hover outline-none";

/**
 * Add a start: On a schedule, Something changes in an app (then which app, then what in it), Web
 * link. On a desktop the app lists open beside it; `stacked` puts them in its place (phone sheets).
 */
export function StartMenu({ onPick, stacked = false }: { onPick: (p: StartPick) => void; stacked?: boolean }) {
  const [app, setApp] = useState<WatchService | "list" | null>(null);
  const root = (
    <div role="menu" aria-label="Add a start" className={cx("p-[5px]", !stacked && "pop-glass w-[280px]")}>
      {!stacked && (
        <div className={cx(row, "cursor-default text-muted hover:bg-transparent")} aria-disabled>
          <StartIcon kind="message" size={16} />
          <span className="min-w-0 flex-1 truncate">A message comes in</span>
          <Check size={15} aria-label="Always on" />
        </div>
      )}
      <button type="button" role="menuitem" className={row} onClick={() => onPick({ kind: "schedule" })}>
        <StartIcon kind="schedule" size={16} />
        <span className="min-w-0 flex-1 truncate">On a schedule</span>
      </button>
      <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={!!app} className={cx(row, app && !stacked && "bg-hover")} onClick={() => setApp(app ? null : "list")} onMouseEnter={() => !stacked && !app && setApp("list")}>
        <StartIcon kind="watch" size={16} />
        <span className="min-w-0 flex-1 truncate">Something changes in an app</span>
        <ChevronRight size={14} className="text-faint" aria-hidden />
      </button>
      <button type="button" role="menuitem" className={row} onClick={() => onPick({ kind: "hook" })} onMouseEnter={() => !stacked && setApp(null)}>
        <StartIcon kind="hook" size={16} />
        <span className="min-w-0 flex-1 truncate">Web link</span>
      </button>
    </div>
  );
  const apps = (
    <div role="menu" aria-label="Which app" className={cx("p-[5px]", !stacked && "pop-glass max-h-[320px] w-[200px] overflow-y-auto")} data-scroll>
      {WATCH_START_SERVICES.map((s) => (
        <button key={s} type="button" role="menuitem" aria-haspopup="menu" className={cx(row, app === s && "bg-hover")} onClick={() => setApp(s)} onMouseEnter={() => !stacked && setApp(s)}>
          <span className="min-w-0 flex-1 truncate">{appName(s)}</span>
          {stacked && <ChevronRight size={14} className="text-faint" aria-hidden />}
        </button>
      ))}
    </div>
  );
  const choices = app && app !== "list" && (
    <div role="menu" aria-label={`What in ${appName(app)}`} className={cx("p-[5px]", !stacked && "pop-glass w-[250px]")}>
      <div className="px-2.5 pb-1 pt-1.5 text-[12px] text-faint">Start when</div>
      {(WATCH_START_CHOICES[app] ?? []).map((c) => (
        <button key={c.label} type="button" role="menuitem" className={row} onClick={() => onPick({ kind: "watch", patch: { watchService: app, watchKinds: c.kinds } })}>
          <span className="min-w-0 flex-1 truncate">{c.label}</span>
        </button>
      ))}
    </div>
  );
  if (stacked) {
    if (!app) return root;
    return (
      <div>
        <button type="button" onClick={() => setApp(app === "list" ? null : "list")} className="mb-1 inline-flex h-8 items-center gap-1 rounded-[8px] px-2 text-[13px] text-muted hover:bg-hover hover:text-ink">
          <ChevronLeft size={15} aria-hidden /> {app === "list" ? "Starts when" : "Apps"}
        </button>
        {app === "list" ? apps : choices}
      </div>
    );
  }
  return (
    <div className="flex items-start gap-2" data-ui>
      {root}
      {app && apps}
      {choices}
    </div>
  );
}

// --- a start's own sheet -------------------------------------------------------------------------

function Actions({ onDelete, onTry, saved, note }: { onDelete: () => void; onTry: () => void; saved: boolean; note: string | null }) {
  return (
    <>
      <div className="flex items-center justify-between gap-3 pt-1">
        <button type="button" onClick={onDelete} className="inline-flex min-h-8 items-center gap-1.5 text-[13px] text-bad hover:underline">
          <Trash2 size={14} aria-hidden /> Remove this start
        </button>
        <button type="button" disabled={!saved} title={saved ? undefined : "Save the team first"} onClick={onTry} className="inline-flex h-9 items-center gap-1.5 rounded-[8px] border border-line2 px-3.5 text-sm font-medium hover:bg-hover disabled:opacity-50">
          <Play size={14} aria-hidden /> Try it
        </button>
      </div>
      {note && <p className="px-2 text-xs text-muted">{note}</p>}
    </>
  );
}

function useTry(channelId: string | undefined, stepId: string) {
  const [note, setNote] = useState<string | null>(null);
  const run = async () => {
    setNote(null);
    try {
      await api("POST", `/api/channels/${channelId}/starts/${stepId}/try`);
      setNote("Started. It's in the team's chat.");
    } catch (e) {
      setNote((e as Error).message);
    }
  };
  return { note, run };
}

/** Is this start saved on the team already (so its link and Try it work)? */
function useSaved(channelId: string | undefined, stepId: string, kind: StartKind) {
  return !!useStore((s) => s.channels.find((c) => c.id === channelId)?.settings.team?.steps?.some((x) => x.id === stepId && x.kind === kind));
}

/** An app start: which app, what in it starts the team, and whether Bubble AI can watch it yet. */
export function WatchForm({ team, stepId, onChange, onDelete, channelId }: { team: ChannelTeam; stepId: string; onChange: (t: ChannelTeam) => void; onDelete: () => void; channelId?: string }) {
  const step = stepById(team, stepId);
  const saved = useSaved(channelId, stepId, "watch");
  const { state } = useStartsState(channelId, team);
  const tried = useTry(channelId, stepId);
  if (!step) return null;
  const set = (patch: Partial<TeamStep>) => onChange(updating(team, stepId, patch));
  const service = step.watchService ?? "github";
  const choices = WATCH_START_CHOICES[service] ?? [];
  const want = [...(step.watchKinds ?? [])].sort().join(",");
  const problem = saved ? state?.watches[stepId]?.error : null;
  return (
    <div className="space-y-3">
      <Toggle label="On" on={step.enabled !== false} onChange={(enabled) => set({ enabled })} />
      <FieldBox label="App">
        <select aria-label="App" value={service} onChange={(e) => set({ watchService: e.target.value as WatchService, watchKinds: WATCH_START_CHOICES[e.target.value as WatchService]?.[0]?.kinds ?? [] })} className="mt-0.5 block w-full bg-transparent text-body outline-none">
          {WATCH_START_SERVICES.map((s) => (
            <option key={s} value={s}>
              {appName(s)}
            </option>
          ))}
        </select>
      </FieldBox>
      <div className="space-y-1.5">
        <span className="block px-2 text-xs text-muted">Start when</span>
        <div role="radiogroup" aria-label="Start when" className="overflow-hidden rounded-xl border border-line bg-card divide-y divide-line">
          {choices.map((c) => {
            const on = [...c.kinds].sort().join(",") === want;
            return (
              <button key={c.label} type="button" role="radio" aria-checked={on} onClick={() => set({ watchKinds: c.kinds })} className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-body hover:bg-hover">
                <span className={cx("size-[14px] shrink-0 rounded-full", on ? "border-[4px] border-ink" : "border-[1.5px] border-input")} aria-hidden />
                <span className="min-w-0 flex-1 truncate">{c.label}</span>
              </button>
            );
          })}
        </div>
      </div>
      {problem && (
        <p role="alert" className="rounded-[10px] bg-warn/12 px-3 py-2 text-[13px] text-warn">
          {problem}
        </p>
      )}
      <Actions onDelete={onDelete} onTry={tried.run} saved={saved} note={tried.note} />
    </div>
  );
}

/** A web link: its address to copy, a new one, a test, and (when other apps can't reach it yet) the way to open the door. */
export function HookForm({ team, stepId, onChange, onDelete, channelId }: { team: ChannelTeam; stepId: string; onChange: (t: ChannelTeam) => void; onDelete: () => void; channelId?: string }) {
  const step = stepById(team, stepId);
  const kept = useStore((s) => s.channels.find((c) => c.id === channelId)?.settings.team?.steps?.find((x) => x.id === stepId && x.kind === "hook"));
  const saved = !!kept;
  // one just added here gets its secret when the team is saved, also when it has the id of one that was removed
  const asked = step?.hookToken === "";
  // whoever made it can't change this team any more, so its secret is gone
  const ended = saved && !kept.hookToken && !asked;
  const { state, refresh } = useStartsState(channelId, team);
  const access = useAccess();
  const tried = useTry(channelId, stepId);
  const [copied, setCopied] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [path, setPath] = useState<string | null>(null);
  if (!step) return null;
  const set = (patch: Partial<TeamStep>) => onChange(updating(team, stepId, patch));
  const here = shareOrigin(access);
  const at = saved && !asked ? (path ?? (ended ? null : state?.hooks[stepId]?.path) ?? null) : null;
  const url = at ? `${state?.publicBase ?? here}${at}` : null;
  const outside = !!state?.publicBase;
  const newLink = async () => {
    try {
      const r = await api<{ hookToken: string; path: string }>("POST", `/api/channels/${channelId}/starts/${stepId}/new-link`);
      setPath(r.path);
      // the builder's copy keeps the new secret, so Done doesn't bring the old one back
      set({ hookToken: r.hookToken });
    } catch {
      /* the hub said why in the next refresh */
    }
  };
  const openDoor = async () => {
    setOpening("Opening…");
    try {
      const info = await useAccessStore.getState().act("connectors");
      setOpening(info.tailscale.error ?? null);
      refresh();
    } catch (e) {
      setOpening((e as Error).message);
    }
  };
  return (
    <div className="space-y-3">
      <Toggle label="On" on={step.enabled !== false} onChange={(enabled) => set({ enabled })} />
      {url ? (
        <div className="flex h-11 items-center gap-1.5 rounded-xl border border-line bg-card pl-3.5 pr-1.5">
          <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]" title={url}>
            {url}
          </span>
          <button
            type="button"
            onClick={() =>
              void copyText(url).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              })
            }
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] border border-line2 px-2.5 text-[13px] font-medium hover:bg-hover"
          >
            {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      ) : (
        <p className="rounded-xl border border-dashed border-line px-3.5 py-3 text-[13px] text-muted">{ended ? "This link ended. The person who made it can't change this team any more." : "The link shows once the team is saved."}</p>
      )}
      <p className="px-2 text-[13px] text-muted">What's sent to it becomes the first message.</p>
      {url && !outside && (
        <div className="space-y-2.5 rounded-[12px] bg-warn/12 p-3.5">
          <p className="text-[13px] text-warn">Only works on your home network. Apps on the internet can't reach it yet.</p>
          {state?.canOpenDoor && (
            <button type="button" onClick={openDoor} disabled={opening === "Opening…"} className="h-9 w-full rounded-[10px] bg-accent text-[14px] font-medium text-accent-ink disabled:opacity-60">
              {opening === "Opening…" ? "Opening…" : "Let outside apps reach it"}
            </button>
          )}
          {opening && opening !== "Opening…" && <p className="text-[12px] text-bad">{opening}</p>}
        </div>
      )}
      {(url || ended) && (
        <div className="flex gap-4 px-2">
          <button type="button" onClick={newLink} className="min-h-8 text-[13px] text-muted hover:text-ink">
            New link
          </button>
        </div>
      )}
      <Actions onDelete={onDelete} onTry={tried.run} saved={saved} note={tried.note} />
    </div>
  );
}

/** A start's heading in its sheet. */
export function startHeading(s: TeamStep): string {
  return s.kind === "schedule" ? "Schedule" : s.kind === "watch" ? appName(s.watchService) : "Web link";
}

/** A chip in the starts stack. */
export function StartChip({ icon, children, selected, onClick, label, className }: { icon: ReactNode; children: ReactNode; selected?: boolean; onClick?: () => void; label?: string; className?: string }) {
  const cls = cx("inline-flex h-10 max-w-[260px] items-center gap-1.5 whitespace-nowrap rounded-[8px] border bg-card px-3.5 text-[13px]", selected ? "border-info text-ink ring-2 ring-info/25" : "border-line text-muted", className);
  if (!onClick)
    return (
      <span className={cls} aria-label={label}>
        {icon}
        <span className="min-w-0 truncate">{children}</span>
      </span>
    );
  return (
    <button type="button" data-ui onClick={onClick} aria-pressed={selected} aria-label={label} className={cx(cls, "outline-none hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring")}>
      {icon}
      <span className="min-w-0 truncate">{children}</span>
    </button>
  );
}
