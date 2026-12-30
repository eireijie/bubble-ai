import { useEffect, useRef, useState } from "react";
import { unknownInputs, type Actor, type TaughtTryStarted } from "@bubble-ai/core";
import { History, MessageCircle, PenLine, Trash2 } from "lucide-react";
import { api } from "../api.ts";
import { goBack } from "../router.ts";
import { useNames, usePrefs, useStore } from "../store.ts";
import { DeleteDialog, WriteAgainDialog } from "./Ask.tsx";
import { Changes } from "./Changes.tsx";
import { dmWith, openTaskChat } from "./dm.ts";
import { EndCard } from "./EndCard.tsx";
import { Head } from "./Head.tsx";
import { forgetKeeper, saidBy, type Keeper, type KeeperState } from "./keeper.ts";
import { CHOOSE_TOGETHER, liveFor } from "./liveFor.ts";
import { Note, Say } from "./Note.tsx";
import { rename } from "./planEdit.ts";
import { problemFrom, unfilled } from "./problems.ts";
import { RowMenu } from "./RowMenu.tsx";
import { sayInChat } from "./sayInChat.ts";
import { ScheduleDialog } from "./ScheduleDialog.tsx";
import { scheduleWords } from "./scheduleChoice.ts";
import { startTeaching } from "./startTeaching.ts";
import { headStatus, nothingToSave, olderRuns, stepResults, wholeNote } from "./status.ts";
import { StepList } from "./StepList.tsx";
import { TryDialog } from "./TryDialog.tsx";
import { tryTask } from "./tryTask.ts";
import { Versions } from "./Versions.tsx";

type Dialog = { kind: "try"; step: string | null } | { kind: "schedule" | "versions" | "delete" | "write" };

/** The plan: its name, what changes each time, the steps, and what to do when something goes wrong. */
export function PlanView({ keeper, state }: { keeper: Keeper; state: KeeperState }) {
  const view = state.view!;
  const plan = state.draft ?? view.plan!;
  const agent = useStore((s) => s.agents.find((a) => a.id === view.agentId));
  const me = useStore((s) => s.me);
  const names = useNames();
  const { clock } = usePrefs();
  const agentName = agent?.name ?? "Your agent";
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState<"save" | "try" | null>(null);
  const [said, setSaid] = useState<{ text: string; again?: () => void } | null>(null);
  const [tryError, setTryError] = useState<string | null>(null);
  // a task on their Mac waits for them to choose Together on the bar; giving up on it starts nothing later
  const [choosing, setChoosing] = useState(false);
  const giveUp = useRef<AbortController | null>(null);
  const stopWaiting = () => giveUp.current?.abort();
  useEffect(() => stopWaiting, []);
  // where the try being watched is going on, for "Trying…"
  const tryChat = useRef<{ channelId: string; threadId?: string } | null>(null);
  const openChat = () => void openTaskChat(view.agentId, (view.trying && tryChat.current) || view.chat);

  const onChange = (next: typeof plan) => {
    setSaid(null);
    keeper.edit(next);
  };
  const problem = state.refused;

  const run = async (step: string | null, inputs: Record<string, string>): Promise<string | null> => {
    setBusy("try");
    setSaid(null);
    setTryError(null);
    stopWaiting();
    const { signal } = (giveUp.current = new AbortController());
    const outcome = await tryTask(
      { mine: plan.runs === "mine", step: step ?? undefined, inputs },
      {
        flush: keeper.flush,
        post: async (body) => {
          const started = await api<TaughtTryStarted>("POST", `/api/taught/${view.id}/try`, body);
          tryChat.current = { channelId: started.channelId, threadId: started.threadId };
          return started;
        },
        say: sayInChat,
        live: () => liveFor({ agentId: view.agentId, agentName, dm: () => dmWith(view.agentId), bridge: window.wispDesktop?.live, waiting: setChoosing, signal }),
      },
    );
    setBusy(null);
    void keeper.load();
    if ("why" in outcome) return outcome.why;
    if ("unsent" in outcome) {
      const { channelId, text } = outcome.unsent;
      const again = () => void sayInChat(channelId, text).then(() => setSaid(null), () => setSaid({ text: "It's still not sent.", again }));
      setSaid({ text: "It's waiting for your message, which couldn't be sent.", again });
    }
    return null;
  };
  /** "Try it all" and "Try this step": asked first only when something changes each time. */
  const startTry = (step: string | null) => {
    setTryError(null);
    if (plan.inputs.length) return setDialog({ kind: "try", step });
    void run(step, {}).then((why) => why && setSaid({ text: why }));
  };

  const save = async () => {
    const blank = unknownInputs(plan);
    if (blank.length) return setSaid({ text: unfilled(blank, plan).text });
    setBusy("save");
    setSaid(null);
    if (await keeper.flush()) {
      try {
        await keeper.act("POST", "/save");
      } catch (e) {
        setSaid({ text: problemFrom(saidBy(e), plan).text });
      }
    }
    setBusy(null);
  };

  /** A change the hub makes: null when it did, else why not. */
  const ask = async (change: () => Promise<unknown>): Promise<string | null> => {
    try {
      await change();
      return null;
    } catch (e) {
      return problemFrom(saidBy(e), plan).text;
    }
  };
  const turnOn = async (schedule: string, timezone: string, inputs: Record<string, string>) => {
    if (!(await keeper.flush())) return "Your last change isn't kept yet. Put it right first.";
    return ask(async () => {
      let now = keeper.snapshot().view!;
      if (!now.version || now.changed) now = await keeper.act("POST", "/save");
      await keeper.act("POST", "/schedule", { version: now.version, schedule, timezone, inputs });
    });
  };
  const writeAgain = async (note: string) => {
    if (!(await keeper.flush())) return "Your last change isn't kept yet. Put it right first.";
    return ask(() => keeper.act("POST", "/write", note ? { note } : {}));
  };
  const recordAgain = (stepId: string) => {
    // a change still waiting would later overwrite what's recorded now
    if (state.refused || state.unsent) return setSaid({ text: "Your last change isn't kept yet. Record it again once it is." });
    // not waited for: the Mac app only starts a recording straight after their click
    void keeper.flush();
    void startTeaching({ agentId: view.agentId, where: view.recording.on.kind === "mine" ? "mine" : "computer", again: { taskId: view.id, stepId } });
  };
  const remove = async () => {
    const why = await ask(keeper.remove);
    if (why === null) {
      forgetKeeper(view.id);
      goBack({ view: "agents", agentId: view.agentId, tab: "routines" });
    }
    return why;
  };

  const who = (by: Actor) => (by.kind === "user" && by.id === me?.user.id ? "you" : names.actorName(by.kind, by.id));
  const running = view.schedule?.enabled ? scheduleWords(view.schedule.schedule, clock) : null;
  const whole = wholeNote(view, state.draft);
  // an iPhone's says "like Mac OS X": only a Mac says Macintosh
  const mac = typeof navigator !== "undefined" && /Macintosh/.test(navigator.userAgent);

  return (
    <>
      <Head
        name={plan.name}
        status={headStatus(view, state.draft, new Date(), clock)}
        schedule={running}
        trying={!!view.trying}
        saved={nothingToSave(view, state.draft)}
        saving={busy === "save"}
        onRename={(name) => onChange(rename(plan, name))}
        onSchedule={() => setDialog({ kind: "schedule" })}
        onTry={() => busy !== "try" && startTry(null)}
        onChat={openChat}
        onSave={() => void save()}
        menu={
          <RowMenu
            label="More"
            size={18}
            className="tt-head-more"
            items={[
              { key: "versions", label: "Versions", icon: <History size={16} />, disabled: !view.version, onSelect: () => setDialog({ kind: "versions" }) },
              { key: "write", label: "Write it up again", icon: <PenLine size={16} />, disabled: view.writing, onSelect: () => setDialog({ kind: "write" }) },
              { key: "chat", label: "Open chat", icon: <MessageCircle size={16} />, onSelect: openChat },
              { key: "delete", label: "Delete", icon: <Trash2 size={16} />, danger: true, line: true, onSelect: () => setDialog({ kind: "delete" }) },
            ]}
          />
        }
      />

      {view.writing && (
        <Note agent={agent} actions={<Say onClick={openChat}>Open chat</Say>}>
          {agentName} is writing it up again
        </Note>
      )}
      {view.stopped && !view.writing && (
        <Note
          bad
          actions={
            <>
              <Say onClick={() => void writeAgain("").then((why) => why && setSaid({ text: why }))}>Try again</Say>
              <Say onClick={openChat}>Open chat</Say>
            </>
          }
        >
          {view.stopped}
        </Note>
      )}
      {problem && !problem.stepId && !problem.inputKey && <Note bad>{problem.text}</Note>}
      {state.unsent && <Note>Not saved yet. Trying again.</Note>}
      {choosing && dialog?.kind !== "try" && <Note actions={<Say onClick={stopWaiting}>Cancel</Say>}>{CHOOSE_TOGETHER}</Note>}
      {said && (
        <Note bad actions={said.again && <Say onClick={said.again}>Send it again</Say>}>
          {said.text}
        </Note>
      )}
      {view.trying && !view.trying.step && (
        <Note agent={agent} actions={<Say onClick={openChat}>Open chat</Say>}>
          {view.trying.status === "waiting" ? "Waiting for your message in the chat" : `${agentName} is trying it`}
        </Note>
      )}
      {whole && <Note bad>Didn't work: {whole}</Note>}
      {olderRuns(view, state.draft) && (
        <Note actions={<Say onClick={() => setDialog({ kind: "schedule" })}>Look it over</Say>}>The schedule still runs the version from before your changes.</Note>
      )}

      <Changes plan={plan} problem={problem} onChange={onChange} />
      <StepList
        plan={plan}
        recording={view.recording}
        results={stepResults(view, state.draft)}
        busyStep={view.trying?.step ?? null}
        agent={agent}
        problem={problem}
        onChange={onChange}
        onTry={view.trying ? undefined : (step) => busy !== "try" && startTry(step)}
        onRecordAgain={recordAgain}
      />
      <EndCard plan={plan} agentName={agentName} mac={mac} onChange={onChange} />

      {dialog?.kind === "try" && (
        <TryDialog
          plan={plan}
          step={dialog.step ? plan.steps.findIndex((s) => s.id === dialog.step) + 1 : null}
          busy={busy === "try"}
          error={tryError}
          waiting={choosing ? CHOOSE_TOGETHER : null}
          onClose={() => {
            stopWaiting();
            setDialog(null);
          }}
          onTry={(inputs) =>
            void run(dialog.step, inputs).then((why) => {
              if (why) setTryError(why);
              else setDialog(null);
            })
          }
        />
      )}
      {dialog?.kind === "schedule" && (
        <ScheduleDialog view={view} plan={plan} draft={state.draft} clock={clock} onTurnOn={turnOn} onTurnOff={() => ask(() => keeper.act("DELETE", "/schedule"))} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "versions" && (
        <Versions
          taskId={view.id}
          current={view.version}
          changed={view.changed || !!state.draft}
          who={who}
          clock={clock}
          onClose={() => setDialog(null)}
          onBring={(version) =>
            ask(async () => {
              keeper.discard();
              await keeper.act("POST", `/versions/${version}/restore`);
            })
          }
        />
      )}
      {dialog?.kind === "delete" && <DeleteDialog name={plan.name} agentName={agentName} scheduled={!!view.schedule?.enabled} onDelete={remove} onClose={() => setDialog(null)} />}
      {dialog?.kind === "write" && <WriteAgainDialog agentName={agentName} onWrite={writeAgain} onClose={() => setDialog(null)} />}
    </>
  );
}
