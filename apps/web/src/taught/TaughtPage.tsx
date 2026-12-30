import { useEffect, useState, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { BackButton } from "../components/BackButton.tsx";
import { goBack, goReplace, type Route } from "../router.ts";
import { useStore } from "../store.ts";
import { AgentAvatar } from "../components/ui.tsx";
import { Note } from "./Note.tsx";
import { PlanView } from "./PlanView.tsx";
import { sendAgain, throwAway, useSending } from "./sending.ts";
import { Shown } from "./Shown.tsx";
import { useTask } from "./useTask.ts";
import { Writing } from "./Writing.tsx";
import "./taught.css";

/** `#/taught/<id>`: what Bubble understood from a task someone showed it; `#/taught/new` while it's sent. */
export function TaughtPage({ taskId }: { taskId: string }) {
  return taskId === "new" ? <SendingPage /> : <TaskPage key={taskId} taskId={taskId} />;
}

function Frame({ back, children }: { back: Route; children: ReactNode }) {
  return (
    <div className="tt">
      <div className="tt-col">
        <BackButton fallback={back} className="tt-back circle circle-sm">
          <ChevronLeft size={18} aria-hidden />
        </BackButton>
        {children}
      </div>
    </div>
  );
}

const routines = (agentId: string | undefined): Route => ({ view: "agents", agentId: agentId ?? null, ...(agentId ? { tab: "routines" as const } : {}) });

/** The recorded steps as they go up, before there's a task. */
function SendingPage() {
  const now = useSending((s) => s.now);
  const agent = useStore((s) => s.agents.find((a) => a.id === now?.agentId));
  // nothing on its way (a reload, or it was thrown away): the agents
  useEffect(() => {
    if (!now && location.hash.startsWith("#/taught/new")) goReplace({ view: "agents", agentId: null });
  }, [now]);
  if (!now) return null;
  const back = routines(now.agentId);
  const name = now.recording.name || "New task";
  return (
    <Frame back={back}>
      <header className="tt-head">
        <div className="tt-title">
          <h1>
            <span className="tt-name" title={name}>
              {name}
            </span>
          </h1>
        </div>
      </header>
      {now.error ? (
        <Note
          bad
          actions={
            <>
              <button type="button" className="kit-pill" disabled={now.busy} onClick={() => void sendAgain()}>
                Try again
              </button>
              <button
                type="button"
                className="kit-pill tt-outline"
                onClick={() => {
                  throwAway();
                  goBack(back);
                }}
              >
                Throw away
              </button>
            </>
          }
        >
          {now.error}
        </Note>
      ) : (
        <div className="tt-note" role="status">
          {agent && <AgentAvatar agent={agent} size={22} />}
          <span className="tt-grow">Sending…</span>
        </div>
      )}
      <Shown recording={now.recording} />
    </Frame>
  );
}

function TaskPage({ taskId }: { taskId: string }) {
  const { keeper, state } = useTask(taskId);
  const back = routines(state.view?.agentId);
  // said only when it takes a moment, so a quick one doesn't flash
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 250);
    return () => clearTimeout(timer);
  }, []);

  if (state.phase === "missing")
    return (
      <Frame back={back}>
        <div className="tt-note" role="status">
          <span className="tt-grow">That task isn't here.</span>
          <button type="button" className="kit-pill" onClick={() => goBack(back)}>
            Back
          </button>
        </div>
      </Frame>
    );
  if (!state.view)
    return (
      <Frame back={back}>
        {state.phase === "failed" ? (
          <div className="tt-note is-bad" role="alert">
            <span className="tt-grow">{state.error}</span>
            <button type="button" className="kit-pill" onClick={() => void keeper.load()}>
              Try again
            </button>
          </div>
        ) : (
          slow && (
            <p className="tt-label" role="status">
              Loading…
            </p>
          )
        )}
      </Frame>
    );
  return (
    <Frame back={back}>
      {state.view.plan ? <PlanView keeper={keeper} state={state} /> : <Writing keeper={keeper} state={state} />}
    </Frame>
  );
}
