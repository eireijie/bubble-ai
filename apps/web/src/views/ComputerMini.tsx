import { useEffect, useRef, useState, type RefObject } from "react";
import { useStore, type ComputerInfo } from "../store.ts";
import { ScreenThumb } from "../components/Screen.tsx";
import { BarNote, ComputerBar } from "../computer/ComputerBar.tsx";
import { ComputerScreen } from "../computer/ComputerScreen.tsx";
import { useFloat } from "../computer/float.ts";
import { liveOne, type Card } from "../computer/liveOne.ts";
import { useWindowVisible } from "../seen.ts";
import { useElsewhere } from "../computer/useControl.ts";
import { useViewer, type Viewer } from "../computer/useViewer.tsx";
import { useComputerState } from "./computerState.ts";
import "../components/ComputerCard.css";

/** Each card in the page: where it is, and how lately you asked it for something (0: you aren't holding it). */
const cards = new WeakMap<Card, { box: RefObject<HTMLElement | null>; rank(): number }>();
let asks = 0;

/**
 * Whether this card's picture is live: one at a time among all the chat's cards (liveOne.ts). `wants`: it's
 * in view and worth watching. `held`: you have control of it or are pointing, which comes first. `ask`: you
 * just pressed it for one of those, so it comes before anything else you hold.
 */
function useLiveCard(box: RefObject<HTMLElement | null>, wants: boolean, held: boolean) {
  const [live, setLive] = useState(false);
  const now = useRef({ wants, held, asked: 0 });
  now.current = { wants, held, asked: now.current.asked };
  useEffect(() => {
    const rank = () => (now.current.held ? now.current.asked : 0);
    const card: Card = {
      here: () => !!box.current,
      wants: () => now.current.wants,
      held: () => now.current.held,
      after(other) {
        const o = cards.get(other)!;
        if (rank() !== o.rank()) return rank() > o.rank();
        const [there, here] = [o.box.current, box.current];
        return !!there && !!here && !!(there.compareDocumentPosition(here) & Node.DOCUMENT_POSITION_FOLLOWING);
      },
      live: setLive,
    };
    cards.set(card, { box, rank });
    return liveOne.add(card);
  }, []);
  useEffect(() => liveOne.changed(), [wants, held]);
  return {
    live,
    ask() {
      now.current.asked = ++asks;
      liveOne.changed();
    },
  };
}

/** Whether it's scrolled into view. */
function useInView(box: RefObject<HTMLElement | null>): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const io = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(([e]) => setInView(e.isIntersecting));
    if (box.current) io?.observe(box.current);
    return () => io?.disconnect();
  }, []);
  return inView;
}

/**
 * The card for an agent's computer in a chat (board "ComputerInChat"): its screen, live while the agent
 * uses it, over the one bar. With `request` the agent asked for a hand; once it was handed back the card
 * says so. With `agentId` on the shared computer, that agent's screen. It stays on this computer.
 */
export function ComputerMini({ computer, request, agentId }: { computer: ComputerInfo; request?: string; agentId?: string }) {
  const agent = useStore((s) => s.agents.find((a) => a.id === agentId));
  const box = useRef<HTMLElement>(null);
  const inView = useInView(box);
  const onScreen = useWindowVisible() && inView;
  const v = useViewer({ computer, agent, where: "chat", request, inView });
  const float = useFloat(v);
  const { working } = useComputerState(computer);
  const elsewhere = useElsewhere(computer.id);
  // Point was pressed on a still
  const [wantPoint, setWantPoint] = useState(false);
  const { mine } = v.control;
  // you have control on every card of that computer, wherever you took it: only one you can see, with no bigger view
  // of it somewhere else, has the picture for that
  const watched = onScreen && v.state.shows && !elsewhere;
  const card = useLiveCard(box, watched && working, (watched && mine) || v.pointing || wantPoint);
  const picture = card.live && v.picture === "live";

  // what the picture said before it was put away isn't how it is now
  useEffect(() => {
    if (!card.live) v.onPicture("connecting");
  }, [card.live]);
  // pointing starts once the picture is there; if it can't come, the card says why
  useEffect(() => {
    if (!wantPoint) return;
    if (picture) v.point(true);
    else if (v.state.shows && v.picture !== "dropped") return;
    else if (v.state.shows) v.fail(`Couldn't show its screen. ${v.why ?? ""}`.trim());
    setWantPoint(false);
  }, [wantPoint, picture, v.picture, v.why, v.state.shows]);

  const open = () => v.host.full({ computerId: computer.id, agentId: agentId ?? null });
  const bar: Viewer = { ...v, control: { ...v.control, take: () => (card.ask(), v.control.take()) } };

  return (
    <section ref={box} className="cc" aria-label={`${v.whose}: ${v.words.title}`}>
      {v.state.shows && (
        <div className="cc-screen">
          <ScreenThumb computer={computer} refreshMs={3000} agentId={v.screenOf} quiet className="cc-still" />
          {card.live && (
            <div className="cc-live" style={{ visibility: picture ? "visible" : "hidden" }}>
              <ComputerScreen viewer={v} />
            </div>
          )}
          {/* a press is the computer's only on a live picture you control or point at; any other opens it full and the computer gets
              nothing ("Full screen" is the one for keyboards) */}
          {!(mine && card.live) && !v.pointing && <button type="button" className="cc-open" tabIndex={-1} aria-hidden onClick={open} />}
        </div>
      )}
      <ComputerBar viewer={bar} float={float} full={{ label: "Full screen", onSelect: open }} alone={!v.state.shows} onPoint={picture ? undefined : () => (card.ask(), setWantPoint(true))} />
      <BarNote viewer={v} />
    </section>
  );
}
