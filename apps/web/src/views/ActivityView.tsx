import { useEffect, useState } from "react";
import { api } from "../api.ts";
import { useInboxCount, useStore } from "../store.ts";
import { useFeatures } from "../features.ts";
import { goReplace } from "../router.ts";
import { splitSessions, watchWorking, withStops } from "../working.ts";
import { AgentAvatar, cx } from "../components/ui.tsx";
import { KitCard, KitRow, Label } from "../components/kit.tsx";
import { MotionMark } from "../components/MotionMark.tsx";
import { PlaceTop } from "../components/Places.tsx";
import { DashboardView } from "./DashboardView.tsx";
import { NowList, useSessionRows } from "./WorkingView.tsx";
import { requestTask } from "./task-lanes.ts";

interface OpenTask {
  id: string;
  title: string;
  status: "open" | "in_progress" | "done" | "failed";
  toAgentId: string | null;
}

/** Tasks not done or failed, newest first; null until they're in, or while Tasks board isn't added. */
function useOpenTasks(): OpenTask[] | null {
  const on = useFeatures().tasks;
  const version = useStore((s) => s.tasksVersion);
  const [tasks, setTasks] = useState<OpenTask[] | null>(null);
  useEffect(() => {
    if (!on) return setTasks([]);
    let live = true;
    api<OpenTask[]>("GET", "/api/tasks").then(
      (all) => live && setTasks(all.filter((t) => t.status !== "done" && t.status !== "failed")),
      () => live && setTasks((t) => t ?? []),
    );
    return () => {
      live = false;
    };
  }, [on, version]);
  return tasks;
}

/** Activity, all of it: what needs you, who's working now, then open tasks. What's empty isn't there. */
export function ActivityView({ onBack }: { onBack?: () => void }) {
  const agents = useStore((s) => s.agents);
  // what the rows below count, once they have: something put off is under Later, not waiting
  const badge = useInboxCount();
  const needs = useStore((s) => s.needsYouCount) ?? badge;
  const { ctx, sessions, stopping, error } = useSessionRows();
  const tasks = useOpenTasks();
  useEffect(watchWorking, []);
  const { now, finished } = sessions ? splitSessions(withStops(sessions, stopping)) : { now: [], finished: [] };
  // one that was just stopped is gone from the list, but what the hub said about it isn't
  const said = finished.filter((s) => ctx.notes[s.id]);
  const loading = (!sessions && !error) || !tasks;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PlaceTop place="activity" on="all" onBack={onBack} />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 max-md:px-3 max-md:pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        {/* drawn even with nothing in it: it does the counting */}
        <section aria-label="Needs you">
          {needs > 0 && <Label className="pb-1 pt-2">Needs you</Label>}
          <DashboardView popover quiet />
        </section>
        {now.length + said.length > 0 && (
          <section>
            <Label className="pb-[11px] pt-5">Working now</Label>
            {now.length > 0 && <NowList now={now} ctx={ctx} />}
            {said.map((s) => (
              <p key={s.id} role={ctx.notes[s.id]!.bad ? "alert" : "status"} className={cx("pt-2 text-[13px]", ctx.notes[s.id]!.bad ? "text-bad" : "text-muted")}>
                {s.agentName}: {ctx.notes[s.id]!.text}
              </p>
            ))}
          </section>
        )}
        {error && !sessions && <p role="alert" className="pt-4 text-[13px] text-bad">Couldn't load what's working. {error}</p>}
        {!!tasks?.length && (
          <section>
            <Label className="pb-[11px] pt-5">Tasks</Label>
            <KitCard label="Open tasks">
              {tasks.map((t) => {
                const agent = agents.find((a) => a.id === t.toAgentId);
                return (
                  <KitRow
                    key={t.id}
                    icon={<AgentAvatar agent={agent} size={24} interactive={false} />}
                    label={t.title}
                    value={agent?.name}
                    onClick={() => {
                      requestTask({ id: t.id });
                      goReplace({ view: "tasks" });
                    }}
                  />
                );
              })}
            </KitCard>
          </section>
        )}
        {!loading && !error && agents.length > 0 && needs === 0 && now.length + said.length === 0 && !tasks?.length && (
          <div className="flex flex-col items-center gap-3 py-16 text-center">
            <MotionMark size={64} mood="drift" />
            <p className="text-[15px] text-muted">All caught up</p>
          </div>
        )}
      </div>
    </div>
  );
}
