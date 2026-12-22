import { useEffect, useState } from "react";
import { CallTyping } from "./CallScreen.tsx";
import { Pill } from "./ask.tsx";
import type { BarCommand, BarState } from "./macWork.ts";
import { WorkBar, barPlaces } from "./WorkPage.tsx";
import "./voice.css";

/**
 * The strip over this Mac's screen while an agent works on it (#/bar, its own small window). It
 * holds no call and isn't signed in to anything: Bubble AI's window sends it what to show, and
 * hears what was pressed. Around the strip, clicks go to whatever is underneath.
 */
export function BarView() {
  const desk = window.wispDesktop?.workBar;
  const [state, setState] = useState<BarState | null>(null);
  const [typing, setTyping] = useState(false);
  const send = (c: BarCommand) => desk?.command(c);
  useEffect(() => desk?.onState(setState), [desk]);
  useEffect(() => {
    // dark over anything on the screen, like macOS's own floating controls. Only this window: the
    // choice of light or dark is kept for all of Bubble AI, so it isn't set here
    document.documentElement.dataset.mode = "dark";
    document.documentElement.classList.add("work-bar");
    let ignoring = true;
    const on = (e: MouseEvent) => {
      const ignore = !(e.target as HTMLElement | null)?.closest?.("section, form, [role=group], [role=menu]");
      if (ignore !== ignoring) desk?.ignoreMouse((ignoring = ignore));
    };
    const leave = () => { if (!ignoring) desk?.ignoreMouse((ignoring = true)); };
    window.addEventListener("mousemove", on);
    document.documentElement.addEventListener("mouseleave", leave);
    return () => { window.removeEventListener("mousemove", on); document.documentElement.removeEventListener("mouseleave", leave); };
  }, [desk]);
  if (!state) return null;
  const { bar, ask } = state;
  return (
    <main className="type-app flex flex-col items-center gap-3 px-6 pt-4">
      <WorkBar bar={bar} place="mac" places={barPlaces(bar.name, true)} onPlace={(p) => p === "own" && send({ type: "own" })} onMute={() => send({ type: "mute" })} typing={typing} onTyping={setTyping} onStop={() => send({ type: "stop" })} onOpen={() => send({ type: "open" })} />
      {typing && <CallTyping name={bar.name} onSend={(text) => { if (!text.trim() || !bar.ready) return false; send({ type: "say", text }); return true; }} onClose={() => setTyping(false)} />}
      {ask && (
        <Pill label={ask.summary}>
          <span className="line-clamp-2 min-w-0 text-[14px] font-medium">{ask.summary}</span>
          {ask.plain ? (
            <>
              {ask.spoken && <span className="shrink-0 text-[13px] text-muted">Say yes, or</span>}
              <button type="button" onClick={() => send({ type: "answer", id: ask.id, yes: true })} className="h-[34px] shrink-0 rounded-full bg-ink px-3.5 text-[14px] font-medium text-app">Allow</button>
              <button type="button" onClick={() => send({ type: "answer", id: ask.id, yes: false })} className="h-[34px] shrink-0 rounded-full border border-line2 px-3.5 text-[14px] font-medium">Not now</button>
            </>
          ) : (
            <button type="button" onClick={() => send({ type: "open" })} className="h-[34px] shrink-0 rounded-full bg-ink px-3.5 text-[14px] font-medium text-app">Open</button>
          )}
        </Pill>
      )}
    </main>
  );
}
