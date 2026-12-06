import { useEffect, useState, type ReactNode } from "react";
import { Check, Loader2, Pencil } from "lucide-react";
import { APPLE_APP_INFO, type AppleApp } from "@bubble-ai/core";
import { AppleIcon } from "../../components/AppleParts.tsx";
import { cx } from "../../components/ui.tsx";
import type { MacPermission, MacPermissions } from "../../desktop.ts";
import { BubbleSlot } from "./Stage.tsx";
import { CodeDemo, DoDemo, FilesDemo, SeeDemo } from "./DeviceDemos.tsx";
import "./devices.css";

/**
 * The first run's device pages (2026-12-06, owner, live walkthrough). Every agent gets its own
 * shared desktop without asking; these pages are only about the computer the person is on:
 *   1. Let the agent use this computer? Its name, what an agent can do on it (shown on a laptop as
 *      the real thing, one at a time), Allow adds it as a computer for agents (and, in the Mac app, asks for the macOS
 *      permissions those need). One page: adding it and allowing it were the same question.
 *   2. In the Mac app, after Allow: macOS's own permissions (Screen Recording, Accessibility…), live
 *   3. A Mac: the Apple apps on it (Messages, Calendar…)
 */

// --- 1. Let the agent use this computer -------------------------------------------------------------------------

/** What it can do, each shown on the laptop as the real thing (DeviceDemos.tsx). */
const CAN: { id: string; text: string; Demo: (p: { name: string }) => ReactNode }[] = [
  { id: "see", text: "See your screen", Demo: SeeDemo },
  { id: "do", text: "Do tasks for you", Demo: DoDemo },
  { id: "files", text: "Read and use your files", Demo: FilesDemo },
  { id: "code", text: "Run code", Demo: CodeDemo },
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

export function DeviceStep({ name, device, onAnswer, busy }: { name: string; device: string; onAnswer: (allow: boolean, deviceName: string) => void; busy?: boolean }) {
  const [called, setCalled] = useState(device);
  const deviceName = called.trim() || device;
  // one at a time, in turn; pointing at (or clicking) a line shows that one
  const [playing, setPlaying] = useState(0);
  const [held, setHeld] = useState<number | null>(null);
  useEffect(() => {
    if (held !== null) return;
    const t = setInterval(() => setPlaying((i) => (i + 1) % CAN.length), 3500);
    return () => clearInterval(t);
  }, [held]);
  const on = held ?? playing;
  return (
    <div className="flex w-full max-w-[560px] flex-col items-center">
      {/* one computer on top, showing each thing in turn (four tiles at once felt crowded) */}
      <div className="dv-laptop mb-10" aria-hidden>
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
          </li>
        ))}
      </ul>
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

// --- 2. macOS's own permissions (the Mac app) ------------------------------------------------------

const ACCESS: { id: MacPermission; title: string; optional?: boolean }[] = [
  { id: "screen", title: "Screen Recording" },
  { id: "accessibility", title: "Accessibility" },
  { id: "microphone", title: "Microphone", optional: true },
  { id: "notifications", title: "Notifications", optional: true },
];

/**
 * After Allow in the Mac app: a plain checklist of macOS's own permissions (2026-12-06, owner, after
 * an icon list and a drawn System Settings both looked wrong, and a "Turn on" on each line). Clicking a
 * line, or Allow for all of them, asks macOS itself (its prompt, else the real System Settings pane);
 * each line ticks when macOS says yes, live.
 */
export function MacAccessStep({ name, onDone, busy }: { name: string; onDone: () => void; busy?: boolean }) {
  const mac = useMacPermissions(true);
  const granted = (id: MacPermission) => mac?.state?.statuses[id] === "granted";
  const ready = granted("screen") && granted("accessibility");
  const [asking, setAsking] = useState(false);
  const allowAll = async () => {
    setAsking(true);
    for (const { id } of ACCESS) if (!granted(id)) await mac?.ask(id);
    setAsking(false);
  };
  return (
    <div className="flex w-full max-w-[400px] flex-col items-center">
      <BubbleSlot size={80} />
      <h1 className="ob-title mt-4 text-center">Turn these on for {name}</h1>
      <ul className="mt-7 w-full overflow-hidden rounded-xl border border-line" aria-label="macOS permissions">
        {ACCESS.map(({ id, title, optional }) => {
          const ok = granted(id);
          return (
            <li key={id} className="border-line not-first:border-t">
              {/* the whole line asks macOS; it ticks when macOS says yes */}
              <button type="button" role="checkbox" aria-checked={ok} disabled={ok || !mac} onClick={() => void mac?.ask(id)} data-testid={`ob-access-${id}`} className="flex h-13 w-full items-center gap-3 px-4 text-left outline-none transition-colors duration-150 enabled:hover:bg-ink/[0.04] focus-visible:bg-ink/[0.04]">
                <span aria-hidden className={cx("grid size-5 shrink-0 place-items-center rounded-full border transition-colors duration-200", ok ? "border-transparent bg-wisp text-white" : "border-line2")}>
                  {ok ? <Check size={12} strokeWidth={3} /> : null}
                </span>
                <span className={cx("flex-1 text-[15px]", ok ? "text-muted" : "font-medium text-ink")}>
                  {title}
                  {optional ? <span className="ml-2 text-[12.5px] font-normal text-faint">Optional</span> : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {/* Allow asks macOS for each one still off, in turn; once the two it needs are on, Continue */}
      <button type="button" onClick={() => (ready ? onDone() : void allowAll())} disabled={busy || asking} data-testid="ob-access-next" className="ob-primary mt-8 w-full max-w-[280px]">
        {asking ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
        {ready ? "Continue" : "Allow"}
      </button>
      {ready ? null : (
        <button type="button" onClick={onDone} disabled={busy} data-testid="ob-access-skip" className="mt-3 h-9 px-4 text-[14px] text-muted outline-none hover:text-ink focus-visible:underline">
          Skip for now
        </button>
      )}
    </div>
  );
}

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
