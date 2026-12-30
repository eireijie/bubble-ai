import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { AppWindow, KeyRound, Lock, Plus, X } from "lucide-react";
import type { ScreenContent } from "@bubble-ai/core";
import { defaultAppearance } from "@bubble-ai/core/src/appearance.ts";
import { api } from "../../api.ts";
import { Bubble, type BubbleLook } from "../../components/Bubble.tsx";
import { KitCard, KitRow, Label, Seg, Switch } from "../../components/kit.tsx";
import { cx } from "../../components/ui.tsx";
import type { BubbleSize, DesktopSettingsAction, DesktopSettingsState, ShortcutName } from "../../desktop.ts";
import { usePrefs, useStore } from "../../store.ts";
import { Select } from "./parts.tsx";
import { useDesktopSettings } from "./thisComputer.tsx";

/**
 * Settings › Devices › Bubble on this Mac: what Bubble AI does on this computer, as its desktop app
 * says it (desktop.ts): the floating bubble, "Hey Bubble", the keys that work everywhere, what is never seen, and
 * pictures. Which agents may be sent the screen is the person's own choice, kept on the server. The
 * app decides everything here; an app from before December 2026 says less, and what it says nothing
 * of isn't on the page.
 */

/** What GET and PUT /api/me/screen-content answer (hub screen-content.ts). */
export interface ScreenView {
  value: ScreenContent;
  /** the agents whose model runs on one of this person's computers */
  local: string[];
  /** whether the computer Bubble AI itself runs on is theirs */
  server: "mine" | "elsewhere" | "unknown";
}

/** "⌥⇧Space" and "Alt+Shift+Space", as a cap for each key. */
export function keyCaps(keys: string): string[] {
  // Windows and Linux part keys with "+", which can be a key itself ("Ctrl++")
  const parts = keys.split(/\+(?=.)/);
  if (parts.length > 1) return parts;
  // a Mac writes its modifiers as signs before the key
  const [, signs, key] = /^([⌃⌥⇧⌘]*)(.*)$/su.exec(keys)!;
  return [...signs, ...(key ? [key] : [])];
}

/** The one line under the choice, or null: what "Prefer my computers" does, that no agent can see the screen then, or what "Only my computers" doesn't cover. */
export function screenNote(value: ScreenContent, view: ScreenView | null): string | null {
  if (value === "prefer-local") return "You're told when something leaves your computers.";
  if (value !== "local-only" || !view) return null;
  if (!view.local.length) return "No agent can see your screen then.";
  if (view.server === "elsewhere") return "Bubble's server isn't on your computer, and it keeps what you send.";
  if (view.server === "unknown") return "If Bubble's server isn't on your computer, it keeps what you send.";
  return null;
}

/** Sends a value at once, then the newest at most every `ms`; the last one is never dropped. */
export function paced<T>(send: (value: T) => void, ms = 100): (value: T) => void {
  let next: { value: T } | null = null;
  let resting = false;
  const go = () => {
    resting = !!next;
    if (!next) return;
    const { value } = next;
    next = null;
    send(value);
    setTimeout(go, ms);
  };
  return (value) => {
    next = { value };
    if (!resting) go();
  };
}

/** Stop's row says how far it reaches: it doesn't stop agents working on their own. Only a Mac shares its screen. */
const shortcutNames = (platform: string): [ShortcutName, string][] => [["point", "Point and Chat"], ["chat", "Open chat"], ["live", "Live session"], ["stop", platform === "darwin" ? "Stop sharing and pointing" : "Stop pointing"]];
const SYSTEMS: Record<string, string> = { win32: "Windows", linux: "Linux" };
const CAP = "inline-flex h-[23px] min-w-[26px] items-center justify-center rounded-[6px] px-[7px] font-sans text-[12px] leading-none";
const SLIDER =
  "h-5 w-[180px] max-[440px]:w-[96px] appearance-none bg-transparent outline-none enabled:cursor-pointer " +
  "[&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-[linear-gradient(to_right,var(--ink)_var(--at),var(--kit-off)_var(--at))] " +
  "[&::-webkit-slider-thumb]:-mt-[7px] [&::-webkit-slider-thumb]:size-[18px] [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-[0_0_0_0.5px_rgb(0_0_0/0.2),0_1px_3px_rgb(0_0_0/0.3)] " +
  "[&:focus-visible::-webkit-slider-thumb]:shadow-[0_0_0_2px_var(--panel),0_0_0_4px_var(--ring)]";

/** For a segmented control's box: its words go onto two lines, never cut off, when there's no room. */
const WRAPS =
  "[&_.kit-seg>button]:h-auto [&_.kit-seg>button]:min-h-[30px] [&_.kit-seg>button]:min-w-min [&_.kit-seg>button]:py-1 [&_.kit-seg>button]:leading-4 [&_.kit-seg>button]:whitespace-normal " +
  "max-[440px]:[&_.kit-seg>button]:px-2 pointer-coarse:[&_.kit-seg>button]:min-h-10";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-1.5">
      <Label>{title}</Label>
      {children}
    </section>
  );
}

/** A shortcut's keys on their caps: "None" without, "Press keys" while the app waits for new ones. */
function Keys({ keys, waiting }: { keys: string | null; waiting: boolean }) {
  return (
    <span className="flex shrink-0 gap-[5px]" aria-live="polite">
      {waiting ? (
        // the pop-up mustn't close on the Esc that ends the waiting
        <span data-holds-escape className={cx(CAP, "border border-ring text-ink")}>
          Press keys
        </span>
      ) : keys ? (
        keyCaps(keys).map((k, i) => (
          <kbd key={i} className={cx(CAP, "bg-[var(--kit-glass)] text-muted")}>
            {k}
          </kbd>
        ))
      ) : (
        <span className={cx(CAP, "border border-line text-faint")}>None</span>
      )}
    </span>
  );
}

/** Every row's icon in the same 22px, so the names line up. */
const slot = (icon: ReactNode) => <span className="grid size-[22px] place-items-center">{icon}</span>;
/** An app's own icon, as the computer gave it. */
const appIcon = (src: string | null) => slot(src ? <img src={src} alt="" width={22} height={22} /> : <AppWindow size={18} strokeWidth={1.8} aria-hidden />);

/** The cross at the end of a row; it waits while the app asks its own question. */
function Cross({ label, waiting, onClick }: { label: string; waiting: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} title={label} aria-busy={waiting || undefined} onClick={onClick} className={cx("-mr-1.5 grid size-7 shrink-0 place-items-center rounded-full text-muted outline-none hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring max-md:size-11 pointer-coarse:size-11", waiting && "opacity-45")}>
      <X size={15} strokeWidth={1.8} aria-hidden />
    </button>
  );
}

/** From solid on the left to 40% on the right, with the bubble as it looks at each end. `value` is how see-through, 0 to 60. */
function SeeThrough({ value, look, seed, off, onChange }: { value: number; look: BubbleLook; seed: string; off: boolean; onChange: (value: number) => void }) {
  return (
    <span className={cx("flex shrink-0 items-center gap-2.5 max-[440px]:gap-2", off && "opacity-45")}>
      <Bubble look={look} seed={seed} size={20} animate={false} label="" />
      <input type="range" min={0} max={60} step={5} value={value} disabled={off} onChange={(e) => onChange(Number(e.target.value))} aria-label="See-through" aria-valuetext={`${value}%`} className={SLIDER} style={{ "--at": `${(value / 60) * 100}%` } as CSSProperties} />
      <span className="flex opacity-40">
        <Bubble look={look} seed={seed} size={20} animate={false} label="" />
      </span>
    </span>
  );
}

/**
 * Starting a call by saying "Hey Bubble". Turning it on is the Mac app's own question, so the switch waits for the
 * answer. When a problem can be put right in System Settings, the row's words lead there.
 */
function HeyBubbleRow({ state, onSwitch, onFix }: { state: NonNullable<DesktopSettingsState["heyBubble"]>; onSwitch: (on: boolean) => void; onFix: () => void }) {
  const name = "Listen for “Hey Bubble”";
  const why = state.problem ?? state.note ?? undefined;
  return (
    <KitRow
      label={
        state.fix ? (
          <button type="button" onClick={onFix} className="block w-full rounded-[6px] text-left outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-10">
            {name}
            <span className="block text-[12.5px] leading-[17px] text-st-needs max-md:text-[13.5px]">{why}</span>
          </button>
        ) : (
          name
        )
      }
      sub={state.fix ? undefined : why}
      tone={state.on && state.problem ? "needs" : undefined}
      end={<Switch label={name} on={state.on} disabled={!state.can} onChange={onSwitch} />}
    />
  );
}

/** Which agents may be sent this person's screen: kept on the server, so it holds on every computer of theirs. */
function useScreenContent(on: boolean) {
  const kept = usePrefs().screenContent;
  const [view, setView] = useState<ScreenView | null>(null);
  const [choosing, setChoosing] = useState<ScreenContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  // read again when it was changed from elsewhere (prefs_changed)
  useEffect(() => {
    if (!on) return;
    let live = true;
    api<ScreenView>("GET", "/api/me/screen-content").then((v) => live && setView(v), () => {});
    return () => {
      live = false;
    };
  }, [on, kept]);
  const choose = (value: ScreenContent) => {
    if (choosing || value === kept) return;
    setChoosing(value);
    setError(null);
    api<ScreenView>("PUT", "/api/me/screen-content", { value }).then(
      (v) => {
        setView(v);
        // shown at once here; their other windows and phone hear prefs_changed
        useStore.setState((s) => (s.me ? { me: { ...s.me, prefs: { ...s.me.prefs, screenContent: v.value } } } : s));
        setChoosing(null);
      },
      (e: Error) => {
        setError(e.message);
        setChoosing(null);
      },
    );
  };
  return { value: choosing ?? kept, view, choosing: choosing !== null, error, choose };
}

export function BubbleEverywhere() {
  const { state, act, error } = useDesktopSettings();
  const agents = useStore((s) => s.agents);
  const lead = useStore((s) => s.lead?.lead ?? null);
  const screen = useScreenContent(!!state?.privacy);
  // the control waiting on the app, which may be asking its own question
  const [asking, setAsking] = useState<string | null>(null);
  // how see-through, while it's dragged ahead of what the app says
  const [sliding, setSliding] = useState<number | null>(null);
  const slide = useRef<((see: number) => void) | null>(null);
  slide.current ??= paced((see: number) => void act("bubbleOpacity", (100 - see) / 100).finally(() => setSliding((s) => (s === see ? null : s))));

  // another app may have let go of keys that didn't work
  const checked = useRef(false);
  const hasShortcuts = !!state?.shortcuts;
  useEffect(() => {
    if (!hasShortcuts || checked.current) return;
    checked.current = true;
    void act("checkShortcuts");
  }, [hasShortcuts, act]);

  // the app hears the new keys itself, and keeps them from the page; an Esc that does arrive stops the waiting
  const recording = state?.shortcuts?.recording ?? null;
  useEffect(() => {
    if (!recording) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      void act("recordShortcut", null);
    };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, [recording, act]);
  // leaving the page stops it too
  const waitingForKeys = useRef(recording);
  waitingForKeys.current = recording;
  useEffect(() => () => void (waitingForKeys.current && act("recordShortcut", null)), [act]);

  if (!state) return null;
  const { bubble, shortcuts, privacy, heyBubble } = state;
  const ask = (control: string, ...action: DesktopSettingsAction) => {
    if (asking === control) return;
    setAsking(control);
    void act(...action).finally(() => setAsking((c) => (c === control ? null : c)));
  };
  const off = !bubble.available || !bubble.shown;
  const dim = (words: string) => <span className={off ? "opacity-45" : undefined}>{words}</span>;
  const face = agents.find((a) => a.id === (bubble.agentId ?? lead)) ?? agents[0];
  const look = face ? (face.settings?.appearance ?? defaultAppearance(face.handle)) : defaultAppearance("bubble");
  const seed = face?.handle ?? "bubble";
  const see = sliding ?? Math.round((1 - (bubble.opacity ?? 1)) * 100);
  const note = screenNote(screen.value, screen.view);

  return (
    <div className="space-y-6">
      <Section title="Bubble">
        <KitCard>
          <KitRow
            label="Show"
            // apps before December 2026 only float it once the Desk buddy item is added
            sub={bubble.available ? undefined : bubble.size === undefined ? "Add Desk buddy in the Marketplace first" : "No agents yet"}
            end={<Switch label="Show the bubble" on={bubble.shown} disabled={!bubble.available} onChange={(on) => void act("bubbleShown", on)} />}
          />
          {bubble.agents.length > 1 && (
            <KitRow
              label={dim("Agent")}
              end={
                <Select label="Agent" value={bubble.agentId ?? ""} disabled={off} onChange={(v) => void act("bubbleAgent", v || null)}>
                  <option value="">Lead agent</option>
                  {bubble.agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </Select>
              }
            />
          )}
          {bubble.size !== undefined && (
            <KitRow
              label={dim("Size")}
              end={<Seg label="Size" value={String(bubble.size)} disabled={off} onChange={(v) => void act("bubbleSize", Number(v) as BubbleSize)} options={[["40", "Small"], ["56", "Medium"], ["72", "Large"]]} />}
            />
          )}
          {bubble.opacity !== undefined && (
            <KitRow
              label={dim("See-through")}
              end={
                <SeeThrough
                  value={see}
                  look={look}
                  seed={seed}
                  off={off}
                  onChange={(v) => {
                    setSliding(v);
                    slide.current!(v);
                  }}
                />
              }
            />
          )}
          {bubble.tuck !== undefined && <KitRow label={dim("Tuck away")} end={<Switch label="Tuck away" on={bubble.tuck} disabled={off} onChange={(on) => void act("bubbleTuck", on)} />} />}
          {heyBubble && <HeyBubbleRow state={heyBubble} onSwitch={(on) => ask("hey", "heyBubble", on)} onFix={() => void act("fixHeyBubble")} />}
          {heyBubble?.on && <KitRow label="Listen while other apps play sound" end={<Switch label="Listen while other apps play sound" on={heyBubble.overSound} onChange={(on) => ask("heySound", "heyBubbleOverSound", on)} />} />}
          {bubble.overFullscreen !== null && <KitRow label={dim("Over full-screen apps")} end={<Switch label="Over full-screen apps" on={bubble.overFullscreen} disabled={off} onChange={(on) => void act("bubbleOverFullscreen", on)} />} />}
        </KitCard>
      </Section>

      {shortcuts && (
        <Section title="Shortcuts">
          <KitCard>
            {shortcutNames(state.platform).map(([name, label]) => {
              const shortcut = shortcuts.list.find((s) => s.name === name);
              if (!shortcut) return null;
              const waiting = recording === name;
              return <KitRow key={name} label={label} sub={shortcut.problem ?? shortcut.note ?? undefined} tone={shortcut.problem ? "needs" : undefined} onClick={() => void act("recordShortcut", waiting ? null : name)} end={<Keys keys={shortcut.keys} waiting={waiting} />} />;
            })}
          </KitCard>
        </Section>
      )}

      {privacy && (
        <Section title="Never seen">
          <KitCard>
            {privacy.apps === null ? (
              <KitRow label={<span className="text-muted">{`Not on ${SYSTEMS[state.platform] ?? "this computer"} yet`}</span>} />
            ) : (
              <>
                <KitRow
                  icon={slot(<KeyRound size={18} strokeWidth={1.8} aria-hidden />)}
                  label="Passwords"
                  end={
                    <>
                      <span className="sr-only">Always private</span>
                      <Lock size={16} strokeWidth={1.8} className="shrink-0 text-faint" aria-hidden />
                    </>
                  }
                />
                {privacy.apps.map((app) => (
                  <KitRow key={app.id} icon={appIcon(app.icon)} label={app.name} end={<Cross label={`Let agents see ${app.name}`} waiting={asking === app.id} onClick={() => ask(app.id, "removePrivateApp", app.id)} />} />
                ))}
                <KitRow icon={slot(<Plus size={18} strokeWidth={1.8} aria-hidden />)} label="Add app" end={null} onClick={() => ask("add", "addPrivateApp")} />
              </>
            )}
          </KitCard>
        </Section>
      )}

      {!!privacy?.allowed?.length && (
        <Section title="Always allowed">
          <KitCard>
            {privacy.allowed.map((a) => (
              <KitRow key={a.id} icon={appIcon(a.icon)} label={`${a.agent} in ${a.app}`} end={<Cross label={`Stop always allowing ${a.agent} in ${a.app}`} waiting={asking === a.id} onClick={() => ask(a.id, "removeAllowed", a.id)} />} />
            ))}
          </KitCard>
        </Section>
      )}

      {privacy && (
        <Section title="Pictures">
          <KitCard>
            {/* going back to pictures is the app's own question; the row waits for the answer without losing focus */}
            <div className={cx("kit-row", asking === "pictures" && "opacity-60")} aria-busy={asking === "pictures" || undefined}>
              <div className={cx("min-w-0 flex-1", WRAPS)}>
                <Seg fill label="Pictures" value={privacy.pictures} onChange={(v) => v !== privacy.pictures && ask("pictures", "pictures", v)} options={[["send", "Send pictures"], ["words", "Words only"]]} />
              </div>
            </div>
            <div className={cx("kit-row flex-wrap", screen.choosing && "opacity-60")} aria-busy={screen.choosing || undefined}>
              <span className="flex-[1_0_auto] text-[14px] leading-5 max-md:text-[16px]">Screen content</span>
              {/* under the words when it doesn't fit beside them, and its choices on two lines when even that is too narrow */}
              <div className={cx("max-w-full", WRAPS)}>
                <Seg label="Screen content" value={screen.value} onChange={screen.choose} options={[["any", "Any agent"], ["prefer-local", "Prefer my computers"], ["local-only", "Only my computers"]]} />
              </div>
            </div>
          </KitCard>
          {note && <p className="px-1 text-[12.5px] leading-[17px] text-faint">{note}</p>}
          {screen.error && (
            <p role="alert" className="px-1 text-[13px] text-bad">
              {screen.error}
            </p>
          )}
        </Section>
      )}

      {privacy && (
        <KitCard>
          <KitRow label="What Bubble saw and did" onClick={() => void act("openSeen")} />
        </KitCard>
      )}
      {error && (
        <p role="alert" className="px-1 text-[13px] text-bad">
          {error}
        </p>
      )}
    </div>
  );
}
