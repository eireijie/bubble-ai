import { useEffect, useState, type ReactNode } from "react";
import { Bell, Check, Loader2, Mic, Monitor, Pencil } from "lucide-react";
import { APPLE_APP_INFO, type AppleApp } from "@bubble-ai/core";
import { AppleIcon } from "../../components/AppleParts.tsx";
import { cx } from "../../components/ui.tsx";
import type { MacPermission, MacPermissions } from "../../desktop.ts";
import { BubbleSlot } from "./Stage.tsx";
import "./devices.css";

/**
 * The first run's device pages (2026-12-06, owner, live walkthrough). Every agent gets its own
 * shared desktop without asking; these pages are only about the computer the person is on:
 *   1. Let the agent use this computer? Its name, what an agent can do on it (each a tiny working
 *      computer), Allow adds it as a computer for agents (and, in the Mac app, asks for the macOS
 *      permissions those need). One page: adding it and allowing it were the same question.
 *   2. A Mac: the Apple apps on it (Messages, Calendar…)
 */

// --- 1. Let the agent use this computer -------------------------------------------------------------------------

const MenuBar = () => (
  <span className="dv-menu">
    <i />
    <i />
    <i />
  </span>
);
const WinBar = () => (
  <span className="dv-wbar">
    <b />
    <b />
    <b />
  </span>
);
const Dock = () => (
  <span className="dv-dock">
    <i />
    <i />
    <i />
    <i />
  </span>
);
const Cursor = ({ className }: { className: string }) => (
  <svg className={cx("dv-cur", className)} viewBox="0 0 14 18" aria-hidden>
    <path d="M1 1l11 9H7l3 6-2 1-3-6-4 4z" fill="#fff" stroke="#111" strokeWidth="1.2" strokeLinejoin="round" />
  </svg>
);

/** Each one a tiny working computer, so it reads at a glance. A 3s loop each. */
const CAN: { id: string; text: string; perm?: MacPermission; demo: ReactNode }[] = [
  {
    id: "see",
    text: "See your screen",
    perm: "screen",
    demo: (
      <span className="dv-screen">
        <MenuBar />
        <span className="dv-win dv-see-win">
          <WinBar />
          <span className="dv-lines">
            <i />
            <i />
            <i />
          </span>
        </span>
        <span className="dv-see-frame" />
        <Dock />
      </span>
    ),
  },
  {
    id: "do",
    text: "Do tasks for you",
    perm: "accessibility",
    demo: (
      <span className="dv-screen">
        <MenuBar />
        <span className="dv-win dv-do-win">
          <WinBar />
          <span className="dv-field">
            <span className="dv-typed">Table for 2, 7pm</span>
          </span>
          <span className="dv-btn">
            <span className="dv-btn-t">Book</span>
            <Check className="dv-btn-ok" size={10} strokeWidth={3} />
          </span>
        </span>
        <Cursor className="dv-do-cur" />
        <Dock />
      </span>
    ),
  },
  {
    id: "files",
    text: "Read and use your files",
    demo: (
      <span className="dv-screen">
        <MenuBar />
        <span className="dv-win dv-files-win">
          <WinBar />
          <span className="dv-icons">
            <i />
            <i className="dv-pick" />
            <i />
            <i />
          </span>
        </span>
        <span className="dv-win dv-doc">
          <WinBar />
          <span className="dv-lines">
            <i />
            <i />
            <i />
            <i />
          </span>
        </span>
        <Cursor className="dv-files-cur" />
        <Dock />
      </span>
    ),
  },
  {
    id: "code",
    text: "Run code",
    demo: (
      <span className="dv-screen">
        <MenuBar />
        <span className="dv-win dv-term">
          <WinBar />
          <span className="dv-tx">
            <span className="dv-cmd">$ npm test</span>
            <span className="dv-out o1">auth.test.ts ✓</span>
            <span className="dv-out o2">chat.test.ts ✓</span>
            <span className="dv-out o3 dv-pass">12 passed</span>
          </span>
        </span>
        <Dock />
      </span>
    ),
  },
];

/** macOS permissions, read live: macOS answers in its own dialog or in System Settings. Mac app only. */
function useMacPermissions(on: boolean) {
  const perms = on && typeof window !== "undefined" && window.wispDesktop?.platform === "darwin" ? window.wispDesktop?.permissions : undefined;
  const [state, setState] = useState<MacPermissions | null>(null);
  useEffect(() => {
    if (!perms) return;
    let live = true;
    const read = () => perms.status().then((s) => live && s && setState(s)).catch(() => {});
    read();
    const t = setInterval(read, 1500);
    window.addEventListener("focus", read);
    return () => {
      live = false;
      clearInterval(t);
      window.removeEventListener("focus", read);
    };
  }, [perms]);
  const ask = async (id: MacPermission) => {
    if (!perms) return;
    await perms.request(id).catch(() => {});
    const s = await perms.status().catch(() => null);
    if (s) setState(s);
  };
  return perms ? { state, ask } : null;
}

const EXTRA: { id: MacPermission; name: string; Icon: typeof Monitor }[] = [
  { id: "microphone", name: "Microphone, for calls", Icon: Mic },
  { id: "notifications", name: "Notifications", Icon: Bell },
];

export function DeviceStep({ name, device, here, onAnswer, busy }: { name: string; device: string; here: boolean; onAnswer: (allow: boolean, deviceName: string) => void; busy?: boolean }) {
  const mac = useMacPermissions(here);
  const [called, setCalled] = useState(device);
  const deviceName = called.trim() || device;
  // one at a time, in turn; pointing at (or clicking) a line shows that one
  const [playing, setPlaying] = useState(0);
  const [held, setHeld] = useState<number | null>(null);
  useEffect(() => {
    if (held !== null) return;
    const t = setInterval(() => setPlaying((i) => (i + 1) % CAN.length), 3000);
    return () => clearInterval(t);
  }, [held]);
  const on = held ?? playing;
  const allowRow = (id: MacPermission, label: ReactNode) => {
    const ok = mac?.state?.statuses[id] === "granted";
    return (
      <button type="button" disabled={ok} onClick={() => void mac?.ask(id)} className={cx("dv-perm", ok && "dv-perm-ok")}>
        {ok ? <Check size={12} strokeWidth={3} aria-hidden /> : null}
        {label}
      </button>
    );
  };
  return (
    <div className="flex w-full max-w-[560px] flex-col items-center">
      {/* one computer on top, showing each thing in turn (four tiles at once felt crowded) */}
      <div className="dv-laptop" aria-hidden>
        <div className="dv-lid">
          <div className="dv-stage">
            <div key={CAN[on].id} className={`dv-tile dv-${CAN[on].id}`}>
              {CAN[on].demo}
            </div>
          </div>
        </div>
        <div className="dv-base" />
      </div>
      <h1 className="ob-title mt-10 text-center">Let {name} use this computer?</h1>
      <div className="group relative mt-4 w-full max-w-[260px] border-b border-line focus-within:border-ink">
        <input
          aria-label="This computer's name"
          value={called}
          onChange={(e) => setCalled(e.target.value)}
          maxLength={60}
          autoComplete="off"
          placeholder={device}
          className="w-full bg-transparent px-7 pb-1 text-center text-[17px]! font-medium leading-7 text-ink outline-none placeholder:text-muted/60"
        />
        <Pencil size={12} aria-hidden className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-faint group-focus-within:text-ink" />
      </div>
      <ul className="mt-6 grid w-full max-w-[420px] grid-cols-2 gap-x-6 gap-y-1" aria-label={`What ${name} can do`}>
        {CAN.map((d, i) => (
          <li key={d.id} className="flex min-h-8 items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => (setPlaying(i), setHeld(null))}
              onMouseEnter={() => setHeld(i)}
              onMouseLeave={() => (setPlaying(i), setHeld(null))}
              className={cx("flex items-center gap-2 text-left text-[14px] outline-none transition-colors duration-200", i === on ? "font-medium text-ink" : "text-muted hover:text-ink")}
            >
              <span aria-hidden className={cx("size-1.5 rounded-full transition-colors duration-200", i === on ? "bg-wisp" : "bg-line2")} />
              {d.text}
            </button>
            {mac && d.perm ? allowRow(d.perm, mac.state?.statuses[d.perm] === "granted" ? "On" : "Allow") : null}
          </li>
        ))}
      </ul>
      {mac ? (
        <div className="mt-3 flex w-full flex-wrap justify-center gap-2">
          {EXTRA.map(({ id, name: n, Icon }) => (
            <span key={id} className="inline-flex items-center gap-2 text-[13px] text-muted">
              <Icon size={14} aria-hidden />
              {allowRow(id, n)}
            </span>
          ))}
        </div>
      ) : null}
      <button type="button" onClick={() => onAnswer(true, deviceName)} disabled={busy} data-testid="ob-device-allow" className="ob-primary mt-7 w-full max-w-[280px]">
        {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
        Allow
      </button>
      <button type="button" onClick={() => onAnswer(false, deviceName)} disabled={busy} data-testid="ob-device-skip" className="mt-3 h-9 px-4 text-[14px] text-muted outline-none hover:text-ink focus-visible:underline">
        Not now
      </button>
    </div>
  );
}

// --- 2. Apple apps on a Mac --------------------------------------------------------------------

/** The Mac's own apps (Location is the iPhone's, so not here). */
export const MAC_APPLE_APPS: AppleApp[] = ["messages", "calendar", "reminders", "contacts"];

export function AppleAppsStep({ name, device, onDone, busy }: { name: string; device: string; onDone: (apps: AppleApp[]) => void; busy?: boolean }) {
  const [on, setOn] = useState<AppleApp[]>(MAC_APPLE_APPS);
  const flip = (a: AppleApp) => setOn((xs) => (xs.includes(a) ? xs.filter((x) => x !== a) : [...xs, a]));
  return (
    <div className="flex w-full max-w-[440px] flex-col items-center">
      <BubbleSlot size={80} />
      <h1 className="ob-title mt-4 text-center">
        Use Apple apps on {device}?
      </h1>
      <ul className="mt-6 flex w-full flex-col gap-2" aria-label="Apple apps">
        {MAC_APPLE_APPS.map((a) => {
          const picked = on.includes(a);
          return (
            <li key={a}>
              <button type="button" role="switch" aria-checked={picked} onClick={() => flip(a)} className="ob-tile flex h-14 w-full items-center gap-3 px-3 text-left">
                <AppleIcon app={a} size={32} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[14.5px] font-medium">{APPLE_APP_INFO[a].name}</span>
                  <span className="block truncate text-[12.5px] text-muted">{APPLE_APP_INFO[a].words}</span>
                </span>
                <span aria-hidden className={cx("grid size-5 shrink-0 place-items-center rounded-full border transition-colors duration-150", picked ? "border-transparent bg-wisp text-white" : "border-line2")}>
                  {picked ? <Check size={12} strokeWidth={3} /> : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <button type="button" onClick={() => onDone(on)} disabled={busy} data-testid="ob-apple-add" className="ob-primary mt-8 w-full max-w-[280px]">
        {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
        {on.length ? `Add for ${name}` : "Continue"}
      </button>
      <button type="button" onClick={() => onDone([])} disabled={busy} data-testid="ob-apple-skip" className="mt-3 h-9 px-4 text-[14px] text-muted outline-none hover:text-ink focus-visible:underline">
        Skip
      </button>
    </div>
  );
}
