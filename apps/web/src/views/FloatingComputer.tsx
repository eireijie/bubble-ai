/**
 * An agent's computer floating above other apps (board ComputerFloating), in the window computer-windows.cjs
 * opens: the screen, and under it the bar while the pointer or the keyboard is in the window, while you have
 * control, or while it needs you or something is wrong. There's no app around it, so what it can't do itself
 * (another page, a chat, a call) the main window does, asked through the desktop app.
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Loader2, X } from "lucide-react";
import type { Agent } from "@bubble-ai/core";
import { agentFor } from "../components/pointing/chat.ts";
import { cx } from "../components/ui.tsx";
import { BarNote, ComputerBar, ViewerMenu } from "../computer/ComputerBar.tsx";
import { ComputerScreen } from "../computer/ComputerScreen.tsx";
import { windowHost, type ViewerHost } from "../computer/host.ts";
import { shownElsewhere } from "../computer/useControl.ts";
import { useViewer } from "../computer/useViewer.tsx";
import { launchChannel } from "../desktopLaunch.ts";
import { href, useRoute } from "../router.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { watchedAgent } from "./computerState.ts";
import "./floating-computer.css";

/** The desktop app's side of this window. */
const bridge = () => window.wispDesktop?.computerWindow;

export function FloatingComputer() {
  const route = useRoute();
  const computerId = route.view === "computers" ? route.computerId : null;
  // the address names the agent whose screen it is
  const agentId = watchedAgent(location.hash);
  const guest = useStore((s) => s.me?.role === "guest");
  const computer = useStore((s) => s.computers.find((c) => c.id === computerId));
  const agent = useStore((s) => s.agents.find((a) => a.id === agentId));
  const connected = useStore((s) => s.connected);
  // the computers come after the rest: until they've been asked for, one that isn't there may just not be yet
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!guest) void Promise.resolve(useStore.getState().refreshComputers()).finally(() => setAsked(true));
  }, [guest]);
  // one that was here and has gone was removed
  const was = useRef<string | null>(null);
  if (computer) was.current = computer.id;

  if (guest) return <Words>Guests can't watch computers.</Words>;
  if (!computer) return <Words busy={was.current !== computerId && !(asked && connected)}>This computer was removed.</Words>;
  // on a shared computer the screen is an agent's: never another one in place of it
  if (agentId && !agent && computer.screens) return <Words>That agent was removed.</Words>;
  return <Floating key={`${computer.id}/${agentId ?? ""}`} computer={computer} agent={agent} agentId={agentId} />;
}

/** Nothing to watch: why, in a few words (or that it's on its way), and Close. */
function Words({ children, busy }: { children: ReactNode; busy?: boolean }) {
  useEffect(() => {
    bridge()?.bar(true);
  }, []);
  return (
    <div className="fc-words">
      {busy ? <Loader2 size={20} className="animate-spin" aria-label="Loading" /> : <p role="status">{children}</p>}
      <button type="button" className="cv-pill" onClick={() => bridge()?.close()}>
        Close
      </button>
    </div>
  );
}

function Floating({ computer, agent, agentId }: { computer: ComputerInfo; agent?: Agent; agentId: string | null }) {
  const app = bridge()!;
  const agents = useStore((s) => s.agents);
  // who a chat, or what's pointed at, is for: the agent whose screen this is, else whoever uses the computer
  const askTo = agentId ?? agentFor(computer, agents);
  /** whether you have control, as last drawn */
  const mine = useRef(false);
  const leave = useRef(() => app.close());
  const host = useMemo<ViewerHost>(() => {
    const base = windowHost({
      open: (route) => app.openRoute(route),
      async ask(picks, to, typed) {
        if (!(await app.ask({ agentId: to, picks, text: typed }))) throw new Error("Couldn't open the chat.");
      },
      // the call is the main window's: this page never opens a microphone
      call: async (who) => window.wispDesktop?.companion?.talk({ agentId: who.id }),
    });
    // it closes only once the main window shows the computer, so control goes along
    const over = (id: string) => void shownElsewhere(id, mine.current).then((shown) => shown && leave.current());
    return {
      ...base,
      full(what) {
        over(what.computerId);
        base.full(what);
      },
      // teaching has a bar of its own there, and this window would lie over it
      teach(id, to) {
        over(id);
        base.teach(id, to);
      },
    };
  }, [app]);
  const v = useViewer({ computer, agent, where: "float", host, askTo });
  const { control } = v;
  mine.current = control.mine;

  // closing waits for a file that's on its way; one that didn't get there keeps the window, saying so
  const [closing, setClosing] = useState(false);
  const close = () => (v.sending ? setClosing(true) : app.close());
  leave.current = close;
  useEffect(() => {
    if (!closing || v.sending) return;
    if (v.error) setClosing(false);
    else app.close();
  }, [closing, v.sending, v.error]);
  const said = closing && v.sending ? { ...v, note: "Closes once it's sent" } : v;
  // closed some other way (⌘W): the page stayed for the file, so it goes after it
  useEffect(() => {
    if (!v.sending) return;
    const asked = () => setClosing(true);
    window.addEventListener("beforeunload", asked);
    return () => window.removeEventListener("beforeunload", asked);
  }, [v.sending]);

  const back = async () => {
    const channelId = await launchChannel({ agentId: askTo, channelId: null });
    if (!channelId) throw new Error("There's no chat to go back to yet.");
    const held = mine.current;
    app.openRoute(href({ view: "chat", channelId, threadId: null }));
    // with control, it stays until the chat shows the computer too, so control goes along rather than back
    if (!held || (await shownElsewhere(computer.id, true))) leave.current();
  };

  const [pointer, setPointer] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [dragging, setDragging] = useState(false);
  useEffect(() => app.onPointer(setPointer), []);
  useEffect(() => {
    // the keyboard's focus only: a click leaves none to see
    const focused = (e: FocusEvent) => setKeyboard((e.target as Element).matches(":focus-visible"));
    const left = (e: FocusEvent) => {
      if (!e.relatedTarget) setKeyboard(false);
    };
    document.addEventListener("focusin", focused);
    document.addEventListener("focusout", left);
    return () => {
      document.removeEventListener("focusin", focused);
      document.removeEventListener("focusout", left);
    };
  }, []);

  // it needs you, or says something went wrong or just happened
  const telling = control.mine || control.cutOff || control.went || !!control.by || !!v.words.needs || !!v.moved || !!v.error || !!v.note || !v.state.shows || v.picture === "dropped";
  // only a Mac's window is see-through: elsewhere the bar is always there
  const shown = window.wispDesktop?.platform !== "darwin" || pointer || keyboard || dragging || telling;
  useEffect(() => {
    app.bar(shown);
  }, [shown]);

  /** Pressed on the bar's words: the app moves the window with the pointer until it's let go. */
  const drag = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const words = e.currentTarget;
    words.setPointerCapture(e.pointerId);
    setDragging(true);
    app.drag("start");
    const move = () => app.drag("move");
    const end = () => {
      for (const [type, fn] of heard) words.removeEventListener(type, fn);
      setDragging(false);
      app.drag("end");
    };
    const heard = [["pointermove", move], ["pointerup", end], ["pointercancel", end], ["lostpointercapture", end]] as const;
    for (const [type, fn] of heard) words.addEventListener(type, fn);
  };

  return (
    <div className={cx("fc", shown && "is-shown")} data-testid="floating-computer">
      <div className="fc-screen">
        {/* a press on the picture without control does nothing */}
        <ComputerScreen viewer={v} />
        {/* with control, that corner is the computer's (a browser there has its own close button in it): the bar has them */}
        {!control.mine && (
          <div className="fc-corner">
            <ViewerMenu viewer={v} className="fc-round" />
            <button type="button" className="fc-round" aria-label="Close" title="Close" onClick={close}>
              <X aria-hidden />
            </button>
          </div>
        )}
      </div>
      <ComputerBar
        viewer={v}
        size="small"
        face={24}
        noMore={!control.mine}
        few={control.mine}
        onClose={control.mine ? close : undefined}
        float={{ label: "Back to the chat", on: true, onSelect: () => void back().catch((e) => v.say((e as Error).message)) }}
        full={{ label: "Full screen", onSelect: () => v.host.full({ computerId: computer.id, agentId }) }}
        onWords={drag}
      />
      <BarNote viewer={said} />
    </div>
  );
}
