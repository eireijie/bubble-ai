/**
 * The page's part in sharing this Mac with an agent, from app start (only in the Mac app). Every chat
 * window sends the work's key with what it says; the main window also follows what the Mac app decides
 * (liveSession.ts) and keeps the words on the bar over the screen (macBar.ts).
 */
import { useEffect } from "react";
import { api, observeEvents, onSignIn, tellHub } from "../api.ts";
import { useStore } from "../store.ts";
import { tab } from "./hubWork.ts";
import { useLive } from "./live.ts";
import { followMac } from "./liveSession.ts";
import { barState, liveShown, liveStarted, macCommand, onHangUp } from "./macBar.ts";
import { followWorkKey, liveBridge, macBridge } from "./macWork.ts";
import { useCallPrefs } from "./prefs.ts";
import { useLiveNote } from "./startLive.tsx";

export function LiveHost({ main }: { main: boolean }) {
  useEffect(() => followWorkKey(), []);
  return main ? <FollowMac /> : null;
}

function FollowMac() {
  useEffect(() => {
    const live = liveBridge();
    if (!live) return;
    const work = macBridge();
    const following = followMac({
      live, work, api, say: tellHub, storage: tab(), observe: observeEvents, connected: onSignIn,
      hungUp: onHangUp, started: liveStarted, shown: liveShown,
    });
    const off = work?.onCommand((c) => macCommand(c, following.session(), following.asked()));
    return () => { off?.(); following.stop(); };
  }, []);
  return <BarWords />;
}

/** The bar's words, sent whenever they change, and afresh for each new session. */
function BarWords() {
  const sharing = useLive((l) => l.sharing);
  // everything the words are made of
  useLive();
  useStore((s) => s.agents);
  useStore((s) => s.live);
  useStore((s) => s.approvals);
  useStore((s) => s.connected);
  useCallPrefs();
  useLiveNote();
  const state = sharing ? barState(sharing) : null;
  const show = state ? JSON.stringify(state) : "";
  useEffect(() => { if (show) macBridge()?.show(JSON.parse(show)); }, [show, sharing?.id]);
  return null;
}
