import { useEffect, useState, useSyncExternalStore } from "react";
import { Video } from "lucide-react";
import type { Agent, TaughtTaskView } from "@bubble-ai/core";
import { api, observeEvents } from "../api.ts";
import { KitCard, KitRow, Label } from "../components/kit.tsx";
import { touchFirst } from "../components/ui.tsx";
import { useFeature } from "../features.ts";
import { href } from "../router.ts";
import { usePrefs, useStore } from "../store.ts";
import { useSending } from "./sending.ts";
import { startTeaching } from "./startTeaching.ts";
import { standing } from "./TaughtCard.tsx";

/** On a phone a task is shown on the agent's computer; in the Mac app and a desktop browser, on their own Mac (startTeaching says when it can't). */
const where = () => (!window.wispDesktop && touchFirst() ? "computer" : "mine");

/** The agent's taught tasks, read again when the hub says one changed; null until the first answer. */
function useTasks(agentId: string, on: boolean) {
  const version = useStore((s) => s.routinesVersion);
  const [got, setGot] = useState<{ agentId: string; tasks: TaughtTaskView[] | null; failed: boolean }>({ agentId, tasks: null, failed: false });
  useEffect(() => {
    if (!on) return;
    let live = true;
    let busy = false;
    let again = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      if (busy) return void (again = true);
      busy = true;
      clearTimeout(retry);
      try {
        const tasks = await api<TaughtTaskView[]>("GET", `/api/taught?agent=${agentId}`);
        if (live) setGot({ agentId, tasks, failed: false });
      } catch {
        if (live) {
          setGot((was) => ({ agentId, tasks: was.agentId === agentId ? was.tasks : null, failed: true }));
          retry = setTimeout(load, 5000);
        }
      }
      busy = false;
      if (again && live) {
        again = false;
        void load();
      }
    };
    void load();
    const off = observeEvents((e) => e.type === "taught_changed" && void load());
    return () => {
      live = false;
      clearTimeout(retry);
      off();
    };
  }, [agentId, on, version]);
  return got.agentId === agentId ? got : { tasks: null, failed: false };
}

/**
 * The tasks an agent was taught, above its routines: each opens its page, one that hasn't been sent yet
 * shows so it isn't lost, and the last row shows the agent another. Nothing at all when teaching isn't
 * added and there are none; guests never see them.
 */
export function TaughtList({ agent, active }: { agent: Agent; active: boolean }) {
  const teach = useFeature("teach");
  const routines = useFeature("routines");
  const guest = useStore((s) => s.me?.role === "guest");
  const { clock } = usePrefs();
  const sent = () => useSending.getState().now;
  const sending = useSyncExternalStore(useSending.subscribe, sent, sent);
  const { tasks, failed } = useTasks(agent.id, active && !guest);
  const unsent = sending?.agentId === agent.id ? sending : null;
  if (guest || (!teach && !tasks?.length && !unsent)) return null;
  return (
    <>
      <section aria-label="Taught tasks" className="mb-5 space-y-2">
        <Label>Taught tasks</Label>
        {failed && <p className="px-1 text-[13px] text-bad">Couldn’t load taught tasks. Retrying…</p>}
        {!tasks && !failed && <p className="px-1 text-[13px] text-muted">Loading…</p>}
        {(!!unsent || !!tasks?.length || teach) && (
          <KitCard>
            {unsent && <KitRow href={href({ view: "taught", taskId: "new" })} label="New task" sub={unsent.error ?? "Sending"} tone={unsent.error ? "bad" : undefined} />}
            {tasks?.map((task) => {
              const stands = standing(task, clock);
              const name = task.plan?.name || task.recording.name || "New task";
              return <KitRow key={task.id} href={href({ view: "taught", taskId: task.id })} title={name} label={<span className="block truncate">{name}</span>} sub={<span className="block truncate">{stands.text}</span>} tone={stands.tone} />;
            })}
            {teach && <KitRow icon={<Video size={16} strokeWidth={1.8} aria-hidden />} label="Teach a task" onClick={() => void startTeaching({ agentId: agent.id, where: where() })} />}
          </KitCard>
        )}
      </section>
      {/* the routines follow (when they're added), so they need their own name */}
      {routines && <Label className="mb-2">Routines</Label>}
    </>
  );
}
