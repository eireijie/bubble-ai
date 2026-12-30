/**
 * Following the Mac app: what it decides about sharing this Mac reaches the hub (whose key goes back
 * to the Mac app), the agent's steps are carried to it and the answers back, and when it's over the
 * hub hears. The Mac app decides everything; this only carries, and asks it to pause or stop when the
 * hub says less is allowed. No React: LiveHost.tsx runs one, in the main window only.
 */
import type { ClientEvent, Message } from "@bubble-ai/core";
import { endLeftOver, HubWork, type HubDeps } from "./hubWork.ts";
import { CANT_DO, actOn, hubNews, STILL_MS, type LiveBridge, type LiveNow, type MacBridge } from "./macWork.ts";

/** The hub saying no (410: it ended this work itself), rather than not being reached. */
const REFUSED = new Set([400, 403, 404, 409, 410]);
const UNREACHED = "Couldn't reach your Bubble AI.";

export interface FollowDeps extends HubDeps {
  live: Pick<LiveBridge, "state" | "onState" | "attach" | "pause" | "stop">;
  work?: Pick<MacBridge, "act" | "marks" | "onOver" | "withdraw">;
  observe(fn: (e: ClientEvent) => void): () => void;
  /** the live connection came back */
  connected(fn: () => void): () => void;
  /** a call ended: hanging up ends a session that had one */
  hungUp(fn: (who: { agentId: string; channelId: string }) => void): () => void;
  /** the hub took it on; `note`: a few words for the person, said once */
  started(now: LiveNow, note?: string): void;
  /** the Mac app's latest word on it, or null once it's over */
  shown(now: LiveNow | null): void;
}

interface Session {
  now: LiveNow;
  work: HubWork | null;
  /** what the hub was last told */
  sent: string;
  keep?: ReturnType<typeof setInterval>;
  /** the hub took it once */
  taken: boolean;
  refused: boolean;
  /** they've sent something in its chat since it began */
  asked: boolean;
  /** the apps it worked in, for the hub's line in the chat */
  apps: string[];
}

/** Said in the chat itself: another session of it isn't about what's shared here. */
const theirs = (m: Message, channelId: string) => m.channelId === channelId && !m.threadId && m.author.kind === "user" && m.author.id !== "system";

export function followMac(d: FollowDeps) {
  let cur: Session | null = null;
  let last: Session | null = null;
  /** the Mac app's session ids only grow, so a late word on one that's over is ignored */
  let newest = 0;
  let stopped = false;
  const ready = endLeftOver(d);

  const endHub = (s: Session) => {
    clearInterval(s.keep);
    s.keep = undefined;
    s.work?.end(s.apps);
    s.work = null;
    s.sent = "";
  };
  const over = () => {
    const s = cur;
    if (!s) return;
    cur = null;
    last = s;
    endHub(s);
    d.shown(null);
  };

  const workFor = (s: Session): HubWork => {
    const work: HubWork = new HubWork({ ...d, ready }, {
      took(r, renamed) {
        if (s.work !== work) return;
        // the Mac app hands the key to our other pages, and this one hears it from there
        if (renamed && work.name) d.live.attach(s.now.id, work.name);
        if (s.taken) return;
        s.taken = true;
        d.started(s.now, r.note);
      },
      failed(e) {
        if (s.work !== work) return;
        const status = (e as { status?: number }).status;
        // a change that didn't arrive goes again with the next one
        if (s.taken && (status === undefined || !REFUSED.has(status))) return void (s.sent = "");
        // the hub won't have it: nothing half on
        s.refused = true;
        endHub(s);
        void d.live.stop(status === undefined ? UNREACHED : e.message);
      },
    });
    return work;
  };

  /** Tells the hub how it stands. The same again (`again`) says it's still there. */
  const post = (s: Session, again = false) => {
    const { agentId, channelId, mode, surface, paused } = s.now;
    if (s !== cur || s.refused || mode === "own") return;
    const body = { agentId, channelId, mode, surface, paused };
    const text = JSON.stringify(body);
    if (!again && s.work && text === s.sent) return;
    s.sent = text;
    void (s.work ??= workFor(s)).post(body);
    s.keep ??= setInterval(() => post(s, true), STILL_MS);
  };

  const take = (now: LiveNow | null) => {
    if (stopped) return;
    if (!now) return over();
    if (now.id < newest || (now.id === newest && !cur)) return;
    newest = now.id;
    if (cur && cur.now.id !== now.id) over();
    cur ??= { now, work: null, sent: "", taken: false, refused: false, asked: false, apps: [] };
    cur.now = now;
    d.shown(now);
    // on its own computer it sees and does nothing here: the hub's side ends, and starts again if they come back
    if (now.mode === "own") endHub(cur);
    else post(cur);
  };

  const carry = async (id: number, work: HubWork, e: Extract<ClientEvent, { type: "mac_request" }>) => {
    await work.answer(e.requestId, d.work ? await actOn(d.work, id, e.request, e.requestId) : CANT_DO);
  };

  const offEvents = d.observe((e) => {
    const s = cur;
    if (!s) return;
    if (e.type === "message") {
      if (theirs(e.message, s.now.channelId)) s.asked = true;
      return;
    }
    const work = s.work;
    if (!work) return;
    if (e.type === "mac_request") {
      if (e.workId === work.id) void carry(s.now.id, work, e);
      return;
    }
    // the agent was stopped: a step still waiting here isn't done after all
    if (e.type === "mac_withdraw") {
      if (e.workId === work.id) d.work?.withdraw?.(s.now.id, e.requestId);
      return;
    }
    const told = hubNews(e);
    if (told?.workId !== work.id) return;
    if (told.paused) d.live.pause(told.why);
    else void d.live.stop(told.why);
  });
  // the apps come with the end, just before the state goes
  const offOver = d.work?.onOver(({ id, apps }) => {
    if (cur?.now.id !== id) return;
    cur.apps = apps;
    over();
  });
  // a new connection hears nothing about it until it's named there; a hub that restarted starts it again
  const offBack = d.connected(() => {
    const s = cur;
    if (!s?.work) return;
    s.work.announce();
    post(s, true);
  });
  const offHang = d.hungUp((who) => {
    if (cur?.now.voice && cur.now.agentId === who.agentId && cur.now.channelId === who.channelId) void d.live.stop();
  });
  let heard = false;
  const offState = d.live.onState((now) => { heard = true; take(now); });
  // what's on already, unless something newer has been said meanwhile
  void d.live.state().then((now) => { if (!heard) take(now); }, () => {});

  return {
    /** The session a button is about: the one on, or the one that just ended (Stop). */
    session: () => (cur ?? last)?.now ?? null,
    asked: () => (cur ?? last)?.asked ?? false,
    stop() {
      stopped = true;
      offState(); offEvents(); offOver?.(); offBack(); offHang();
      if (cur) clearInterval(cur.keep);
    },
  };
}
