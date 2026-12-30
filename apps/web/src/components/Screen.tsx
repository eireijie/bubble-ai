import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { KeyRound, Loader2, MonitorOff, Power, RefreshCw } from "lucide-react";
import type { ComputerAction, RecordedStep } from "@bubble-ai/core";
import { ApiError, api, getToken } from "../api.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { cx } from "./ui.tsx";
import { CodePrompt, screenCode } from "./ScreenCode.tsx";
import type { PickedThing } from "../desktop.ts";
import { askMarks, screenKey } from "../computer/marks.ts";
import { MarksLayer } from "../computer/MarksLayer.tsx";
import { forwardInput } from "./pointing/input.ts";
import { PointingLayer, type Picture } from "./pointing/PointingLayer.tsx";

/**
 * The screen as a still image that refreshes while it's on screen (cards, chat, lists). `quiet`
 * (the Computers page): no words on it, since the tile's status line says them; without a
 * picture it is a dim block.
 */
export function ScreenThumb({ computer, refreshMs = 4000, className, quiet, agentId, onPage }: { computer: ComputerInfo; refreshMs?: number; className?: string; quiet?: boolean; /** that agent's own screen, on the shared computer */ agentId?: string; /** the address of the page in the picture, when the hub says (x-page-url) */ onPage?: (url: string | null) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // the agent's own screen, where agents have their own (otherwise everyone's on the one screen)
  const own = agentId && computer.screens ? agentId : undefined;
  // an agent's screen that isn't up isn't started for a picture
  const idle = !!own && !computer.screens!.includes(own);
  const asleep = !hasScreen(computer) || idle;
  useEffect(() => {
    setUrl(null);
    setFailed(false);
    if (!computer.online || asleep) return;
    let alive = true;
    let current: string | null = null;
    let visible = true;
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
    if (box.current) io.observe(box.current);
    const load = async () => {
      if (!visible || document.visibilityState !== "visible") return;
      try {
        const res = await fetch(`/api/computers/${computer.id}/screen?maxAge=${refreshMs}${own ? `&agent=${encodeURIComponent(own)}` : ""}`, { headers: { authorization: `Bearer ${getToken()}` } });
        if (!res.ok) throw new Error(String(res.status));
        const next = URL.createObjectURL(await res.blob());
        const page = res.headers?.get("x-page-url");
        if (alive) onPage?.(page ? decodeURIComponent(page) : null);
        if (!alive) return URL.revokeObjectURL(next);
        if (current) URL.revokeObjectURL(current);
        current = next;
        setUrl(next);
        setFailed(false);
      } catch {
        if (alive) {
          if (current) URL.revokeObjectURL(current);
          current = null;
          setUrl(null);
          setFailed(true);
        }
      }
    };
    load();
    const t = setInterval(load, refreshMs);
    return () => {
      alive = false;
      clearInterval(t);
      io.disconnect();
      if (current) URL.revokeObjectURL(current);
    };
  }, [computer.id, computer.online, asleep, refreshMs, own]);

  return (
    <div ref={box} className={cx("relative aspect-[16/10] overflow-hidden rounded-xl bg-black grid place-items-center", className)}>
      {url && computer.online && !computer.paused ? (
        <img src={url} alt={`${computer.name}'s screen`} className="absolute inset-0 size-full object-cover object-top" />
      ) : quiet ? (
        <span className="absolute inset-0 bg-panel/45" aria-hidden />
      ) : (
        <span className="text-xs text-white/50 flex items-center gap-1.5">
          {!computer.online ? (
            <>
              <MonitorOff size={14} /> {computer.arriving ? "Connecting…" : "Offline"}
            </>
          ) : computer.paused ? (
            <>
              <MonitorOff size={14} /> Off for agents
            </>
          ) : idle && hasScreen(computer) ? (
            "Not using its screen"
          ) : computer.status === "error" && asleep ? (
            <>
              <MonitorOff size={14} /> Couldn't start
            </>
          ) : computer.kind === "vm" && computer.status === "starting" ? (
            <>
              <Loader2 size={14} className="animate-spin" /> Starting
            </>
          ) : (failed || asleep) && computer.kind === "vm" && computer.status === "stopped" ? (
            <>
              <Power size={14} /> Off · starts when it's needed
            </>
          ) : failed ? (
            computer.code ? (
              <>
                <KeyRound size={14} /> Opens with its {computer.code === "pin" ? "PIN" : "password"}
              </>
            ) : (
              "Screen unavailable"
            )
          ) : (
            <Loader2 size={14} className="animate-spin" />
          )}
        </span>
      )}
    </div>
  );
}

/**
 * Is there a screen to show? Not for a VM that isn't up (off, starting, or it couldn't start), nor
 * a cloud computer that couldn't start: the hub only answers those with an error, so thumbnails
 * don't ask until it changes. A device's own screen is asked anyway: its status clears on its own.
 */
export function hasScreen(c: Pick<ComputerInfo, "kind" | "status">): boolean {
  if (c.kind === "device") return false;
  if (c.kind === "vm") return c.status === "ready";
  return !(c.kind === "orgo" && c.status === "error");
}

/** What a person did on the screen, in screen pixels, while teaching. */
export type ScreenInput = Omit<RecordedStep, "at" | "imageFileId">;

export interface LiveScreenHandle {
  /** the screen right now as a JPEG data URL (at most 1280 wide), for recordings */
  snapshot(): string | null;
  /** report (and, on a screen of pictures, send) what's typed and not yet, now */
  flush(): void;
  /** the screen's size in its own pixels, which ScreenInput's x and y are in */
  size(): { width: number; height: number } | null;
}

/** How the picture is doing. `dropped`: it was there, or should be, and isn't. */
export type PictureState = "connecting" | "live" | "dropped" | "code";

interface Props {
  computer: ComputerInfo;
  /** you have control: mouse and keyboard go to the computer */
  control: boolean;
  /** the page draws its own frame while you're in control */
  noRing?: boolean;
  /** called for each thing you do while in control (teaching a task) */
  onInput?: (i: ScreenInput) => void;
  /** you began typing: called at the first character, without it, before it's reported */
  onTyping?: () => void;
  /** a pointer button went down while you're in control: typing may go somewhere else from here */
  onPress?: () => void;
  /** a small preview (the chat side panel): no minimum height or rounded frame of its own */
  compact?: boolean;
  /** clicking the screen while you don't have control asks for it */
  onTakeControl?: () => void;
  /** you did something while in control (so the hub knows you're still using it) */
  onActivity?: () => void;
  /** each new picture's size, and the page in front in an agent's own window (screens that arrive as pictures only) */
  onFrame?: (f: { width: number; height: number; page?: { url: string; title: string } }) => void;
  /** on the shared computer, this agent's own screen (each agent has one there); otherwise the computer's screen */
  agentId?: string;
  /** you're pointing at things on it: nothing you do reaches the computer, and no control is needed */
  pointing?: boolean;
  /** while pointing: by drawing round or under things, not by clicking them */
  drawing?: boolean;
  /** what was picked while pointing, and what they had begun to type to finish */
  onPicks?: (picks: PickedThing[], typed: string) => void;
  /** pointing is over: Done, Esc, or the screen went away */
  onStopPointing?: () => void;
  /** whether there's a live picture to point at */
  onLiveChange?: (live: boolean) => void;
  /** how the picture is doing, each time that changes; `why` it dropped, when that's known */
  onPicture?: (state: PictureState, why?: string | null) => void;
  /** the screen's size in its own pixels, once known and when it changes */
  onSize?: (size: { width: number; height: number }) => void;
}

/**
 * The computer's screen, live. VMs and cloud computers stream over VNC (noVNC); a device's own
 * screen streams frames through the hub. Input only goes through while you have control.
 */
export const LiveScreen = forwardRef<LiveScreenHandle, Props>(function LiveScreen({ computer, control, noRing, onInput, onTyping, onPress, compact, onTakeControl, onActivity, onFrame, agentId, pointing, drawing, onPicks, onStopPointing, onLiveChange, onPicture, onSize }, ref) {
  const [state, setState] = useState<"connecting" | "live" | "closed" | "error" | "code">("connecting");
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const holder = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const rfb = useRef<any>(null);
  const ws = useRef<WebSocket | null>(null);
  const frameSize = useRef({ width: 0, height: 0 });
  const controlRef = useRef(control);
  const inputRef = useRef(onInput);
  const activityRef = useRef(onActivity);
  const frameRef = useRef(onFrame);
  const typingRef = useRef(onTyping);
  const pressRef = useRef(onPress);
  const flushRef = useRef<() => void>(undefined);
  frameRef.current = onFrame;
  controlRef.current = control;
  inputRef.current = onInput;
  activityRef.current = onActivity;
  typingRef.current = onTyping;
  pressRef.current = onPress;
  const pointingRef = useRef(!!pointing);
  pointingRef.current = !!pointing;
  const stopRef = useRef(onStopPointing);
  stopRef.current = onStopPointing;
  const liveRef = useRef(onLiveChange);
  liveRef.current = onLiveChange;
  const pictureRef = useRef(onPicture);
  pictureRef.current = onPicture;
  const sizeRef = useRef(onSize);
  sizeRef.current = onSize;
  /** the screen's own shape, for a picture that fills the room there is and no more (the mapping counts on that) */
  const [shape, setShape] = useState<{ width: number; height: number } | null>(null);
  const known = useRef<{ width: number; height: number } | null>(null);
  const sized = (size: { width: number; height: number }) => {
    if (!size.width || !size.height || (known.current?.width === size.width && known.current.height === size.height)) return;
    known.current = size;
    setShape(size);
    sizeRef.current?.(size);
  };
  const connected = useStore((s) => s.connected);
  const transport = computer.transport;
  /** whose picture is on the page: a view that has just been given another screen still shows the last one's */
  const screenNow = screenKey(computer.id, agentId);
  const pictureOf = useRef<string | null>(null);
  const shows = state === "live" && pictureOf.current === screenNow;

  /** The picture as it's on the page now, for pointing and for what you do on it. */
  const picture = (): Picture | null => {
    const el = transport === "vnc" ? (holder.current?.querySelector("canvas") ?? null) : img.current;
    if (!el) return null;
    const size = el instanceof HTMLCanvasElement ? { width: el.width, height: el.height } : frameSize.current;
    // both kinds of element are only as large as the picture: the bars around it are outside them
    return { el, box: el.getBoundingClientRect(), size };
  };

  useImperativeHandle(ref, () => ({
    snapshot() {
      const src: HTMLCanvasElement | HTMLImageElement | null = transport === "vnc" ? (holder.current?.querySelector("canvas") ?? null) : img.current;
      if (!src) return null;
      const w = src instanceof HTMLCanvasElement ? src.width : src.naturalWidth;
      const h = src instanceof HTMLCanvasElement ? src.height : src.naturalHeight;
      if (!w || !h) return null;
      const s = Math.min(1, 1280 / w);
      const c = document.createElement("canvas");
      c.width = Math.round(w * s);
      c.height = Math.round(h * s);
      c.getContext("2d")!.drawImage(src, 0, 0, c.width, c.height);
      return c.toDataURL("image/jpeg", 0.7);
    },
    flush: () => flushRef.current?.(),
    size() {
      if (transport !== "vnc") return frameSize.current.width ? { ...frameSize.current } : null;
      const c = holder.current?.querySelector("canvas");
      return c ? { width: c.width, height: c.height } : null;
    },
  }));

  // connect
  useEffect(() => {
    if (!computer.online || computer.paused) {
      setState("closed");
      return;
    }
    let disposed = false;
    const of = screenKey(computer.id, agentId);
    // a screen with a code: ask for it first (once per tab), and the device checks it
    const code = computer.code ? screenCode.get(computer.id) : undefined;
    if (computer.code && !code) {
      setState("code");
      return;
    }
    setState("connecting");
    setError(null);
    (async () => {
      let view: { transport: "vnc" | "frames"; url: string; direct: boolean };
      try {
        view = await api("POST", `/api/computers/${computer.id}/view`, { ...(code ? { code } : {}), ...(agentId ? { agent: agentId } : {}) });
      } catch (e) {
        if (disposed) return;
        if (code && (e as ApiError).status === 403) {
          // wrong (or locked out): ask again, with what the device said
          screenCode.forget(computer.id);
          setState("code");
        } else setState("error");
        setError((e as ApiError).message);
        return;
      }
      if (disposed) return;
      const wsUrl = view.direct ? view.url : `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${view.url}`;
      if (view.transport === "vnc") {
        const { default: RFB } = await import("@novnc/novnc");
        if (disposed || !holder.current) return;
        // no password here: the hub's relay signs in to the screen for us (a cloud computer's password stays on the hub)
        const r = new RFB(holder.current, wsUrl, { wsProtocols: [] });
        r.scaleViewport = true;
        r.resizeSession = false;
        r.viewOnly = !controlRef.current || pointingRef.current;
        r.qualityLevel = 6;
        r.compressionLevel = 2;
        r.background = "#1f1d1b";
        r.focusOnClick = true;
        r.addEventListener("connect", () => !disposed && ((pictureOf.current = of), setState("live")));
        r.addEventListener("disconnect", (e: any) => {
          if (disposed) return;
          setState(e.detail?.clean ? "closed" : "error");
          if (!e.detail?.clean) setError("The connection to the screen dropped.");
        });
        r.addEventListener("credentialsrequired", () => !disposed && (setState("error"), setError("The screen asked for a password Bubble AI doesn't have.")));
        r.addEventListener("securityfailure", (e: any) => !disposed && (setState("error"), setError(`The screen refused the connection: ${e.detail?.reason ?? "security failure"}`)));
        rfb.current = r;
      } else {
        const sock = new WebSocket(wsUrl);
        ws.current = sock;
        sock.onmessage = (m) => {
          let msg: any;
          try {
            msg = JSON.parse(m.data);
          } catch {
            return;
          }
          if (msg.type === "frame" && img.current) {
            img.current.src = `data:image/jpeg;base64,${msg.image}`;
            frameSize.current = { width: msg.width, height: msg.height };
            sized(frameSize.current);
            frameRef.current?.({ width: msg.width, height: msg.height, page: msg.page });
            pictureOf.current = of;
            setState("live");
          } else if (msg.type === "computer") {
            useStore.setState((s) => ({ computers: s.computers.map((c) => (c.id === msg.computer.id ? msg.computer : c)) }));
          } else if (msg.type === "error") setError(msg.message);
        };
        sock.onclose = (e) => !disposed && (setState(e.code === 1000 ? "closed" : "error"), e.code !== 1000 && setError(e.reason || "The connection to the screen dropped."));
      }
    })().catch((e) => {
      if (!disposed) (setState("error"), setError((e as ApiError).message));
    });
    return () => {
      disposed = true;
      try {
        rfb.current?.disconnect();
      } catch {}
      rfb.current = null;
      ws.current?.close();
      ws.current = null;
    };
  }, [computer.id, computer.online, computer.paused, computer.code, transport, attempt, agentId]);

  // what's drawn on it, asked once its picture is up, and again when the app is back after losing the hub
  useEffect(() => {
    if (shows && connected) void askMarks(computer.id, agentId ?? null);
  }, [shows, connected, screenNow]);

  // control toggles input; pointing takes it back
  useEffect(() => {
    if (rfb.current) rfb.current.viewOnly = !control || !!pointing;
  }, [control, pointing, transport]);
  useEffect(() => {
    if (control) rfb.current?.focus();
    if (control && transport === "frames") img.current?.parentElement?.focus();
  }, [control, transport]);

  // what you do: sent to the computer (frames), and reported for teaching (both)
  useEffect(() => {
    const el = transport === "vnc" ? holder.current : img.current?.parentElement;
    if (!el) return;
    const input = forwardInput({
      el,
      win: window,
      frames: transport === "frames",
      picture,
      send: (action: ComputerAction) => void (ws.current?.readyState === 1 && ws.current.send(JSON.stringify({ type: "input", action }))),
      report: (i) => inputRef.current?.(i),
      typing: () => typingRef.current?.(),
      press: () => pressRef.current?.(),
      activity: () => activityRef.current?.(),
      control: () => controlRef.current,
      pointing: () => pointingRef.current,
    });
    flushRef.current = input.flush;
    return input.stop;
  }, [transport, state]);

  useEffect(() => {
    liveRef.current?.(state === "live");
    const dropped = state === "closed" || state === "error";
    pictureRef.current?.(dropped ? "dropped" : state, dropped ? error : null);
  }, [state, error]);
  // a VNC screen says its size only through its canvas, which changes when the screen does
  useEffect(() => {
    if (state !== "live" || transport !== "vnc") return;
    const canvas = holder.current?.querySelector("canvas");
    if (!canvas) return;
    const look = () => sized({ width: canvas.width, height: canvas.height });
    look();
    if (typeof MutationObserver === "undefined") return;
    const watch = new MutationObserver(look);
    watch.observe(canvas, { attributes: true, attributeFilter: ["width", "height"] });
    return () => watch.disconnect();
  }, [state, transport]);
  // the app was away (this computer slept, the network went) and is back: so is the picture, without asking
  const back = useRef<number | null>(null);
  const away = useRef(false);
  useEffect(() => {
    if (!connected) return void (away.current = true);
    if (away.current) back.current = Date.now();
    away.current = false;
    // the screen's own connection can notice a moment later than the app's
    if ((state !== "closed" && state !== "error") || back.current === null || Date.now() - back.current > 15_000) return;
    back.current = null;
    setAttempt((n) => n + 1);
  }, [connected, state]);
  // pointing is about this screen: it ends with nothing when the screen drops, changes or closes
  useEffect(() => {
    if (pointing && state !== "live") stopRef.current?.();
  }, [pointing, state]);
  useEffect(() => () => {
    liveRef.current?.(false);
    if (pointingRef.current) stopRef.current?.();
  }, [computer.id, agentId]);

  return (
    <div
      className={cx("relative size-full overflow-hidden bg-black transition-shadow", !compact && "min-h-64 rounded-2xl", control && !noRing && "ring-[3px] ring-info shadow-[0_0_28px_-4px_var(--info)]", !control && onTakeControl && state === "live" && "cursor-pointer")}
      onPointerDownCapture={(e) => {
        // clicking a live screen you don't control takes control; that click doesn't reach the computer
        if (pointing || control || !onTakeControl || state !== "live" || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        onTakeControl();
      }}
    >
      {transport === "vnc" ? (
        <div ref={holder} className="absolute inset-0" />
      ) : (
        <div tabIndex={control ? 0 : -1} style={{ containerType: "size" }} className={cx("absolute inset-0 grid place-items-center outline-none", control ? "cursor-default" : onTakeControl ? "cursor-pointer" : "cursor-not-allowed")}>
          <img ref={img} alt={`${computer.name}'s screen`} style={shape ? { aspectRatio: `${shape.width} / ${shape.height}`, width: `min(100cqw, 100cqh * ${shape.width / shape.height})` } : undefined} className={cx("max-w-full max-h-full select-none", state !== "live" && "invisible")} draggable={false} />
        </div>
      )}
      {state !== "live" && (
        <div className="absolute inset-0 grid place-items-center text-sm text-white/70 p-6 text-center">
          {state === "code" ? (
            <CodePrompt
              computer={computer}
              error={error}
              onSubmit={(c) => {
                screenCode.set(computer.id, c);
                setAttempt((n) => n + 1);
              }}
            />
          ) : state === "connecting" ? (
            <span className="flex items-center gap-2">
              <Loader2 size={16} className="animate-spin" /> Connecting to {computer.name}…
            </span>
          ) : (
            <div className="space-y-3">
              <MonitorOff size={22} className="mx-auto opacity-70" />
              <p>{!computer.online ? `${computer.name} is offline.` : computer.paused ? `${computer.name} is off for agents.` : (error ?? "Disconnected.")}</p>
              {computer.online && !computer.paused && (
                <button onClick={() => setAttempt((n) => n + 1)} className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 px-3 h-8 hover:bg-white/10">
                  <RefreshCw size={14} /> Reconnect
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {state === "live" && error && transport === "frames" && <div className="absolute left-3 right-3 bottom-3 rounded-lg bg-black/70 text-white text-xs px-3 py-2">{error}</div>}
      {shows && <MarksLayer key={screenNow} computerId={computer.id} screen={agentId ?? null} picture={picture} hidden={pointing} />}
      {pointing && state === "live" && (
        <PointingLayer
          computer={computer}
          agentId={agentId}
          drawing={drawing}
          picture={picture}
          onDone={(picks, typed) => {
            onPicks?.(picks, typed);
            stopRef.current?.();
          }}
          onCancel={() => stopRef.current?.()}
        />
      )}
    </div>
  );
});

/** "Working" with a breathing dot, like a teammate's status. */
export function WorkingBadge({ text = "Working" }: { text?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-[6px] bg-st-working/16 text-st-working px-2 h-6 text-xs font-medium">
      <span className="m-wait size-1.5 rounded-full bg-st-working" aria-hidden /> {text}
    </span>
  );
}
