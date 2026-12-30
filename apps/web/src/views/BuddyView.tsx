import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent as ReactMouseEvent, type PointerEvent } from "react";
import { Phone } from "lucide-react";
import { defaultAppearance } from "@bubble-ai/core/src/appearance.ts";
import { api, connectEvents, getToken } from "../api.ts";
import { buddyNoticeWithRoot, completedTasks, unlessMuted, type BuddyNotice, type BuddyTask } from "../buddy.ts";
import { useCompanionSignal } from "../companion.ts";
import { LOOK, agentFacts, companionLook } from "../companionLook.ts";
import type { BuddySettings } from "../desktop.ts";
import { liveShape } from "../liveShape.ts";
import { href } from "../router.ts";
import { useStore } from "../store.ts";
import { setMode, setTheme, setTextSize, setReduceMotion, THEMES, useMotionReduced } from "../theme.ts";
import { Bubble } from "../components/Bubble.tsx";
import { micCorner } from "../components/BubbleSigns.tsx";
import { withoutReactions } from "../components/bubbleLoop.ts";
import { agentColor, agentVar } from "../components/ui.tsx";
import "./buddy.css";

const desktop = window.wispDesktop?.buddy;
/** What one drop may hold: the same limits as apps/desktop/src/attachments.cjs, which refuses anything over them. */
export const DROP_LIMITS = { files: 20, each: 100 * 1024 * 1024, total: 200 * 1024 * 1024 };
const MB = 1024 * 1024;

/** Decide a drop before any bytes are read: the files to send, or why none are. Empty files are skipped. */
export function checkDrop<T extends { size: number }>(files: T[]): { ok: true; files: T[] } | { ok: false; reason: string } {
  if (files.length > DROP_LIMITS.files) return { ok: false, reason: `Up to ${DROP_LIMITS.files} files at a time.` };
  const sendable = files.filter((f) => f.size > 0);
  if (!sendable.length) return { ok: false, reason: files.length ? "Those files are empty." : "No files to send." };
  if (sendable.some((f) => f.size > DROP_LIMITS.each)) return { ok: false, reason: `Files can be up to ${DROP_LIMITS.each / MB} MB each.` };
  if (sendable.reduce((n, f) => n + f.size, 0) > DROP_LIMITS.total) return { ok: false, reason: `That's too much to drop at once — up to ${DROP_LIMITS.total / MB} MB in all.` };
  return { ok: true, files: sendable };
}

/** A message on the bubble with no chat behind it, so no Open chat, Call or Review. */
type PlainNotice = BuddyNotice & { plain?: true };

/** Held still this long (ms), it listens; a press that moves further than this (px) is a drag. */
const HOLD_MS = 450;
const DRAG_PX = 5;
/** How long a message stays, and an unused bubble waits before it tucks away (ms). */
const NOTICE_MS = 8000;
const TUCK_MS = 8000;
/** How far the bubble rests from the screen's edge (apps/desktop/src/buddy.cjs). */
const EDGE = 14;

export function BuddyView() {
  const agents = useStore((s) => s.agents);
  const connected = useStore((s) => s.connected);
  const approvals = useStore((s) => s.approvals);
  const computers = useStore((s) => s.computers);
  const live = useStore(liveShape);
  const [settings, setSettings] = useState<BuddySettings>({ agentId: null });
  const [notice, setNotice] = useState<PlainNotice | null>(null);
  // the pointer on the message, and on the bubble
  const [hovered, setHovered] = useState(false);
  const [on, setOn] = useState(false);
  const [session, setSession] = useState(getToken);
  // a file is being dragged over the bubble; the bubble is being dragged
  const [dropping, setDropping] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [tucked, setTucked] = useState(false);
  // which way the pointer is from it, while this computer is watched or recorded
  const [toward, setToward] = useState<[number, number] | null>(null);
  const reduced = useMotionReduced();
  const selected = useRef<string | undefined>(undefined);
  const drag = useRef<{ x: number; y: number; moved: boolean; held: boolean } | null>(null);
  const dragged = useRef(false);
  const holding = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ignoring = useRef(true);

  useEffect(() => {
    document.documentElement.classList.add("desk-buddy");
    let active = true;
    const update = (s: BuddySettings) => { if (active) setSettings(s); };
    const unsubscribe = desktop?.onSettings(update);
    void desktop?.settings().then(update);
    const storage = (e: StorageEvent) => {
      if (e.key === "wisp.token" || e.key === null) setSession(getToken());
      // Setters update this renderer's theme state and notify reduced-motion subscribers.
      if (e.key === "wisp.mode" || e.key === null) {
        const v = localStorage.getItem("wisp.mode");
        setMode(v === "light" || v === "dark" ? v : "system");
      }
      if (e.key === "wisp.theme" || e.key === null) {
        const v = localStorage.getItem("wisp.theme");
        setTheme(THEMES.find((t) => t.id === v)?.id ?? "mono");
      }
      if (e.key === "wisp.textSize" || e.key === null) {
        const v = localStorage.getItem("wisp.textSize");
        setTextSize(v === "small" || v === "large" ? v : "default");
      }
      if (e.key === "wisp.motion" || e.key === null) setReduceMotion(localStorage.getItem("wisp.motion") === "reduce");
    };
    window.addEventListener("storage", storage);
    return () => {
      active = false;
      unsubscribe?.();
      window.removeEventListener("storage", storage);
      document.documentElement.classList.remove("desk-buddy");
    };
  }, []);

  useEffect(() => {
    let stopped = false;
    let disconnect: (() => void) | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const seen = new Set<string>();
    const tasks = new Map<string, string>();
    let fetchingTasks = false;
    let tasksDirty = false;
    const show = (n: BuddyNotice) => {
      if (stopped || seen.has(n.id)) return;
      seen.add(n.id);
      if (seen.size > 200) seen.delete(seen.values().next().value!);
      // the small chat in use beside the bubble shows it already, and a card would cover its message box
      if (noRoom.current) return;
      setNotice(n);
    };
    const refreshTasks = async () => {
      tasksDirty = true;
      if (fetchingTasks) return;
      fetchingTasks = true;
      try {
        while (tasksDirty && !stopped) {
          tasksDirty = false;
          const list = await api<BuddyTask[]>("GET", "/api/tasks");
          if (!stopped) completedTasks(list, tasks, useStore.getState().me?.user.id ?? "").forEach(show);
        }
      } catch {} finally { fetchingTasks = false; }
    };
    const start = async () => {
      if (!session || stopped) return;
      try {
        await useStore.getState().load();
        if (stopped) return;
        await refreshTasks();
        if (stopped) return;
        disconnect = connectEvents((e) => {
          if (stopped) return;
          const state = useStore.getState();
          const channels = async () => { await useStore.getState().refreshChannels(); return useStore.getState().channels; };
          void buddyNoticeWithRoot(e, state, selected.current, { ignoreMute: true }).then((next) => unlessMuted(next, e, channels)).then((next) => { if (next) show(next); });
          state.handle(e, false); // the main window owns system notifications and sounds
          // A proactive DM can be the first event for a newly-created channel.
          const channelId = e.type === "message" ? e.message.channelId : e.type === "approval" ? e.approval.channelId : null;
          if (channelId && !state.channels.some((c) => c.id === channelId)) {
            void state.refreshChannels().then(async () => {
              const found = await buddyNoticeWithRoot(e, { ...state, channels: useStore.getState().channels }, selected.current);
              if (found) show(found);
            }, () => {});
          }
          if (e.type === "tasks_changed") void refreshTasks();
        }, (online) => {
          if (stopped) return;
          useStore.getState().setConnected(online);
          if (online) {
            void useStore.getState().load().catch(() => useStore.setState({ connected: false }));
            void refreshTasks();
          }
        });
      } catch {
        if (!stopped) retry = setTimeout(start, 10_000);
      }
    };
    useStore.setState({ connected: false });
    setNotice(null);
    void start();
    return () => { stopped = true; clearTimeout(retry); disconnect?.(); };
  }, [session]);

  const signal = useCompanionSignal();
  // during a call the bubble is the call's agent
  const agent = agents.find((a) => a.id === signal?.call?.agentId) ?? agents.find((a) => a.id === settings.agentId) ?? agents[0];
  selected.current = agent?.id;
  const noRoom = useRef(false);
  noRoom.current = settings.room === false;
  // older apps say only whose bubble it is: 56 px, resting bottom right
  const side = settings.side ?? "right";
  const size = settings.size ?? 56;
  const look = companionLook({
    name: agent?.name ?? "Bubble AI",
    connected,
    ...agentFacts(agent, approvals, computers, live),
    // a call whose agent it can't be isn't its to show
    signal: signal?.call && signal.call.agentId !== agent?.id ? { ...signal, call: null } : signal,
    // until the app says where the pointer is, it looks into the screen
    toward: toward ?? [side === "right" ? -1 : 1, 0],
  });
  const expanded = !!notice && connected && (settings.room !== false || !!notice.plain);
  // nothing going on and nobody near it: it may be see-through, and tuck away
  const unused = (look.state === "idle" || look.state === "paused" || look.state === "offline") && !on && !dragging && !dropping && !expanded;

  useEffect(() => {
    if (!notice || hovered) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice, hovered]);
  useEffect(() => {
    desktop?.expand(expanded);
    if (!expanded) setHovered(false);
  }, [expanded]);
  useEffect(() => {
    setTucked(false);
    if (!settings.tuck || !unused) return;
    const timer = setTimeout(() => setTucked(true), TUCK_MS);
    return () => clearTimeout(timer);
  }, [settings.tuck, unused]);
  // back the moment anything happens, not a render later
  const tuck = tucked && unused && !!settings.tuck;
  useEffect(() => {
    // no chat's reactions play here, so nothing runs while agents work elsewhere
    withoutReactions();
    // this page knows sizes and sides: the app gives it its own window
    desktop?.ready?.();
    return desktop?.onToward?.(setToward);
  }, []);
  useEffect(() => () => clearTimeout(holding.current), []);

  // Electron forwards mousemove while ignoring clicks. Only the bubble and a message take the pointer
  // (buddy.css); the rest of the window lets clicks through to what's underneath.
  useEffect(() => {
    const ignore = (value: boolean) => {
      if (ignoring.current === value) return;
      ignoring.current = value;
      desktop?.ignoreMouse(value);
    };
    const hit = (target: Element | null) => {
      ignore(!target?.closest("[data-buddy-hit]"));
      setHovered(!!target?.closest(".buddy-card") || !!document.activeElement?.closest(".buddy-card"));
      setOn(!!target?.closest(".buddy-face"));
    };
    const move = (e: MouseEvent) => {
      if (drag.current) return;
      hit(document.elementFromPoint(e.clientX, e.clientY));
    };
    const leave = () => { if (!drag.current) hit(null); };
    const unsubscribe = desktop?.onPointer((p) => {
      if (drag.current) return;
      hit(p ? document.elementFromPoint(p.x, p.y) : null);
    });
    window.addEventListener("mousemove", move, { passive: true });
    document.documentElement.addEventListener("mouseleave", leave);
    return () => {
      window.removeEventListener("mousemove", move);
      document.documentElement.removeEventListener("mouseleave", leave);
      unsubscribe?.();
      desktop?.ignoreMouse(true);
      desktop?.drag("end");
    };
  }, []);

  const startDrag = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    dragged.current = false;
    drag.current = { x: e.screenX, y: e.screenY, moved: false, held: false };
    e.currentTarget.setPointerCapture(e.pointerId);
    desktop?.drag("start");
    const companion = window.wispDesktop?.companion;
    // held still, it listens (a Control-click on a Mac is a right-click, not a hold)
    if (!companion || !agent || e.ctrlKey) return;
    holding.current = setTimeout(() => {
      if (!drag.current) return;
      drag.current.held = true;
      companion.talk({ agentId: agent.id });
    }, HOLD_MS);
  };
  const moveDrag = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.held) return;
    if (!d.moved && Math.hypot(e.screenX - d.x, e.screenY - d.y) > DRAG_PX) {
      d.moved = true;
      clearTimeout(holding.current);
      setDragging(true);
    }
    if (d.moved) desktop?.drag("move");
  };
  const endDrag = () => {
    clearTimeout(holding.current);
    // the click after a drag or a hold doesn't count
    dragged.current = !!drag.current && (drag.current.moved || drag.current.held);
    drag.current = null;
    setDragging(false);
    desktop?.drag("end", reduced);
  };
  const open = async () => {
    const dm = useStore.getState().channels.find((c) => c.kind === "dm" && c.name.endsWith(`:${agent?.id}`));
    let route = notice?.route ?? (dm ? href({ view: "chat", channelId: dm.id, threadId: null }) : href({ view: "agents", agentId: agent?.id ?? null }));
    if (!notice && !dm && agent && connected) {
      try {
        const channel = await api<{ id: string }>("POST", `/api/dm/${agent.id}`);
        route = href({ view: "chat", channelId: channel.id, threadId: null });
      } catch {} // still open the agent when its hub is unavailable
    }
    desktop?.open(route);
    setNotice(null);
  };
  // "Call" on a message: talk with whoever said it, without leaving what you're doing
  const call = async (agentId: string) => {
    setNotice(null);
    const companion = window.wispDesktop?.companion;
    if (companion) return companion.talk({ agentId });
    if (!connected) return;
    try {
      const channel = await api<{ id: string }>("POST", `/api/dm/${agentId}`);
      desktop?.open(href({ view: "chat", channelId: channel.id, threadId: null, call: true }));
    } catch {
      setNotice({ id: `call-error:${Date.now()}`, agentId, text: "Couldn't start a call. Open our chat to try again.", mood: "done", route: href({ view: "agents", agentId }) });
    }
  };
  // a right-click: the launcher menu, the same as the menu bar icon's; older apps open the chat
  const menu = (e?: ReactMouseEvent) => {
    e?.preventDefault();
    clearTimeout(holding.current);
    if (desktop?.menu) desktop.menu();
    else void open();
  };
  // a click: the app starts Point and Chat, or opens its small chat; when it needs you, the chat with what it asks.
  // Older apps have neither, and do what a click did before
  const click = () => {
    if (!desktop?.chat) return menu();
    const needs = look.state === "needs";
    // it may have asked somewhere else than in its own chat: a team's, or a thread
    const asked = needs ? Object.values(approvals).filter((a) => a.agentId === agent?.id && a.status === "pending").sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0] : undefined;
    const where = asked && useStore.getState().channels.find((c) => c.id === asked.channelId && (c.joined || c.kind === "dm"));
    if (asked && where && (where.kind !== "dm" || asked.threadId)) return desktop.open(href({ view: "chat", channelId: where.id, threadId: asked.threadId ?? null }));
    desktop.chat(needs);
  };
  // files dragged from another app: the bubble catches them and its agent's chat opens with them attached
  const dragOver = (e: DragEvent) => {
    if (!desktop?.drop || !Array.from(e.dataTransfer.types).includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (ignoring.current) {
      ignoring.current = false;
      desktop.ignoreMouse(false);
    }
    setDropping(true);
  };
  const drop = async (e: DragEvent) => {
    e.preventDefault();
    setDropping(false);
    if (!desktop?.drop) return;
    const dropped = Array.from(e.dataTransfer.files);
    if (!dropped.length) return;
    const say = (id: string, text: string) => { setNotice({ id: `${id}:${Date.now()}`, agentId: selected.current ?? "", text, mood: "waiting", route: "", plain: true }); };
    const checked = checkDrop(dropped);
    if (!checked.ok) return say("drop-refused", checked.reason);
    try {
      desktop.drop(await Promise.all(checked.files.map(async (f) => ({ name: f.name, type: f.type, bytes: await f.arrayBuffer() }))));
    } catch { say("drop-failed", "Couldn't read those files. Try dropping them again."); } // e.g. a file that went away while it was read
  };
  const author = agents.find((a) => a.id === notice?.agentId);
  // its colour is worked out here, so the bubble needs no name of its own: with one it would also
  // play its agent's work over the look
  const painted = { ...(agent?.settings.appearance ?? defaultAppearance(agent?.handle ?? "buddy")), color: agentColor(agent), color2: undefined };

  return (
    <div className="buddy-stage" data-side={side} data-grow={settings.grow ?? "up"} data-clip={settings.tuck && !dragging ? side : undefined} data-dropping={dropping ? "true" : undefined} style={{ "--s": `${size}px` } as CSSProperties} onDragEnter={dragOver} onDragOver={dragOver} onDragLeave={() => setDropping(false)} onDrop={(e) => void drop(e)}>
      {expanded && (
        <div key={notice.id} data-buddy-hit role="group" aria-label={`${author?.name ?? "An agent"} says`} className="buddy-card" style={agentVar(author)} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)} onFocus={() => setHovered(true)} onBlur={() => setHovered(false)}>
          <span className="buddy-author agent-ink">{author?.name ?? "An agent"}</span>
          <span className="buddy-message" role="status">{notice.text}</span>
          {!notice.plain && <span className="buddy-actions">
            <button type="button" className="buddy-action is-main" onClick={() => void open()}>{notice.mood === "waiting" ? "Review" : "Open chat"}</button>
            {author && <button type="button" className="buddy-action" onClick={() => void call(author.id)}><Phone size={13} strokeWidth={1.8} aria-hidden /> Call</button>}
          </span>}
        </div>
      )}
      <button
        type="button"
        data-buddy-hit
        className="buddy-face"
        data-tucked={tuck ? "true" : undefined}
        aria-label={look.words}
        style={{ opacity: unused ? (settings.opacity ?? 1) : 1, "--tuck": `${(side === "right" ? 1 : -1) * (EDGE + 0.4 * size)}px` } as CSSProperties}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={() => { endDrag(); dragged.current = true; }}
        onLostPointerCapture={() => { if (drag.current) endDrag(); }}
        onClickCapture={(e) => { if (dragged.current) { e.preventDefault(); e.stopPropagation(); dragged.current = false; } }}
        onClick={click}
        onContextMenu={menu}
      >
        <Bubble
          look={painted}
          size={size}
          mood={look.state === "offline" ? "away" : look.dots ? "thinking" : "awake"}
          face={look.face}
          // tucked, it looks back into the screen so both eyes stay on it
          pose={tuck ? (side === "right" ? LOOK.left : LOOK.right) : look.pose}
          ring={look.ring}
          dot={look.dot}
          mic={look.mic ? micCorner(side, look.dot, tuck) : null}
          level={signal?.call?.level}
          talking={look.state === "speaking"}
          follow={look.state === "idle" && on && !tuck}
          label=""
        />
      </button>
    </div>
  );
}
