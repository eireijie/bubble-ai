/**
 * What a view of a computer asks of the app around it. The main window does it itself; the floating
 * window (FloatingComputer.tsx) has no app around it, so it asks the main window through the Mac app.
 */
import type { Agent } from "@bubble-ai/core";
import { askAbout } from "../components/pointing/chat.ts";
import { isCompactWindow, type PickedThing } from "../desktop.ts";
import { launchChannel } from "../desktopLaunch.ts";
import { go, href } from "../router.ts";
import { startCall } from "../voice/live.ts";
import { watchHref } from "../views/computerState.ts";
import { fullHref, openFull, type FullWanted } from "./fullView.ts";

export interface ViewerHost {
  /** its full view, over whatever is open */
  full(what: FullWanted): void;
  /** the computer's own page, for that agent's screen */
  watch(computerId: string, agentId: string | null): void;
  teach(computerId: string, agentId: string): void;
  settings(agentId: string): void;
  /** what was pointed at goes to the chat with that agent */
  ask(picks: PickedThing[], agentId: string | null, typed: string): Promise<void>;
  /** talk with it while you watch: a plain call, with nothing of this computer shared */
  call(agent: Pick<Agent, "id">): Promise<void>;
}

export const appHost: ViewerHost = {
  full: openFull,
  watch: (computerId, agentId) => void (location.hash = watchHref(computerId, agentId)),
  teach: (computerId, agentId) => go({ view: "computers", computerId, teach: agentId }),
  settings: (agentId) => go({ view: "agents", agentId, tab: "computer" }),
  ask: askAbout,
  // the call is the window's, not this view's: it goes on when the view closes, and starting it again is the same call
  async call(agent) {
    const channelId = await launchChannel({ agentId: agent.id, channelId: null });
    if (!channelId) throw new Error("There's no chat to call in yet.");
    startCall({ agentId: agent.id, channelId, mention: false });
  },
};

/** The same from a window with no app around it: `open` shows one of Bubble AI's addresses in the main window. */
export const windowHost = (o: { open(route: string): void; ask: ViewerHost["ask"]; call: ViewerHost["call"] }): ViewerHost => ({
  full: (w) => o.open(fullHref(w.computerId, w.agentId, w.panel)),
  watch: (computerId, agentId) => o.open(watchHref(computerId, agentId)),
  teach: (computerId, agentId) => o.open(href({ view: "computers", computerId, teach: agentId })),
  settings: (agentId) => o.open(href({ view: "agents", agentId, tab: "computer" })),
  ask: o.ask,
  call: o.call,
});

/** In a small chat's window: the main window shows what has no room there, and holds the call. What's pointed at stays in this chat. */
const smallChatHost = windowHost({
  open: (route) => {
    const app = window.wispDesktop?.chatWindow;
    if (app?.openRoute) app.openRoute(route);
    // an older app: the small chat hands on any address that isn't a chat (CompactChat.tsx)
    else location.hash = route;
  },
  ask: askAbout,
  async call(agent) {
    const channelId = await launchChannel({ agentId: agent.id, channelId: null });
    const call = window.wispDesktop?.chatWindow?.call;
    if (!channelId || !call) throw new Error("Start the call from the main window.");
    call(channelId);
  },
});

/** The app around this window's views. */
export const hostHere = (): ViewerHost => (isCompactWindow() ? smallChatHost : appHost);
