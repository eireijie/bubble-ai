import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Maximize2, Mic, MicOff, PhoneOff, Pin, Users, X } from "lucide-react";
import type { Agent } from "@bubble-ai/core";
import { defaultAppearance } from "@bubble-ai/core/src/appearance.ts";
import { callWords, useCompanionSignal } from "../companion.ts";
import { LOOK } from "../companionLook.ts";
import { closingWaits, filesOut, subscribeFilesOut } from "../computer/filesOut.ts";
import { expandRoute, launchChannel, mergeLaunch, runLaunch } from "../desktopLaunch.ts";
import { chatAgent } from "../components/composer/plusMenu.ts";
import type { CompanionCall, LaunchRequest } from "../desktop.ts";
import { isLeaving } from "../leaving.ts";
import { topOverlay } from "../overlays.ts";
import { href, type Route } from "../router.ts";
import { useNames, useStore } from "../store.ts";
import { Loader, cx } from "../components/ui.tsx";
import { Bubble } from "../components/Bubble.tsx";
import { CompactFrame } from "../components/CompactFrame.tsx";
import { SharingLine } from "../voice/SharingLine.tsx";
import { MessageBox } from "./MessageBox.tsx";
import { ChannelView, chatHandoff, draftsOut, handedDrafts, moveDraft, shareDrafts, subscribeDrafts } from "./ChannelView.tsx";

type ChatRoute = Extract<Route, { view: "chat" }>;

/** The reason a launch failed, when it's short enough to show. */
const failReason = (e: unknown) => {
  const m = e instanceof Error ? e.message.trim() : "";
  return m && m.length <= 100 ? (/[.!?]$/.test(m) ? m : `${m}.`) : "";
};

/** A chat address without its call: this window has no microphone. */
const withoutCall = (r: ChatRoute): ChatRoute => (r.call || r.screen ? { view: "chat", channelId: r.channelId, threadId: r.threadId } : r);

/** Something on the page that Escape belongs to: a dialog, a menu, a list of choices. */
const somethingOpen = () => topOverlay() !== null || !!document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]');

/** Which row of a menu the arrows, Home and End move to from row `at` (-1: none of them), or null for another key. */
export function menuStep(key: string, at: number, count: number): number | null {
  if (!count) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowDown") return (at + 1) % count;
  if (key === "ArrowUp") return at <= 0 ? count - 1 : at - 1;
  return null;
}

/** The chat's name in the header: it opens a list of the agents, and picking one shows its chat here. In the lone message box it's just the agent's bubble. */
export function AgentSwitcher({ agents, current, name, onPick, bubbleOnly }: { agents: Agent[]; current: string | null; name: string; onPick: (agentId: string) => void; bubbleOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const rows = () => Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []);
    (rows().find((r) => r.getAttribute("aria-checked") === "true") ?? rows()[0])?.focus();
    const close = () => setOpen(false);
    const outside = (e: Event) => {
      const at = e.target as Node;
      if (!menu.current?.contains(at) && !button.current?.contains(at)) close();
    };
    // heard before anything else, so Escape closes this and not the window
    const key = (e: KeyboardEvent) => {
      if (e.key === "Tab") return close();
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
        button.current?.focus();
        return;
      }
      const list = rows();
      const next = menuStep(e.key, list.indexOf(document.activeElement as HTMLElement), list.length);
      if (next === null) return;
      e.preventDefault();
      list[next].focus();
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("pointerdown", outside);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("blur", close);
    };
  }, [open]);
  const agent = agents.find((a) => a.id === current);
  const look = (a: Agent) => a.settings.appearance ?? defaultAppearance(a.handle);
  return (
    <div className="compact-switch">
      <button ref={button} type="button" className={cx("compact-who", bubbleOnly && "is-bubble")} onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label={bubbleOnly ? `${name}: choose who it goes to` : undefined} title={bubbleOnly ? name : undefined}>
        {agent ? <Bubble look={look(agent)} seed={agent.handle} size={bubbleOnly ? 28 : 26} pose={LOOK.down} animate={false} label="" /> : bubbleOnly && <Users size={16} strokeWidth={1.8} aria-hidden />}
        {!bubbleOnly && <span className="compact-name truncate">{name}</span>}
        {!bubbleOnly && <ChevronDown size={14} strokeWidth={2} className="compact-chevron" aria-hidden />}
      </button>
      {open && (
        <div ref={menu} role="menu" aria-label="Choose an agent" className="compact-menu pop-glass">
          {agents.map((a) => (
            <button key={a.id} type="button" role="menuitemradio" aria-checked={a.id === current} className="compact-row" onClick={() => {
              setOpen(false);
              button.current?.focus();
              if (a.id !== current) onPick(a.id);
            }}>
              <Bubble look={look(a)} seed={a.handle} size={22} animate={false} label="" />
              <span className="min-w-0 flex-1 truncate">{a.name}</span>
              {a.id === current && <Check size={15} strokeWidth={2} aria-hidden />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** While a call is on with this chat: what it's doing, how long it's been on, Mute and End. */
export function CallStrip({ call }: { call: CompanionCall }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (call.startedAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [call.startedAt]);
  const seconds = call.startedAt === null ? null : Math.max(0, Math.floor((now - call.startedAt) / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const command = (type: "mute" | "end") => window.wispDesktop?.companion?.command(type);
  return (
    <div className="compact-call" role="group" aria-label="Call">
      <span className="compact-call-line">{callWords(call)}</span>
      {seconds !== null && <span className="compact-call-time">{`${two(Math.floor(seconds / 60))}:${two(seconds % 60)}`}</span>}
      <button type="button" className={cx("compact-btn", call.muted && "is-on")} onClick={() => command("mute")} aria-pressed={call.muted} aria-label={call.muted ? "Unmute" : "Mute"} title={call.muted ? "Unmute" : "Mute"}>
        {call.muted ? <MicOff size={15} strokeWidth={1.8} /> : <Mic size={15} strokeWidth={1.8} />}
      </button>
      <button type="button" className="compact-end" onClick={() => command("end")} aria-label="End call" title="End call">
        <PhoneOff size={14} strokeWidth={1.8} />
      </button>
    </div>
  );
}

/**
 * A compact single-chat window of the desktop app: one chat, the same message list and composer as
 * the main window, under one header with its name (which switches agents), Pin (stay above other
 * apps), Expand (open it in the main window) and Close. A call with this chat shows a line under it.
 * Opened beside what was pointed at (a Mac), it's only the message box until that goes (MessageBox).
 */
export function CompactChat({ route }: { route: Route }) {
  const bridge = window.wispDesktop?.chatWindow;
  const [pinned, setPinned] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [boxed, setBoxed] = useState(!!bridge?.box);
  const boxedNow = useRef(boxed);
  boxedNow.current = boxed;
  const asked = route.view === "chat" && route.channelId ? route : null;
  const lastChat = useRef<ChatRoute | null>(null);
  if (asked) lastChat.current = withoutCall(asked);
  // the chat this window shows: an address it doesn't show here leaves it where it was
  const shown = lastChat.current;
  const channel = useStore((s) => (shown ? s.channels.find((c) => c.id === shown.channelId) : undefined));
  const agents = useStore((s) => s.agents);
  const sendWith = useStore((s) => s.me?.prefs?.sendWith);
  const names = useNames();
  const agentId = channel?.kind === "dm" ? (channel.name.split(":").pop() ?? null) : null;
  const title = agentId ? (names.agent(agentId)?.name ?? "Chat") : (channel?.name ?? "Bubble AI");
  const signal = useCompanionSignal();
  const onCall = shown && signal?.call?.channelId === shown.channelId ? signal.call : null;

  // A request that couldn't open its chat stays here (files and all) so Retry can run it again. It is
  // only ever let go by opening (Retry, or riding along with the next request) or by Dismiss: a newer
  // request takes its files with it, and one failing while another is on its way still says so.
  type Failure = { req: LaunchRequest; reason: string };
  const [failed, showFailed] = useState<Failure | null>(null);
  const failedNow = useRef<Failure | null>(null);
  const setFailed = (f: Failure | null) => {
    failedNow.current = f;
    showFailed(f);
  };
  const latest = useRef(0);
  const live = useRef(true);
  const launch = (arrived: LaunchRequest) => {
    // what reaches the lone box is for the chat it shows now (they may have picked another agent since)
    const here = boxedNow.current ? lastChat.current?.channelId : null;
    const next = here ? { ...arrived, channelId: here, agentId: null, threadId: undefined, route: null } : arrived;
    const held = failedNow.current;
    const req = held ? mergeLaunch(held.req, next) : next;
    const mine = ++latest.current; // only the newest says there's no agent; every failure is kept
    setFailed(null);
    setProblem(null);
    // this window has no microphone: a call it's asked for starts in the main window, and the chat shows here
    const call = req.call && !!bridge?.call;
    runLaunch(call ? { ...req, call: false } : req, (target) => location.replace(href(target))).then(
      (id) => {
        if (call && id) bridge.call!(id);
        else if (live.current && latest.current === mine && !id) setProblem("There's no agent to chat with yet.");
      },
      (e) => {
        if (!live.current) return;
        const other = failedNow.current; // another request that failed meanwhile: both stay, as one
        setFailed({ req: other ? mergeLaunch(other.req, req) : req, reason: failReason(e) });
      },
    );
  };
  const retry = () => {
    const f = failedNow.current;
    if (!f) return;
    setFailed(null);
    launch(f.req);
  };

  // what this window was opened for (an agent's chat, files to attach, a call): taken once, and again when more arrives
  useEffect(() => {
    if (!bridge) return;
    live.current = true;
    const take = () =>
      bridge.take().then(
        (r) => {
          if (!live.current || !r) return;
          setPinned(r.pinned);
          if (r.request) launch(r.request);
        },
        (e) => live.current && setProblem((e as Error).message),
      );
    void take();
    const off = bridge.onPending(() => void take());
    return () => {
      live.current = false;
      off();
    };
  }, [bridge]);

  // opening this chat (or this agent) again brings this window back instead of another
  useEffect(() => {
    if (shown?.channelId) bridge?.identify({ channelId: shown.channelId, agentId });
  }, [bridge, shown?.channelId, agentId]);

  // a link to anything but a chat opens in the main window, and this goes straight back to its chat
  // (replacing, so Back is clean). A call needs the microphone, which only the main window has.
  const handled = useRef<Route | null>(null);
  useEffect(() => {
    const calling = !!asked && (!!asked.call || !!asked.screen);
    const elsewhere = route.view !== "chat";
    const back = lastChat.current;
    if (handled.current === route || !back || !(calling || elsewhere)) return;
    handled.current = route;
    if (elsewhere) bridge?.openRoute?.(location.hash);
    else if (bridge?.call) bridge.call(back.channelId!);
    // older apps can't start it from here: the main window opens on the chat, where Call is a click away
    else bridge?.expand(expandRoute(back));
    location.replace(href(back));
  }, [route]);

  useEffect(() => {
    document.title = title;
  }, [title]);

  const togglePin = () => void bridge?.pin(!pinned).then((on) => on !== null && setPinned(on), () => {});
  // Expand hands the main window what lives only in this window: files still going up (or a message
  // on its way) finish here first, then the replies its composers had picked go along with the address.
  // An upload or send that fails meanwhile keeps the window open, so its error is seen here.
  const [handing, setHanding] = useState(false);
  const handingOff = useRef<(() => void) | null>(null);
  useEffect(() => () => handingOff.current?.(), []);
  const expand = () => {
    const r = shown;
    if (!r?.channelId || !bridge || handingOff.current) return;
    const channelId = r.channelId;
    const errorsBefore = chatHandoff(channelId).errors;
    const go = () => {
      const now = chatHandoff(channelId);
      if (now.busy) return false;
      // what was pointed at is only here, in memory: it goes along
      if (now.errors <= errorsBefore) {
        bridge.expand(expandRoute(r), { replies: now.replies, ...(now.picks?.length ? { picks: now.picks } : {}) });
        // (an older app ignores them: their words are then left where the main window finds them)
        if (bridge.busy) handedDrafts(channelId);
      }
      return true;
    };
    if (go()) return;
    setHanding(true);
    const off = subscribeDrafts(() => {
      if (handingOff.current === stop && go()) stop();
    });
    const stop = () => {
      off();
      handingOff.current = null;
      setHanding(false);
    };
    handingOff.current = stop;
  };

  // However this window is closed, a message on its way (or a file, to the chat or an agent's computer) goes first: the desktop app
  // only puts the window out of sight until then, and brings it back when that failed, its error showing.
  useEffect(() => {
    if (!bridge?.busy) return;
    let was = { busy: false, errors: 0 };
    const say = () => {
      const [drafts, files] = [draftsOut(), filesOut()];
      const now = { busy: drafts.busy || files.busy, errors: drafts.errors + files.errors };
      if (now.busy === was.busy) return;
      // (going with its workspace it stays away: the words are kept on this device)
      bridge.busy!(now.busy, !now.busy && now.errors > was.errors && !isLeaving());
      was = now;
    };
    say();
    const offs = [subscribeDrafts(say), subscribeFilesOut(say), closingWaits()];
    return () => offs.forEach((off) => off());
  }, [bridge]);

  // Escape closes the window unless it's pinned or something on the page used the key. Command (or
  // Control) and Return opens the chat in the main window, unless that's how this person sends and
  // there's something to send (words, things pointed at, or files another app's "Ask Bubble" was chosen for).
  // the lone message box closes on Escape, pinned or not, and has no Command-Return to the main window
  const keys = useRef({ pinned, sendWith, expand, boxed });
  keys.current = { pinned: pinned && !boxed, sendWith, expand, boxed };
  useEffect(() => {
    let taken = false;
    // first, before anything on the page hears it
    const first = (e: KeyboardEvent) => {
      if (e.key === "Escape") taken = somethingOpen();
      if (keys.current.boxed || e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.isComposing || somethingOpen()) return;
      const at = e.target as HTMLElement | null;
      const box = at?.classList?.contains("composer-text") ? (at as HTMLTextAreaElement) : null;
      // another field's own keys, or an agent's screen you have control of
      if (!box && at?.closest?.("input, textarea, [contenteditable], [data-control]")) return;
      if (keys.current.sendWith === "mod-enter" && box && (box.value.trim() || box.closest(".composer-wrap")?.querySelector?.(".pick-chip, .asked-file"))) return;
      e.preventDefault();
      e.stopPropagation();
      keys.current.expand();
    };
    const last = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      const open = taken;
      // once everyone on the page has had it
      setTimeout(() => {
        if (!open && !e.defaultPrevented && !keys.current.pinned) bridge?.close();
      }, 0);
    };
    window.addEventListener("keydown", first, true);
    window.addEventListener("keydown", last);
    return () => {
      window.removeEventListener("keydown", first, true);
      window.removeEventListener("keydown", last);
    };
  }, [bridge]);

  // the lone box goes to another agent with what's in it
  const moveTo = (id: string) => {
    const from = shown?.channelId;
    if (!from) return;
    launchChannel({ agentId: id, channelId: null }).then(
      (to) => {
        if (!to || to === from) return;
        // not while the message, or a file for it, is on its way to the agent it was for
        const wait = moveDraft(from, to);
        if (!wait) {
          setProblem(null);
          return location.replace(href({ view: "chat", channelId: to, threadId: null }));
        }
        if (!live.current) return;
        setProblem(wait);
        const off = subscribeDrafts(() => {
          if (draftsOut(from).busy) return;
          off();
          if (live.current) setProblem((now) => (now === wait ? null : now));
        });
      },
      (e) => live.current && setProblem(`Couldn't open that chat. ${failReason(e)}`.trim()),
    );
  };

  if (boxed)
    return (
      <MessageBox
        chat={shown?.channelId ? { channelId: shown.channelId, threadId: shown.threadId, fresh: shown.fresh } : null}
        agentId={agentId}
        name={title}
        who={<AgentSwitcher bubbleOnly agents={agents} current={agentId ?? (channel ? (chatAgent(channel, agents)?.id ?? null) : null)} name={title} onPick={moveTo} />}
        problem={
          failed ? (
            <div className="compact-failed" role="alert">
              <span className="min-w-0 flex-1">
                Couldn't open this chat.
                {failed.reason && <> {failed.reason}</>}
              </span>
              <button type="button" className="compact-retry" onClick={retry}>
                Retry
              </button>
            </div>
          ) : problem ? (
            <p role="alert" className="px-1 text-sm text-muted">
              {problem}
            </p>
          ) : null
        }
        onPosted={() => {
          setBoxed(false);
          shareDrafts();
          bridge?.unbox?.();
        }}
      />
    );

  const who = channel ? <AgentSwitcher agents={agents} current={agentId} name={title} onPick={(id) => launch({ agentId: id, channelId: null, call: false, files: [] })} /> : undefined;
  const actions = (
    <>
      <button type="button" className={cx("compact-btn", pinned && "is-on")} onClick={togglePin} aria-pressed={pinned} aria-label={pinned ? "Stop keeping on top" : "Keep on top"} title={pinned ? "Stop keeping on top" : "Keep on top"}>
        <Pin size={15} strokeWidth={1.8} fill={pinned ? "currentColor" : "none"} />
      </button>
      <button type="button" className="compact-btn" onClick={expand} disabled={handing || !shown} aria-busy={handing || undefined} aria-label={handing ? "Opening in the main window once files finish uploading" : "Open in the main window"} title={handing ? "Finishing uploads…" : "Open in the main window"}>
        <Maximize2 size={15} strokeWidth={1.8} />
      </button>
    </>
  );

  // called, not rendered as an element: the frame has no hooks, and this keeps its buttons in this tree
  return CompactFrame({
    title,
    who,
    actions,
    children: (
      <>
        {onCall && <CallStrip call={onCall} />}
        {shown?.channelId && <SharingLine channelId={shown.channelId} />}
        {/* a request that failed while this window already shows a chat: said above it, not hidden behind it */}
        {shown && failed && (
          <div className="compact-failed" role="alert">
            <span className="min-w-0 flex-1">
              Couldn't open that chat.
              {failed.reason && <> {failed.reason}</>}
            </span>
            <button type="button" className="compact-retry" onClick={retry}>
              Retry
            </button>
            <button type="button" className="compact-btn" onClick={() => setFailed(null)} aria-label="Dismiss" title="Dismiss">
              <X size={14} strokeWidth={1.8} />
            </button>
          </div>
        )}
        {shown ? (
          <div className="type-chat contents">
            <ChannelView route={shown} />
          </div>
        ) : failed ? (
          <div className="compact-problem">
            <p>
              Couldn't open this chat.
              {failed.reason && <> {failed.reason}</>}
            </p>
            <button type="button" className="compact-retry" onClick={retry}>
              Retry
            </button>
          </div>
        ) : problem ? (
          <p className="m-auto px-6 text-center text-sm text-muted">{problem}</p>
        ) : (
          <Loader />
        )}
      </>
    ),
  });
}
