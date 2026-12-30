/**
 * The page's side of the bar over this Mac while its screen is shared: the words it shows, with or
 * without a call, what its buttons (and the Mac app's keys and menu) ask of the page, and what
 * starting and ending mean here. How far the agent goes, pause, what's shared, point and next are
 * the Mac app's own and never come through here.
 */
import { teamOf } from "@bubble-ai/core";
import { carryWork } from "../api.ts";
import { runActivity } from "../components/ActivityPill.tsx";
import { launchChannel } from "../desktopLaunch.ts";
import { go, parseRoute } from "../router.ts";
import { useStore } from "../store.ts";
import { answerAsk, askFrom, plainAsk } from "./ask.tsx";
import { barLook, lookOf } from "./barLook.ts";
import { INITIAL_CALL } from "./call.ts";
import { callFacts } from "./facts.ts";
import { askIsSpoken, endCall, ofThisCall, startCall, useLive } from "./live.ts";
import type { BarCommand, BarState, LiveNow } from "./macWork.ts";
import { keepWords } from "../drafts.ts";
import { postSaid } from "./outgoing.ts";
import { callPrefs } from "./prefs.ts";
import { liveNote, startLive, useLiveNote } from "./startLive.tsx";

/** Said in their name when they send it off to its own computer. */
export const OWN_WORDS = "Carry on with this on your own computer.";

/** The call that's on, when it's with this session's agent in its chat. */
function callOn(s: LiveNow) {
  const { call } = useLive.getState();
  return call && call.agentId === s.agentId && call.channelId === s.channelId ? call : null;
}
const askOf = (s: LiveNow) => {
  const { approvals, me } = useStore.getState();
  return askFrom(approvals, s.agentId, s.channelId, me?.role, callOn(s) ? useLive.getState() : undefined);
};
/** What it's doing in this very chat: its other sessions there are threads of their own. */
const runOf = (s: LiveNow) => Object.values(useStore.getState().live).filter((r) => r.agentId === s.agentId && r.channelId === s.channelId && !r.threadId).at(-1);

/**
 * What the bar shows: the call's words while there is one, else what the agent is doing in that chat.
 * A note of the page's takes the line while it's fresh: with a call, the window that shows it is hidden.
 */
export function barState(s: LiveNow): BarState | null {
  const { agents, connected } = useStore.getState();
  const agent = agents.find((a) => a.id === s.agentId);
  if (!agent) return null;
  const call = callOn(s);
  const ask = askOf(s);
  const note = useLiveNote.getState().text;
  const asked = ask ? { id: ask.id, summary: ask.summary, plain: plainAsk(ask), spoken: !!call && askIsSpoken(useLive.getState(), ask.id) } : null;
  if (call) {
    const { state: heard, seconds, quiet } = useLive.getState();
    const state = heard ?? INITIAL_CALL;
    const bar = barLook({ agent, state, facts: callFacts({ agent, state, connected, seconds, showActivity: callPrefs().showActivity }), quiet });
    return { bar: note ? { ...bar, line: note } : bar, ask: asked };
  }
  const run = runOf(s);
  const offline = agent.status === "offline";
  return {
    bar: {
      name: agent.name, handle: agent.handle, look: lookOf(agent), mood: offline ? "asleep" : run ? "working" : "awake", talking: false,
      said: "", line: note || (offline ? `${agent.name} is asleep` : run ? `${agent.name} is ${runActivity(run, agents)}` : ""),
      muted: false, ready: false, types: true, offline, level: 0, voice: false, quiet: false,
    },
    ask: asked,
  };
}

/** What an agent does on this Mac, however its app names the tool ("mcp__wisp__mac_do", "wisp.screen_see"). */
const ON_THIS_MAC = /(?<![a-z0-9])(?:mac_(?:look|do)|screen_(?:see|show|clear))(?![a-z0-9])/i;

/**
 * Where "carry on with this" belongs when it leaves this Mac: the session it's working here in (that can be another
 * than the chat's own), else the chat itself while there's something to carry on: they've sent something there
 * (`asked`), work is going, a question waits for them, or an answer is due on the call. Null when there's nothing.
 */
function carryOn(s: LiveNow, asked: boolean): { threadId: string | null } | null {
  const runs = Object.values(useStore.getState().live).filter((r) => r.agentId === s.agentId && r.channelId === s.channelId);
  const here = runs.find((r) => r.threadId && r.tools.some((t) => ON_THIS_MAC.test(t)));
  if (here && !runs.some((r) => !r.threadId)) return { threadId: here.threadId };
  const ask = askOf(s);
  const busy = asked || !!runOf(s) || (!!ask && !ask.threadId) || (!!callOn(s) && !!useLive.getState().state?.waiting);
  return busy ? { threadId: null } : null;
}

/**
 * A button on the bar, or a key or menu item of the Mac app's. `s` is the session it's about (for
 * Stop, the one that just ended); `asked`: they've sent it something since that began.
 */
export function macCommand(c: BarCommand, s: LiveNow | null, asked: boolean): void {
  if (c.type === "live") return void liveFromKeys(c.agentId);
  if (!s) return;
  const call = callOn(s);
  const { controls, quiet } = useLive.getState();
  const mine = call ? controls : null;
  /** As their own message: into the call when it can take it, else into the chat (or a session of it). `theirs`: words they typed. */
  const say = (text: string, { theirs = false, threadId = null }: { theirs?: boolean; threadId?: string | null } = {}) => {
    if (!threadId && mine?.type(text)) return;
    const handle = useStore.getState().agents.find((a) => a.id === s.agentId)?.handle;
    void postSaid({ channelId: s.channelId, agentId: s.agentId, body: s.mention && handle ? `@${handle} ${text}` : text, ...(threadId ? { threadId } : {}) })
      .catch((e: Error) => {
        // the bar has let go of them: they wait in the chat's message box, whichever window shows it
        const kept = theirs && keepWords(s.channelId, text);
        liveNote(`Couldn't send your message${kept ? ", so it's in the chat's message box" : ""}: ${e.message}`);
      });
  };
  if (c.type === "say") return say(c.text.slice(0, 4000), { theirs: true });
  if (c.type === "own") {
    // it sees nothing here from now on, so what's said next goes without this Mac's key or a glance of it
    const on = carryOn(s, asked);
    carryWork(null);
    return on ? say(OWN_WORDS, on) : undefined;
  }
  if (c.type === "mute") return call ? mine?.mute() : startCall({ agentId: s.agentId, channelId: s.channelId, mention: s.mention });
  if (c.type === "speaker") return call ? useLive.setState({ quiet: !quiet }) : undefined;
  if (c.type === "answer") {
    const ask = askOf(s);
    // only the question it was showing
    if (ask?.id === c.id && plainAsk(ask)) void answerAsk(ask, c.yes).then(() => { if (ofThisCall(ask.threadId, useLive.getState())) mine?.answered(); }, () => {});
    return;
  }
  if (c.type === "stop" && call) {
    mine?.stopWork();
    endCall();
    const at = parseRoute(location.hash);
    if (at.view === "chat" && at.call && at.channelId === s.channelId) go({ view: "chat", channelId: s.channelId, threadId: null });
  }
  // "open": the Mac app opens the small chat itself
}

/** Their keys or menu for a live session: with the agent on the call, else the one named, else the bubble's usual one. */
export async function liveFromKeys(agentId?: string) {
  const { call } = useLive.getState();
  const on = call && (!agentId || call.agentId === agentId) ? call : null;
  const channelId = on?.channelId ?? (await launchChannel({ agentId: agentId ?? null, channelId: null }).catch(() => null));
  const { channels, agents } = useStore.getState();
  const channel = channels.find((c) => c.id === channelId);
  const agent = agents.find((a) => a.id === (on?.agentId ?? agentId ?? channel?.name.split(":").pop()));
  if (!channelId || !agent) return liveNote("There's no agent to share with yet.");
  await startLive({ agent, channelId, mention: channel?.kind === "channel", voice: true });
}

/** The agent a chat's call page calls: its own, or a team's lead. */
function calls(channelId: string) {
  const channel = useStore.getState().channels.find((c) => c.id === channelId);
  if (!channel) return undefined;
  return channel.kind === "dm" ? channel.name.split(":").pop() : (teamOf(channel)?.leadId ?? channel.agentIds?.[0]);
}

/**
 * A session the hub took on. One with a call starts it, on the call's page, where what they point at
 * meanwhile waits for the next thing they say.
 */
export function liveStarted(s: LiveNow, note?: string) {
  if (note) liveNote(note);
  if (!s.voice) return;
  startCall({ agentId: s.agentId, channelId: s.channelId, mention: s.mention });
  const at = parseRoute(location.hash);
  if (calls(s.channelId) === s.agentId && !(at.view === "chat" && at.call && at.channelId === s.channelId)) go({ view: "chat", channelId: s.channelId, threadId: null, call: true });
}

export function liveShown(s: LiveNow | null) {
  // its voice was turned off at the bar, which is going with the session
  useLive.setState(s ? { sharing: s } : { sharing: null, quiet: false });
}

/** Each call that ends, or gives way to another. */
export const onHangUp = (fn: (who: { agentId: string; channelId: string }) => void) =>
  useLive.subscribe((s, was) => {
    const c = was.call;
    if (c && (s.call?.agentId !== c.agentId || s.call?.channelId !== c.channelId)) fn(c);
  });
