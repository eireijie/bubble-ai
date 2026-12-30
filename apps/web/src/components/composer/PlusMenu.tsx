/**
 * The + beside the message box: Attach files, Point and Chat, teaching, sharing, the agent's
 * computer, a live session and adding a device (plusMenu.ts says which rows there are and what each
 * can do here). The desktop app's window also takes their keys.
 */
import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { AtSign, Camera, Loader2, Monitor, MonitorSmartphone, MousePointerClick, Paperclip, Plus, ScanEye, ScreenShare, Video, type LucideIcon } from "lucide-react";
import { isTopOverlay } from "../../overlays.ts";
import { go } from "../../router.ts";
import { isCompactWindow, type DesktopSettingsState } from "../../desktop.ts";
import { useStore } from "../../store.ts";
import { startTeaching } from "../../taught/startTeaching.ts";
import { watchBlock, watchHref } from "../../views/computerState.ts";
import { keyCaps } from "../../views/settings/bubbleEverywhere.tsx";
import { Popover, cx, touchFirst } from "../ui.tsx";
import { actingBox, addBox, type BoxKind } from "./openBoxes.ts";
import { MAX_DRAFT_PICKS } from "./pickText.ts";
import { LABELS, chatAgent, desktopOf, keysFor, planFor, rowsFor, shortcutOf, teachWhere, type PlusContext, type PlusId } from "./plusMenu.ts";
import "./picks.css";

const AddDeviceDialog = lazy(() => import("../AddDevice.tsx").then((m) => ({ default: m.AddDeviceDialog })));

const ICONS: Record<PlusId, LucideIcon> = { photos: Camera, attach: Paperclip, point: MousePointerClick, teach: Video, share: ScreenShare, computer: Monitor, live: ScanEye, device: MonitorSmartphone, mention: AtSign };

/** The rows, each with its keys, or in a few words why it can't be done here. */
export function PlusRows({ context, onChoose }: { context: PlusContext; onChoose: (id: PlusId) => void }) {
  return (
    <>
      {rowsFor(context).map((id) => {
        if (id === "line") return <div key="line" role="separator" className="plus-line" />;
        const plan = planFor(id, context);
        const why = "off" in plan ? plan.off : null;
        const Icon = ICONS[id];
        const words = why ?? keysFor(id, context.desktop, context.pointKeys);
        return (
          // still focusable when off, so its reason can be read
          <button key={id} type="button" role="menuitem" tabIndex={-1} data-id={id} aria-disabled={why ? true : undefined} className="plus-row" onClick={() => !why && onChoose(id)}>
            <Icon size={16} strokeWidth={1.8} aria-hidden />
            <span className="plus-label">{LABELS[id]}</span>
            {words && <span className="plus-keys">{words}</span>}
          </button>
        );
      })}
    </>
  );
}

/** Point and Chat's keys as the app says them; "" when it doesn't, or they don't work. */
export function pointKeysOf(state: DesktopSettingsState | null | undefined, mac: boolean): string {
  const point = state?.shortcuts?.list.find((s) => s.name === "point");
  return point?.keys && !point.problem ? keyCaps(point.keys).join(mac ? "" : "+") : "";
}

/** The same, asked when the menu opens and again whenever the app says its settings changed. */
export function usePointKeys(mac: boolean) {
  const [keys, setKeys] = useState("");
  useEffect(() => {
    const settings = window.wispDesktop?.settings;
    if (!settings) return;
    let live = true;
    const read = () => void settings.state().then((s) => live && setKeys(pointKeysOf(s, mac)), () => {});
    read();
    const off = settings.onChange?.(read);
    return () => {
      live = false;
      off?.();
    };
  }, [mac]);
  return keys;
}

/** The open menu: arrows, Home and End move between the rows, Enter picks, Escape and Tab close. */
function Rows({ context, focus, button, close, onOpen, onChoose }: { context: PlusContext; focus: RefObject<PlusId | null>; button: RefObject<HTMLButtonElement | null>; close: () => void; onOpen: () => void; onChoose: (id: PlusId) => void }) {
  const menu = useRef<HTMLDivElement>(null);
  const pointKeys = usePointKeys(!!context.desktop?.mac);
  const rows = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  useEffect(() => {
    onOpen();
    const all = rows();
    (all.find((r) => r.dataset.id === focus.current) ?? all[0])?.focus({ preventScroll: true });
    focus.current = null;
  }, []);
  const keys = (e: KeyboardEvent) => {
    const all = rows();
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return button.current?.focus({ preventScroll: true });
    }
    const to = e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : e.key === "ArrowDown" ? at + 1 : e.key === "ArrowUp" ? (at < 0 ? all.length - 1 : at - 1) : null;
    if (to === null) return;
    e.preventDefault();
    all[(to + all.length) % all.length]?.focus();
  };
  return (
    <div ref={menu} role="menu" aria-label="Add" className="plus-menu" onKeyDown={keys}>
      <PlusRows
        context={{ ...context, pointKeys }}
        onChoose={(id) => {
          close();
          onChoose(id);
        }}
      />
    </div>
  );
}

/** A dialog or a full-screen layer is up: its keys are its own. */
const dialogUp = () => !isTopOverlay(Symbol()) || !!document.querySelector('[aria-modal="true"], [role="alertdialog"]');

/** Why the Mac app can't share this screen now, asked when the box appears and when the menu opens. */
function useLiveWhy() {
  const [why, setWhy] = useState<string | null>(null);
  const ask = () => void window.wispDesktop?.live?.status?.().then((s) => setWhy(s.ok ? null : (s.why ?? "")), () => setWhy(null));
  useEffect(ask, []);
  return [why, ask] as const;
}

export function PlusMenu({ channelId, draftKey, kind, agentId, picked, busy, onAttach, onPhotos, onMention, onPoint, onError }: {
  channelId: string;
  draftKey: string;
  kind: BoxKind;
  agentId?: string;
  /** how many things are pointed at already */
  picked: number;
  /** files are still going up */
  busy: boolean;
  onAttach: () => void;
  onPhotos: () => void;
  onMention: () => void;
  onPoint: () => void;
  onError: (words: string) => void;
}) {
  const channel = useStore((s) => s.channels.find((c) => c.id === channelId));
  const agents = useStore((s) => s.agents);
  const computers = useStore((s) => s.computers);
  const guest = useStore((s) => s.me?.role === "guest");
  const [adding, setAdding] = useState(false);
  const [liveWhy, askLive] = useLiveWhy();
  const button = useRef<HTMLButtonElement>(null);
  const focus = useRef<PlusId | null>(null);

  const desktop = desktopOf(typeof window === "undefined" ? undefined : window.wispDesktop, typeof navigator === "undefined" ? "" : navigator.userAgent);
  const agent = chatAgent(channel, agents, agentId);
  const computer = agent?.computerId ? computers.find((c) => c.id === agent.computerId) : undefined;
  const team = !!channel && channel.kind !== "dm";
  const context: PlusContext = {
    desktop,
    compact: isCompactWindow(),
    phone: !desktop && touchFirst() && !!window.matchMedia?.("(max-width: 767px)").matches,
    team,
    guest,
    agent: !!agent,
    full: picked >= MAX_DRAFT_PICKS,
    computer: agent?.computerId ? { kind: computer?.kind ?? "", usable: !!computer && computer.online && !computer.paused && computer.status !== "error" && !watchBlock(computer) } : null,
    liveWhy,
  };

  const failed = (words: string) => () => onError(words);
  /** Ask the Mac app to share: it asks its person; why not, when it says. */
  const share = (voice: boolean, words: string) =>
    void window.wispDesktop?.live?.start({ channelId, agentId: agent!.id, agentName: agent!.name, voice, ...(team ? { mention: true } : {}) }).then((r) => {
      if (!r) onError(words);
      else if ("why" in r) onError(r.why);
    }, failed(words));
  const run = (id: PlusId) => {
    const plan = planFor(id, context);
    if ("off" in plan) return;
    switch (plan.step) {
      case "attach":
        return onAttach();
      case "photos":
        return onPhotos();
      case "mention":
        return onMention();
      case "point":
        return onPoint();
      case "teach":
        return void startTeaching({ agentId: agent!.id, where: teachWhere(context) });
      case "share":
        return share(false, "Couldn't share your screen.");
      case "live":
        return share(true, "Couldn't start a live session.");
      case "work-page":
        return go({ view: "chat", channelId, threadId: null, call: true, screen: true });
      case "watch":
        return void (location.hash = watchHref(agent!.computerId!, computer?.screens ? agent!.id : undefined));
      case "device":
        return setAdding(true);
    }
  };
  const latest = useRef({ context, run });
  latest.current = { context, run };

  // which boxes are here, for a shortcut to act in one
  useLayoutEffect(() => addBox({ key: draftKey, kind, el: () => button.current?.closest<HTMLElement>(".composer-wrap") ?? null }), [draftKey, kind]);

  useEffect(() => {
    const mac = latest.current.context.desktop?.mac;
    if (!latest.current.context.desktop) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      const id = shortcutOf(e, !!mac);
      if (!id || e.defaultPrevented || dialogUp() || actingBox(document.activeElement)?.key !== draftKey) return;
      e.preventDefault();
      const open = button.current?.getAttribute("aria-expanded") === "true";
      // one that can't be done here opens the menu on it, where the reason is
      if ("off" in planFor(id, latest.current.context)) {
        if (open) return void button.current?.parentElement?.querySelector<HTMLElement>(`[data-id="${id}"]`)?.focus();
        focus.current = id;
        return button.current?.click();
      }
      if (open) button.current?.click();
      latest.current.run(id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [draftKey]);

  return (
    <>
      <Popover
        // 264 in the Mac app, 300 elsewhere (longer keys and reasons); wider only rather than cut a reason
        className={desktop?.mac ? "w-max min-w-[264px]" : "w-max min-w-[300px]"}
        trigger={(open, toggle) => (
          <button ref={button} type="button" data-tour="attach" onClick={toggle} aria-label="Attach" aria-haspopup="menu" aria-expanded={open} title="Attach" className={cx("composer-btn composer-plus m-press", open && "is-open")}>
            {busy ? <Loader2 size={18} className="animate-spin" /> : <Plus size={19} strokeWidth={1.9} />}
          </button>
        )}
      >
        {(close) => <Rows context={context} focus={focus} button={button} close={close} onOpen={askLive} onChoose={run} />}
      </Popover>
      {adding && (
        // the dialog is still this tree's: a file dropped on it mustn't land in the message box
        <div className="contents" onDragOver={(e) => e.stopPropagation()} onDrop={(e) => e.stopPropagation()}>
          <Suspense fallback={null}>
            <AddDeviceDialog onClose={() => setAdding(false)} />
          </Suspense>
        </div>
      )}
    </>
  );
}
