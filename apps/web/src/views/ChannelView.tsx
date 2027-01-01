import { Fragment, Suspense, createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from "react";
import "./composer.css";
import { MotionMark } from "../components/MotionMark.tsx";
import { FlowStrip } from "../team/Runs.tsx";
import { contextWords } from "../contextWords.ts";
import { Monitor, Archive, Book, Bot, Clock, ChevronLeft, ChevronRight, Check, CircleDot, FileText, GitPullRequest, Brain, ChevronDown, ArrowUp, Loader2, Mic, MessageSquare, Paperclip, X, AudioLines, CornerUpLeft, Pin, ListChecks, Square, ArrowRightLeft, Link2, Zap, PictureInPicture2 } from "lucide-react";
import { CHAT_SEARCH, takeChatSearch } from "../chatSearch.ts";
import { HOOK_MARK, SCHEDULE_MARK, isStartMark, pickFiles, teamOf, type Agent, type ContextUsage, type Message, type MessagePart, type ScreenPick, type Session } from "@bubble-ai/core";
import { api, fileUrl, uploadFile } from "../api.ts";
import { conversationKey, useHandleColors, useHandleNames, useNames, usePrefs, useStore, type ChannelInfo, type LiveRun } from "../store.ts";
import { useVisitorNames, visitorName } from "../visitors.ts";
import { liveShape } from "../liveShape.ts";
import { go, href, useRoute, type Route } from "../router.ts";
import { isCompactWindow, type AskedFile, type HandedPicks } from "../desktop.ts";
import { sessionTitle, startSession, useSessionAt } from "../sessions.ts";
import { NewSessionIntro, SessionRead, SessionsButton, SessionsPage, SessionsPanel, StepsCard } from "../components/Sessions.tsx";
import type { TaskRow } from "./TasksView.tsx";
import { renderMarkdown, renderMessage } from "../markdown.ts";
import { useFileLinks } from "../useFileLinks.tsx";
import { Notices } from "./files/notice.tsx";
import { lazyView } from "../lazy.tsx";
import { ChannelSettings, landingChannel, setArchived, type ChannelSettingsTab } from "../components/Channels.tsx";
import { ChatSearch } from "../components/ChatSearch.tsx";
import { ChatAvatar } from "../components/ChatList.tsx";
import { prettyModel, tokens, useAgentContext } from "../models.ts";
import { DiscussionCard } from "../components/Discussion.tsx";
import { ApprovalCard, ChangeCard, ChatCard, ComputerPart, RoutineChip } from "../components/AgentCards.tsx";
import { AppleReadLines } from "../components/AppleParts.tsx";
import { ConnectCard } from "../components/ConnectCard.tsx";
import { TaughtCard } from "../taught/TaughtCard.tsx";
import { FilePreview, SAVE_WORDS, useSave } from "../components/FilePreview.tsx";
import { fileKind } from "../components/fileKind.ts";
import { AgentAvatar, Menu, Pill, StatusDot, UserAvatar, agentColor, bubbleVars, clockTime, cx, inkOn } from "../components/ui.tsx";
import { AgentHead, ChatHead } from "../components/AgentPill.tsx";
import { HelpersCard, useChatSessions, useHelperSpots } from "../components/Helpers.tsx";
import { RoundButton } from "../components/kit.tsx";
import { ModelChip } from "../components/ModelMenu.tsx";
import { usePageBackground } from "../chatBackground.ts";
import { BannerSlot } from "../components/SuggestionBanner.tsx";
import { linkPreviews, type LinkPreview } from "../linkPreview.ts";
import { useLive, type CallRecord } from "../voice/live.ts";
import { OWN_REPORTS } from "../voice/call.ts";
import { glanceFirst } from "../voice/outgoing.ts";
import { takeDraft } from "../draft.ts";
import { COMPOSER_FILES, COMPOSER_PICKS, COMPOSER_REPLY, hasHeldFiles, hasHeldPicks, heldForCall, takeHeldFiles, takeHeldPicks, takeHeldReply, type BoxId } from "../desktopLaunch.ts";
import { PlusMenu } from "../components/composer/PlusMenu.tsx";
import { PickChips } from "../components/composer/PickChips.tsx";
import { PickSuggestions } from "../components/composer/PickSuggestions.tsx";
import { Numerals } from "../components/composer/Numerals.tsx";
import { MessagePicks } from "../components/MessagePicks.tsx";
import { holdingBox, arrive, dropPicks, keepSent, pickedThing, startPointing, takeBack, uploadPicks } from "../components/composer/pickStore.ts";
import { readAsked } from "../components/composer/askedFiles.ts";
import { DRAFTS_KEY, draftKey, takeWords } from "../drafts.ts";
import { MAX_DRAFT_PICKS, TOO_MANY, joinDrafts, joinText, numberedHtml, pastedImages, type DraftPick, type EditPicks, namedWords } from "../components/composer/pickText.ts";
import { chatAgent } from "../components/composer/plusMenu.ts";
import { didThings, roundAction } from "../chatTint.ts";
import { AgentPanel, panelSheet, type AgentPanelTab } from "../components/AgentPanel.tsx";
import { slashEnterAction } from "../slashCommand.ts";
import { slashQuery, useAgentCommands, useSlashMenu, type SlashItem } from "../components/SlashMenu.tsx";
import { ActivityPill, ChatActivity, runActivity, stopRuns } from "../components/ActivityPill.tsx";
import { chatWork, sent as bubbleSent, subscribeWork, type ChatWork } from "../components/bubbleDirector.ts";
import { StillDots } from "../components/Bubble.tsx";
import { useMotionReduced } from "../theme.ts";
import { RightPane } from "../components/RightPane.tsx";
import { workSummary } from "../components/agentActivity.ts";
import { DeleteMessageDialog, EditMessageDialog, MessageMenu, SWIPE_ARM, useLongPress, useMessageActionList, useSwipeToThread } from "../components/MessageActions.tsx";
import { isNearBottom, openUnreadScrollTop, scrollTopForTarget, shouldFollowLatest } from "../chatScroll.ts";
import { useChangedSinceMount, useFreshIds } from "../motion.ts";
import { TeamInfo, type InfoTab } from "../components/TeamInfo.tsx";
import { chatName, isGrouped, needsStamp, snippetOf, stampLabel, startsChat, toolLine } from "../chatFormat.ts";
import { canRecognize } from "../voice/providers.ts";
import { AgentChatSetup } from "../components/AgentChatSetup.tsx";
import { CheckbackLabel, ClosedLine, LoopParts } from "../components/Loops.tsx";
import { isFirstChat } from "../components/onboarding/FirstChat.tsx";
import { GhostLanding, useFirstHelloHtml } from "../components/onboarding/FirstHello.tsx";
import { RunFailed } from "../components/RunFailed.tsx";

/** What's open in the pane beside the chat (a thread comes from the route instead). */
type Side = { kind: "agent"; agentId: string; tab: AgentPanelTab } | { kind: "info"; tab: InfoTab };

/** The DM's own agent panel stays open across DMs once you open it. */
// a call's screen is only needed while a call is on: a file of its own (lazy.tsx)
const WorkPage = lazyView(() => import("../voice/WorkPage.tsx").then((m) => m.WorkPage));
const CallPage = lazyView(() => import("../voice/CallScreen.tsx").then((m) => m.CallPage));

function storedDmPanel(): AgentPanelTab | null {
  try {
    return (localStorage.getItem("wisp.agentPanel") as AgentPanelTab | null) || null;
  } catch {
    return null;
  }
}

/** The most the hub takes in one file (apps/hub/src/api.ts, POST /api/files). */
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

export function ChannelView({ route, onBack }: { route: Extract<Route, { view: "chat" }>; onBack?: () => void }) {
  const channels = useStore((s) => s.channels);
  const setActive = useStore((s) => s.setActive);
  const loadChannel = useStore((s) => s.loadChannel);
  const names = useNames();
  const [bannerSlot, setBannerSlot] = useState<HTMLDivElement | null>(null);
  // how tall the suggestion floating under the header is, so the first message (or date) starts below it
  const [bannerH, setBannerH] = useState(0);
  useEffect(() => {
    if (!bannerSlot || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setBannerH(bannerSlot.childElementCount ? Math.ceil(bannerSlot.getBoundingClientRect().height) : 0));
    ro.observe(bannerSlot);
    return () => ro.disconnect();
  }, [bannerSlot]);
  // the record a finished call leaves in the chat, and whether one is on here now
  const callRecord = useLive((l) => (l.record?.channelId === route.channelId ? l.record : null));
  const onCall = useLive((l) => !!l.call && l.call.channelId === route.channelId);
  const [settings, setSettings] = useState<ChannelSettingsTab | null>(null);

  // a chat with an agent that was removed has no agent left in it: it's gone, not a chat with nobody
  const channel = channels.find((c) => c.id === route.channelId && !(c.kind === "dm" && c.agentIds?.length === 0)) ?? (route.channelId ? undefined : landingChannel(channels));
  const dmAgentId = channel?.kind === "dm" ? channel.name.split(":").pop()! : null;
  // in your chat with an agent a thread is a session, shown as the chat itself; a hand-off keeps its own pane
  const handedOff = useStore((s) => {
    const id = route.threadId;
    if (!dmAgentId || !id) return false;
    const root = s.roots?.[id] ?? s.messages[route.channelId!]?.find((m) => m.id === id);
    return root?.author.id === "system" && root.parts.some((p) => p.type === "task");
  });
  const inSession = !!dmAgentId && (!!route.fresh || (!!route.threadId && !handedOff));
  const threadPane = inSession ? null : route.threadId;
  // an agent's profile opens where its sessions sit, so they make way for it
  const profiled = useRoute().view === "agents";
  // the pane beside the chat: an agent's details or the team's info page
  const [side, setSideState] = useState<Side | null>(null);
  useEffect(() => {
    // remembered only where the panel sits beside the chat: on a phone it would cover the chat it belongs to
    const beside = typeof window === "undefined" || window.matchMedia("(min-width: 768px)").matches;
    const tab = dmAgentId && beside ? storedDmPanel() : null;
    // the remembered sheet comes back (its computer, say); an agent without a computer opens on itself
    const hasComputer = !!useStore.getState().agents.find((a) => a.id === dmAgentId)?.computerId;
    const sheet = panelSheet(tab);
    setSideState(dmAgentId && tab ? { kind: "agent", agentId: dmAgentId, tab: sheet === "computer" && !hasComputer ? "details" : sheet } : null);
  }, [channel?.id, dmAgentId]);
  const setSide = (next: Side | null) => {
    setSideState(next);
    // remember the DM's own panel, so it's there in the next DM too
    if (!dmAgentId) return;
    try {
      if (next?.kind === "agent" && next.agentId === dmAgentId) localStorage.setItem("wisp.agentPanel", next.tab);
      else if (!next) localStorage.removeItem("wisp.agentPanel");
    } catch {}
  };
  // a thread takes the pane's space: the pane closes (its remembered sheet stays for the next DM), so closing the thread leaves just the chat
  useEffect(() => {
    if (threadPane) setSideState(null);
  }, [threadPane]);
  /** Open a pane; a thread that's open closes first, since they share the space. */
  const openSide = (next: Side) => {
    if (threadPane && channel) go({ view: "chat", channelId: channel.id, threadId: null });
    setSide(next);
  };
  const openAgent = (agentId: string, tab: AgentPanelTab = "details") => openSide({ kind: "agent", agentId, tab });
  const toggleInfo = () => (side?.kind === "info" && !threadPane ? setSide(null) : openSide({ kind: "info", tab: "about" }));

  // where you'd stopped reading when you opened the channel; the "NEW" divider goes there
  const [readMark, setReadMark] = useState<{ channelId: string; at: string | null } | null>(null);

  useEffect(() => {
    if (!route.channelId && channel) go({ view: "chat", channelId: channel.id, threadId: null });
  }, [route.channelId, channel]);

  useEffect(() => {
    if (!channel) return;
    setReadMark({ channelId: channel.id, at: channel.lastReadAt });
    setActive(channel.id);
    void loadChannel(channel.id).catch(() => {});
    return () => {
      setActive(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel?.id, setActive, loadChannel]);

  // hooks stay above the early return below: a chat that isn't there (or stops being there) must not change their count
  const dmFull = useStore((s) => (dmAgentId ? s.agents.find((a) => a.id === dmAgentId) : undefined));
  // this chat's background (the agent's own, else the default in Settings), on the page while it is open
  usePageBackground(!!channel, dmAgentId);
  useChatSessions(channel?.id);
  const pillRef = useRef<HTMLDivElement>(null);
  // the desktop app can tear this chat out into a small window of its own (not from inside one)
  const popOut = typeof window !== "undefined" && window.wispDesktop?.chatWindow && !window.wispDesktop.chatWindow.compact ? window.wispDesktop.chatWindow : null;
  // a small window is as narrow as a phone, so sessions take the phone's form there
  const compact = isCompactWindow();
  const phoneSessions = !!onBack || compact;

  if (!channel)
    return (
      <div className="flex-1 min-w-0 flex flex-col">
        {onBack && (
          <header className="shrink-0 px-3 h-[4.75rem] flex items-center safe-top box-content md:hidden">
            <button className="circle" onClick={onBack} aria-label="Back to chats">
              <ChevronLeft size={22} strokeWidth={2} />
            </button>
          </header>
        )}
        <div className="flex-1 flex flex-col items-center justify-center gap-3 text-sm text-muted">
          <MotionMark size={56} mood="drift" />
          {route.channelId ? "This chat isn't here any more" : "No chats yet"}
        </div>
      </div>
    );

  const dmAgent = dmAgentId ? names.agent(dmAgentId) : undefined;
  const sideAgent = !threadPane && side?.kind === "agent" ? names.agent(side.agentId) : undefined;
  // who a call reaches: the DM's agent, or in a team its lead (the first agent when none leads)
  const callee = dmAgent ?? (channel.kind === "channel" ? names.agent(teamOf(channel)?.leadId ?? channel.agentIds?.[0] ?? "") : undefined);
  const dmPanel = sideAgent && dmAgent && sideAgent.id === dmAgent.id ? (side as Extract<Side, { kind: "agent" }>).tab : null;
  const infoOpen = side?.kind === "info" && !threadPane && channel.kind === "channel";

  // phones: the list of sessions is a page of its own
  if (route.sessions && dmAgent && phoneSessions) return <SessionsPage agent={dmAgent} route={route} dm={channel.id} />;

  if (route.call && callee)
    return (
      <Suspense fallback={<div className="flex-1 bg-app" />}>
        {route.screen ? <WorkPage key={`${channel.id}:${callee.id}`} who={{ agentId: callee.id, channelId: channel.id, mention: !dmAgent }} name={callee.name} /> : <CallPage key={`${channel.id}:${callee.id}`} who={{ agentId: callee.id, channelId: channel.id, mention: !dmAgent }} name={callee.name} />}
      </Suspense>
    );

  const smallCall = compact ? window.wispDesktop?.chatWindow?.call : undefined;
  const startCall = compact ? smallCall && (() => smallCall(channel.id)) : () => go({ view: "chat", channelId: channel.id, threadId: null, call: true });

  return (
    // your bubbles wear the agent's color in a chat with one agent, the Bubble AI violet in a team's; the
    // chat's own background (chatBackground.ts) is painted behind it by .chat-wall
    <div className="chat-wall flex-1 min-h-0 flex" style={bubbleVars(dmAgent)}>
      <div className={cx("chat-walled relative flex-1 min-w-0 flex flex-col", threadPane && "hidden lg:flex")}>
        <BannerSlot.Provider value={bannerSlot}>
        {/* like Messages (round 4): the agent's bubble over a small glass capsule in the middle, round glass
            buttons on either side. It floats over the chat, whose background runs up behind it */}
        <header className="chat-top absolute inset-x-0 top-0 z-20 grid grid-cols-[1fr_auto_1fr] items-start gap-2 px-3 pt-[max(0.5rem,env(safe-area-inset-top))] md:px-4 md:pt-3">
          <div className="flex items-center gap-2 pt-1.5">
            {onBack && (
              <span className="md:hidden">
                <button className="lg-glass lg-round lg-press" onClick={onBack} aria-label="Back to chats">
                  <ChevronLeft size={22} strokeWidth={2} />
                </button>
              </span>
            )}
          </div>
          {dmAgent ? (
            // the agent lives here, in the middle; it opens the agent's profile
            <div ref={pillRef} className="flex min-w-0 justify-center">
              {inSession ? (
                <SessionHead agent={dmAgent} channelId={channel.id} threadId={route.fresh ? null : route.threadId} fresh={!!route.fresh} onClick={() => openAgent(dmAgent.id)} />
              ) : (
                <AgentHead agent={dmAgent} channelId={channel.id} open={!!dmPanel && dmPanel !== "computer"} onClick={() => (dmPanel && dmPanel !== "computer" ? setSide(null) : openAgent(dmAgent.id))} />
              )}
              {/* straight from setup: the host flies into the header */}
              {!inSession && dmFull && isFirstChat(dmFull, channel.id) && <GhostLanding key={channel.id} agent={dmFull} target={() => pillRef.current} />}
            </div>
          ) : (
            <TeamHead channel={channel} open={infoOpen} onClick={toggleInfo} />
          )}
          <div className="flex items-center justify-end gap-2 pt-1.5">
            {popOut && (
              <button type="button" onClick={() => popOutChat(popOut, channel.id, href({ view: "chat", channelId: channel.id, threadId: route.threadId, fresh: route.fresh }))} className="lg-glass lg-round lg-press" aria-label="Pop out to window" title="Pop out to window">
                <PictureInPicture2 size={17} strokeWidth={1.8} />
              </button>
            )}
            {dmAgent && <DmContext agentId={dmAgent.id} channelId={channel.id} onOpen={() => openAgent(dmAgent.id, "thinks")} />}
            {dmAgent?.computerId && (
              <RoundButton icon={<Monitor size={17} strokeWidth={1.8} />} label={`${dmAgent.name}'s screen`} on={dmPanel === "computer"} aria-pressed={dmPanel === "computer"} onClick={() => (dmPanel === "computer" ? setSide(null) : openAgent(dmAgent.id, "computer"))} />
            )}
            {dmAgent && <SessionsButton agent={dmAgent} route={route} dm={channel.id} phone={phoneSessions} />}
          </div>
        </header>
        {/* one suggested step floats here, just under the header, over the messages: coming or going it never moves them (SuggestionBanner) */}
        <div className="absolute inset-x-0 top-[calc(var(--chat-top)+6px)] z-20 h-0">
          <div ref={setBannerSlot} className="pointer-events-none absolute inset-x-0 top-0 flex flex-col items-center gap-2 px-4 empty:hidden" />
        </div>
        {!inSession && <ChatSearchHost key={`search:${channel.id}`} channelId={channel.id} />}
        {dmAgent && !route.fresh && <SessionRead agentId={dmAgent.id} channelId={channel.id} threadId={inSession ? route.threadId : null} />}
        {inSession && dmAgent ? (
          <SessionBody key={route.fresh ? "new" : route.threadId!} channel={channel} agent={dmAgent} route={route} onDetails={openAgent} topRoom={bannerH} />
        ) : (
          <>
        <SoloAgent.Provider value={dmAgent?.id ?? null}>
          <MessageList messageId={!route.threadId ? route.messageId : undefined} onDetails={openAgent} channel={channel} readMark={readMark?.channelId === channel.id ? readMark.at : null} topRoom={bannerH} onAddAgent={() => setSettings("team")} onMembers={() => openSide({ kind: "info", tab: "members" })} />
        </SoloAgent.Provider>
        {!channel.archivedAt && dmFull && <AgentChatSetup agent={dmFull} channelId={channel.id} workspaceId={channel.workspaceId} />}
        {callRecord && callee && <CallRecordCard agent={callee} record={callRecord} onHide={() => useLive.setState({ record: null })} />}
        {compact && <ChatActivity channelId={channel.id} onDetails={openAgent} />}
        {channel.archivedAt ? <ArchivedBar channel={channel} /> : <div data-tour="composer" className="contents"><Composer models channelId={channel.id} agentId={dmAgent?.id} placeholder={`Message ${dmAgent ? dmAgent.name : channel.name}`} onDetails={openAgent} onCall={callee && !onCall ? startCall : undefined} callName={callee?.name} /></div>}
          </>
        )}
        </BannerSlot.Provider>
      </div>
      {threadPane && <ThreadPanel key={threadPane} messageId={route.messageId} channelId={channel.id} rootId={threadPane} agentId={dmAgent?.id} />}
      {route.sessions && dmAgent && !phoneSessions && !profiled && <SessionsPanel agent={dmAgent} route={route} dm={channel.id} />}
      {sideAgent && side?.kind === "agent" && <AgentPanel key={sideAgent.id} agent={sideAgent} channelId={channel.id} tab={side.tab} inDm={sideAgent.id === dmAgent?.id} onClose={() => setSide(null)} onSheet={(tab) => setSide({ kind: "agent", agentId: sideAgent.id, tab })} />}
      {infoOpen && side?.kind === "info" && (
        // the team's info keeps its place and content, at the panel's 310 px
        <div className="contents lg:[&>aside]:w-[310px]! [&>aside>[role=separator]]:hidden!">
          <TeamInfo channel={channel} tab={side.tab} onTab={(tab) => setSide({ kind: "info", tab })} onClose={() => setSide(null)} onSettings={setSettings} />
        </div>
      )}
      {settings && <ChannelSettings key={settings} channel={channel} tab={settings} onClose={() => setSettings(null)} />}
      {/* a file link that leads nowhere says so */}
      <Notices />
    </div>
  );
}

/** A session's header: the agent, and under its name what the session is called. */
function SessionHead({ agent, channelId, threadId, fresh, onClick }: { agent: Agent; channelId: string; threadId: string | null; fresh: boolean; onClick: () => void }) {
  const session = useSessionAt(agent.id, channelId, threadId);
  const root = useStore((s) => (threadId ? (s.roots?.[threadId] ?? s.messages[channelId]?.find((m) => m.id === threadId)) : undefined));
  const title = fresh ? "New session" : session ? sessionTitle(session) : root?.body.split("\n")[0] || "Session";
  return <AgentHead agent={agent} channelId={channelId} threadId={fresh ? "new" : threadId} title={title} onClick={onClick} />;
}

/** A session in the chat's place: its messages, or for a new one the question of what it's for. */
function SessionBody({ channel, agent, route, onDetails, topRoom }: { channel: ChannelInfo; agent: Agent; route: Extract<Route, { view: "chat" }>; onDetails: (agentId: string) => void; topRoom: number }) {
  const threadId = route.fresh ? undefined : route.threadId!;
  const start = (text: string, fileIds: string[], picks?: ScreenPick[]) => startSession(agent.id, channel.id, text, fileIds, picks);
  return (
    <SoloAgent.Provider value={agent.id}>
      {threadId ? <MessageList messageId={route.messageId} onDetails={onDetails} channel={channel} threadId={threadId} readMark={null} topRoom={topRoom} onAddAgent={() => {}} onMembers={() => {}} /> : <NewSessionIntro agent={agent} />}
      {channel.archivedAt ? <ArchivedBar channel={channel} /> : <Composer models channelId={channel.id} threadId={threadId} agentId={agent.id} quiet placeholder={`Message ${agent.name}`} onDetails={onDetails} onSend={threadId ? undefined : start} />}
    </SoloAgent.Provider>
  );
}

/** What a finished call leaves in the chat: how long it was and what was said. The round button calls again. */
function CallRecordCard({ agent, record, onHide }: { agent: Agent; record: CallRecord; onHide: () => void }) {
  const m = Math.floor(record.seconds / 60);
  const length = `${String(m).padStart(2, "0")}:${String(record.seconds % 60).padStart(2, "0")}`;
  return (
    <div className="shrink-0 px-(--chat-gutter) w-full">
      <section className="call-record overflow-hidden rounded-[18px] border border-line bg-card" aria-label={`Call with ${agent.name}`}>
        <div className="flex h-11 items-center gap-2 border-b border-line pl-3.5 pr-2 text-[14px] text-muted">
          <AudioLines size={15} strokeWidth={1.7} aria-hidden />
          <span className="flex-1 truncate">Call with {agent.name} · {length}</span>
          <button type="button" onClick={onHide} aria-label="Hide" title="Hide" className="grid size-7 place-items-center rounded-[8px] text-muted hover:bg-hover hover:text-ink"><X size={14} strokeWidth={1.8} /></button>
        </div>
        {record.lines.length > 0 && (
          <div className="flex max-h-48 flex-col gap-2 overflow-y-auto px-3.5 py-3">
            {record.lines.map((l, i) => (
              <div key={i} className={cx("max-w-[480px] rounded-2xl px-[13px] py-[7px] text-[14px] leading-5", l.who === "you" ? "self-end bg-[var(--bubble-me)] text-[var(--bubble-me-ink)]" : "self-start bg-[var(--bubble-them)]")}>{l.text}</div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

/** A team's header middle: its overlapped bubbles over the glass capsule; opens its info page. */
function TeamHead({ channel, open, onClick }: { channel: ChannelInfo; open: boolean; onClick: () => void }) {
  // just the name and › (round 11, board 10); how many agents and the rest are in the team's info
  return (
    <div data-tour="team-pill" className="flex min-w-0 justify-center">
      <ChatHead avatar={<ChatAvatar chat={{ kind: "team", agent: null, channel }} size={46} />} name={channel.name} open={open} onClick={onClick} label={`${channel.name}. ${channel.settings.team ? "Team" : "Group chat"} info`} />
    </div>
  );
}

/**
 * The chat's search (round 11 dropped the header's ⋯): ⌘F / Ctrl+F here, or "Search in chat" in the
 * sidebar's right-click More. Mute is in that More too; About, Permissions and the screen are in the
 * agent's panel from the name pill.
 */
function ChatSearchHost({ channelId }: { channelId: string }) {
  const [searching, setSearching] = useState(() => takeChatSearch(channelId));
  useEffect(() => {
    const ask = (e: Event) => (e as CustomEvent<string>).detail === channelId && takeChatSearch(channelId) && setSearching(true);
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setSearching(true);
      }
    };
    window.addEventListener(CHAT_SEARCH, ask);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener(CHAT_SEARCH, ask);
      window.removeEventListener("keydown", key);
    };
  }, [channelId]);
  return searching ? <ChatSearch channelId={channelId} onClose={() => setSearching(false)} /> : null;
}

/** Past this share of its context window a conversation is nearly full (where the context ring used to turn red). */
const NEARLY_FULL = 85;

/** The context ring, in a DM's header only once the conversation is nearly full. It opens the Model settings, where Compact and Start fresh are. */
function DmContext({ agentId, channelId, onOpen }: { agentId: string; channelId: string; onOpen: () => void }) {
  const { ctx } = useAgentContext(agentId, channelId);
  const pct = ctx && ctx.contextUsed !== null && ctx.contextWindow ? Math.min(100, (ctx.contextUsed / ctx.contextWindow) * 100) : null;
  if (pct === null || pct <= NEARLY_FULL) return null;
  const r = 7;
  const c = 2 * Math.PI * r;
  const summary = `${Math.round(pct)}% of context used`;
  return (
    <button type="button" onClick={onOpen} title={summary} aria-label={summary} className="size-9 md:size-8 grid place-items-center">
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden>
        <circle cx="9" cy="9" r={r} fill="none" stroke="var(--faint)" strokeOpacity="0.35" strokeWidth="2.6" />
        <circle cx="9" cy="9" r={r} fill="none" stroke="var(--bad)" strokeWidth="2.6" strokeLinecap="round" strokeDasharray={`${(pct / 100) * c} ${c}`} transform="rotate(-90 9 9)" />
      </svg>
    </button>
  );
}

/** Where the composer would be, in an archived team. */
function ArchivedBar({ channel }: { channel: ChannelInfo }) {
  const canManage = useStore((s) => s.me?.role !== "guest");
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="shrink-0 px-3 md:px-5 pt-1 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      <div className="mx-auto max-w-2xl rounded-3xl bg-card px-4 py-3 flex items-center gap-3">
        <Archive size={18} className="text-muted shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block text-body font-medium">Archived</span>
        </span>
        {canManage && (
          <button className="h-10 rounded-[8px] bg-accent px-4 text-sm font-medium text-accent-ink" onClick={() => setArchived(channel, false).catch((e) => setError((e as Error).message))}>
            Unarchive
          </button>
        )}
      </div>
      {error && <p className="pt-1 px-1 text-xs text-bad">{error}</p>}
    </div>
  );
}

/** An agent's answer to /context: how full its conversation is, with a way to shrink it when its harness has one. */
function ContextCard({ usage }: { usage: ContextUsage | null }) {
  const author = useContext(CardAuthor);
  const commands = useAgentCommands(author?.agentId);
  const channelKind = useStore((s) => s.channels.find((c) => c.id === author?.channelId)?.kind);
  const agent = useStore((s) => s.agents.find((a) => a.id === author?.agentId));
  const shrink = commands.find((c) => c.via === "raw" && (c.name === "compact" || c.name === "compress"));
  const used = usage?.contextUsed ?? null;
  const window = usage?.contextWindow ?? null;
  const pct = used !== null && window ? Math.min(100, (used / window) * 100) : null;
  const color = pct === null ? "var(--faint)" : pct > 85 ? "var(--bad)" : pct > 60 ? "var(--warn)" : "var(--ok)";
  async function run() {
    if (!author || !shrink || !agent) return;
    await api("POST", `/api/channels/${author.channelId}/messages`, { body: `${channelKind === "dm" ? "" : `@${agent.handle} `}/${shrink.name}`, threadId: author.threadId ?? undefined });
  }
  return (
    <ChatCard icon={<AudioLines size={13} />} label="Context window">
      <div className="mt-2 flex items-baseline justify-between gap-3">
        <span className="text-body font-medium">{contextWords(pct)}</span>
        {usage?.model && <span className="text-xs text-muted truncate">{prettyModel(usage.model)}</span>}
      </div>
      {pct !== null && (
        <div className="mt-2 h-2 rounded-full bg-chip overflow-hidden">
          <div className="h-full rounded-full" style={{ width: `${Math.max(pct, 2)}%`, background: color }} />
        </div>
      )}
      <p className="mt-2 text-[14px] text-muted">{used !== null ? `${tokens(used)}${window ? ` of ${tokens(window)}` : ""} used. Older messages are summarized when it fills up.` : "This shows up after its first reply here."}</p>
      {shrink && used !== null && (
        <button className="mt-2.5 h-10 rounded-[8px] border border-control-line bg-control px-4 text-sm font-medium" onClick={run}>
          {shrink.name === "compact" ? "Compact" : "Compress"}
        </button>
      )}
    </ChatCard>
  );
}

/** Which message a card sits in, for cards that act on their conversation. */
const CardAuthor = createContext<{ agentId: string; channelId: string; threadId: string | null } | null>(null);

// --- message list -------------------------------------------------------------------------------

/** In a DM the agent lives in the pill at the top, so its messages don't repeat its ghost and name. */
const SoloAgent = createContext<string | null>(null);
/** Messages that just arrived in the open list: they rise or pop in once (motion.ts useFreshIds). */
const FreshMessages = createContext<ReadonlySet<string>>(new Set());

/** Shared paging, retry and search positioning for a channel or thread. */
function useMessageHistory(channelId: string, threadId: string | undefined, messageId: string | undefined, ref: RefObject<HTMLDivElement | null>, messages: Message[] | undefined) {
  const key = conversationKey(channelId, threadId);
  const earlier = useStore((s) => s.hasEarlier[key]);
  const error = useStore((s) => s.loadErrors[key]);
  const loading = useStore((s) => s.loadingMessages[key]);
  const snapshot = useRef<{ height: number; top: number } | null>(null);
  const prepended = useRef(false);
  const search = useRef({ key: "", pages: 0, found: false });
  const highlight = useRef<(() => void) | null>(null);
  const loadEarlier = async () => {
    if (ref.current) snapshot.current = { height: ref.current.scrollHeight, top: ref.current.scrollTop };
    try { await useStore.getState().loadEarlier(channelId, threadId); } catch { snapshot.current = null; }
  };
  useLayoutEffect(() => {
    prepended.current = !!snapshot.current;
    if (ref.current && snapshot.current) ref.current.scrollTop = snapshot.current.top + ref.current.scrollHeight - snapshot.current.height;
    snapshot.current = null;
  }, [messages]);
  useEffect(() => {
    const searchKey = `${key}/${messageId ?? ""}`;
    if (search.current.key !== searchKey) search.current = { key: searchKey, pages: 0, found: false };
    if (!messageId || !messages || loading || error || search.current.found) return;
    const row = Array.from(ref.current?.querySelectorAll<HTMLElement>("[data-message-id]") ?? []).find((el) => el.dataset.messageId === messageId);
    if (row) {
      search.current.found = true;
      row.scrollIntoView({ block: "center" });
      highlight.current?.();
      row.classList.add("bg-accent-soft");
      const timer = setTimeout(() => row.classList.remove("bg-accent-soft"), 2000);
      highlight.current = () => { clearTimeout(timer); row.classList.remove("bg-accent-soft"); };
    } else if (earlier && search.current.pages < 10) {
      search.current.pages++;
      void loadEarlier();
    }
  }, [key, messageId, messages, loading, error, earlier]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => highlight.current?.(), []);
  const retry = () => {
    const state = useStore.getState();
    if (error?.earlier) void loadEarlier();
    else void (threadId ? state.loadThread(channelId, threadId) : state.loadChannel(channelId)).catch(() => {});
  };
  const controls = <>
    {earlier && <div className="px-5 py-1 text-center"><button className="wall-label text-xs text-muted hover:text-ink hover:underline" disabled={loading} onClick={() => void loadEarlier()}>Show earlier messages</button></div>}
    {error && <p role="alert" className="px-5 py-2 text-xs text-bad">Couldn't load messages: {error.message} <button className="underline" disabled={loading} onClick={retry}>Try again</button></p>}
  </>;
  return { controls, error, prepended };
}

function MessageList({ channel, threadId, readMark, onAddAgent, onMembers, onDetails, messageId, topRoom = 0 }: { messageId?: string; channel: ChannelInfo; /** one session of a chat with an agent, in place of its main chat */ threadId?: string; /** opens an agent's panel (what it's doing, Stop) */ onDetails?: (agentId: string) => void; readMark: string | null; onAddAgent: () => void; onMembers: () => void; /** a call is on: leave room at the top for its bar, so it never covers the first message */ /** px a suggestion floating under the header covers: the top of the list starts below it */ topRoom?: number }) {
  const replies = useStore((s) => (threadId ? s.threads[threadId] : s.messages[channel.id]));
  // a session starts with the words that began it, once everything since them is in
  const root = useStore((s) => (threadId ? (s.roots?.[threadId] ?? s.messages[channel.id]?.find((m) => m.id === threadId)) : undefined));
  const earlier = useStore((s) => (threadId ? s.hasEarlier?.[conversationKey(channel.id, threadId)] : false));
  const messages = useMemo(() => (replies && root && !earlier && !replies.some((m) => m.id === root.id) ? [root, ...replies] : replies), [replies, root, earlier]);
  const loadThread = useStore((s) => s.loadThread);
  const replyCounts = useStore((s) => s.replyCounts);
  const me = useStore((s) => s.me);
  const ref = useRef<HTMLDivElement>(null);
  const history = useMessageHistory(channel.id, threadId, messageId, ref, replies);
  useEffect(() => {
    if (threadId) void loadThread(channel.id, threadId).catch(() => {});
  }, [channel.id, threadId, loadThread]);
  // a reply whose words were already on screen as it streamed lands where it was, without popping in again
  const wrote = useRef(new Map<string, number>());
  const fresh = useFreshIds(channel.id, messages, (m) => m.author.kind === "agent" && Date.now() - (wrote.current.get(m.author.id) ?? 0) < 10_000);
  const dividerRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [newSince, setNewSince] = useState(0);
  const positioned = useRef<string | null>(null);
  // whether the list follows the newest message; a ref, so content that grows later (a picture
  // loading, a link card, a reply being written) keeps it at the bottom without waiting for a render
  const pinned = useRef(true);
  // a finger, wheel or the momentum after it owns the scroll position; nothing may yank it
  const interacting = useRef(false);
  const settle = useRef(0);
  const lastCount = useRef(0);
  // every run working at the top of this chat shows as a bubble, even before it has said anything
  // (only these re-render the list as they write; a run in a thread or another chat doesn't)
  const runs = useLiveRuns((r) => r.channelId === channel.id && (r.threadId ?? undefined) === threadId);
  for (const r of runs) if (r.text) wrote.current.set(r.agentId, Date.now());
  const working = useWorkingByThread(channel.id, threadId);
  const helpers = useHelperSpots(channel.id, threadId ?? null, messages);
  // agents working on what you said: a small bubble each under your latest message (bubbleDirector.ts)
  const chatWork = useChatWork(channel.id);
  // a session says what's being done in its own card; a small window in the line above its message box
  const work = threadId || isCompactWindow() ? NO_WORK : chatWork;

  // what was already here when the chat opened: a reply that arrives while you watch isn't "new"
  const seenAtOpen = useRef<{ channelId: string; ids: Set<string> } | null>(null);
  if (messages && seenAtOpen.current?.channelId !== channel.id) seenAtOpen.current = { channelId: channel.id, ids: new Set(messages.map((m) => m.id)) };
  // first message from someone else after where you'd read up to, and before anything you said since
  const firstNew = useMemo(() => {
    if (!messages || !readMark) return null;
    const there = seenAtOpen.current?.channelId === channel.id ? seenAtOpen.current.ids : null;
    for (const m of messages) {
      if (m.createdAt <= readMark || m.author.id === "system") continue;
      if (m.author.id === me?.user.id) return null;
      if (there && !there.has(m.id)) return null;
      return m.id;
    }
    return null;
  }, [messages, readMark, me, channel.id]);

  // where each message sits among its neighbours (a new chat, a time above it, grouped with the one before,
  // last of its group): worked out when the messages change, not again for every word of a reply
  // a system notice repeated over a run of messages ("isn't connected to a device yet") shows once,
  // the latest one, at the bottom of the run; an answer from anyone but you ends the run
  const repeats = useMemo(() => {
    const hide = new Set<string>();
    const seen = new Set<string>();
    const all = messages ?? [];
    for (let i = all.length - 1; i >= 0; i--) {
      const m = all[i];
      if (m.author.id === "system") {
        if (seen.has(m.body)) hide.add(m.id);
        else seen.add(m.body);
      } else if (m.author.kind !== "user") seen.clear();
    }
    return hide;
  }, [messages]);
  const shown = useMemo(() => (messages ?? []).filter((m) => !repeats.has(m.id)), [messages, repeats]);
  const places = useMemo(
    () =>
      shown.map((m, i, all) => {
        const chat = startsChat(all[i - 1], m);
        const stamp = chat || needsStamp(all[i - 1], m);
        const grouped = !stamp && isGrouped(all[i - 1], m) && m.id !== firstNew;
        const next = all[i + 1];
        const last = !next || startsChat(m, next) || needsStamp(m, next) || !isGrouped(m, next) || next.id === firstNew;
        return { chat, stamp, grouped, last };
      }),
    [shown, firstNew],
  );

  const stick = () => {
    const el = ref.current;
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (gap < 2) return;
    el.scrollTop = el.scrollHeight;
  };
  // a finger is down, or the list is still coasting after it: leave scrollTop alone
  const hold = () => {
    interacting.current = true;
    pinned.current = false;
    window.clearTimeout(settle.current);
  };
  const release = () => {
    window.clearTimeout(settle.current);
    settle.current = window.setTimeout(() => {
      interacting.current = false;
      const el = ref.current;
      if (!el) return;
      const near = isNearBottom(el);
      pinned.current = near;
      setAtBottom(near);
      if (near) setNewSince(0);
    }, 180);
  };

  // on open: the first unread line (where you left off), or the bottom when it's all read.
  // afterwards follow the bottom only when you're already there, and never while a finger is down.
  // streaming text is not a dependency: a growing bubble is handled by the resize observer, so a
  // token can't yank the list back down mid-scroll.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !messages) return;
    if (positioned.current !== channel.id) {
      positioned.current = channel.id;
      lastCount.current = messages.length;
      const divider = dividerRef.current;
      pinned.current = !divider;
      setAtBottom(!divider);
      if (divider) {
        const inset = Number.parseFloat(getComputedStyle(el).paddingTop) || 0;
        const box = el.getBoundingClientRect();
        const aligned = scrollTopForTarget(el.scrollTop, box.top, divider.getBoundingClientRect().top, inset);
        el.scrollTop = openUnreadScrollTop(aligned, el.clientHeight);
      } else el.scrollTop = el.scrollHeight;
      return;
    }
    if (history.prepended.current) { history.prepended.current = false; lastCount.current = messages.length; return; }
    const added = messages.length - lastCount.current;
    lastCount.current = messages.length;
    // something you just sent always comes into view, wherever you'd scrolled to
    const newest = messages[messages.length - 1];
    const sentByMe = added > 0 && newest?.author.kind === "user" && newest.author.id === me?.user.id;
    if (shouldFollowLatest({ pinned: pinned.current, interacting: interacting.current, sentByMe })) {
      if (sentByMe) { pinned.current = true; interacting.current = false; }
      stick();
      if (!atBottom) {
        setAtBottom(true);
        setNewSince(0);
      }
    } else if (added > 0) setNewSince((n) => n + added);
  }, [messages, channel.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setNewSince(0);
  }, [channel.id]);

  // stay at the bottom while what's there grows after it's drawn (a picture, a tool list, a reply),
  // or the space for it shrinks (chips or a reply bar over the message box)
  const loaded = !!messages;
  useEffect(() => {
    const el = ref.current;
    const col = el?.firstElementChild;
    if (!el || !col || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (!shouldFollowLatest({ pinned: pinned.current, interacting: interacting.current })) return;
      stick();
    });
    ro.observe(col);
    ro.observe(el);
    return () => { ro.disconnect(); window.clearTimeout(settle.current); };
  }, [channel.id, loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!messages) return <div className="flex-1 grid place-items-center text-sm text-muted">{history.error ? history.controls : null}</div>;

  const empty = !messages.some((m) => m.author.id !== "system");
  return (
    <FreshMessages.Provider value={fresh}>
    <div className="relative flex-1 min-h-0">
      <div
        ref={ref}
        className="chat-scroll h-full overflow-y-auto overscroll-x-none pb-2"
        // the header floats over the top of the list (and a call's bar under it): the first message starts below them
        style={{ paddingTop: `calc(var(--chat-top) + ${topRoom + 8}px)` }}
        onTouchStart={hold}
        onTouchMove={hold}
        onTouchEnd={release}
        onTouchCancel={release}
        onWheel={() => { hold(); release(); }}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (interacting.current) release();
          const bottom = isNearBottom(el);
          if (!interacting.current) pinned.current = bottom;
          if (bottom !== atBottom) setAtBottom(bottom);
          if (bottom && newSince) setNewSince(0);
        }}
      >
        {/* one centred column on wider screens (round 11, board 10): yours at its right edge, theirs at its left */}
        <div className="r11-col w-full">
        <LatestChat.Provider value={messages.at(-1)?.conversationId ?? null}>
        {history.controls}
        {!threadId && !history.error && empty && !runs.length && <ChannelIntro channel={channel} onAddAgent={onAddAgent} onMembers={onMembers} />}
        {shown.map((m, i) => (
          <Fragment key={m.id}>
          {threadId ? (
            <ThreadRow
              m={m}
              channelId={channel.id}
              rootId={threadId}
              stamp={places[i].stamp}
              grouped={places[i].grouped}
              last={places[i].last}
              // the first message is the session itself, not a thread off it
              replies={m.id === threadId ? undefined : replyCounts[m.id]}
              working={m.id === threadId ? NO_RUNS : (working.get(m.id) ?? NO_RUNS)}
            />
          ) : (
          <ChatRow
            m={m}
            channelId={channel.id}
            chatOf={places[i].chat ? messages : undefined}
            stamp={places[i].stamp}
            newRef={m.id === firstNew ? dividerRef : undefined}
            grouped={places[i].grouped}
            last={places[i].last}
            replies={replyCounts[m.id]}
            working={working.get(m.id) ?? NO_RUNS}
            arrived={fresh.has(m.id)}
          />
          )}
          {helpers.map((h) => h.after === m.id && <HelperRowsAt key={h.session.id} session={h.session} />)}
          </Fragment>
        ))}
        <WorkRows channelId={channel.id} work={work} onDetails={onDetails} />
        {runs.map((r) => (
          <StreamingItem key={r.runId} run={r} />
        ))}
        {helpers.map((h) => h.after === null && <HelperRowsAt key={h.session.id} session={h.session} />)}
        {threadId && <StepsAt channelId={channel.id} threadId={threadId} />}
        </LatestChat.Provider>
        </div>
      </div>
      {!atBottom && (
        <button
          onClick={() => {
            interacting.current = false;
            pinned.current = true;
            const el = ref.current;
            if (el) el.scrollTop = el.scrollHeight;
            setAtBottom(true);
            setNewSince(0);
          }}
          aria-label={newSince > 0 ? `${newSince} new ${newSince === 1 ? "message" : "messages"}` : "Scroll to latest"}
          className="gl absolute bottom-3 left-1/2 z-10 flex h-[34px] -translate-x-1/2 items-center gap-1 rounded-full px-3 text-[13px] font-medium active:scale-95"
        >
          <ChevronDown size={16} strokeWidth={2.2} />
          Latest
          {newSince > 0 && <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-[#0a84ff] px-1 text-[10px] font-bold text-white">{newSince > 99 ? "99+" : newSince}</span>}
        </button>
      )}
    </div>
    </FreshMessages.Provider>
  );
}

const NO_RUNS: LiveRun[] = [];
const NO_WORK: ChatWork[] = [];

/** A session's steps at its end while it works; with helpers, or paused, the helpers card says it. */
function StepsAt({ channelId, threadId }: { channelId: string; threadId: string }) {
  const soloId = useContext(SoloAgent);
  const s = useSessionAt(soloId ?? undefined, channelId, threadId);
  if (!s || s.subAgents.length || (s.state !== "working" && s.state !== "queued")) return null;
  return (
    <div className="px-(--chat-gutter) pt-1 pb-1.5">
      <StepsCard session={s} />
    </div>
  );
}

/** A helpers card, lined up with the agent's messages. */
function HelperRowsAt({ session }: { session: Session }) {
  return (
    <div className="px-(--chat-gutter) pt-1 pb-1.5">
      <HelpersCard session={session} />
    </div>
  );
}

/** Which agents are working on something in this chat, and whether they're writing yet. */
function useChatWork(channelId: string): ChatWork[] {
  return useSyncExternalStore(subscribeWork, () => chatWork(channelId), () => NO_WORK);
}

/**
 * Under your latest message (2026-12-15, board "Chat bubbles: smaller, and one avatar only while
 * working"): the one active avatar. It pops in where the reply will land, faces you, splits into
 * three small glass bubbles that bob in a wave while the agent works, and is gone when the reply
 * takes its place (nothing stays beside messages). What it's doing shows in its tooltip; a click
 * opens its panel, with Stop. Reduced motion: three still dots. Work in a thread shows there.
 */
function WorkRows({ channelId, work, onDetails }: { channelId: string; work: ChatWork[]; onDetails?: (agentId: string) => void }) {
  const live = useStore(liveShape);
  const agents = useStore((s) => s.agents);
  const reduced = useMotionReduced();
  if (!work.length) return null;
  const runs = Object.values(live).filter((r) => r.channelId === channelId);
  return (
    <div className="px-(--chat-gutter) pt-1.5 pb-1.5 flex flex-col items-start gap-1">
      {work.map((w) => {
        const agent = agents.find((a) => a.id === w.agentId);
        const mine = runs.filter((r) => r.agentId === w.agentId);
        // only working in a thread: it shows there, not here
        if (!agent || (mine.length > 0 && mine.every((r) => r.threadId))) return null;
        const run = mine.filter((r) => !r.threadId).at(-1);
        // once its words show, the reply itself has taken its place
        if (run?.text) return null;
        const doing = run?.last ? runActivity(run, agents) : "";
        const said = doing ? `is ${doing.toLowerCase()}` : "is working";
        return (
          <button
            key={w.agentId}
            type="button"
            onClick={() => (onDetails ? onDetails(w.agentId) : go({ view: "agents", agentId: w.agentId, tab: "overview" }))}
            aria-label={`${agent.name} ${said}. Open details`}
            title={`${agent.name} ${said}`}
            className="flex size-6 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {reduced ? <StillDots color={agentColor(agent)} size={24} /> : <AgentAvatar agent={agent} size={24} chat={channelId} interactive={false} badge={false} pop />}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The live runs a view shows word by word: the same array until one of them changes, so a run
 * writing somewhere else (another chat, a thread) doesn't render this view.
 */
function useLiveRuns(pick: (r: LiveRun) => boolean): LiveRun[] {
  const last = useRef<LiveRun[]>(NO_RUNS);
  return useStore((s) => {
    const next = Object.values(s.live).filter(pick);
    if (next.length !== last.current.length || next.some((r, i) => r !== last.current[i])) last.current = next;
    return last.current;
  });
}

/** The runs working in each thread of a chat (and in the threads above it), by the thread's first message. */
function useWorkingByThread(channelId: string, under?: string): Map<string, LiveRun[]> {
  const live = useStore(liveShape);
  return useMemo(() => {
    const by = new Map<string, LiveRun[]>();
    for (const r of Object.values(live)) {
      if (r.channelId !== channelId || !r.threadId || (under && !r.threadPath.includes(under))) continue;
      for (const id of new Set([r.threadId, ...r.threadPath])) by.set(id, [...(by.get(id) ?? []), r]);
    }
    return by;
  }, [live, channelId, under]);
}

/**
 * One message in a chat with what sits around it: the line where a new chat starts or the time,
 * the NEW line, and "closed". It renders again only when something about it changes, so a reply
 * being written below (an update for every word) or a message arriving leaves the rest alone.
 */
const ChatRow = memo(function ChatRow({ m, channelId, chatOf, stamp, newRef, grouped, last, replies, working, arrived }: { m: Message; channelId: string; /** every message here, when this one starts a new chat */ chatOf?: Message[]; stamp: boolean; newRef?: RefObject<HTMLDivElement | null>; grouped: boolean; last: boolean; replies?: number; working: LiveRun[]; arrived: boolean }) {
  const onReplies = useCallback(() => go({ view: "chat", channelId, threadId: m.id }), [channelId, m.id]);
  return (
    <div>
      {chatOf ? <ChatDivider at={m.createdAt} chat={m.conversationId!} messages={chatOf} /> : stamp && <TimeDivider at={m.createdAt} />}
      {newRef && (
        <div ref={newRef} className="flex items-center gap-3 px-5 my-2 text-[11px] font-medium tracking-wide text-accent-text">
          <span className="h-px flex-1 bg-accent/40" /> NEW <span className="h-px flex-1 bg-accent/40" />
        </div>
      )}
      <MessageItem m={m} grouped={grouped} last={last} replies={replies} working={working} onReplies={onReplies} />
      {m.parts?.some((p) => p.type === "closed") && <ClosedLine animate={arrived} />}
    </div>
  );
});

/** The same for a reply in a thread. */
const ThreadRow = memo(function ThreadRow({ m, channelId, rootId, stamp, grouped, last, replies, working }: { m: Message; channelId: string; rootId: string; stamp: boolean; grouped: boolean; last: boolean; replies?: number; working: LiveRun[] }) {
  const onReplies = useCallback(() => go({ view: "chat", channelId, threadId: m.id }), [channelId, m.id]);
  return (
    <div>
      {stamp && <TimeDivider at={m.createdAt} />}
      <MessageItem m={m} grouped={grouped} last={last} inThread composerThread={rootId} replies={replies} working={working} onReplies={onReplies} />
    </div>
  );
});

function TimeDivider({ at }: { at: string }) {
  const { clock } = usePrefs();
  return <div className="px-5 py-3 text-center text-[12px] font-medium text-muted"><span className="wall-label">{stampLabel(at, (d) => clockTime(d, clock))}</span></div>;
}

/** The chat that's going on now in this list: a reply into an earlier one says when that was. */
const LatestChat = createContext<string | null>(null);

/**
 * Where a new chat starts, after a quiet break: a line with its date. Clicking it offers
 * "Continue this chat", a reply to that chat's last message, which brings it back for the agent.
 */
function ChatDivider({ at, chat, messages }: { at: string; chat: string; messages: Message[] }) {
  const { clock } = usePrefs();
  const names = useNames();
  const meId = useStore((s) => s.me?.user.id);
  const latest = useContext(LatestChat);
  const label = stampLabel(at, (d) => clockTime(d, clock));
  const last = [...messages].reverse().find((m) => m.conversationId === chat && m.author.id !== "system" && !m.deletedAt);
  const items =
    last && chat !== latest
      ? [
          {
            label: "Continue this chat",
            icon: <CornerUpLeft size={15} />,
            onSelect: () => {
              const name = last.author.kind === "user" && last.author.id === meId ? "you" : last.author.kind === "agent" ? (names.agent(last.author.id)?.name ?? "agent") : (names.member(last.author.id)?.name ?? "Someone");
              startReply(last, `${name} · ${stampLabel(last.createdAt, (d) => clockTime(d, clock))}`);
            },
          },
        ]
      : [];
  return (
    <div className="flex items-center gap-3 px-5 pt-4 pb-2 text-[12px] font-medium text-muted" role={items.length ? undefined : "separator"} aria-label={items.length ? undefined : `New chat, ${label}`}>
      <span className="wall-rule h-px flex-1 bg-line" aria-hidden />
      {items.length ? (
        <Menu
          items={items}
          trigger={(open, toggle) => (
            <button type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-label={`Chat from ${label}`} className={cx("wall-label -mx-2 rounded-md px-2 py-1 hover:text-ink", open && "text-ink")}>
              {label}
            </button>
          )}
        />
      ) : (
        <span className="wall-label">{label}</span>
      )}
      <span className="wall-rule h-px flex-1 bg-line" aria-hidden />
    </div>
  );
}

/** What a brand-new chat says: who you're talking to, or how to get a team going. */
function ChannelIntro({ channel, onAddAgent, onMembers }: { channel: ChannelInfo; onAddAgent: () => void; onMembers: () => void }) {
  const names = useNames();
  const canManage = useStore((s) => s.me?.role !== "guest") && !channel.archivedAt;
  if (channel.kind === "dm") {
    const a = names.agent(channel.name.split(":").pop()!);
    return (
      <div className="px-8 pb-6 pt-10 flex flex-col items-center text-center">
        <AgentAvatar agent={a} size={72} live hero />
        <h2 className="mt-3 t-title">{a?.name}</h2>
      </div>
    );
  }
  const cards: { icon: React.ReactNode; title: string; onClick: () => void }[] = [
    ...(canManage ? [{ icon: <Bot size={18} />, title: "Add agent", onClick: onAddAgent }] : []),
    ...(!channel.archivedAt ? [{ icon: <Paperclip size={18} />, title: "Add files", onClick: () => window.dispatchEvent(new CustomEvent(COMPOSER_ATTACH, { detail: channel.id })) }] : []),
  ];
  // who's on it, leads first, with the role each has on the chart
  const team = teamOf(channel);
  const crew = (team?.members.length ? [...team.members].sort((x, y) => Number(y.lead) - Number(x.lead)).map((m) => ({ id: m.agentId, role: m.lead ? "Leads" : m.role })) : (channel.agentIds ?? []).map((id) => ({ id, role: "" })))
    .map((m) => ({ ...m, agent: names.agent(m.id) }))
    .filter((m): m is typeof m & { agent: Agent } => !!m.agent);
  const first = team?.leadId ? names.agent(team.leadId)?.name : undefined;
  return (
    <div className="px-6 pb-6 pt-8 flex flex-col items-center text-center">
      <ChatAvatar chat={{ kind: "team", agent: null, channel }} size={64} />
      <h2 className="mt-3 t-title">{channel.name}</h2>
      {channel.topic && <p className="mt-1 max-w-sm text-body text-muted">{channel.topic}</p>}
      {crew.length > 0 && (
        <ul aria-label={channel.settings.team ? "On this team" : "In this group chat"} className="mt-5 w-full max-w-xs overflow-hidden rounded-[12px] bg-card divide-y divide-line text-left">
          {crew.slice(0, 6).map((m) => (
            <li key={m.id} className="flex h-[52px] items-center gap-3 px-3.5">
              <AgentAvatar agent={m.agent} size={30} live />
              <span className="min-w-0 flex-1 truncate text-body font-medium">{m.agent.name}</span>
              {m.role && <span className="max-w-[45%] shrink-0 truncate text-[13px] text-muted">{m.role}</span>}
            </li>
          ))}
          {crew.length > 6 && <li className="flex h-[40px] items-center px-3.5 text-[13px] text-muted">and {crew.length - 6} more</li>}
        </ul>
      )}
      {first && !channel.archivedAt && <p className="mt-2 max-w-xs text-[13px] text-muted">{first} answers first and hands work on.</p>}
      {cards.length > 0 && !channel.agentIds?.length && (
        <div className="mt-5 w-full max-w-xs overflow-hidden rounded-[12px] bg-card divide-y divide-line text-left">
          {cards.map((c) => (
            <button key={c.title} type="button" onClick={c.onClick} className="flex h-[46px] w-full items-center gap-3 px-3.5 text-left hover:bg-hover">
              <span className="shrink-0 text-muted">{c.icon}</span>
              <span className="min-w-0 flex-1 text-body font-medium">{c.title}</span>
              <ChevronRight size={15} className="shrink-0 text-faint" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** "Add files" on a new channel's intro asks the composer to open its file picker. */
const COMPOSER_ATTACH = "wisp:composer-attach";
/** A reply started from a message asks that conversation's composer to take focus. */
const COMPOSER_FOCUS = "wisp:composer-focus";

/** Scroll to a message that's on screen and flash it; false when it isn't loaded. */
function flashMessage(id: string): boolean {
  const el = Array.from(document.querySelectorAll<HTMLElement>("[data-message-id]")).find((x) => x.dataset.messageId === id);
  if (!el) return false;
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  el.classList.add("bg-accent-soft");
  setTimeout(() => el.classList.remove("bg-accent-soft"), 1600);
  return true;
}

/** Show where an earlier chat starts: its first message still on screen, or the chat opened at its first message. */
function openChat(channelId: string, chat: string) {
  const first = Array.from(document.querySelectorAll<HTMLElement>("[data-chat]")).find((x) => x.dataset.chat === chat)?.dataset.messageId;
  if (!flashMessage(first ?? chat)) go({ view: "chat", channelId, threadId: null, messageId: chat });
}

/** Press-and-hold and swipe both listen to the same touches. */
function mergeTouch(a: Partial<Record<"onTouchStart" | "onTouchMove" | "onTouchEnd" | "onTouchCancel", (e: React.TouchEvent) => void>>, b: typeof a) {
  const both = (k: keyof typeof a) => (e: React.TouchEvent) => {
    a[k]?.(e);
    b[k]?.(e);
  };
  return { onTouchStart: both("onTouchStart"), onTouchMove: both("onTouchMove"), onTouchEnd: both("onTouchEnd"), onTouchCancel: both("onTouchCancel") };
}

// --- one message --------------------------------------------------------------------------------

/** A hand-off, a note from Bubble AI, or a person's or agent's message. */
function MessageItem(props: { m: Message; grouped?: boolean; last?: boolean; replies?: number; onReplies?: () => void; inThread?: boolean; composerThread?: string; working?: LiveRun[] }) {
  return props.m.author.id === "system" ? <SystemItem {...props} /> : <PersonMessage {...props} />;
}

function SystemItem({ m, replies, onReplies, working = [] }: { m: Message; replies?: number; onReplies?: () => void; working?: LiveRun[] }) {
  const task = m.parts.find((p) => p.type === "task");
  // a step Bubble AI handed out: a row that opens the work in its own sub-thread
  if (task && task.type === "task") return <HandoffRow m={m} taskId={task.taskId} replies={replies} working={working} onOpen={onReplies} />;
  const start = m.parts.find((p) => p.type === "status" && isStartMark(p.text));
  if (start && start.type === "status") return <StartRow m={m} mark={start.text} replies={replies} onReplies={onReplies} />;
  return (
    <div className="px-5 py-1.5 text-xs text-muted flex items-center gap-2" data-message-id={m.id}>
      <span className="wall-rule h-px flex-1 bg-line" />
      {m.parts.map((p, i) => (p.type === "status" || p.type === "notice") && <span key={i} className="wall-label">{p.text}</span>)}
      {m.parts.map((p, i) => p.type === "status" && p.link?.href.startsWith("#/") && <a key={`l${i}`} href={p.link.href} className="wall-label shrink-0 whitespace-nowrap underline underline-offset-2 hover:text-ink">{p.link.label}</a>)}
      {m.body && <span className="wall-label text-center">{m.body.replace(/\*\*/g, "")}</span>}
      {m.parts.map((p) => p.type === "routine" && <RoutineChip key={p.routineId} id={p.routineId} />)}
      <span className="wall-rule h-px flex-1 bg-line" />
    </div>
  );
}

/** The message that opens a run a start began (a schedule, an app, a web link): what the team was given, and how far it's got. */
function StartRow({ m, mark, replies, onReplies }: { m: Message; mark: string; replies?: number; onReplies?: () => void }) {
  const Icon = mark === SCHEDULE_MARK ? Clock : mark === HOOK_MARK ? Link2 : Zap;
  return (
    <div className="flex gap-3 px-5 py-2" data-message-id={m.id}>
      <span className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-chip text-muted">
        <Icon size={16} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="text-[13.5px] font-semibold">{mark}</span>
          <span className="text-xs text-muted">{new Date(m.createdAt).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })}</span>
        </div>
        <div className="mt-0.5 line-clamp-6 whitespace-pre-wrap break-words text-body">{m.body}</div>
        <FlowStrip channelId={m.channelId} threadId={m.id} />
        {onReplies && (
          <button type="button" onClick={onReplies} className="mt-1 text-[14px] text-muted hover:text-ink">
            {replies ? `${replies} ${replies === 1 ? "reply" : "replies"}` : "Open the thread"}
          </button>
        )}
      </div>
    </div>
  );
}

function useTask(id: string): TaskRow | null {
  const version = useStore((s) => s.tasksVersion);
  const [task, setTask] = useState<TaskRow | null>(null);
  useEffect(() => {
    const key = String(version);
    let p = taskCache.get(key);
    if (!p) {
      taskCache.clear();
      taskCache.set(key, (p = api<TaskRow[]>("GET", "/api/tasks").catch(() => [])));
    }
    let live = true;
    p.then((list) => live && setTask(list.find((t) => t.id === id) ?? null));
    return () => {
      live = false;
    };
  }, [id, version]);
  return task;
}

/** "› Handed to Pappy · 4 replies · Working": opens the hand-off's own thread. */
function HandoffRow({ m, taskId, replies, working, onOpen }: { m: Message; taskId: string; replies?: number; working: LiveRun[]; onOpen?: () => void }) {
  const task = useTask(taskId);
  const agents = useStore((s) => s.agents);
  const agent = task?.toAgentId ? agents.find((a) => a.id === task.toAgentId) : undefined;
  const st = task ? taskState(task) : null;
  const busy = working.length > 0;
  const state = busy ? "Working" : st?.label;
  return (
    <div className="px-(--chat-gutter) py-1" data-message-id={m.id}>
      <button
        onClick={onOpen}
        title={task?.title}
        className="inline-flex max-w-full items-center gap-2 h-9 rounded-[8px] border border-control-line bg-control pl-3 pr-3.5 text-[14px] hover:bg-hover"
      >
        <ChevronRight size={14} className="shrink-0 text-muted" />
        <span className="truncate">
          Handed to <b className="font-medium">{agent?.name ?? m.body.match(/^@([\w-]+)/)?.[1] ?? "an agent"}</b>
        </span>
        {!!replies && <span className="shrink-0 text-muted">· {replies} {replies === 1 ? "reply" : "replies"}</span>}
        {state && (
          <span className={cx("shrink-0 inline-flex items-center gap-1", st?.tone === "bad" ? "text-bad" : st?.tone === "ok" ? "text-ok" : "text-muted")}>
            · {busy && <span className="size-1.5 rounded-full bg-st-working animate-pulse" aria-hidden />}
            {state}
          </span>
        )}
      </button>
    </div>
  );
}

export function PersonMessage({ m, grouped, last = true, replies, onReplies, inThread, composerThread, working = [] }: { m: Message; grouped?: boolean; last?: boolean; replies?: number; onReplies?: () => void; inThread?: boolean; composerThread?: string; working?: LiveRun[] }) {
  const { clock } = usePrefs();
  const names = useNames();
  const handles = useHandleNames();
  const colors = useHandleColors();
  const links = useFileLinks(m.channelId, m.author, m.parts);
  const rendered = useMemo(() => (m.body ? renderMessage(m.body, { handles, colors, files: links.owners }) : ""), [m.body, handles, colors, links.owners]);
  // a first chat's hello types in once and underlines what it already knows
  const html = useFirstHelloHtml(m, rendered);
  const cards = useMemo(() => linkCards(m.body), [m.body]);
  const previews = useMemo(() => linkPreviews(m.body), [m.body]);
  const isSummary = m.parts.some((p) => p.type === "summary");
  const [menu, setMenu] = useState<{ at: { x: number; y: number } | null } | null>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const colRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const agent = m.author.kind === "agent" ? names.agent(m.author.id) : undefined;
  // an agent from another workspace that was let in: its name and where it's from
  const visitor = useVisitorNames().find((v) => !agent && m.author.kind === "agent" && v.agentId === m.author.id);
  const name = agent ? agent.name : visitor ? visitorName(visitor) : (names.member(m.author.id)?.name ?? "Someone");
  const time = clockTime(m.createdAt, clock);
  const solo = useContext(SoloAgent);
  const arrived = useContext(FreshMessages).has(m.id);
  // the DM's own agent already lives in the pill above: no ghost or name on its messages
  const home = !!agent && agent.id === solo;
  const pinned = useStore((s) => !!s.channels.find((c) => c.id === m.channelId)?.pinnedIds.includes(m.id));
  // like Messages: what you wrote sits on the right in your own color, with no name or picture
  const meId = useStore((s) => s.me?.user.id);
  const mine = m.author.kind === "user" && m.author.id === meId;
  const startsAt = composerThread ?? undefined;
  // a reply into an earlier chat says which one, in the bar above the message box
  const latest = useContext(LatestChat);
  const earlier = !!m.conversationId && !!latest && m.conversationId !== latest;
  const actions = useMessageActionList(m, {
    onReply: () => startReply(m, earlier ? `${mine ? "you" : name} · ${stampLabel(m.createdAt, (d) => clockTime(d, clock))}` : name, startsAt),
    // a message already in a thread opens a sub-thread; the thread's own first message has nowhere deeper to go
    onThread: onReplies,
    onEdit: () => setEditing(true),
    onDelete: () => setDeleting(true),
  });
  const press = useLongPress(() => setMenu({ at: null }), !m.deletedAt && actions.length > 0);
  const swipe = useSwipeToThread(!m.deletedAt ? onReplies : undefined);
  const touch = mergeTouch(press, swipe.handlers);
  const openMenu = (at: { x: number; y: number } | null) => !m.deletedAt && actions.length > 0 && setMenu({ at });
  const hasChange = m.parts.some((p) => p.type === "change");
  // what was pointed at sits above the words, inside the message
  const picks = useMemo(() => m.parts.flatMap((p) => (p.type === "screen" ? p.picks : [])), [m.parts]);
  // the numbers in the words that mean one of them read as numerals, as they were typed
  const words = useMemo(() => (picks.length ? numberedHtml(html, new Set(picks.map((p) => p.n))) : html), [html, picks]);
  const quote = m.replyTo;
  // a message that is only a link shows just its card, like Messages
  const onlyLink = previews.length === 1 && !quote && m.body.trim() === previews[0].url && !picks.length;
  const showBubble = !m.deletedAt && (!!html || !!quote || picks.length > 0) && !hasChange && !onlyLink;

  return (
    <div
      data-message-id={m.id}
      data-chat={m.conversationId}
      {...touch}
      onClick={links.onClick}
      onContextMenu={(e) => {
        press.onContextMenu?.(e);
        if (e.defaultPrevented || window.matchMedia("(hover: none)").matches) return;
        // text you selected in it keeps the browser's own menu, for copying a part
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && e.currentTarget.contains(sel.anchorNode)) return;
        e.preventDefault();
        openMenu({ x: e.clientX, y: e.clientY });
      }}
      onWheel={swipe.handlers.onWheel}
      className={cx("msg-press relative px-(--chat-gutter) flex items-end gap-2 rounded-lg transition-colors", mine ? "justify-end" : "justify-start", last ? "pb-1.5" : "pb-1", !grouped && "pt-2.5", m.reactions?.some((r) => r.actors.length) && "pt-3.5")}
    >
      <div
        ref={colRef}
        tabIndex={m.deletedAt ? undefined : 0}
        aria-haspopup={m.deletedAt ? undefined : "menu"}
        aria-label={m.deletedAt ? undefined : `${mine ? "You" : name}: ${snippetOf(m) || "message"}. Press Enter for actions.`}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " " || e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            e.preventDefault();
            openMenu(null);
          }
        }}
        data-dragging={swipe.dragging}
        style={swipe.dx ? { transform: `translateX(${swipe.dx}px)` } : undefined}
        className={cx("m-swipe relative min-w-0 flex flex-col max-w-[90%] md:max-w-[82%] rounded-[18px] outline-none focus-visible:ring-2 focus-visible:ring-ring touch-pan-y", mine ? "items-end" : "items-start")}
      >
        {swipe.dx > 0 && (
          <span
            aria-hidden
            className={cx("absolute -left-10 top-1/2 -mt-3.5 size-7 rounded-full grid place-items-center transition-colors", swipe.dx >= SWIPE_ARM ? "bg-accent text-accent-ink" : "bg-chip text-muted")}
            style={{ opacity: Math.min(swipe.dx / SWIPE_ARM, 1), transform: `scale(${0.6 + 0.4 * Math.min(swipe.dx / SWIPE_ARM, 1)})` }}
          >
            <MessageSquare size={14} />
          </span>
        )}
        {!grouped && !home && !mine && (
          <div className="wall-label px-3.5 pb-0.5 text-[12px] text-muted flex items-center gap-1.5">
            {name}
            {pinned && <Pin size={11} aria-label="Pinned" />}
          </div>
        )}
        {mine && pinned && (
          <span className="wall-label text-[11px] text-muted inline-flex items-center gap-0.5 mb-0.5 mr-1">
            <Pin size={11} /> Pinned
          </span>
        )}
        {!m.deletedAt && m.parts.some((p) => p.type === "checkback") && (
          <CheckbackLabel
            from={m.context ? chatName(m.context.at, (d) => clockTime(d, clock)) : undefined}
            onFrom={m.context ? () => openChat(m.channelId, m.context!.conversationId) : undefined}
          />
        )}
        {!m.deletedAt && <AppleReadLines parts={m.parts} />}
        {m.deletedAt ? (
          <div className="bubble them text-body text-muted italic">This message was deleted.</div>
        ) : (
          showBubble && (
            <div ref={bubbleRef} className={cx("bubble relative text-[14.5px]", mine ? "me" : "them", last && !previews.length && "tail", arrived && (mine ? "m-bubble-me" : "m-bubble-them"), picks.length > 0 && "has-picks")} title={time}>
              {quote && (
                <button
                  type="button"
                  className="quote"
                  onClick={() => {
                    if (!flashMessage(quote.id)) go({ view: "chat", channelId: m.channelId, threadId: m.threadId, messageId: quote.id });
                  }}
                  aria-label="Go to the message this replies to"
                >
                  <b className="block font-medium">
                    {quote.author.kind === "user" && quote.author.id === meId ? "You" : (quote.author.kind === "agent" ? names.agent(quote.author.id)?.name : names.member(quote.author.id)?.name) ?? "Someone"}
                    {/* from an earlier chat: when it was said */}
                    {quote.createdAt && quote.conversationId && m.conversationId && quote.conversationId !== m.conversationId && <span className="font-normal opacity-80"> · {stampLabel(quote.createdAt, (d) => clockTime(d, clock))}</span>}
                  </b>
                  <span className="line-clamp-2">{quote.deleted ? "This message was deleted." : quote.snippet}</span>
                </button>
              )}
              {picks.length > 0 && <MessagePicks picks={picks} />}
              {isSummary ? (
                <details className="text-sm">
                  <summary className="cursor-pointer text-muted">Summary of the conversation</summary>
                  <div className="prose-w mt-2" dangerouslySetInnerHTML={{ __html: html }} />
                </details>
              ) : (
                html && <div className="prose-w" dangerouslySetInnerHTML={{ __html: m.editedAt ? withEditedMark(words, clockTime(m.editedAt, clock)) : words }} />
              )}
            </div>
          )
        )}
        {!m.deletedAt &&
          cards.map((c) => (
            <a key={c.url} href={c.url} target="_blank" rel="noreferrer" className="mt-1 flex w-full max-w-sm items-center gap-3 rounded-3xl bg-card px-3.5 py-2.5 hover:bg-hover">
              <span className="size-9 rounded-[8px] bg-chip grid place-items-center text-muted">{c.kind === "PR" ? <GitPullRequest size={16} /> : <CircleDot size={16} />}</span>
              <span className="min-w-0">
                <span className="block text-[11px] text-muted">GitHub · {c.kind === "PR" ? "Pull request" : "Issue"}</span>
                <span className="block text-sm font-medium truncate">
                  {c.repo} #{c.num}
                </span>
              </span>
            </a>
          ))}
        {!m.deletedAt && previews.map((p) => <LinkCard key={p.url} preview={p} mine={mine} />)}
        {!m.deletedAt && (
          <CardAuthor.Provider value={m.author.kind === "agent" ? { agentId: m.author.id, channelId: m.channelId, threadId: m.threadId } : null}>
            <Parts parts={m.parts} body={m.body} agentName={agent?.name} agentId={agent?.id} at={m.createdAt} />
          </CardAuthor.Provider>
        )}
        {!m.deletedAt && <LoopParts m={m} arrived={arrived} />}
        {(!!replies || working.length > 0) && onReplies && !inThread && (
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {!!replies && (
              <button onClick={onReplies} className="h-8 px-3 rounded-[8px] border border-control-line bg-control text-[14px] hover:bg-hover inline-flex items-center gap-1.5">
                <MessageSquare size={13} /> {replies} {replies === 1 ? "reply" : "replies"} <ChevronRight size={13} className="text-muted" />
              </button>
            )}
            {working.length > 0 && <ThreadWork runs={working} threadId={m.id} onClick={onReplies} />}
          </div>
        )}
        {(!!replies || working.length > 0) && onReplies && inThread && (
          <button onClick={onReplies} className="mt-1 h-8 px-3 rounded-[8px] border border-control-line bg-control text-[14px] hover:bg-hover inline-flex items-center gap-1.5">
            <MessageSquare size={13} /> {replies ? `${replies} ${replies === 1 ? "reply" : "replies"}` : "Working"} <ChevronRight size={13} className="text-muted" />
          </button>
        )}
      </div>
      {menu && (
        <MessageMenu
          actions={actions}
          at={menu.at}
          mine={mine}
          source={bubbleRef.current ?? colRef.current}
          preview={
            bubbleRef.current ? (
              <div className={cx("bubble text-[14.5px]", mine ? "me" : "them", picks.length ? "has-picks" : "!max-w-none")}>
                {picks.length > 0 && <MessagePicks picks={picks} inert />}
                {(html || !picks.length) && <div className="prose-w line-clamp-[12]" dangerouslySetInnerHTML={{ __html: words || "&nbsp;" }} />}
              </div>
            ) : undefined
          }
          onClose={() => setMenu(null)}
        />
      )}
      {editing && <EditMessageDialog m={m} onClose={() => setEditing(false)} />}
      {deleting && <DeleteMessageDialog m={m} onClose={() => setDeleting(false)} />}
      {links.preview}
    </div>
  );
}

/** "(edited)" at the end of the last paragraph, like Slack, rather than on a line of its own. */
function withEditedMark(html: string, at: string) {
  const mark = `<span class="text-[11px] opacity-60" title="Edited ${at}"> (edited)</span>`;
  const t = html.trimEnd();
  return t.endsWith("</p>") ? t.slice(0, -4) + mark + "</p>" : t + mark;
}

/** GitHub PR and issue links get a small card, like Buzz. Parsed locally; nothing is fetched. */
/** A large link card: the picture on top when the link is one, then the title and the domain. */
function LinkCard({ preview, mine }: { preview: LinkPreview; mine: boolean }) {
  const [broken, setBroken] = useState(false);
  return (
    <a href={preview.url} target="_blank" rel="noreferrer" className={cx("link-card mt-1 flex w-[320px] max-w-full flex-col overflow-hidden rounded-[18px] bg-[var(--bubble-them)] outline-none transition-[filter] duration-150 hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring dark:hover:brightness-110", mine && "self-end")}>
      {/* no picture, no empty grey box: just the title and the domain */}
      {preview.image && !broken && <img src={preview.image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} className="aspect-[16/10] w-full bg-chip object-cover" />}
      <span className="flex flex-col gap-0.5 px-3.5 pb-2.5 pt-2">
        <span className="line-clamp-2 text-[15px] font-semibold leading-5 text-ink">{preview.title}</span>
        <span className="truncate text-[13px] text-muted">{preview.domain}</span>
      </span>
    </a>
  );
}

function linkCards(body: string) {
  const out: { url: string; repo: string; num: string; kind: "PR" | "Issue" }[] = [];
  for (const m of body.matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues)\/(\d+)/g)) {
    if (!out.some((c) => c.url === m[0])) out.push({ url: m[0], repo: m[1], num: m[3], kind: m[2] === "pull" ? "PR" : "Issue" });
  }
  return out.slice(0, 3);
}

function Parts({ parts, body = "", agentName, agentId, at }: { parts: MessagePart[]; body?: string; agentName?: string; agentId?: string; at?: string }) {
  const tools = parts.filter((p) => p.type === "tool_call");
  // the pictures of what was pointed at show in the message itself, not as files too
  const pointed = pickFiles(parts.flatMap((p) => (p.type === "screen" ? p.picks : [])));
  const files = parts.filter((p) => p.type === "file" && !pointed.includes(p.fileId));
  const status = parts.filter((p) => p.type === "status");
  const { toolCalls } = usePrefs();
  const [open, setOpen] = useState(toolCalls === "expanded");
  const summary = useMemo(() => workSummary(tools.flatMap((t) => (t.type === "tool_call" ? [{ name: t.name, input: t.input }] : []))), [parts]); // eslint-disable-line react-hooks/exhaustive-deps
  // a failed run says so in one quiet line; why it failed opens from that line
  const failed = parts.some((p) => p.type === "run_failed");
  const why = status.flatMap((p) => (p.type === "status" && p.text !== "Voice message" ? [p.text.replace(/`/g, "")] : [])).join("\n");
  // what it did (tools, what it saved to memory, the skills it learned or used) folds into one line
  const saved = savedMemories(tools);
  const shown = toolCalls === "hidden" ? [] : tools;
  const did = (toolCalls === "hidden" ? saved.length : tools.length) + parts.filter((p) => p.type === "skill").length;
  return (
    <>
      {parts.map((p) => p.type === "discussion" && <DiscussionCard key={p.discussionId} id={p.discussionId} />)}
      {parts.map((p, i) => p.type === "computer" && <ComputerPart key={`c${i}`} computerId={p.computerId} request={p.request} agentName={agentName} agentId={agentId} />)}
      {parts.map((p) => p.type === "approval" && <ApprovalCard key={p.approvalId} id={p.approvalId} />)}
      {parts.map((p) => p.type === "routine" && <RoutineChip key={p.routineId} id={p.routineId} />)}
      {parts.map((p) => p.type === "task" && <TaskChip key={p.taskId} id={p.taskId} body={body} />)}
      {parts.map((p, i) => p.type === "taught" && <TaughtCard key={`s${i}`} taskId={p.taskId} name={p.name} />)}
      {parts.map((p, i) => p.type === "context" && <ContextCard key={`x${i}`} usage={p.usage} />)}
      {parts.map((p) => p.type === "change" && <ChangeCard key={p.changeId} id={p.changeId} fallback={body} />)}
      {parts.map((p, i) => p.type === "connect" && <ConnectCard key={`k${i}`} apps={p.apps} />)}
      {parts.map((p, i) => p.type === "notice" && <div key={`n${i}`} className="wall-label mt-1 px-1 text-xs text-muted whitespace-pre-wrap">{p.text}</div>)}
      {files.length > 0 && (
        <div className="mt-1 flex flex-wrap items-start gap-2">
          {files.map((f) => f.type === "file" && <FileChip key={f.fileId} id={f.fileId} name={f.name} />)}
        </div>
      )}
      {status.map(
        (s, i) =>
          s.type === "status" &&
          (s.text === "Voice message" || !failed) &&
          // a run you stopped didn't fail: it says so quietly
          (s.text === "Run failed: cancelled" ? (
            <div key={i} className="wall-label mt-1 px-1 text-[14px] text-muted">Stopped.</div>
          ) : OWN_REPORTS.includes(s.text) ? (
            // how something it did on its own went: news, not a fault
            <div key={i} className="wall-label mt-1 px-1 text-[13px] text-muted">{s.text}</div>
          ) : (
            <div key={i} className={cx("mt-1 px-1", s.text === "Voice message" ? "wall-label text-[11px] text-faint inline-flex items-center gap-1" : "text-sm text-bad")}>{s.text === "Voice message" && <Mic size={11} />}{s.text.replace(/`/g, "")}</div>
          )),
      )}
      {parts.map((p) => p.type === "run_failed" && <RunFailed key={p.runId} part={p} agentId={agentId} detail={why} at={at} />)}
      {did > 0 && (
        <div className="mt-1 w-full max-w-md">
          <button onClick={() => setOpen(!open)} aria-expanded={open} className="wall-label flex items-center gap-1 rounded-md px-1 text-xs leading-5 text-muted hover:text-ink">
            {didThings(did)}
            <ChevronRight size={12} className={cx("shrink-0", open && "rotate-90")} aria-hidden />
          </button>
          {open && (
            <>
              <SkillLines parts={parts} />
              <Remembered saved={saved} />
              {shown.length > 0 && (
                <div className="mt-1.5 overflow-hidden rounded-[12px] bg-card divide-y divide-line">
                  {/* one line of what it did, like "Searched the web · read 6 pages"; then each tool call */}
                  <div className="px-4 py-2 text-[14px] font-medium text-muted">{summary}</div>
                  {shown.map(
                    (t, i) =>
                      t.type === "tool_call" && (
                        <details key={i} className="text-xs">
                          <summary className="px-4 py-2 cursor-pointer text-[14px]">{toolLine(t.name, t.input)}</summary>
                          <pre className="px-4 pb-2 overflow-x-auto whitespace-pre-wrap break-all font-mono text-muted">
                            {JSON.stringify(t.input, null, 2)}
                            {t.output !== undefined && `\n→ ${typeof t.output === "string" ? t.output : JSON.stringify(t.output, null, 2)}`}
                          </pre>
                        </details>
                      ),
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}

/** What the agent learned or followed in this reply: one quiet line each ("Learned: order-pizza", "Using order-pizza") that opens the skill. */
export function SkillLines({ parts }: { parts: MessagePart[] }) {
  const lines = parts.flatMap((p) => (p.type === "skill" ? [p] : [])).sort((a, b) => Number(a.action !== "learned") - Number(b.action !== "learned"));
  if (!lines.length) return null;
  return (
    <>
      {lines.map((p) => (
        <a
          key={`${p.action}:${p.skillId}`}
          href={href({ view: "settings", page: "skills", item: p.skillId })}
          className={cx("wall-label m-work mt-1 flex w-fit max-w-full items-center gap-1.5 px-1 text-xs hover:underline", p.action === "learned" ? "font-medium text-ink" : "text-muted")}
        >
          <Book size={12} strokeWidth={2} aria-hidden className={cx("shrink-0", p.action === "learned" ? "text-badge" : "text-muted")} />
          <span className="truncate">{p.action === "learned" ? `Learned: ${p.slug}` : `Using ${p.slug}`}</span>
        </a>
      ))}
    </>
  );
}

const prettyTool = (n: string) => n.replace(/^mcp__(?:wisp|warren)__/, "").replace(/^mcp__/, "").replace(/^(?:wisp|warren)\./, "");

/** What the agent saved to memory during this reply: the tool calls that did save, with where each landed. */
function savedMemories(tools: MessagePart[]): { kind: string; text: string; path: string | null }[] {
  return tools.flatMap((t) => {
    if (t.type !== "tool_call" || prettyTool(t.name) !== "memory_remember") return [];
    const out = typeof t.output === "string" ? t.output : JSON.stringify(t.output ?? "");
    if (/Not saved|Error/i.test(out)) return [];
    const input = (t.input ?? {}) as { kind?: string; text?: string; status?: string };
    const path = out.match(/(people\/[^\s"\\]+?\.md)/)?.[1] ?? null;
    const text = input.text ?? (input.status ? `marked a plan ${input.status}` : "updated a memory");
    return [{ kind: input.kind ?? "", text, path }];
  });
}

/** What the agent saved about someone during this reply, so you can see (and fix) it right where it happened. */
function Remembered({ saved }: { saved: ReturnType<typeof savedMemories> }) {
  if (!saved.length) return null;
  return (
    <>
      {saved.map((r, i) => (
        <a key={i} href={r.path ? `#/vault/${r.path}` : "#/about"} className="wall-label m-work mt-1 flex w-fit max-w-full items-center gap-1.5 px-1 text-xs text-muted hover:underline">
          <Brain size={12} strokeWidth={2} aria-hidden className="shrink-0" />
          <span className="truncate">Remembered: {r.text}</span>
        </a>
      ))}
    </>
  );
}

/** Pictures' sizes, kept between visits so a chat opens with room for them (see FileChip). */
const IMAGE_SIZES = "bubble.imageSizes";
let imageSizes: Record<string, { w: number; h: number }> | null = null;
function imageSize(id: string): { w: number; h: number } | null {
  if (!imageSizes) {
    try {
      imageSizes = JSON.parse(localStorage.getItem(IMAGE_SIZES) ?? "{}") ?? {};
    } catch {
      imageSizes = {};
    }
  }
  return imageSizes![id] ?? null;
}
function rememberImageSize(id: string, w: number, h: number) {
  if (!w || !h) return;
  const had = imageSize(id);
  if (had && had.w === w && had.h === h) return;
  const all = { ...imageSizes, [id]: { w, h } };
  // the newest few hundred are plenty
  const keys = Object.keys(all);
  imageSizes = Object.fromEntries(keys.slice(Math.max(0, keys.length - 500)).map((k) => [k, all[k]]));
  try {
    localStorage.setItem(IMAGE_SIZES, JSON.stringify(imageSizes));
  } catch {}
}

/**
 * A file in a message. Text, images and PDFs open in a preview (with Download); anything else
 * downloads, and the chip says so while it does.
 */
function FileChip({ id, name }: { id: string; name: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [saving, save] = useSave(id, name);
  const kind = fileKind(name);
  useEffect(() => {
    if (kind !== "image") return;
    let u: string | null = null;
    fileUrl(id).then((x) => setUrl((u = x)), () => {});
    return () => {
      if (u) URL.revokeObjectURL(u);
    };
  }, [id, kind]);
  const open = () => (kind !== "other" ? setPreview(true) : void save());
  const dialog = preview && <FilePreview id={id} name={name} onClose={() => setPreview(false)} />;
  const size = kind === "image" ? imageSize(id) : null;
  // its size from last time, so the picture takes its place before it loads and nothing below it moves
  const box = size ? { width: Math.min(size.w, (256 * size.w) / size.h), aspectRatio: `${size.w} / ${size.h}` } : undefined;
  if (kind === "image" && url)
    return (
      <>
        <button type="button" onClick={() => setPreview(true)} aria-label={`Open ${name}`} className="block max-w-full cursor-pointer rounded-3xl outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <img
            src={url}
            alt={name}
            onLoad={(e) => rememberImageSize(id, e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
            style={box}
            className="max-h-64 max-w-full rounded-3xl"
          />
        </button>
        {dialog}
      </>
    );
  if (kind === "image" && box) return <div aria-hidden style={box} className="max-h-64 max-w-full rounded-3xl bg-chip" />;
  return (
    <>
      <button onClick={() => void open()} aria-busy={saving === "busy"} className="flex items-center gap-2.5 rounded-2xl bg-card px-3.5 py-2.5 text-sm hover:bg-hover">
        {saving === "busy" ? <Loader2 size={16} className="text-muted animate-spin" /> : saving === "saved" || saving === "started" ? <Check size={16} className="text-ok" /> : <FileText size={16} className="text-muted" />} {name}
        {saving && saving !== "busy" && <span className="text-muted" role="status">· {SAVE_WORDS[saving]}</span>}
      </button>
      {dialog}
    </>
  );
}

/**
 * An agent's reply as it streams in, before it's posted: its words so far. What it's doing shows
 * once, beside its small bubble under your message (WorkRows, with Stop in its panel), not again here.
 */
function StreamingItem({ run }: { run: LiveRun }) {
  const names = useNames();
  const handles = useHandleNames();
  const colors = useHandleColors();
  const agent = names.agent(run.agentId);
  const links = useFileLinks(run.channelId, { kind: "agent", id: run.agentId });
  const html = useMemo(() => (run.text ? renderMarkdown(run.text, { handles, colors, files: links.owners }) : ""), [run.text, handles, colors, links.owners]);
  const computerId = agent?.computerId;
  const home = useContext(SoloAgent) === run.agentId;
  const screen = run.usedComputer && !!computerId;
  if (!html && !screen) return null;
  return (
    <div className="px-(--chat-gutter) pt-1 pb-1.5 flex items-end">
      <div className="min-w-0 flex flex-col items-start gap-[3px] max-w-[90%] md:max-w-[82%]">
        {!home && <div className="wall-label px-3.5 pb-0.5 text-[12px] text-muted">{agent?.name ?? "Agent"}</div>}
        {html && <div className="bubble them text-[14.5px]" onClick={links.onClick}><div className="prose-w" dangerouslySetInnerHTML={{ __html: html }} /></div>}
        {screen && <ComputerPart computerId={computerId} agentId={run.agentId} />}
      </div>
    </div>
  );
}

// --- thread -------------------------------------------------------------------------------------

function ThreadPanel({ channelId, rootId, agentId, messageId }: { channelId: string; rootId: string; agentId?: string; messageId?: string }) {
  const root = useStore((s) => s.messages[channelId]?.find((m) => m.id === rootId) ?? s.roots[rootId] ?? Object.values(s.threads).flat().find((m) => m.id === rootId));
  const removed = useStore((s) => s.removedRoots[rootId]);
  const replies = useStore((s) => s.threads[rootId]);
  const replyCounts = useStore((s) => s.replyCounts);
  const loadThread = useStore((s) => s.loadThread);
  const ref = useRef<HTMLDivElement>(null);
  const history = useMessageHistory(channelId, rootId, messageId, ref, replies);
  const fresh = useFreshIds(rootId, replies);
  // the hub sends a thread's root with its replies, so a thread that finished loading with neither isn't there
  const loadingThread = useStore((s) => s.loadingMessages[conversationKey(channelId, rootId)]);
  const gone = !root && !removed && !!replies && replies.length === 0 && !loadingThread && !history.error;
  // what's being written in this thread re-renders it word by word; work further down only as it starts and stops
  const streaming = useLiveRuns((r) => r.channelId === channelId && r.threadId === rootId);
  const shape = useStore(liveShape);
  const below = useMemo(() => Object.values(shape).filter((r) => r.channelId === channelId && r.threadPath.includes(rootId)), [shape, channelId, rootId]);
  const working = useWorkingByThread(channelId, rootId);
  const helpers = useHelperSpots(channelId, rootId, replies);
  // where each reply sits among its neighbours: worked out when the replies change, not for every word written below
  const places = useMemo(
    () =>
      (replies ?? []).map((m, i, all) => {
        const stamp = needsStamp(all[i - 1], m);
        const next = all[i + 1];
        return { stamp: stamp && i > 0, grouped: !stamp && isGrouped(all[i - 1], m), last: !next || needsStamp(m, next) || !isGrouped(m, next) };
      }),
    [replies],
  );

  useEffect(() => {
    void loadThread(channelId, rootId).catch(() => {});
  }, [channelId, rootId, loadThread]);
  const threadPinned = useRef(true);
  const threadHold = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (history.prepended.current) { history.prepended.current = false; return; }
    // follow the latest reply only when the reader is already there; a growing reply must not
    // pull them back down while they scroll up through older ones
    if (!shouldFollowLatest({ pinned: threadPinned.current, interacting: threadHold.current })) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (gap < 2) return;
    el.scrollTop = el.scrollHeight;
  }, [replies?.length, streaming.map((r) => `${r.runId}${r.text.length}`).join()]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => go({ view: "chat", channelId, threadId: null });
  // a sub-thread goes back to the thread it branched off from
  const parent = root?.threadId ?? null;
  const open = (id: string) => go({ view: "chat", channelId, threadId: id });
  const handoff = root?.author.id === "system" ? root.parts.find((p) => p.type === "task") : undefined;
  return (
    <RightPane label={parent ? "Sub-thread" : handoff ? "Hand-off" : "Thread"} className="!bg-panel">
      {handoff && handoff.type === "task" ? (
        <HandoffHeader taskId={handoff.taskId} runs={[...streaming, ...below]} parent={parent} onBack={parent ? () => open(parent) : close} onClose={close} />
      ) : (
        <ThreadHeader channelId={channelId} parent={parent} onBack={parent ? () => open(parent) : close} onClose={close} />
      )}
      {!parent && <FlowStrip channelId={channelId} threadId={rootId} />}
      <div
        ref={ref}
        className="thread-scroll flex-1 overflow-y-auto overscroll-x-none py-3"
        onTouchStart={() => { threadHold.current = true; threadPinned.current = false; }}
        onTouchEnd={() => { threadHold.current = false; const el = ref.current; if (el) threadPinned.current = isNearBottom(el); }}
        onWheel={() => { threadHold.current = true; threadPinned.current = false; window.setTimeout(() => { threadHold.current = false; const el = ref.current; if (el) threadPinned.current = isNearBottom(el); }, 180); }}
        onScroll={(e) => { if (!threadHold.current) threadPinned.current = isNearBottom(e.currentTarget); }}
      >
        {history.controls}
        {removed && <p role="status" className="px-5 py-2 text-xs text-muted">This message was deleted.</p>}
        {gone && <p role="status" className="px-5 py-6 text-sm text-muted text-center">This thread isn't here any more.</p>}
        {/* the message it started from, as a bubble like the chat's own */}
        {!removed && root && (handoff && handoff.type === "task" ? <HandoffBrief m={root} taskId={handoff.taskId} /> : <ThreadRow m={root} channelId={channelId} rootId={rootId} stamp grouped={false} last working={NO_RUNS} />)}
        {!gone && !(replies && replies.length === 0 && !history.error) && (
          <div className="flex items-center gap-3 px-5 py-2 text-[13px] text-muted">
            <span className="h-px flex-1 bg-line" />
            {history.error ? "" : replies ? `${replies.length} ${replies.length === 1 ? "reply" : "replies"}` : "Loading…"}
            <span className="h-px flex-1 bg-line" />
          </div>
        )}
        <FreshMessages.Provider value={fresh}>
        {replies?.map((m, i) => (
          <Fragment key={m.id}>
            <ThreadRow m={m} channelId={channelId} rootId={rootId} stamp={places[i].stamp} grouped={places[i].grouped} last={places[i].last} replies={replyCounts[m.id]} working={working.get(m.id) ?? NO_RUNS} />
            {helpers.map((h) => h.after === m.id && <HelperRowsAt key={h.session.id} session={h.session} />)}
          </Fragment>
        ))}
        </FreshMessages.Provider>
        {streaming.map((r) => (
          <StreamingItem key={r.runId} run={r} />
        ))}
        {helpers.map((h) => h.after === null && <HelperRowsAt key={h.session.id} session={h.session} />)}
      </div>
      {!removed && !gone && <Composer channelId={channelId} threadId={rootId} agentId={agentId} placeholder={handoff && handoff.type === "task" ? "Reply…" : "Reply…"} />}
    </RightPane>
  );
}

function ThreadHeader({ channelId, parent, onBack, onClose }: { channelId: string; parent: string | null; onBack: () => void; onClose: () => void }) {
  const channel = useStore((s) => s.channels.find((c) => c.id === channelId));
  const dmAgent = useStore((s) => (channel?.kind === "dm" ? s.agents.find((a) => channel.name.endsWith(`:${a.id}`)) : undefined));
  const who = channel ? (channel.kind === "dm" ? `with ${dmAgent?.name ?? "your agent"}` : `in ${channel.name}`) : null;
  // centred, as the chat's own header is: who it's with, and that it's a thread
  return (
    <header className="h-[4.5rem] shrink-0 px-3 grid grid-cols-[1fr_auto_1fr] items-center gap-2 border-b border-line safe-top box-content">
      <span className={cx("justify-self-start", !parent && "lg:invisible")}>
        <button onClick={onBack} className="circle circle-sm" aria-label={parent ? "Back to the thread it came from" : "Back"} title={parent ? "Back to the thread it came from" : undefined}>
          <ChevronLeft size={20} />
        </button>
      </span>
      <div className="flex min-w-0 flex-col items-center text-center">
        {dmAgent && <AgentAvatar agent={dmAgent} size={28} interactive={false} />}
        <div className="mt-0.5 max-w-[60vw] truncate text-[13px] font-semibold leading-tight">{who ?? (parent ? "Sub-thread" : "Thread")}</div>
        {who && <div className="text-[12px] leading-tight text-muted">{parent ? "Sub-thread" : "Thread"}</div>}
      </div>
      <span className="justify-self-end max-lg:invisible">
        <button onClick={onClose} className="circle circle-sm" aria-label="Close thread">
          <X size={18} />
        </button>
      </span>
    </header>
  );
}

/** A hand-off's own thread: "Handed to Pappy", where it stands, and a way to stop it. */
function HandoffHeader({ taskId, runs, parent, onBack, onClose }: { taskId: string; runs: LiveRun[]; parent: string | null; onBack: () => void; onClose: () => void }) {
  const task = useTask(taskId);
  const agent = useStore((s) => (task?.toAgentId ? s.agents.find((a) => a.id === task.toAgentId) : undefined));
  const st = task ? taskState(task) : null;
  const mine = runs.filter((r) => !agent || r.agentId === agent.id);
  const canStop = useStore((s) => s.me?.role !== "guest") && mine.length > 0;
  return (
    <header className="h-[4.5rem] shrink-0 px-3 flex items-center gap-2 border-b border-line safe-top box-content">
      <span className={cx(!parent && "lg:hidden")}>
        <button onClick={onBack} className="circle circle-sm" aria-label="Back">
          <ChevronLeft size={20} />
        </button>
      </span>
      <div className="min-w-0 flex-1 flex items-center gap-2.5 px-1">
        {agent && <AgentAvatar agent={agent} size={32} live={mine.length > 0} />}
        <div className="min-w-0">
          <div className="truncate text-body font-medium leading-tight">Handed to {agent?.name ?? "an agent"}</div>
          <div className={cx("text-[14px]", mine.length ? "text-st-working" : st?.tone === "bad" ? "text-st-problem" : "text-muted")}>{mine.length ? "Working" : (st?.label ?? "")}</div>
        </div>
      </div>
      {canStop && (
        <button onClick={() => void stopRuns(mine)} className="circle circle-sm" aria-label={`Stop ${agent?.name ?? "it"}`} title="Stop">
          <Square size={15} fill="currentColor" />
        </button>
      )}
      <span className="max-lg:hidden">
        <button onClick={onClose} className="circle circle-sm" aria-label="Close thread">
          <X size={18} />
        </button>
      </span>
    </header>
  );
}

/** The top of a hand-off thread: who handed what to whom, and when it started. */
function HandoffBrief({ m, taskId }: { m: Message; taskId: string }) {
  const task = useTask(taskId);
  const { clock } = usePrefs();
  const agents = useStore((s) => s.agents);
  const from = useStore((s) => (task?.from.kind === "agent" ? s.agents.find((a) => a.id === task.from.id)?.name : undefined));
  const to = task?.toAgentId ? agents.find((a) => a.id === task.toAgentId)?.name : undefined;
  const st = task ? taskState(task) : null;
  return (
    <div className="px-3 pb-1">
      <ChatCard icon={<ArrowRightLeft size={13} />} label={`${from ?? "Someone"} handed this to ${to ?? "an agent"}`} className="max-w-none">
        <div className="mt-2 text-body font-medium leading-snug">{task?.title ?? m.body.replace(/^@[\w-]+\s*/, "")}</div>
        <div className="mt-2 flex items-center gap-2 text-[14px] text-muted">
          {st && <Pill tone={st.tone}>{st.label}</Pill>}
          <span>Started {clockTime(m.createdAt, clock)}</span>
        </div>
      </ChatCard>
    </div>
  );
}

/** The first message of a thread, on a card at the top of it. */
/** Who's working in a thread (or a sub-thread of it), on the thread's row: their ghosts and "Ada is working". */
function ThreadWork({ runs, threadId, onClick }: { runs: LiveRun[]; threadId: string; onClick: () => void }) {
  const names = useNames();
  const ids = [...new Set(runs.map((r) => r.agentId))];
  const agents = ids.map((id) => names.agent(id)).filter((a): a is Agent => !!a);
  if (!agents.length) return null;
  const deeper = runs.every((r) => r.threadId !== threadId);
  const who = agents.length === 1 ? agents[0].name : agents.length === 2 ? `${agents[0].name} and ${agents[1].name}` : `${agents[0].name} and ${agents.length - 1} more`;
  return (
    <button onClick={onClick} className="h-8 pl-1.5 pr-3 rounded-[8px] bg-chip hover:bg-hover text-[14px] inline-flex items-center gap-1.5" title={deeper ? "Working in a sub-thread" : "Working in this thread"}>
      <span className="flex">
        {agents.slice(0, 3).map((a, i) => (
          <span key={a.id} className={cx("rounded-full ring-2 ring-chip", i > 0 && "-ml-1.5")}>
            <AgentAvatar agent={a} size={18} live interactive={false} />
          </span>
        ))}
      </span>
      <span className="work-dots scale-75" aria-hidden>
        <i />
        <i />
        <i />
      </span>
      <span>
        <span className="font-medium">{who}</span> {agents.length === 1 ? "is" : "are"} working{deeper ? " in a sub-thread" : ""}
      </span>
    </button>
  );
}

// --- task hand-off card -------------------------------------------------------------------------

const taskCache = new Map<string, Promise<TaskRow[]>>();

function taskState(t: TaskRow): { label: string; tone: "neutral" | "info" | "ok" | "bad" } {
  if (t.status === "done") return { label: "Done", tone: "ok" };
  if (t.status === "failed") return t.result?.startsWith("Cancelled") ? { label: "Cancelled", tone: "neutral" } : { label: "Failed", tone: "bad" };
  if (t.status === "in_progress") return { label: "Working", tone: "info" };
  return { label: "To do", tone: "neutral" };
}

/** A task an agent mentions: title, who has it, where it stands, and a way into Tasks. The title is left off when the message already says it ("New task **Title**"). */
function TaskChip({ id, body }: { id: string; body?: string }) {
  const agents = useStore((s) => s.agents);
  const task = useTask(id);
  if (!task) return null;
  const agent = task.toAgentId ? agents.find((a) => a.id === task.toAgentId) : undefined;
  const st = taskState(task);
  return (
    <a href={href({ view: "tasks" })} className="block">
      <ChatCard icon={<ListChecks size={13} />} label="Task" className="hover:bg-hover">
        {!body?.includes(task.title) && <div className="mt-2 text-body font-medium leading-snug">{task.title}</div>}
        <div className="mt-2 flex items-center gap-2">
          <Pill tone={st.tone}>{st.label}</Pill>
          {agent && (
            <span className="inline-flex items-center gap-1 text-[14px] text-muted">
              <AgentAvatar agent={agent} size={18} badge={false} interactive={false} /> {agent.name}
            </span>
          )}
        </div>
      </ChatCard>
    </a>
  );
}

// --- composer -----------------------------------------------------------------------------------

/** The message a draft replies to: who said it, and a few of their words. */
interface ReplyTarget {
  id: string;
  name: string;
  snippet: string;
}

/** Pictures attached in this window, shown small on their chips without fetching them back. */
const chipThumbs = new Map<string, string>();

/** An attached file's chip icon: the picture itself for an image, else a file. */
function ChipThumb({ id, name }: { id: string; name: string }) {
  const image = fileKind(name) === "image";
  const [url, setUrl] = useState(() => chipThumbs.get(id) ?? null);
  useEffect(() => {
    if (!image || url) return;
    let live = true;
    fileUrl(id).then((u) => (live ? (chipThumbs.set(id, u), setUrl(u)) : URL.revokeObjectURL(u)), () => {});
    return () => void (live = false);
  }, [id, image, url]);
  if (image && url) return <img src={url} alt="" className="size-7 shrink-0 rounded-[7px] object-cover" />;
  if (image) return <span className="size-7 shrink-0 rounded-[7px] bg-chip" aria-hidden />;
  return <FileText size={15} className="shrink-0 text-muted" />;
}

interface ComposerDraft {
  text: string;
  files: { id: string; name: string; size?: number }[];
  /** files still going up */
  pending: { key: string; name: string; size?: number }[];
  /** what was pointed at on a screen: in this window's memory only, never stored */
  picks?: DraftPick[];
  /** files "Ask Bubble" was chosen for in another app: on this computer, and only named here, until it's sent */
  asked?: AskedFile[];
  /** what the hub said once about the message that went */
  notice?: string | null;
  sending: boolean;
  error: string | null;
  replyTo: ReplyTarget | null;
}
const emptyComposerDraft: ComposerDraft = { text: "", files: [], pending: [], sending: false, error: null, replyTo: null };
export const composerDrafts = new Map<string, ComposerDraft>();
const draftListeners = new Set<() => void>();
export const subscribeDrafts = (onChange: () => void) => {
  if (!draftListeners.size) {
    // another window's changes weren't heard while nothing here listened: catch up first
    catchUpDrafts();
    if (typeof window !== "undefined") window.addEventListener("storage", onDraftsStorage);
  }
  draftListeners.add(onChange);
  return () => {
    draftListeners.delete(onChange);
    if (draftListeners.size) return;
    if (typeof window !== "undefined") window.removeEventListener("storage", onDraftsStorage);
  };
};

/** This window opened as only the message box beside what was pointed at, and hasn't become the small chat yet. */
let lone = () => typeof window !== "undefined" && !!window.wispDesktop?.chatWindow?.box;
/**
 * Whether a draft is only this window's. The windows share the rest through storage, but the numbers in
 * this one's words mean what was pointed at, and that's only here: anywhere else "1" would come to mean
 * something else.
 */
const holdsHere = (d: Pick<ComposerDraft, "picks" | "asked">) => !!d.picks?.length || !!d.asked?.length;
const onlyHere = (d: Pick<ComposerDraft, "picks" | "asked">) => lone() || holdsHere(d);
/** A draft that was only here, shared again: after what another window wrote for that box meanwhile. */
function withShared(key: string, d: ComposerDraft): ComposerDraft {
  const theirs = storedDraft(key).draft;
  if (!theirs) return d;
  return { ...d, text: [theirs.text, d.text].filter((t) => t.trim()).join("\n"), files: [...theirs.files, ...d.files.filter((f) => !theirs.files.some((x) => x.id === f.id))], replyTo: d.replyTo ?? theirs.replyTo };
}
/** A draft as it is now. Its words leave storage with the first pick, and are shared again once none is left. */
function putDraft(key: string, next: ComposerDraft) {
  const was = composerDrafts.get(key);
  const apart = was ? onlyHere(was) : lone();
  if (!onlyHere(next)) {
    const shared = apart ? withShared(key, next) : next;
    composerDrafts.set(key, shared);
    storeDraft(key, shared);
  } else {
    composerDrafts.set(key, next);
    if (!apart) storeDraft(key, emptyComposerDraft);
  }
  draftListeners.forEach((notify) => notify());
}
/** This window is going: words that were only here go where the other windows find them, with the names of what was pointed at for its numbers. */
export function leaveDrafts() {
  for (const [key, d] of composerDrafts) {
    if (!onlyHere(d) || (!d.text.trim() && !d.files.length)) continue;
    storeDraft(key, withShared(key, { ...d, text: namedWords(d) }));
    composerDrafts.set(key, { ...d, text: "", files: [] });
  }
}
// whatever the window shows by then
if (typeof window !== "undefined") window.addEventListener?.("pagehide", leaveDrafts);
/** The lone message box is the small chat now: its boxes are shared like any other's. */
export function shareDrafts() {
  if (!lone()) return;
  lone = () => false;
  for (const [key, d] of [...composerDrafts]) if (!onlyHere(d)) putDraft(key, withShared(key, d));
}
/** What a chat's boxes held only here went along to another window of the desktop app (chatHandoff): gone from this one. */
export function handedDrafts(channelId: string) {
  for (const [key, d] of [...composerDrafts]) {
    if ((JSON.parse(key) as [string])[0] !== channelId || !holdsHere(d)) continue;
    dropPicks(d.picks ?? []);
    putDraft(key, { ...d, text: "", files: [], picks: [], asked: [], replyTo: null });
  }
}

/**
 * For each cached draft, the stored entry this window last took from storage or wrote there (undefined:
 * storage had none). Unheard changes from other windows show up as a difference from it, per draft,
 * so nothing is ever marked as caught up that wasn't (and a reply picked here, never stored, stays).
 */
const syncedEntries = new Map<string, string | undefined>();
const entryJson = (d: StoredDraft | undefined) => (d ? JSON.stringify(d) : undefined);
function catchUpDrafts() {
  if (!draftListeners.size) syncDraftsFromStorage();
}

// Drafts survive a restart: what's typed, attached and replied to is kept per conversation in this browser (drafts.ts).
function storedDraft(key: string): { draft?: ComposerDraft; entry?: string } {
  try {
    const d = (JSON.parse(localStorage.getItem(DRAFTS_KEY) ?? "{}") as StoredDrafts | null)?.[key];
    if (!d) return {};
    return { draft: { ...emptyComposerDraft, text: d.text ?? "", files: d.files ?? [], replyTo: d.replyTo ?? null }, entry: entryJson(d) };
  } catch {
    return {};
  }
}
function storeDraft(key: string, d: ComposerDraft) {
  try {
    const all = JSON.parse(localStorage.getItem(DRAFTS_KEY) ?? "{}") as Record<string, unknown>;
    const entry = !d.text.trim() && !d.files.length ? undefined : { text: d.text, files: d.files, replyTo: d.replyTo };
    if (entry) all[key] = entry;
    else delete all[key];
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(all));
    // our own write, not another window's change; other drafts in storage stay as they were
    syncedEntries.set(key, entryJson(entry));
  } catch {}
}

type StoredDraft = Pick<ComposerDraft, "text" | "files" | "replyTo">;
type StoredDrafts = Record<string, StoredDraft | undefined>;
const parseDrafts = (json: string | null): StoredDrafts | null => {
  try {
    return (JSON.parse(json ?? "{}") as StoredDrafts | null) ?? {};
  } catch {
    return null;
  }
};

/**
 * Another window of this app (a pop-out chat, the main window) changed the stored drafts: bring this
 * window's copy in line. Only drafts whose stored entry differs from what this window last synced are
 * taken, so one that lives only here (a reply picked, nothing typed) stays. With `all`, every cached
 * draft takes storage (all of storage was cleared).
 */
export function syncDraftsFromStorage(all = false) {
  let stored: StoredDrafts | null;
  try {
    stored = parseDrafts(localStorage.getItem(DRAFTS_KEY));
  } catch {
    return false;
  }
  if (!stored) return false;
  let changed = false;
  for (const [key, cached] of composerDrafts) {
    if (!all && onlyHere(cached)) continue;
    const d = stored[key];
    const entry = entryJson(d);
    if (!all && syncedEntries.get(key) === entry) continue;
    syncedEntries.set(key, entry);
    const text = d?.text ?? "";
    const files = d?.files ?? [];
    const replyTo = d?.replyTo ?? null;
    // all of storage cleared (signed out): what was pointed at goes too
    const gone = all && holdsHere(cached);
    if (!gone && cached.text === text && JSON.stringify(cached.files) === JSON.stringify(files) && JSON.stringify(cached.replyTo) === JSON.stringify(replyTo)) continue;
    if (gone) dropPicks(cached.picks ?? []);
    // keep this window's uploads and send state; text, files and reply come from storage
    composerDrafts.set(key, { ...cached, text, files, replyTo, ...(gone ? { picks: [], asked: [] } : {}) });
    changed = true;
  }
  if (changed) draftListeners.forEach((notify) => notify());
  return changed;
}
export function onDraftsStorage(e: Pick<StorageEvent, "key">) {
  // null key: all of storage was cleared, every draft goes
  if (e.key === null) syncDraftsFromStorage(true);
  else if (e.key === DRAFTS_KEY) syncDraftsFromStorage();
}

function readDraft(key: string): ComposerDraft {
  catchUpDrafts();
  let d = composerDrafts.get(key);
  if (!d) {
    const stored = lone() ? {} : storedDraft(key);
    d = stored.draft ?? emptyComposerDraft;
    composerDrafts.set(key, d);
    syncedEntries.set(key, stored.entry);
  }
  return d;
}

function useComposerDraft(channelId: string, threadId?: string) {
  const key = draftKey(channelId, threadId);
  const get = () => readDraft(key);
  const draft = useSyncExternalStore(subscribeDrafts, get, get);
  const update = (change: (draft: ComposerDraft) => ComposerDraft) => {
    putDraft(key, change(get()));
  };
  return [draft, update, get] as const;
}

/** Change a draft from outside its box. */
function writeDraft(key: string, change: (d: ComposerDraft) => ComposerDraft) {
  putDraft(key, change(readDraft(key)));
}

// words that couldn't be sent from somewhere else (drafts.ts), for a box that wouldn't find them in storage
takeWords((key, text) => {
  const box = composerDrafts.get(key);
  if (!box || !holdsHere(box)) return false;
  writeDraft(key, (d) => ({ ...d, text: joinText(d.text, text) }));
  return true;
});

/**
 * The lone message box goes to another agent's chat: its words, files and what was pointed at go along.
 * Not while the message, or a file for it, is still on its way there: answers with what to wait for.
 */
export function moveDraft(from: string, to: string): string | null {
  const moving = readDraft(draftKey(from));
  if (moving.sending) return "Wait for the message to send.";
  if (moving.pending.length) return `Wait for the ${moving.pending.length === 1 ? "file" : "files"} to finish uploading.`;
  writeDraft(draftKey(to), (d) => {
    const joined = joinDrafts(d, { text: moving.text, picks: moving.picks });
    dropPicks(joined.dropped);
    return { ...d, text: joined.text, picks: joined.picks, files: [...d.files, ...moving.files.filter((f) => !d.files.some((x) => x.id === f.id))], asked: [...(d.asked ?? []), ...(moving.asked ?? [])] };
  });
  writeDraft(draftKey(from), (d) => ({ ...d, text: "", files: [], picks: [], asked: [] }));
  return null;
}

/** A conversation's composer replies to this message from now on. */
function setDraftReply(key: string, replyTo: ReplyTarget) {
  putDraft(key, { ...readDraft(key), replyTo });
}

/** Reply to a message: the composer of its conversation shows "Replying to …" and takes focus. */
function startReply(m: Message, name: string, threadId?: string) {
  const key = draftKey(m.channelId, threadId);
  setDraftReply(key, { id: m.id, name, snippet: snippetOf(m) });
  window.dispatchEvent(new CustomEvent(COMPOSER_FOCUS, { detail: key }));
}

/** Put a file that's already uploaded in a chat's message box, ready to send (Files' "Share in a chat"). */
export function attachToDraft(channelId: string, file: { id: string; name: string; size?: number }) {
  const key = draftKey(channelId);
  const d = readDraft(key);
  putDraft(key, { ...d, files: [...d.files.filter((f) => f.id !== file.id), file] });
}

/** Chats whose composer is holding back files from the desktop app until its message has sent (Expand waits for them too). */
const filesAfterSend = new Set<string>();
/** The same for things pointed at, by message box (its draft's key). */
const picksAfterSend = new Set<string>();

/** Whether a message or a file is still on its way from this window's message boxes (one chat's, or all of them), and how many show an error. */
export function draftsOut(channelId?: string): { busy: boolean; errors: number } {
  const mine = (key: string) => !channelId || (JSON.parse(key) as [string])[0] === channelId;
  let busy = (channelId ? filesAfterSend.has(channelId) : filesAfterSend.size > 0) || [...picksAfterSend].some(mine);
  let errors = 0;
  for (const [key, d] of composerDrafts) {
    if (!mine(key)) continue;
    if (d.pending.length || d.sending) busy = true;
    if (d.error) errors++;
  }
  return { busy, errors };
}

/**
 * What a chat's composers in this window hold that would go with it (Expand closes a pop-out): the
 * reply each had picked (not stored while nothing is typed), what was pointed at with its words, whether files are still going up or a
 * message is on its way (those finish here first), and how many show an error.
 */
export function chatHandoff(channelId: string) {
  const replies: { threadId: string | null; replyTo: ReplyTarget }[] = [];
  const picks: HandedPicks[] = [];
  for (const [key, d] of composerDrafts) {
    const [chat, threadId] = JSON.parse(key) as [string, string | null];
    if (chat !== channelId) continue;
    if (d.replyTo) replies.push({ threadId, replyTo: d.replyTo });
    // its words and files are in no storage either while something is pointed at
    if (holdsHere(d)) picks.push({ threadId: threadId as BoxId, picks: (d.picks ?? []).map(pickedThing), ...(d.asked?.length ? { asked: d.asked } : {}), ...(d.text ? { text: d.text } : {}), ...(d.files.length ? { files: d.files } : {}) });
  }
  return { replies, ...draftsOut(channelId), ...(picks.length ? { picks } : {}) };
}

const fileSize = (n?: number) => (n === undefined ? "" : n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);

const NO_PICKS: DraftPick[] = [];
const NO_ASKED: AskedFile[] = [];

/** Pop out: what was pointed at here and not sent goes along, with its words. Not while something is on its way: that finishes here. */
export function popOutChat(app: { open(channelId: string, route?: string, handoff?: { picks: HandedPicks[] }): Promise<boolean>; busy?: unknown }, channelId: string, route: string) {
  const { busy, picks } = chatHandoff(channelId);
  // an app that knows `busy` takes them (older ones would drop them)
  if (busy || !picks || !app.busy) return void app.open(channelId, route);
  void app.open(channelId, route, { picks }).then((opened) => opened && handedDrafts(channelId), () => {});
}

/** The numbers picks went out with: an agent helping on this screen marks things by them. */
function tellNumbers(picks: ScreenPick[], agentId?: string) {
  try {
    window.wispDesktop?.point?.sent?.(picks.map(({ id, n }) => ({ id, n })), agentId);
  } catch {} // the message went; a desktop app that didn't hear changes nothing about that
}

/** Speech to text in the message box, where the browser can do it. */
export function useDictation(onText: (text: string) => void, resetKey = "") {
  const [on, setOn] = useState(false);
  const rec = useRef<{ stop: () => void } | null>(null);
  const Ctor = typeof window !== "undefined" ? ((window as unknown as Record<string, unknown>).SpeechRecognition ?? (window as unknown as Record<string, unknown>).webkitSpeechRecognition) : undefined;
  useEffect(() => () => rec.current?.stop(), []);
  // a new conversation never inherits a listening microphone
  useEffect(() => { rec.current?.stop(); }, [resetKey]);
  const toggle = () => {
    if (on) return rec.current?.stop();
    if (!Ctor) return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = new (Ctor as any)();
    r.continuous = true;
    r.interimResults = false;
    r.lang = navigator.language;
    r.onresult = (e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => {
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) onText(e.results[i][0].transcript.trim());
    };
    r.onend = () => {
      setOn(false);
      rec.current = null;
    };
    r.onerror = () => setOn(false);
    rec.current = r;
    setOn(true);
    r.start();
  };
  return { supported: canRecognize() && !!Ctor, on, toggle };
}

/** The round button wears the agent's own colour, with white or near-black on top, whichever reads better. */
function agentInk(agent: Parameters<typeof agentColor>[0]) {
  const c = agentColor(agent);
  return { "--agent": c, "--agent-ink": inkOn(c) } as CSSProperties;
}

export function Composer({ channelId, threadId, agentId, placeholder, onDetails, onCall, callName, quiet, onSend, layout, who, onPosted, models = false }: { channelId: string; threadId?: string; agentId?: string; placeholder: string; onDetails?: (agentId: string) => void; onCall?: () => void; callName?: string; /** the chat shows what its agent is doing: no line for that here */ quiet?: boolean; /** what Send does instead of posting here (a new session's first message); it throws to keep the words */ onSend?: (body: string, fileIds: string[], picks?: ScreenPick[]) => Promise<unknown>; /** "box": the message box alone, beside what was pointed at (views/MessageBox.tsx), with `who` in place of the + */ layout?: "box"; who?: ReactNode; /** the message went */ onPosted?: () => void; /** its agent's model and effort sit in the box, to change here */ models?: boolean }) {
  const { sendWith } = usePrefs();
  const agents = useStore((s) => s.agents);
  const canEdit = useStore((s) => s.me?.role !== "guest");
  const dmAgent = useStore((s) => (agentId ? s.agents.find((a) => a.id === agentId) : undefined));
  // who is working here, not the words: a reply being written doesn't redraw the composer (liveShape.ts)
  const live = useStore(liveShape);
  // a new session's words are kept apart from the main chat's
  const draftAt = onSend ? "new" : threadId;
  const [{ text, files, pending, sending, error, replyTo, picks = NO_PICKS, asked = NO_ASKED, notice }, updateDraft, getDraft] = useComposerDraft(channelId, draftAt);
  const uploading = pending.length;
  const boxed = layout === "box";
  // whose picks these are: a thread's, a new session's, or the chat's own
  const boxId: BoxId = onSend ? "new" : (threadId ?? null);
  const setText = (value: string) => updateDraft((d) => ({ ...d, text: value, notice: null }));
  const setFiles = (value: ComposerDraft["files"]) => updateDraft((d) => ({ ...d, files: value }));
  const [pick, setPick] = useState(0);
  const [caret, setCaret] = useState(0);
  // past one line the composer is two rows: the text on top, plus and the round button underneath
  const [tall, setTall] = useState(false);
  const tallAt = useRef(0);
  const hold = useRef<{ timer?: ReturnType<typeof setTimeout>; held: boolean }>({ held: false });
  useEffect(() => () => clearTimeout(hold.current.timer), []);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const key = draftKey(channelId, draftAt);
  // in a thread, who's working in it (or a sub-thread of it); at the top, everyone in the channel
  // in your chat with an agent its threads are other sessions: they aren't this box's to show or stop
  const working = onSend ? [] : Object.values(live).filter((r) => r.channelId === channelId && (threadId ? r.threadId === threadId || r.threadPath.includes(threadId) : !(agentId && r.agentId === agentId && r.threadId)));
  // at the top of a chat, who works on what you said has a small bubble under it (WorkRows): the pill keeps the rest
  const pillRuns = quiet ? [] : threadId ? working : working.filter((r) => r.threadId);
  const channel = useStore((s) => s.channels.find((c) => c.id === channelId));
  const dictation = useDictation((t) => t && setText(`${getDraft().text}${getDraft().text && !/\s$/.test(getDraft().text) ? " " : ""}${t}`), `${channelId}/${threadId ?? ""}`);

  // @mention autocomplete for the word under the cursor (Esc hides it until the text changes)
  const slashText = text.slice(0, caret);
  const [mentionHidden, setMentionHidden] = useState<string | null>(null);
  const word = mentionHidden === slashText ? undefined : slashText.match(/(?:^|\s)@([\w-]*)$/)?.[1];
  const suggestions = word !== undefined ? agents.filter((a) => a.handle.startsWith(word.toLowerCase()) || a.name.toLowerCase().startsWith(word.toLowerCase())).slice(0, 6) : [];

  // "/" at the start of the message: what each agent here can do (Esc hides it until the text changes)
  const [slashHidden, setSlashHidden] = useState<string | null>(null);
  const slash = useSlashMenu({ query: slashHidden === slashText ? null : slashQuery(slashText), channel, dmAgent, agents });
  function pickCommand(item: SlashItem) {
    const next = slash.textFor(item);
    setText(next + text.slice(caret).replace(/^\S*/, "").trimStart());
    requestAnimationFrame(() => {
      ta.current?.focus();
      ta.current?.setSelectionRange(next.length, next.length);
      setCaret(next.length);
    });
  }

  // words handed over from elsewhere (Home's "Try asking…") prefill the box once, ready to edit or send
  useEffect(() => {
    if (threadId || onSend) return;
    const draft = takeDraft(channelId);
    if (draft) {
      setText(draft);
      ta.current?.focus();
    }
  }, [channelId, threadId]);

  // a thread opened with a mouse or trackpad ("Reply in thread") is ready to type in; phones keep their keyboard down
  useEffect(() => {
    if ((threadId || onSend) && window.matchMedia?.("(pointer: fine)").matches) ta.current?.focus({ preventScroll: true });
  }, [channelId, threadId]);

  // files handed over by the desktop app (dropped on its bubble, a Point and Chat picture): attached here, ready to send
  const attachRef = useRef(attach);
  attachRef.current = attach;
  useEffect(() => {
    if (threadId || onSend) return;
    const take = () => {
      // attaching is refused while a message sends: leave the files where they are until it's done (this runs again then)
      if (readDraft(draftKey(channelId)).sending) {
        if (hasHeldFiles(channelId)) filesAfterSend.add(channelId);
        return;
      }
      const waited = filesAfterSend.delete(channelId);
      const files = takeHeldFiles(channelId);
      if (files.length) {
        void attachRef.current(files); // says what it did to the draft at once, so a waiting Expand hears
        ta.current?.focus();
      } else if (waited) draftListeners.forEach((notify) => notify());
    };
    take();
    const on = (e: Event) => (e as CustomEvent<string>).detail === channelId && take();
    window.addEventListener(COMPOSER_FILES, on);
    return () => window.removeEventListener(COMPOSER_FILES, on);
  }, [channelId, threadId, sending]);
  // a composer that goes away holds nothing back (not on every re-run: the gap after a send must stay busy until take() runs)
  useEffect(() => {
    if (threadId || onSend) return;
    return () => {
      if (filesAfterSend.delete(channelId)) draftListeners.forEach((notify) => notify());
    };
  }, [channelId, threadId]);

  // a reply picked in a pop-out that was expanded here: this composer takes it up (the pop-out's is the newer choice)
  useEffect(() => {
    if (onSend) return;
    const take = () => {
      const reply = takeHeldReply(channelId, threadId ?? null);
      if (reply) setDraftReply(draftKey(channelId, threadId), reply);
    };
    take();
    const on = (e: Event) => (e as CustomEvent<string>).detail === channelId && take();
    window.addEventListener(COMPOSER_REPLY, on);
    return () => window.removeEventListener(COMPOSER_REPLY, on);
  }, [channelId, threadId]);

  // what was pointed at on a screen, and what they began to type then: each box takes its own
  const editPicks: EditPicks = (change) => updateDraft((d) => ({ ...d, ...change(d) }));
  /** The keyboard in the box, after everything in it. */
  const toEnd = () =>
    requestAnimationFrame(() => {
      const el = ta.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
      setCaret(el.value.length);
    });
  // pointed at from the live session's bar during a call: that goes with what's said next, not in here
  const inCall = useLive((l) => l.call?.channelId === channelId);
  useEffect(() => {
    const take = () => {
      if (inCall && !boxId && heldForCall(channelId)) return;
      // like files: not while a message is on its way (this runs again when it has gone)
      if (readDraft(key).sending) {
        if (hasHeldPicks(channelId, boxId)) picksAfterSend.add(key);
        return;
      }
      const waited = picksAfterSend.delete(key);
      if (!hasHeldPicks(channelId, boxId)) {
        if (waited) draftListeners.forEach((notify) => notify());
        return;
      }
      const held = takeHeldPicks(channelId, boxId);
      updateDraft((d) => {
        const next = arrive(d, held);
        const files = (held.files ?? []).filter((f) => !d.files.some((x) => x.id === f.id));
        const waiting = [...(d.asked ?? []), ...(held.asked ?? []).filter((f) => !d.asked?.some((x) => x.id === f.id))];
        const room = Math.max(0, 20 - d.files.length - files.length - d.pending.length);
        return { ...d, text: next.text, picks: next.picks, ...(files.length ? { files: [...d.files, ...files] } : {}), ...(waiting.length ? { asked: waiting.slice(0, room) } : {}), error: next.full ? TOO_MANY : waiting.length > room ? "Attach up to 20 files per message." : d.error };
      });
      toEnd();
    };
    take();
    const on = (e: Event) => (e as CustomEvent<string>).detail === channelId && take();
    window.addEventListener(COMPOSER_PICKS, on);
    return () => window.removeEventListener(COMPOSER_PICKS, on);
  }, [channelId, threadId, sending, inCall]);
  useEffect(() => () => {
    if (picksAfterSend.delete(key)) draftListeners.forEach((notify) => notify());
  }, [key]);
  // the lone message box starts with the keyboard in it
  useEffect(() => {
    if (boxed) toEnd();
  }, [channelId]);
  // the numbers still on the screen beside it stay as the chips have them
  const marks = picks.map((p) => `${p.id}:${p.n}`).join(" ");
  const marked = useRef(false);
  useEffect(() => {
    if (!boxed || (!picks.length && !marked.current)) return;
    marked.current = true;
    window.wispDesktop?.point?.marks?.(picks.map(({ id, n }) => ({ id, n })));
  }, [marks]);

  // "Add files" on the channel intro opens this composer's file picker; Reply on a message focuses its box
  useEffect(() => {
    const open = (e: Event) => {
      if (!threadId && !onSend && (e as CustomEvent<string>).detail === channelId) fileInput.current?.click();
    };
    const focus = (e: Event) => {
      if ((e as CustomEvent<string>).detail === key) ta.current?.focus();
    };
    window.addEventListener(COMPOSER_ATTACH, open);
    window.addEventListener(COMPOSER_FOCUS, focus);
    return () => {
      window.removeEventListener(COMPOSER_ATTACH, open);
      window.removeEventListener(COMPOSER_FOCUS, focus);
    };
  }, [channelId, threadId, key]);

  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 220) + "px";
    el.style.overflowY = el.scrollHeight > 220 ? "auto" : "hidden";
    // one line, or more? Two rows give the text more width, so it goes back to one line only once
    // the text is shorter than it was when it first wrapped (no flipping between the two)
    const cs = getComputedStyle(el);
    const wraps = el.scrollHeight > parseFloat(cs.lineHeight) + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + 2;
    if (!tall && wraps) {
      tallAt.current = text.length;
      setTall(true);
    } else if (tall && !wraps && text.length < tallAt.current) setTall(false);
  }, [text, tall]);

  /** A suggestion fills the box, with the caret at its end; sending is yours. */
  function suggest(words: string) {
    setText(words);
    requestAnimationFrame(() => {
      ta.current?.focus();
      ta.current?.setSelectionRange(words.length, words.length);
      setCaret(words.length);
    });
  }

  function insert(s: string) {
    const el = ta.current;
    const at = el?.selectionStart ?? text.length;
    const next = text.slice(0, at) + s + text.slice(el?.selectionEnd ?? at);
    setText(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + s.length, at + s.length);
      setCaret(at + s.length);
    });
  }
  // the team menu's way to "@": as if typed where the caret is
  const mention = () => insert(text && !/\s$/.test(text.slice(0, ta.current?.selectionStart ?? text.length)) ? " @" : "@");

  const pointFrom = () => ({ channelId, agentId: chatAgent(channel, agents, agentId)?.id, ...(boxId ? { threadId: boxId } : {}), next: (getDraft().picks?.length ?? 0) + 1 });
  const point = () => void startPointing(pointFrom(), () => editPicks(() => ({ error: "Couldn't open Point and Chat." })));
  // with something pointed at in here, the Point and Chat keys add to it instead of opening another box
  useEffect(() => (picks.length ? holdingBox(key, pointFrom()) : undefined), [key, picks.length]);

  function complete(handle: string) {
    const before = text.slice(0, caret).replace(/@([\w-]*)$/, `@${handle} `);
    setText(before + text.slice(caret));
    setPick(0);
    requestAnimationFrame(() => {
      ta.current?.focus();
      ta.current?.setSelectionRange(before.length, before.length);
      setCaret(before.length);
    });
  }

  /** Post it (a new session's first message goes its own way); what the hub says once about it shows by the box. */
  const post = async (body: string, attached: ComposerDraft["files"], quoted: ReplyTarget | null, picked?: ScreenPick[]) => {
    const fileIds = attached.map((f) => f.id);
    // while their screen is shared with this chat, a few words of what's on it go just before
    if (!threadId && !onSend) await glanceFirst(channelId, body);
    const res = (onSend
      ? await onSend(body, fileIds, picked)
      : await api("POST", `/api/channels/${channelId}/messages`, { body, threadId, fileIds, ...(picked ? { picks: picked } : {}), ...(quoted ? { replyToId: quoted.id } : {}) })) as { threadId?: string; notice?: string } | undefined;
    // a new session opens as a thread: its note belongs in that box
    const notice = res?.notice;
    if (notice) writeDraft(draftKey(channelId, (onSend && res.threadId) || draftAt), (d) => ({ ...d, notice }));
  };

  async function send() {
    const current = getDraft();
    const pointed = current.picks ?? [];
    if (current.pending.length || current.sending || (!current.text.trim() && !current.files.length && !holdsHere(current))) return;
    if (holdsHere(current)) return sendPointed(current, pointed);
    const body = current.text;
    const attached = current.files;
    const quoted = current.replyTo;
    updateDraft((d) => ({ ...d, text: "", files: [], replyTo: null, sending: true, error: null, notice: null }));
    // its bubbles turn to you and get to work (a thread's work shows in the thread)
    if (agentId && !threadId && !onSend) bubbleSent(agentId, channelId);
    try {
      await post(body, attached, quoted);
      onPosted?.();
    } catch (e) {
      // Restore into this conversation, keeping anything typed while the send was in flight.
      updateDraft((d) => ({ ...d, text: body && d.text ? `${body}\n${d.text}` : body || d.text, files: attached, replyTo: d.replyTo ?? quoted, error: (e as Error).message }));
    } finally {
      updateDraft((d) => ({ ...d, sending: false }));
    }
  }

  /**
   * With something pointed at, or files "Ask Bubble" was chosen for, those go up first, and everything stays in the box until it has all
   * gone. A message that doesn't go (an upload, the post, refused) takes its pictures and those files back off the server.
   */
  async function sendPointed({ text: body, files: attached, asked: waited = NO_ASKED, replyTo: quoted }: ComposerDraft, pointed: DraftPick[]) {
    updateDraft((d) => ({ ...d, sending: true, error: null, notice: null }));
    let picked: ScreenPick[] = [];
    const went: string[] = [];
    try {
      // first: the app gives them only right after the click or key that sent this
      const files = await readAsked(waited);
      picked = await uploadPicks(pointed, channelId);
      for (const f of files) went.push((await uploadFile(f, channelId)).id);
      await post(body, [...attached, ...went.map((id) => ({ id, name: "" }))], quoted, pointed.length ? picked : undefined);
      // only once it's taken: a refused one doesn't set the agent's bubble to work
      if (agentId && !threadId && !onSend) bubbleSent(agentId, channelId);
      keepSent(pointed, picked);
      if (picked.length) tellNumbers(picked, agentId);
      updateDraft((d) => ({
        ...d,
        // only what went leaves the box: words dictated meanwhile stay
        text: d.text.startsWith(body) ? d.text.slice(body.length).trimStart() : d.text,
        files: d.files.filter((f) => !attached.some((a) => a.id === f.id)),
        picks: (d.picks ?? []).filter((p) => !pointed.some((x) => x.id === p.id)),
        asked: (d.asked ?? []).filter((f) => !waited.some((x) => x.id === f.id)),
        replyTo: d.replyTo === quoted ? null : d.replyTo,
      }));
      onPosted?.();
    } catch (e) {
      // if it did go and only the answer was lost, the server keeps what the message uses
      takeBack([...went, ...picked.flatMap((p) => [p.fileId, p.aroundFileId])]);
      updateDraft((d) => ({ ...d, error: (e as Error).message }));
    } finally {
      updateDraft((d) => ({ ...d, sending: false }));
    }
  }

  async function attach(list: FileList | File[] | null) {
    if (!list?.length) return;
    const current = getDraft();
    if (current.sending) {
      updateDraft((d) => ({ ...d, error: "Wait for the message to send before attaching files." }));
      return;
    }
    // the hub takes files up to 100 MB: say so up front instead of uploading all of it first
    const all = Array.from(list);
    const tooBig = all.filter((f) => f.size > MAX_UPLOAD_BYTES);
    const sizeError = tooBig.length ? `${tooBig.length === 1 ? `"${tooBig[0].name}" is` : `${tooBig.length} files are`} over 100 MB, too large to attach.` : null;
    const selected = all.filter((f) => !tooBig.includes(f)).slice(0, Math.max(0, 20 - current.files.length - current.pending.length - (current.asked?.length ?? 0)));
    if (!selected.length) {
      // always say why nothing was attached (a waiting Expand also hears about it)
      if (sizeError || tooBig.length < all.length) updateDraft((d) => ({ ...d, error: sizeError ?? "Attach up to 20 files per message." }));
      return;
    }
    const added = selected.map((f, i) => ({ key: `${Date.now()}-${i}`, name: f.name, size: f.size }));
    updateDraft((d) => ({ ...d, pending: [...d.pending, ...added], error: sizeError ?? (selected.length < all.length - tooBig.length ? "Attach up to 20 files per message." : null) }));
    let done = 0;
    try {
      for (const f of selected) {
        const up = await uploadFile(f, channelId);
        if (f.type?.startsWith("image/") && typeof URL.createObjectURL === "function") chipThumbs.set(up.id, URL.createObjectURL(f));
        const mine = added[done++];
        updateDraft((d) => ({ ...d, pending: d.pending.filter((p) => p.key !== mine.key), files: [...d.files, { id: up.id, name: up.name, size: up.size ?? f.size }] }));
      }
    } catch (e) {
      updateDraft((d) => ({ ...d, error: (e as Error).message }));
    } finally {
      const leftover = added.slice(done).map((a) => a.key);
      if (leftover.length) updateDraft((d) => ({ ...d, pending: d.pending.filter((p) => !leftover.includes(p.key)) }));
    }
  }

  const hasContent = !!text.trim() || files.length > 0 || uploading > 0 || picks.length > 0 || asked.length > 0;
  // the one round button: send what's typed; with nothing typed, stop whoever works here, else call (hold to dictate), else dictate
  // the lone message box only ever sends
  const action = roundAction({ hasContent, dictating: dictation.on, working: working.length > 0, canStop: canEdit && !boxed, canCall: !!onCall && !threadId && !boxed, canDictate: dictation.supported && !boxed });
  const act = () => {
    if (action === "send") return send();
    if (action === "stop") return void stopRuns(working);
    if (action === "call") return onCall?.();
    dictation.toggle(); // "dictate" starts listening, "listening" stops it
  };
  // holding it down while it would call dictates instead, for as long as it's held
  const holdStart = () => {
    hold.current.held = false;
    if (action !== "call" || !dictation.supported) return;
    hold.current.timer = setTimeout(() => {
      hold.current.held = true;
      dictation.toggle();
    }, 350);
  };
  const holdEnd = () => {
    clearTimeout(hold.current.timer);
    if (hold.current.held && dictation.on) dictation.toggle();
  };
  const name = callName ?? dmAgent?.name ?? "agent";
  const round = {
    send: { label: "Send", title: undefined, icon: <ArrowUp size={19} strokeWidth={2.5} /> },
    stop: { label: "Stop", title: "Stop", icon: <Square size={13} fill="currentColor" /> },
    call: { label: `Call ${name}`, title: dictation.supported ? `Call ${name} · hold to dictate` : `Call ${name}`, icon: <AudioLines size={17} strokeWidth={2.2} /> },
    dictate: { label: "Dictate", title: "Dictate", icon: <Mic size={18} strokeWidth={1.8} /> },
    listening: { label: "Stop dictating", title: "Stop dictating", icon: <Mic size={18} strokeWidth={1.8} /> },
  }[action];
  // the icon pops in when what you've typed swaps it (not when the composer first opens)
  const swapped = useChangedSinceMount(action);
  return (
    <div className={cx("composer-wrap r11-col shrink-0 px-4 pt-1.5 pb-[max(0.6rem,env(safe-area-inset-bottom))] md:pb-4 w-full flex flex-col", boxed && "msgbox")}>
      <input ref={fileInput} type="file" multiple hidden onChange={(e) => (attach(e.target.files), (e.target.value = ""))} />
      <input ref={photoInput} type="file" accept="image/*" multiple hidden onChange={(e) => (attach(e.target.files), (e.target.value = ""))} />
      {/* who's working here and on what, in one line; it opens their panel */}
      {pillRuns.length > 0 && (
        <div className="flex px-2 pb-1.5">
          <ActivityPill runs={pillRuns} onDetails={(id) => (onDetails ? onDetails(id) : go({ view: "agents", agentId: id, tab: "overview" }))} />
        </div>
      )}
      {replyTo && (
        <div className="mb-2 flex items-center gap-3 rounded-[12px] bg-card pl-4 pr-1.5 py-1.5">
          <CornerUpLeft size={15} className="shrink-0 text-muted" />
          <div className="min-w-0 flex-1 border-l-2 border-accent pl-2.5 leading-tight">
            <div className="text-[14px] font-medium">Replying to {replyTo.name}</div>
            <div className="truncate text-[14px] text-muted">{replyTo.snippet}</div>
          </div>
          <button onClick={() => updateDraft((d) => ({ ...d, replyTo: null }))} className="size-9 shrink-0 rounded-[8px] grid place-items-center text-muted hover:bg-hover hover:text-ink" aria-label="Cancel reply">
            <X size={16} />
          </button>
        </div>
      )}
      {(files.length > 0 || uploading > 0 || asked.length > 0) && (
        <div className="mb-2 flex flex-wrap gap-2">
          {files.map((f) => (
            <span key={f.id} className={cx("flex h-9 min-w-0 max-w-[15rem] items-center gap-2 rounded-[10px] bg-card pr-1", fileKind(f.name) === "image" ? "pl-1" : "pl-3")} title={fileSize(f.size) || undefined}>
              <ChipThumb id={f.id} name={f.name} />
              <span className="min-w-0 truncate text-[14px] font-medium">{f.name}</span>
              <button onClick={() => setFiles(files.filter((x) => x.id !== f.id))} aria-label={`Remove ${f.name}`} className="size-7 shrink-0 rounded-[8px] grid place-items-center text-muted hover:bg-hover">
                <X size={14} />
              </button>
            </span>
          ))}
          {asked.map((f) => (
            <span key={f.id} className="asked-file flex h-9 min-w-0 max-w-[15rem] items-center gap-2 rounded-[10px] bg-card pl-3 pr-1" title={fileSize(f.size)}>
              {sending ? <Loader2 size={15} className="shrink-0 animate-spin text-muted" /> : <FileText size={15} className="shrink-0 text-muted" />}
              <span className="min-w-0 truncate text-[14px] font-medium">{f.name}</span>
              <button onClick={() => updateDraft((d) => ({ ...d, asked: d.asked?.filter((x) => x.id !== f.id) }))} disabled={sending} aria-label={`Remove ${f.name}`} className="size-7 shrink-0 rounded-[8px] grid place-items-center text-muted hover:bg-hover">
                <X size={14} />
              </button>
            </span>
          ))}
          {pending.map((f) => (
            <span key={f.key} className="flex h-9 min-w-0 max-w-[15rem] items-center gap-2 rounded-[10px] bg-card px-3" aria-busy>
              <Loader2 size={15} className="shrink-0 animate-spin text-muted" />
              <span className="min-w-0 truncate text-[14px] font-medium">{f.name}</span>
            </span>
          ))}
        </div>
      )}
      {picks.length > 0 && (
        <PickChips
          picks={picks}
          edit={editPicks}
          busy={sending}
          // the lone box picks more by clicking the screen beside it
          onPoint={!boxed && typeof window !== "undefined" && window.wispDesktop?.point && picks.length < MAX_DRAFT_PICKS ? point : undefined}
          onFocusBox={() => ta.current?.focus()}
        />
      )}
      {picks.length > 0 && !text && !boxed && <PickSuggestions picks={picks} onChoose={suggest} disabled={sending} />}
      <div className="relative" onDragOver={(e) => e.preventDefault()} onDrop={(e) => (e.preventDefault(), attach(e.dataTransfer.files))}>
        {slash.open && !suggestions.length && slash.render(pickCommand)}
        {suggestions.length > 0 && (
          <div className="pop-glass absolute bottom-full mb-2 left-0 w-72 max-w-full p-[5px] z-10" role="listbox" aria-label="Mention an agent">
            {suggestions.map((a, i) => {
              const node = channel?.settings.team?.nodes.find((n) => n.agentId === a.id);
              return (
                <button
                  key={a.id}
                  role="option"
                  aria-selected={i === pick % suggestions.length}
                  onMouseDown={(e) => (e.preventDefault(), complete(a.handle))}
                  className={cx("w-full px-3 py-2 rounded-[10px] flex items-center gap-3 text-left", i === pick % suggestions.length && "bg-hover")}
                >
                  <AgentAvatar agent={a} size={28} badge={false} interactive={false} />
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block text-body font-medium">{a.name}</span>
                    <span className="block truncate text-[14px] text-muted">
                      {node?.role ?? `@${a.handle}`}
                      {node?.lead ? " · leads" : ""}
                    </span>
                  </span>
                  <StatusDot status={a.status} />
                </button>
              );
            })}
          </div>
        )}
        {/* one glass bar (board "Chat and sidebar"): + · the text · dictate · the round call or send button.
            Past one line the text takes the top row and the buttons move under it, in the same bar */}
        <div data-tour="input" className={cx("composer-box", tall && "is-tall", !!text && "has-words", picks.length > 0 && "has-picks")} style={dmAgent ? agentInk(dmAgent) : undefined}>
          <span className="composer-plus-slot">
            {boxed ? (
              who
            ) : (
              <PlusMenu
                channelId={channelId}
                draftKey={key}
                kind={onSend ? "new" : threadId ? "thread" : "chat"}
                agentId={agentId}
                picked={picks.length}
                busy={!!uploading}
                onAttach={() => fileInput.current?.click()}
                onPhotos={() => photoInput.current?.click()}
                onMention={mention}
                onPoint={point}
                onError={(words) => editPicks(() => ({ error: words }))}
              />
            )}
          </span>
          {/* listening: a few moving bars say the microphone is on */}
          {dictation.on && (
            <span className="composer-levels" aria-hidden>
              <i />
              <i />
              <i />
              <i />
              <i />
            </span>
          )}
          <textarea
            ref={ta}
            rows={1}
            value={text}
            placeholder={dictation.on && !text ? "Listening…" : replyTo ? `Reply to ${replyTo.name.split(" · ")[0]}` : placeholder}
            aria-label={placeholder}
            // what's going with the pointed things must be what's in the box when it has gone
            readOnly={sending && (picks.length > 0 || asked.length > 0)}
            onChange={(e) => {
              setText(e.target.value);
              setCaret(e.target.selectionStart);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onPaste={(e) => {
              // a pasted picture attaches like a dropped one; words paste as words
              const images = pastedImages(e.clipboardData);
              if (images.length) (e.preventDefault(), void attach(images));
            }}
            onKeyDown={(e) => {
              if (slash.open && !suggestions.length) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") return (e.preventDefault(), slash.move(e.key === "ArrowDown" ? 1 : -1));
                if (e.key === "Escape") return (e.preventDefault(), setSlashHidden(slashText));
                if (slash.current && (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing))) {
                  e.preventDefault();
                  if (e.key === "Enter" && slashEnterAction(slashText, slash.current.command) === "send") return send();
                  return pickCommand(slash.current);
                }
              }
              if (suggestions.length && (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey))) {
                e.preventDefault();
                return complete(suggestions[pick % suggestions.length].handle);
              }
              if (suggestions.length && e.key === "ArrowDown") return (e.preventDefault(), setPick(pick + 1));
              if (suggestions.length && e.key === "ArrowUp") return (e.preventDefault(), setPick(Math.max(0, pick - 1)));
              if (suggestions.length && e.key === "Escape") return (e.preventDefault(), setMentionHidden(slashText));
              if (e.key === "Escape" && replyTo) return (e.preventDefault(), updateDraft((d) => ({ ...d, replyTo: null })));
              // phones: Enter is a newline and the send button sends. Otherwise Enter sends, or
              // ⌘/Ctrl+Enter does when the person picked that (Settings → Preferences)
              const fine = window.matchMedia("(pointer: fine)").matches;
              const mod = e.metaKey || e.ctrlKey;
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && fine && (sendWith === "mod-enter" ? mod : true)) {
                e.preventDefault();
                send();
              }
            }}
            className="composer-text"
          />
          {picks.length > 0 && <Numerals target={ta} text={text} numbers={new Set(picks.map((p) => p.n))} />}
          {boxed && picks.length > 0 && !text && <PickSuggestions picks={picks} onChoose={suggest} disabled={sending} />}
          <span className="composer-gap" aria-hidden />
          {models && dmAgent && <ModelChip agent={dmAgent} />}
          {dictation.supported && action !== "dictate" && action !== "listening" && (
            <button type="button" onClick={() => dictation.toggle()} aria-label="Dictate" title="Dictate" className="composer-btn composer-mic">
              <Mic size={18} strokeWidth={1.8} />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              // the press that dictated has already done its work
              if (hold.current.held) return void (hold.current.held = false);
              return act();
            }}
            data-tour="send"
            onPointerDown={holdStart}
            onPointerUp={holdEnd}
            onPointerLeave={holdEnd}
            onPointerCancel={holdEnd}
            onContextMenu={action === "call" || action === "listening" ? (e) => e.preventDefault() : undefined}
            disabled={action === "send" && (!!uploading || sending || (!text.trim() && !files.length && !picks.length && !asked.length))}
            aria-label={round.label}
            aria-pressed={action === "listening" ? true : undefined}
            title={round.title}
            className={cx("composer-btn composer-round m-press select-none", action === "listening" ? "is-listening" : action === "stop" ? "is-stop" : action === "call" ? "is-call" : "is-go")}
          >
            <span key={action} className={cx("grid place-items-center", swapped && "m-swap")}>
              {round.icon}
            </span>
          </button>
        </div>
      </div>
      {error && (
        <div className="pt-1.5 px-2 text-xs">
          <span className="text-bad">{error}</span>
        </div>
      )}
      {notice && !error && (
        <div role="status" className="pt-1.5 px-2 text-xs text-muted">
          {notice}
        </div>
      )}
    </div>
  );
}
