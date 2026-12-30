/**
 * One view of an agent's computer, whatever it's in: a card in a chat, the floating window, the full view
 * or a page. Everything it shows and does is decided here, for the one computer it was opened for; the bar
 * (ComputerBar.tsx) and the screen (ComputerScreen.tsx) draw it.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Camera, ClipboardList, Eraser, FolderOpen, Keyboard, Mic, MicOff, Pause, Pencil, Phone, PhoneOff, Play, Settings2, Upload } from "lucide-react";
import type { Agent } from "@bubble-ai/core";
import { api } from "../api.ts";
import { saveScreenshot, sendFiles } from "../components/ComputerSync.tsx";
import type { LiveScreenHandle, PictureState } from "../components/Screen.tsx";
import { isCompactWindow, type PickedThing } from "../desktop.ts";
import { useFeature } from "../features.ts";
import { useLiveSessions } from "../sessions.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { liveNote } from "../voice/startLive.tsx";
import { useWorking } from "../working.ts";
import { pauseRows } from "./agentWork.ts";
import { onItsWay, waitsByItself } from "./filesOut.ts";
import { hostHere, type ViewerHost } from "./host.ts";
import { screenKey, takeDown, useMarksOn } from "./marks.ts";
import { barWords, doingNow, movedTo, screenState, whoseComputer, type ScreenState } from "./state.ts";
import { useCallWith } from "./useCallWith.ts";
import { useControl, type ComputerControl } from "./useControl.ts";

export type Where = "chat" | "float" | "full" | "page";
export type Panel = "files" | "clipboard" | "keys";
export type MenuRow = { label: string; icon?: ReactNode; onSelect: () => void } | "divider";

export interface ViewerOptions {
  computer: ComputerInfo;
  /** whose view it is; none on a computer's shared screen */
  agent?: Agent;
  where: Where;
  host?: ViewerHost;
  /** what the message this is in asked for a hand with; it may have had it since */
  request?: string;
  /** a task is being shown on it: the recording bar has the controls */
  teaching?: boolean;
  /** who to ask about things pointed at, when no agent's view it is */
  askTo?: string | null;
  /** a card in a chat: whether it's scrolled into view */
  inView?: boolean;
  /** after something that belongs elsewhere (the chat opened with what was pointed at) */
  done?: () => void;
}

export interface Viewer {
  where: Where;
  computer: ComputerInfo;
  agent?: Agent;
  /** on the shared computer, the agent whose own screen this is */
  screenOf?: string;
  whose: string;
  state: ScreenState;
  /** the one press that would bring the screen back, when there is one */
  wake: { label: string; busy: boolean; run(): void } | null;
  control: ComputerControl;
  words: { title: string; sub: string; needs?: boolean };
  /** the live picture, for a picture of it and what's typed and not yet sent */
  screen: RefObject<LiveScreenHandle | null>;
  picture: PictureState;
  onPicture(state: PictureState, why?: string | null): void;
  /** why the live picture isn't there, in the computer's own words, once it dropped */
  why: string | null;
  fail(text: string): void;
  pointing: boolean;
  /** pointing by drawing round or under things */
  drawing: boolean;
  /** `drawing` left out: the way last asked for */
  point(on: boolean, drawing?: boolean): void;
  /** which way pointing goes once it starts, where the picture has to come up first */
  prefer(drawing: boolean): void;
  picked(picks: PickedThing[], typed: string): void;
  /** none: it can't be taught here now */
  teach?: () => void;
  /** the agent went on to another computer; `show` is a choice, never made for them */
  moved: { name: string; show(): void } | null;
  /** files can go to it and come from it */
  files: boolean;
  send(files: File[]): Promise<void>;
  /** a file is on its way: closing the window now would lose it */
  sending: boolean;
  panel: Panel | null;
  open(panel: Panel | null): void;
  rows: MenuRow[];
  /** a line for a moment: a file sent, a pause that failed */
  note: string | null;
  say(text: string): void;
  error: string | null;
  host: ViewerHost;
}

/** Both hold a page on one computer: a person's own has no screen here, and an agent's own window has no files. */
const hasFiles = (c: ComputerInfo) => c.kind === "vm" || c.kind === "orgo";

/** Let someone choose files on this device. */
function chooseFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.oncancel = () => resolve([]);
    input.click();
  });
}

export function useViewer({ computer: c, agent, where, host = hostHere(), request, teaching = false, askTo, inView = true, done }: ViewerOptions): Viewer {
  const me = useStore((s) => s.me);
  const computers = useStore((s) => s.computers);
  const live = useStore((s) => s.live);
  const sessions = useWorking((w) => w.sessions);
  const teachOn = useFeature("teach");
  useLiveSessions();
  const control = useControl(c, agent?.id, where === "chat" ? { inView } : undefined);
  const [{ picture, why }, setPicture] = useState<{ picture: PictureState; why: string | null }>({ picture: "connecting", why: null });
  const [pointing, setPointing] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [waking, setWaking] = useState(false);
  /** what's on its way to the computer, by name */
  const [sending, setSending] = useState<string[]>([]);
  const gone = useRef(false);
  useEffect(() => ((gone.current = false), () => void (gone.current = true)), []);
  const screen = useRef<LiveScreenHandle>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // "Working" and "just now" age by themselves
  const [, look] = useState(0);
  useEffect(() => {
    const t = setInterval(() => look((n) => n + 1), 5000);
    return () => (clearInterval(t), clearTimeout(noteTimer.current));
  }, []);

  const screenOf = c.screens ? agent?.id : undefined;
  const marks = useMarksOn(screenKey(c.id, screenOf));
  // another screen is another picture: what was open on the last one closes
  useEffect(() => {
    setPointing(false);
    setDrawing(false);
    setPanel(null);
    setError(null);
  }, [c.id, screenOf]);

  const call = useCallWith(agent?.id, where === "float" || isCompactWindow());
  const run = agent && Object.values(live).find((r) => r.agentId === agent.id && r.usedComputer);
  const state = screenState(c, agent);
  const whose = whoseComputer(c, agent);
  // only one that was here while you watched has moved: an old card for another computer has nothing to say
  const now = movedTo(c, agent, computers);
  const here = useRef(false);
  if (!now) here.current = true;
  const moved = here.current ? now : null;
  const ask = c.help && (!agent || c.help.agentId === agent.id) ? (request ?? c.help.request) : null;
  const may = me?.role !== "guest" && !control.cutOff;
  const there = may && c.online && !c.paused && c.kind !== "device" && state.shows;
  const files = there && hasFiles(c);

  const say = (text: string) => {
    setNote(text);
    clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(null), 2600);
  };
  const trying = (what: () => Promise<unknown>) => {
    setError(null);
    void what().catch((e) => setError((e as Error).message));
  };
  const send = async (list: File[]) => {
    if (!list.length) return;
    const what = list.length === 1 ? list[0].name : `${list.length} files`;
    setError(null);
    setSending((now) => [...now, what]);
    try {
      await onItsWay(sendFiles(c.id, "~/Desktop", list));
      say(`Sent ${what} to its Desktop`);
    } catch (e) {
      const why = (e as Error).message;
      setError(why);
      // the view it was sent from has closed: it's said where it can still be read
      if (gone.current) liveNote(`${what} didn't get to ${c.name}. ${why}`);
    } finally {
      setSending((now) => now.filter((_, i) => i !== now.indexOf(what)));
    }
  };
  // a window that closes takes the file with it: it stays until it's there
  useEffect(() => {
    if (!sending.length || waitsByItself()) return;
    const stay = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [sending.length]);

  // a small view opens these where there's room for them
  const roomy = where === "full" || where === "page";
  const open = (what: Panel | null) => setPanel((now) => (now === what ? null : what));
  const rows = useMemo<MenuRow[]>(() => {
    const work = agent && may ? pauseRows(agent, sessions ?? [], live) : [];
    // the floating window's bar has no room for Draw on it and Clear marks, and its "…" lies over the picture with these rows
    const over = where === "float" && !control.mine && state.shows && picture === "live";
    const groups: MenuRow[][] = [
      [
        ...(over ? [{ label: "Draw on it", icon: <Pencil size={15} />, onSelect: () => (setError(null), setDrawing(true), setPointing(!(pointing && drawing))) }] : []),
        ...(over && marks ? [{ label: "Clear marks", icon: <Eraser size={15} />, onSelect: () => takeDown(c.id, screenOf ?? null, marks.id) }] : []),
      ],
      [
        ...(files ? [{ label: "Send a file", icon: <Upload size={15} />, onSelect: () => void chooseFiles().then(send) }, { label: "Files", icon: <FolderOpen size={15} />, onSelect: () => (roomy ? open("files") : host.full({ computerId: c.id, agentId: agent?.id ?? null, panel: "files" })) }] : []),
        ...(there && roomy ? [{ label: "Clipboard", icon: <ClipboardList size={15} />, onSelect: () => open("clipboard") }] : []),
        ...(control.mine && roomy ? [{ label: "Keys", icon: <Keyboard size={15} />, onSelect: () => open("keys") }] : []),
        ...(there ? [{ label: "Screenshot", icon: <Camera size={15} />, onSelect: () => trying(() => saveScreenshot(c, screenOf)) }] : []),
      ],
      [
        ...work.map((w) => ({
          label: w.label,
          icon: w.does === "pause" ? <Pause size={15} /> : <Play size={15} />,
          onSelect: () =>
            trying(async () => {
              await useWorking.getState()[w.does](w.session);
              const said = useWorking.getState().notes[w.session.id];
              if (said?.bad) throw new Error(said.text);
              if (said) say(said.text);
            }),
        })),
        ...(!agent || !may
          ? []
          : call.on
            ? [{ label: call.muted ? "Unmute" : "Mute", icon: call.muted ? <Mic size={15} /> : <MicOff size={15} />, onSelect: call.mute }, { label: "End call", icon: <PhoneOff size={15} />, onSelect: call.end }]
            : [{ label: `Call ${agent.name}`, icon: <Phone size={15} />, onSelect: () => trying(() => host.call(agent)) }]),
      ],
      agent && may ? [{ label: "Computer settings", icon: <Settings2 size={15} />, onSelect: () => (host.settings(agent.id), done?.()) }] : [],
    ];
    return groups.filter((g) => g.length).flatMap((g, i) => (i ? ["divider" as const, ...g] : g));
  }, [c, agent, sessions, live, control.mine, files, there, may, call.on, call.muted, panel, picture, marks, pointing, drawing]);

  // a way back out for the keyboard, which otherwise all goes to the computer
  const held = useRef(control);
  held.current = control;
  useEffect(() => {
    if (!control.mine) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Backspace" || !e.ctrlKey || !e.altKey) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      void held.current.handBack();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [control.mine]);

  const start = !state.shows && may ? state.start : undefined;
  const teachable = teachOn && there && !control.by && !!agent;
  return {
    where,
    computer: c,
    agent,
    screenOf,
    whose,
    state,
    wake: start ? { label: start, busy: waking, run: () => (setWaking(true), trying(() => api("POST", `/api/computers/${c.id}/start`).finally(() => setWaking(false)))) } : null,
    control,
    words: barWords({ whose: call.on ? `On a call · ${whose}` : whose, agent, screen: state, dropped: picture === "dropped", mine: control.mine, by: control.by, cutOff: control.cutOff, went: control.went, ask, helped: ask ? null : (request ?? null), doing: doingNow(c, agent?.id, run), moved }),
    screen,
    picture,
    onPicture: (state, because = null) => setPicture({ picture: state, why: because }),
    why,
    fail: setError,
    pointing: pointing && !teaching,
    drawing: drawing && pointing && !teaching,
    // asked for again and started: what stopped it last time isn't so any more
    point: (on, draw) => {
      if (on) setError(null);
      if (draw !== undefined) setDrawing(draw);
      else if (!on) setDrawing(false);
      setPointing(on);
    },
    prefer: setDrawing,
    picked: (picks, typed) => trying(() => host.ask(picks, agent?.id ?? askTo ?? null, typed).then(() => done?.())),
    ...(teachable ? { teach: () => (host.teach(c.id, agent!.id), done?.()) } : {}),
    moved: moved && agent ? { name: moved.name, show: () => host.full({ computerId: moved.id, agentId: agent.id }) } : null,
    files,
    send,
    sending: sending.length > 0,
    panel,
    open,
    rows,
    // for as long as it takes, however long: a file can be 50 MB
    note: sending.length ? `Sending ${sending.length === 1 ? sending[0] : `${sending.length} things`}…` : note,
    say,
    error: error ?? control.error ?? call.problem,
    host,
  };
}
