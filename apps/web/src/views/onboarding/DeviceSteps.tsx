import { useEffect, useState, type ReactNode } from "react";
import { Check, Loader2, Pencil } from "lucide-react";
import { APPLE_APP_INFO, type AppleApp } from "@bubble-ai/core";
import { AppleIcon } from "../../components/AppleParts.tsx";
import { cx } from "../../components/ui.tsx";
import type { MacPermission, MacPermissions } from "../../desktop.ts";
import { BubbleSlot } from "./Stage.tsx";
import { CodeDemo, DoDemo, FilesDemo } from "./DeviceDemos.tsx";
import "./devices.css";

/**
 * The first run's device pages (2026-12-06, owner, live walkthrough). Every agent gets its own
 * shared desktop without asking; these pages are only about the computer the person is on:
 *   1. Let the agent use this computer? Its name, what an agent can do on it (shown on a laptop as
 *      the real thing, one at a time), Allow adds it as a computer for agents (and, in the Mac app, asks for the macOS
 *      permissions those need). One page: adding it and allowing it were the same question.
 *   2. In the Mac app, after Allow: macOS's own permissions (Accessibility, the microphone…), live
 *   3. A Mac: the Apple apps on it (Messages, Calendar…)
 */

// --- 1. Let the agent use this computer -------------------------------------------------------------------------

/**
 * What it can do, each shown on the laptop as the real thing (DeviceDemos.tsx). Only what's true here:
 * working in your apps is done together, from the Mac app; code runs here when its AI does.
 */
export const deviceCan = (o: { apps: boolean; code: boolean }): { id: string; text: string; Demo: (p: { name: string }) => ReactNode }[] => [
  ...(o.apps ? [{ id: "do", text: "Work in your apps with you", Demo: DoDemo }] : []),
  { id: "files", text: "Read and use your files", Demo: FilesDemo },
  ...(o.code ? [{ id: "code", text: "Run code", Demo: CodeDemo }] : []),
];

/** macOS permissions, read live: macOS answers in its own dialog or in System Settings. Mac app only. */
export function useMacPermissions(on: boolean) {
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

export function DeviceStep({ name, device, code = false, onAnswer, busy }: { name: string; device: string; /** its AI runs on this computer */ code?: boolean; onAnswer: (allow: boolean, deviceName: string) => void; busy?: boolean }) {
  const [CAN] = useState(() => deviceCan({ apps: typeof window !== "undefined" && !!window.wispDesktop?.work, code }));
  const [called, setCalled] = useState(device);
  const deviceName = called.trim() || device;
  // one at a time, in turn; a dot jumps to that one (and the timer starts over)
  const [on, setOn] = useState(0);
  useEffect(() => {
    if (CAN.length < 2) return;
    const t = setTimeout(() => setOn((i) => (i + 1) % CAN.length), 3500);
    return () => clearTimeout(t);
  }, [on]);
  return (
    <div className="flex w-full max-w-[560px] flex-col items-center">
      {/* one computer on top, showing each thing in turn (four tiles at once felt crowded) */}
      {/* no bubble here (owner, 2026-12-06): the laptop is the picture */}
      <div className="dv-laptop mb-8" aria-hidden>
        <div className="dv-lid">
          <div className="dv-stage">
            <div key={CAN[on].id} className="dv-tile">
              {(() => {
                const { Demo } = CAN[on];
                return <Demo name={name} />;
              })()}
            </div>
          </div>
        </div>
        <div className="dv-base" />
      </div>
      <h1 className="ob-title text-center">Let {name} use this computer?</h1>
      <div className="group relative mt-3 w-full max-w-[260px] border-b border-line focus-within:border-ink">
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
      {/* one quiet line for what the laptop shows, plus dots (owner, 2026-12-06: the four-line list,
          changing on hover, was bothering) */}
      <p key={CAN[on].id} className="dv-cap mt-5 text-center text-[14px] text-muted" aria-live="polite">
        {CAN[on].text}
      </p>
      <span className="mt-2.5 flex items-center gap-1.5" role="group" aria-label={`What ${name} can do`}>
        {CAN.length > 1 && CAN.map((d, i) => (
          <button key={d.id} type="button" aria-label={d.text} aria-current={i === on} onClick={() => setOn(i)} className="grid h-5 place-items-center px-0.5 outline-none">
            <i className={cx("block h-1.5 rounded-full transition-all duration-200", i === on ? "w-4 bg-ink" : "w-1.5 bg-line2")} />
          </button>
        ))}
      </span>
      <button type="button" onClick={() => onAnswer(true, deviceName)} disabled={busy} data-testid="ob-device-allow" className="ob-primary mt-6 w-full max-w-[280px]">
        {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
        Allow
      </button>
      <button type="button" onClick={() => onAnswer(false, deviceName)} disabled={busy} data-testid="ob-device-skip" className="mt-3 h-9 px-4 text-[14px] text-muted outline-none hover:text-ink focus-visible:underline">
        Not now
      </button>
    </div>
  );
}

// --- 2. macOS's own permissions: MacAccess.tsx, one page each ----------------------------------

// --- 3. Apple apps on a Mac --------------------------------------------------------------------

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
      {/* the apps themselves, big, tap to leave one out (owner, 2026-12-06: the list looked ugly) */}
      <ul className="mt-8 grid w-full grid-cols-4 gap-2" aria-label="Apple apps">
        {MAC_APPLE_APPS.map((a) => {
          const picked = on.includes(a);
          return (
            <li key={a}>
              <button type="button" role="switch" aria-checked={picked} onClick={() => flip(a)} className="ap-app group flex w-full flex-col items-center gap-2 rounded-2xl py-2 outline-none focus-visible:bg-ink/[0.05]">
                <span className={cx("relative transition-[opacity,transform,filter] duration-200", picked ? "opacity-100" : "scale-90 opacity-40 grayscale")}>
                  <AppleIcon app={a} size={68} />
                  <span aria-hidden className={cx("absolute -right-1.5 -top-1.5 grid size-6 place-items-center rounded-full border-2 border-panel transition-transform duration-200", picked ? "scale-100 bg-wisp text-white" : "scale-0")}>
                    <Check size={12} strokeWidth={3.2} />
                  </span>
                </span>
                <span className={cx("text-[13.5px] transition-colors duration-200", picked ? "font-medium text-ink" : "text-muted")}>{APPLE_APP_INFO[a].name}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="mt-4 text-center text-[13px] text-muted">Tap one to leave it out.</p>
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
