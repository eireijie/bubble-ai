import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent, type RefObject } from "react";
import { Mic, MicOff, Pause, Play, Star, StickyNote, Undo2, X } from "lucide-react";
import { holdsSecret, type Agent, type FocusedBox, type PageElement } from "@bubble-ai/core";
import { api } from "../api.ts";
import { AgentAvatar, cx } from "../components/ui.tsx";
import type { LiveScreenHandle } from "../components/Screen.tsx";
import { guardLeaving, href, isDialogRoute, parseRoute } from "../router.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { takeControl } from "../computer/useControl.ts";
import { inControl, watchHref } from "../views/computerState.ts";
import { teachRecorder, type TeachRecorder, type TeachState } from "../views/teachRecorder.ts";
import { useLive } from "../voice/live.ts";
import { listenBridge, listenOnMac, type ListenBridge } from "../voice/native.ts";
import { callPrefs } from "../voice/prefs.ts";
import { fromComputer, taughtSteps } from "./fromComputer.ts";
import { sendTaught } from "./sending.ts";
import { takeAgain } from "./startTeaching.ts";
import { stepWords } from "./stepWords.ts";
import "./TeachBar.css";

/** The bar's recorder, where the live screen finds it; module-level so LiveScreen's callbacks stay stable. */
export const teachSink: { current: TeachRecorder | null } = { current: null };

/**
 * The task being shown now. Kept outside the bar, so that the page being built again (a phone turned on
 * its side, a window crossing the phone width) doesn't lose what was recorded.
 */
interface Showing {
  key: string;
  recorder: TeachRecorder;
  /** the live screen as it is now */
  screen: RefObject<LiveScreenHandle | null>;
  changed(): void;
  /** handed over or thrown away: nothing left to lose */
  over: boolean;
  /** Done was pressed and it's being finished */
  busy: boolean;
  /** bars showing it; none for a moment while the page is built again */
  bars: number;
}
let showing: Showing | null = null;

/** Forgets it, and what it was for (Record again) if it never went. */
function drop() {
  const s = showing;
  if (!s) return;
  showing = teachSink.current = null;
  s.recorder.stop();
  if (!s.over) takeAgain();
}

/** The one under way for this computer and agent, or a new one. */
function join(key: string, computer: ComputerInfo): Showing {
  if (showing?.key === key && !showing.over) return showing;
  drop();
  const s = { key, screen: { current: null }, changed: () => {}, over: false, busy: false, bars: 0 } as Omit<Showing, "recorder"> as Showing;
  const act = <T,>(action: object) => api<T>("POST", `/api/computers/${computer.id}/act`, { action });
  s.recorder = teachRecorder(
    {
      focused: () => act<{ focused: FocusedBox | null }>({ action: "focused" }).then((a) => a.focused),
      // only a VM's browser can say what's at a point
      inspect: computer.kind === "vm" ? (x, y) => act<{ element: PageElement | null }>({ action: "inspect", x, y }).then((a) => a.element) : undefined,
      picture: () => s.screen.current?.snapshot(),
      size: () => s.screen.current?.size(),
    },
    undefined,
    () => s.changed(),
  );
  return (showing = s);
}

/** A bar goes: unless another takes it over at once, what it was showing is forgotten. */
function leaveBar(s: Showing) {
  s.bars--;
  queueMicrotask(() => {
    if (showing === s && !s.bars) drop();
  });
}

const START = "Do the task as you always do";
const FULL = "That's 500 steps, the most it can hold";
const count = (n: number) => (n === 1 ? "1 step" : `${n} steps`);
/** Only the end of a long thing being said: the newest words are the ones to see. */
const tail = (s: string) => (s.length > 60 ? `…${s.slice(-59).trimStart()}` : s);

/** Whether the person is heard: by this Mac itself (voice/native.ts), so nothing of the sound leaves it. */
type MicState = "off" | "on" | "blocked" | "failed" | "none";

/** Listens while `on`, telling what's being said and what was; `heard` is what's half said now, and `stop` ends it at once. */
function useListening({ bridge, on, say, failed }: { bridge: ListenBridge | undefined; on: boolean; say(text: string): void; failed(): void }) {
  const [heard, setHeard] = useState("");
  const half = useRef("");
  const stop = useRef(() => {});
  const latest = useRef({ say, failed });
  latest.current = { say, failed };
  useEffect(() => {
    if (!on || !bridge) return;
    let live = true;
    let off = () => {};
    let stream: MediaStream | null = null;
    const partial = (text: string) => {
      half.current = text;
      setHeard(text);
    };
    const end = () => {
      live = false;
      off();
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      partial("");
    };
    stop.current = end;
    void (async () => {
      const mine = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (!live) return mine.getTracks().forEach((t) => t.stop());
      stream = mine;
      const listening = await listenOnMac({
        bridge,
        stream: mine,
        language: callPrefs().language || navigator.language || "en-US",
        alive: () => live,
        partial: (text) => live && partial(text),
        final: (text, _done, whole) => {
          whole?.sent(); // each turn stands on its own
          if (!live) return;
          partial("");
          latest.current.say(text);
        },
        fail: () => live && latest.current.failed(),
      });
      if (live) off = listening;
      else listening();
    })().catch(() => live && latest.current.failed());
    return end;
  }, [on, bridge]);
  return {
    heard,
    /** ends the listening now, keeping what was half said */
    finish() {
      const said = half.current;
      stop.current();
      if (said) latest.current.say(said);
    },
  };
}

/**
 * The bar over an agent's screen while a task is shown on it, the Mac app's bar in a page (board
 * Recording): what was done last, pause, voice, undo, mark, a note, Done. teachRecorder does the
 * recording and keeps passwords, codes and cards out of it; Done hands it to `sendTaught`. While saving
 * skills is off (Settings → Skills) it says so instead.
 */
export function TeachBar({ agent, computer, screen }: { agent: Agent; computer: ComputerInfo; screen: RefObject<LiveScreenHandle | null> }) {
  const me = useStore((s) => s.me);
  // a call holds the microphone
  const inCall = useSyncExternalStore(useLive.subscribe, () => !!useLive.getState().call);
  const key = `${computer.id}/${agent.id}`;
  // null until known; teaching ends in a skill, so it waits for skills to be allowed (one under way was)
  const [skillsOff, setSkillsOff] = useState<boolean | null>(() => (showing?.key === key && !showing.over ? false : null));
  const [view, setView] = useState<TeachState | null>(null);
  const [mic, setMic] = useState<MicState>("off");
  const [note, setNote] = useState<string | null>(null);
  const [noteBad, setNoteBad] = useState(false);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const noteButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const here = useRef<Showing | null>(null);
  const mounted = useRef(true);
  const bridge = listenBridge();

  useEffect(() => {
    api<{ learnSkills?: boolean }>("GET", "/api/settings/agents").then(
      (p) => setSkillsOff(p.learnSkills === false),
      () => setSkillsOff(false),
    );
  }, []);

  useEffect(() => {
    if (skillsOff !== false) return;
    const current = join(key, computer);
    current.screen = screen;
    current.changed = () => {
      setView(current.recorder.state());
      setProblem(null);
    };
    current.bars++;
    here.current = current;
    teachSink.current = current.recorder;
    setView(current.recorder.state());
    return () => leaveBar(current);
  }, [screen, key, computer.kind, skillsOff]);

  // macOS already lets the app hear: on from the start
  useEffect(() => {
    if (!bridge) return;
    window.wispDesktop?.microphone?.status().then(
      (status) => setMic((was) => (was === "off" ? (status === "granted" ? "on" : status === "restricted" ? "none" : "off") : was)),
      () => {},
    );
  }, []);

  const recorder = () => here.current?.recorder;
  // shared, so a bar built while Done is being finished doesn't take a second one
  const finishing = !!here.current?.busy;
  const steps = view?.steps ?? 0;
  const paused = !!view?.paused;
  const full = !!view?.full;
  const ready = !!view;
  const voiceShown = !!bridge && mic !== "none" && !inCall;
  const { heard, finish: keepSpoken } = useListening({ bridge, on: ready && voiceShown && mic === "on" && !paused && !full && !finishing, say: (text) => recorder()?.say(text), failed: () => setMic("failed") });

  // teaching needs control of the screen: taken again when it's let go while showing (the page being
  // built again lets it go)
  useEffect(() => {
    if (ready && computer.online && !computer.controller && !here.current?.over) void takeControl(computer.id).catch(() => {});
  }, [ready, computer.online, computer.controller]);

  // a bar that never had a recorder (skills off) leaves what it was for (Record again) behind. Later, so
  // React's double mount in development doesn't count as gone
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => {
        if (!mounted.current && !here.current) takeAgain();
      });
    };
  }, []);

  /** How many steps would be lost by leaving now. */
  const atStake = () => (here.current?.over ? 0 : (recorder()?.state().steps ?? 0));
  const over = () => {
    if (here.current) here.current.over = true;
  };
  useEffect(() => {
    const stays = (to: string) => {
      const route = parseRoute(to);
      // the same page, or one that opens over it (desktops only)
      return (route.view === "computers" && route.computerId === computer.id && route.teach === agent.id) || (isDialogRoute(route) && !window.matchMedia?.("(max-width: 767px)").matches);
    };
    const unguard = guardLeaving((to) => {
      const n = atStake();
      return !n || (to !== undefined && stays(to)) ? null : `Throw away ${count(n)}?`;
    });
    const unload = (e: BeforeUnloadEvent) => {
      if (!atStake()) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", unload);
    return () => {
      unguard();
      window.removeEventListener("beforeunload", unload);
    };
  }, [computer.id, agent.id]);

  const handBack = () => void api("POST", `/api/computers/${computer.id}/control`, { take: false }).catch(() => {});
  /** What's typed and not yet reported goes in first, so it counts with what was done before the button. */
  const act = (on: (r: TeachRecorder) => void) => {
    screen.current?.flush();
    const r = recorder();
    if (r) on(r);
  };
  const togglePause = () =>
    act((r) => {
      if (r.state().paused) return r.resume();
      keepSpoken();
      r.pause();
    });
  const pressMic = async () => {
    if (mic === "on") return setMic("off");
    const app = window.wispDesktop?.microphone;
    let status = (await app?.status().catch(() => "unknown")) ?? "unknown";
    if (status === "not-determined") {
      await app!.request().catch(() => false);
      status = await app!.status().catch(() => "unknown");
    } else if (status === "denied" || status === "restricted") {
      await app!.openSettings().catch(() => {});
    }
    setMic(status === "denied" || status === "restricted" ? "blocked" : "on");
  };
  const closeNote = () => {
    setNote(null);
    setNoteBad(false);
    noteButton.current?.focus();
  };
  const addNote = (e: FormEvent) => {
    e.preventDefault();
    const text = note?.trim();
    if (!text) return;
    if (holdsSecret(text)) return setNoteBad(true);
    act((r) => r.note(text));
    closeNote();
  };
  const leave = () => {
    over();
    takeAgain();
    handBack();
    location.hash = watchHref(computer.id);
  };
  const close = () => {
    screen.current?.flush();
    if (!recorder()?.state().steps) return leave();
    setNote(null);
    setAsking(true);
  };
  const keepGoing = () => {
    setAsking(false);
    closeButton.current?.focus();
  };

  const done = async () => {
    const current = here.current;
    const r = current?.recorder;
    if (!current || !r || current.busy) return;
    current.busy = true;
    setProblem(null);
    setNote(null);
    setAsking(false);
    // what's half typed or said counts too
    screen.current?.flush();
    keepSpoken();
    const durationMs = r.elapsed();
    const was = r.state().paused;
    r.pause();
    try {
      const out = await r.finish();
      if (!out.steps.length) throw new Error("Nothing was recorded.");
      const { recording, pictures } = fromComputer({ computerId: computer.id, steps: out.steps, screen: out.screen, durationMs });
      // left while it was finishing: that was "throw away"
      if (showing !== current) return;
      over();
      handBack();
      void sendTaught({ agentId: agent.id, recording, pictures });
    } catch (e) {
      current.busy = false;
      if (!was) r.resume();
      setProblem((e as Error).message);
    }
  };

  const escapes = (on: () => void) => (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    e.preventDefault();
    on();
  };

  if (skillsOff)
    return (
      <div className="teach-row" data-testid="teach-bar">
        <div className="teach-bar">
          <div className="teach-line is-wide">
            <AgentAvatar agent={agent} size={28} badge={false} />
            <div className="teach-words" data-testid="teach-skills-off">
              <div className="teach-said">Saving skills is off</div>
              <a href={href({ view: "settings", page: "skills", item: null })} className="teach-link">
                Turn it on in Settings → Skills to teach {agent.name}
              </a>
            </div>
          </div>
          <button type="button" className="teach-x" aria-label="Cancel" title="Cancel" onClick={leave}>
            <X size={16} />
          </button>
        </div>
      </div>
    );

  const someoneElse = !!computer.controller && !inControl(computer, me?.user.id);
  const last = view?.last;
  const line = finishing
    ? "One moment"
    : problem
      ? problem
      : full
        ? FULL
        : !computer.online
          ? "The computer is offline"
          : someoneElse
            ? "Someone else has control"
            : paused
              ? "Paused"
              : heard
                ? tail(heard)
                : last?.typing
                  ? "Typing"
                  : last
                    ? stepWords(taughtSteps([{ ...last.step, picture: undefined }]).steps[0], /Mac|iPhone|iPad/.test(navigator.platform))
                    : !ready
                      ? "Getting ready"
                      : START;
  const marked = !!view?.marked;
  const frozen = !ready || full || finishing;

  return (
    <div className="teach-row" data-testid="teach-bar">
      <div className="teach-bar" role="group" aria-label={`Showing ${agent.name} a task`}>
        <div className="teach-line">
          <span className={cx("teach-dot", paused && "is-paused")} aria-hidden />
          <div className="teach-words">
            {steps > 0 && !full && <div className="teach-count">{count(steps)}</div>}
            <div className={cx("teach-said", !!problem && !finishing && "is-bad", (full || !!problem) && "is-long")} role="status" aria-live={heard ? "off" : "polite"} title={line}>
              {line}
            </div>
          </div>
        </div>
        <div className="teach-tools">
          <button type="button" className="teach-round" aria-label={paused ? "Resume" : "Pause"} title={paused ? "Resume" : "Pause"} disabled={frozen} onClick={togglePause}>
            {paused ? <Play size={14} fill="currentColor" /> : <Pause size={14} fill="currentColor" />}
          </button>
          {voiceShown && (
            <button type="button" className="teach-round" aria-label="Record what you say" aria-pressed={mic === "on"} title={mic === "blocked" ? "Allow the microphone in System Settings" : mic === "failed" ? "Couldn't hear you. Press to try again" : mic === "on" ? "Recording what you say" : "Record what you say"} disabled={frozen} onClick={() => void pressMic()}>
              {mic === "on" ? <Mic size={15} /> : <MicOff size={15} />}
            </button>
          )}
          <span className="teach-sep" aria-hidden />
          <button type="button" className="teach-btn" aria-label="Undo step" title="Undo step" disabled={frozen || !steps} onClick={() => act((r) => r.undo())}>
            <Undo2 size={16} strokeWidth={1.8} aria-hidden />
            <span className="teach-word">Undo step</span>
          </button>
          <button type="button" className="teach-btn" aria-label="Important" aria-pressed={marked} title="Important" disabled={frozen || !view?.markable} onClick={() => act((r) => r.important())}>
            <Star size={16} strokeWidth={1.8} className={cx(marked && "is-marked")} fill={marked ? "currentColor" : "none"} aria-hidden />
            <span className="teach-word">Important</span>
          </button>
          <button ref={noteButton} type="button" className={cx("teach-btn", note !== null && "is-open")} aria-label="Note" aria-expanded={note !== null} title="Note" disabled={frozen || !steps} onClick={() => (note === null ? (setAsking(false), setNote("")) : closeNote())}>
            <StickyNote size={16} strokeWidth={1.8} aria-hidden />
            <span className="teach-word">Note</span>
          </button>
          <button type="button" className="teach-done" disabled={!steps || finishing} onClick={() => void done()}>
            Done
          </button>
        </div>
        <button ref={closeButton} type="button" className="teach-x" aria-label="Cancel" title="Cancel" disabled={finishing} onClick={close}>
          <X size={16} />
        </button>
      </div>
      {note !== null && steps > 0 && (
        <form className={cx("teach-under", noteBad && "is-wide")} onSubmit={addNote}>
          <StickyNote size={16} strokeWidth={1.8} aria-hidden />
          <input
            autoFocus
            aria-label="Note"
            placeholder="Add a note"
            maxLength={1000}
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
              setNoteBad(false);
            }}
            onKeyDown={escapes(closeNote)}
          />
          {noteBad && <p role="alert">That looks like a password or a key, so it isn't added.</p>}
        </form>
      )}
      {asking && steps > 0 && (
        <div className="teach-under" role="alertdialog" aria-label={`Throw away ${count(steps)}?`} onKeyDown={escapes(keepGoing)}>
          <span>Throw away {count(steps)}?</span>
          <button type="button" className="teach-pill" autoFocus onClick={keepGoing}>
            Keep going
          </button>
          <button type="button" className="teach-pill is-main" onClick={leave}>
            Throw away
          </button>
        </div>
      )}
    </div>
  );
}
