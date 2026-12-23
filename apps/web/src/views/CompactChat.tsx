import { useEffect, useRef, useState } from "react";
import { Maximize2, Pin, PinOff, X } from "lucide-react";
import { expandRoute, mergeLaunch, runLaunch } from "../desktopLaunch.ts";
import type { LaunchRequest } from "../desktop.ts";
import { href, type Route } from "../router.ts";
import { useNames, useStore } from "../store.ts";
import { Loader, cx } from "../components/ui.tsx";
import { ChannelView, chatHandoff, subscribeDrafts } from "./ChannelView.tsx";
import "./compact.css";

type ChatRoute = Extract<Route, { view: "chat" }>;

/** The reason a launch failed, when it's short enough to show. */
const failReason = (e: unknown) => {
  const m = e instanceof Error ? e.message.trim() : "";
  return m && m.length <= 100 ? (/[.!?]$/.test(m) ? m : `${m}.`) : "";
};

/**
 * A compact single-chat window of the desktop app: one chat, the same message list and composer as
 * the main window, under a slim header with its name, Pin (stay above other apps), Expand (open it in
 * the main window) and, where the system draws no buttons of its own, Close.
 */
export function CompactChat({ route }: { route: Route }) {
  const bridge = window.wispDesktop?.chatWindow;
  const mac = window.wispDesktop?.platform === "darwin";
  const [pinned, setPinned] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const chat = route.view === "chat" && route.channelId ? route : null;
  const lastChat = useRef<ChatRoute | null>(null);
  if (chat) lastChat.current = chat;
  const channel = useStore((s) => (chat ? s.channels.find((c) => c.id === chat.channelId) : undefined));
  const names = useNames();
  const agentId = channel?.kind === "dm" ? (channel.name.split(":").pop() ?? null) : null;
  const title = agentId ? (names.agent(agentId)?.name ?? "Chat") : (channel?.name ?? "Bubble AI");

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
  const launch = (next: LaunchRequest) => {
    const held = failedNow.current;
    const req = held ? mergeLaunch(held.req, next) : next;
    const mine = ++latest.current; // only the newest says there's no agent; every failure is kept
    setFailed(null);
    setProblem(null);
    runLaunch(req, (target) => location.replace(href(target))).then(
      (id) => { if (live.current && latest.current === mine && !id) setProblem("There's no agent to chat with yet."); },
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
    if (chat?.channelId) bridge?.identify({ channelId: chat.channelId, agentId });
  }, [bridge, chat?.channelId, agentId]);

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
    const r = chat ?? lastChat.current;
    if (!r?.channelId || !bridge || handingOff.current) return;
    const channelId = r.channelId;
    const errorsBefore = chatHandoff(channelId).errors;
    const go = () => {
      const now = chatHandoff(channelId);
      if (now.busy) return false;
      if (now.errors <= errorsBefore) bridge.expand(expandRoute(r), { replies: now.replies });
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

  return (
    <div className="compact-chat h-full flex flex-col bg-panel" data-mac={mac || undefined}>
      <header className="compact-head">
        <span className="compact-title truncate">{title}</span>
        <button type="button" className={cx("compact-btn", pinned && "is-on")} onClick={togglePin} aria-pressed={pinned} aria-label={pinned ? "Unpin: let other windows cover it" : "Pin: keep it above other windows"} title={pinned ? "Unpin" : "Keep on top"}>
          {pinned ? <PinOff size={15} strokeWidth={1.8} /> : <Pin size={15} strokeWidth={1.8} />}
        </button>
        <button type="button" className="compact-btn" onClick={expand} disabled={handing || (!chat && !lastChat.current)} aria-busy={handing || undefined} aria-label={handing ? "Opening in the main window once files finish uploading" : "Open in the main window"} title={handing ? "Finishing uploads…" : "Open in the main window"}>
          <Maximize2 size={15} strokeWidth={1.8} />
        </button>
        {/* the Mac draws its own close button; Windows and Linux windows here have no frame */}
        {!mac && (
          <button type="button" className="compact-btn" onClick={() => bridge?.close()} aria-label="Close" title="Close">
            <X size={16} strokeWidth={1.8} />
          </button>
        )}
      </header>
      <div className="relative flex-1 min-h-0 flex flex-col">
        {/* a request that failed while this window already shows a chat: said above it, not hidden behind it */}
        {chat && failed && (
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
        {chat ? (
          <div className="type-chat contents">
            <ChannelView route={chat} />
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
        ) : lastChat.current ? (
          // a link inside the chat went somewhere only the main window shows
          <div className="m-auto flex flex-col items-center gap-3 text-sm text-muted">
            <span>That opens in the main window.</span>
            <a className="underline" href={href(lastChat.current)}>
              Back to the chat
            </a>
          </div>
        ) : (
          <Loader />
        )}
      </div>
    </div>
  );
}
