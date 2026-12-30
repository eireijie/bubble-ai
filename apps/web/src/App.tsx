import { ModsView } from "./views/ModsView.tsx";
import { Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, X } from "lucide-react";
import { api, connectEvents, getToken, setToken } from "./api.ts";
import { startAfresh } from "./leaving.ts";
import { useStore } from "./store.ts";
import { BackButton } from "./components/BackButton.tsx";
import { closePopup, go, goBack, goReplace, href, isAgentApp, isDialogRoute, parseRoute, popupKey, popupSize, profileUnder, routeForRole, appHashBeforeSettings, useRoute, type Route } from "./router.ts";
import { useAppearance, type ModeChoice } from "./theme.ts";
import { ChatList, NewChatPicker } from "./components/ChatList.tsx";
import { Rail, homeChat, rememberChat } from "./components/Rail.tsx";
import { useLive } from "./voice/live.ts";
import { OfflineBanner, UpdatedBanner } from "./components/Banners.tsx";
import { OrgList, useOrgs } from "./components/OrgSwitcher.tsx";
import { ChannelBrowser, TeamsView } from "./components/Channels.tsx";
import { CommandPalette } from "./components/CommandPalette.tsx";
import { SettingsDialog, type DialogSize } from "./components/SettingsDialog.tsx";
import { ProfileSide } from "./components/ProfileSide.tsx";
import { ChannelView } from "./views/ChannelView.tsx";
import { logout } from "./logout.ts";
import { JoinApproval } from "./components/JoinApproval.tsx";
import { HelpPopup } from "./components/HelpPopup.tsx";
import { TourOverlay } from "./components/tour/TourOverlay.tsx";
import { DashboardView } from "./views/DashboardView.tsx";
import { primeTasks } from "./notifications.ts";
import { Loader, cx } from "./components/ui.tsx";
import { inCompactFrame } from "./components/CompactFrame.tsx";
import { enterDeskPane, enterPane, staggerRows, usePresence } from "./motion.ts";
import { noteAppPage, setupProgress, useDismissed, useOnboarding } from "./onboarding.ts";
import { firstRunOpen } from "./onboardingV3.ts";
import { useFeatures } from "./features.ts";
import { usePageBackground } from "./chatBackground.ts";
import { isCompactWindow, useDesktopAgents, useSettingUp } from "./desktop.ts";
import { useDesktopLaunches } from "./desktopLaunch.ts";
import { useCompanionCall } from "./companion.ts";
import { LiveNote } from "./voice/startLive.tsx";
import { LensFilters } from "./components/LensFilters.tsx";
import { PhoneTabs, phoneTab } from "./components/PhoneTabs.tsx";
import { lazyView, preloadViews, type LazyView } from "./lazy.tsx";
import "./views/floating-computer.css";

// The shell, the Inbox and the open chat come with the app. Every other page is a file of its own,
// fetched in the background once the app is up (lazy.tsx), so the first file stays small.
const VaultView = lazyView(() => import("./views/VaultView.tsx").then((m) => m.VaultView));
const AgentsView = lazyView(() => import("./views/AgentsView.tsx").then((m) => m.AgentsView));
const ExplorePage = lazyView(() => import("./views/ExplorePage.tsx").then((m) => m.ExplorePage));
const YouPage = lazyView(() => import("./views/YouPage.tsx").then((m) => m.YouPage));
const SettingsView = lazyView(() => import("./views/SettingsView.tsx").then((m) => m.SettingsView));
const AuthScreen = lazyView(() => import("./views/AuthScreen.tsx").then((m) => m.AuthScreen));
const WelcomeView = lazyView(() => import("./views/WelcomeView.tsx").then((m) => m.WelcomeView));
const HereView = lazyView(() => import("./views/HereView.tsx").then((m) => m.HereView));
const AboutView = lazyView(() => import("./views/AboutView.tsx").then((m) => m.AboutView));
const ComputersView = lazyView(() => import("./views/ComputersView.tsx").then((m) => m.ComputersView));
const TasksView = lazyView(() => import("./views/TasksView.tsx").then((m) => m.TasksView));
const NewTask = lazyView(() => import("./views/TasksView.tsx").then((m) => m.NewTask));
const FilesView = lazyView(() => import("./views/FilesView.tsx").then((m) => m.FilesView));
const PasswordsView = lazyView(() => import("./views/PasswordsView.tsx").then((m) => m.PasswordsView));
const ActivityView = lazyView(() => import("./views/ActivityView.tsx").then((m) => m.ActivityView));
const WorkingView = lazyView(() => import("./views/WorkingView.tsx").then((m) => m.WorkingView));
const SharedAgentView = lazyView(() => import("./views/SharedAgentView.tsx").then((m) => m.SharedAgentView));
const CallHost = lazyView(() => import("./voice/CallScreen.tsx").then((m) => m.CallHost));
const CallBar = lazyView(() => import("./voice/CallScreen.tsx").then((m) => m.CallBar));
const LiveHost = lazyView(() => import("./voice/LiveHost.tsx").then((m) => m.LiveHost));
const CodeView = lazyView(() => import("./views/CodeView.tsx").then((m) => m.CodeView));
const MarketplaceView = lazyView(() => import("./views/MarketplaceView.tsx").then((m) => m.MarketplaceView));
const HelpView = lazyView(() => import("./views/HelpView.tsx").then((m) => m.HelpView));
const BuddyView = lazyView(() => import("./views/BuddyView.tsx").then((m) => m.BuddyView));
const CompactChat = lazyView(() => import("./views/CompactChat.tsx").then((m) => m.CompactChat));
const FloatingComputer = lazyView(() => import("./views/FloatingComputer.tsx").then((m) => m.FloatingComputer));
const AuthorizeView = lazyView(() => import("./views/AuthorizeView.tsx").then((m) => m.AuthorizeView));
const SignInApprovalView = lazyView(() => import("./views/SignInApprovalView.tsx").then((m) => m.SignInApprovalView));
const ForgotPassword = lazyView(() => import("./views/ForgotPassword.tsx").then((m) => m.ForgotPassword));
const NewPassword = lazyView(() => import("./views/ForgotPassword.tsx").then((m) => m.NewPassword));
const FullViewHost = lazyView(() => import("./computer/ComputerFull.tsx").then((m) => m.FullViewHost));
const TaughtPage = lazyView(() => import("./taught/TaughtPage.tsx").then((m) => m.TaughtPage));
// what the Mac app hands over waits for whoever asks, so this can come with the rest of the files
const TeachingHost = lazyView(() => import("./taught/TeachingHost.tsx").then((m) => m.TeachingHost));

/** The file the page at this address needs, so it can be fetched while the data is still on its way. */
export const preloadRoute = (route: Route): Promise<void> => viewFor(route)?.preload() ?? Promise.resolve();
function viewFor(route: Route): Pick<LazyView<object>, "preload"> | null {
  const views: Partial<Record<Route["view"], Pick<LazyView<object>, "preload">>> = {
    more: YouPage, vault: VaultView, agents: AgentsView, you: YouPage, explore: ExplorePage, settings: SettingsView, welcome: WelcomeView, here: HereView, about: AboutView,
    computers: ComputersView, activity: ActivityView, working: WorkingView, tasks: TasksView, code: CodeView, marketplace: MarketplaceView, connectors: MarketplaceView, skills: MarketplaceView,
    help: HelpView, files: FilesView, passwords: PasswordsView, buddy: BuddyView, authorize: AuthorizeView, signin: SignInApprovalView, forgot: ForgotPassword, reset: NewPassword, taught: TaughtPage,
  };
  return views[route.view] ?? null;
}

/** This page is the small window an agent's computer floats in, above other apps (the desktop app). */
const isFloatingWindow = () => typeof window !== "undefined" && !!window.wispDesktop?.computerWindow?.floating;
// that window is see-through on a Mac, so only what the page draws shows (floating-computer.css)
if (typeof document !== "undefined" && isFloatingWindow()) document.documentElement.dataset.floating = window.wispDesktop?.platform === "darwin" ? "clear" : "solid";

/** The floating window while it can't show the computer yet (signing in, loading, an error): a bar to move it by, and Close. */
const inFloatingFrame = (node: ReactNode) => (
  <div className="fc-frame h-full flex flex-col bg-panel">
    <header className="compact-head">
      <span className="compact-title truncate">Bubble AI</span>
      <span className="compact-gap" />
      <button type="button" className="compact-btn" onClick={() => window.wispDesktop?.computerWindow?.close()} aria-label="Close" title="Close">
        <X size={15} strokeWidth={1.8} />
      </button>
    </header>
    <div className="relative flex-1 min-h-0 flex flex-col">{node}</div>
  </div>
);

export function App() {
  const route = useRoute();
  // a page's file arrives behind the same ghost the app starts with (the desk buddy's window stays clear)
  return (
    // before anyone is signed in (straight from the desktop's setup page) the page just stays clear: no bubble pops in and out
    <>
      <LensFilters />
      <Suspense fallback={route.view === "buddy" || isFloatingWindow() ? null : getToken() ? <Loader /> : <div className="h-full w-full bg-panel" />}>
        <Routed route={route} />
      </Suspense>
    </>
  );
}

function Routed({ route }: { route: Route }) {
  const [authed, setAuthed] = useState(() => !!getToken());
  useEffect(() => {
    if (!authed && route.view !== "buddy") window.wispDesktop?.buddy.agents([], null, false);
    // signed out, the app's Settings opens its own This computer window (this page can't show Settings)
    if (route.view !== "buddy") window.wispDesktop?.settings?.signedIn?.(authed);
  }, [authed, route.view]);
  if (route.view === "buddy") return <BuddyView />;
  // a forgotten password, signed in or not
  if (route.view === "forgot" || route.view === "reset") {
    const signedIn = (t: string) => {
      setToken(t);
      // the sign-in this window had has just ended: begin again with the new one
      if (authed) return startAfresh("#/");
      location.hash = "#/";
      setAuthed(true);
    };
    return route.view === "forgot" ? <ForgotPassword signedIn={authed} onSignedIn={signedIn} /> : <NewPassword code={route.code} onSignedIn={signedIn} />;
  }
  if (!authed) {
    const signIn = (
      <AuthScreen
        onAuthed={(t) => {
          setToken(t);
          setAuthed(true);
        }}
      />
    );
    // a small window keeps its bar and Close while it asks you to sign in
    if (isFloatingWindow()) return inFloatingFrame(<div className="min-h-0 flex-1 overflow-y-auto">{signIn}</div>);
    const compact = isCompactWindow();
    return inCompactFrame(compact, compact ? <div className="min-h-0 flex-1 overflow-y-auto">{signIn}</div> : signIn);
  }
  if (route.view === "authorize") return <AuthorizeView requestId={route.requestId} />;
  if (route.view === "signin") return <SignInApprovalView id={route.id} scan={route.scan} />;
  return <Workspace />;
}

/** Phones get full-screen pages, with the list of agents as home and no tab bar; larger screens get the sidebar. */
function useIsPhone() {
  const query = "(max-width: 767px)";
  const [phone, setPhone] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setPhone(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return phone;
}

/** Unread messages on the app icon: the Dock in Bubble AI's desktop app, or the installed PWA's badge. */
function useUnreadBadge(on = true) {
  const unread = useStore((s) => s.channels.reduce((n, c) => n + (c.unread || 0), 0));
  useEffect(() => {
    if (!on) return;
    const desktop = (window as { wispDesktop?: { setBadge(n: number): void } }).wispDesktop;
    if (desktop) return desktop.setBadge(unread);
    const nav = navigator as Navigator & { setAppBadge?(n: number): Promise<void>; clearAppBadge?(): Promise<void> };
    (unread ? nav.setAppBadge?.(unread) : nav.clearAppBadge?.())?.catch(() => {});
  }, [unread, on]);
}

/** Which page a route belongs to. Moving between groups animates; moving within one doesn't. */
function tabGroup(route: Route): string {
  switch (route.view) {
    case "chat":
    case "chats":
      return "home";
    case "you":
    case "more":
    case "explore":
      return "you";
    // the Vault's three pages are one place: switching between them is instant
    case "files":
    case "passwords":
      return "vault";
    // so are Activity's tabs, and Agents' two
    case "dashboard":
    case "working":
    case "tasks":
      return "activity";
    case "teams":
      return "agents";
    default:
      return route.view;
  }
}
/** Phones: how deep a page sits. Home, then the account page, then the pages it opens: going deeper comes in from the right. */
const tabOrder = (group: string) => (group === "home" ? 0 : group === "you" ? 1 : 2);

/** Phones: the open chat, a layer that slides in over the list (and out again when it leaves). */
function ChatLayer({ leaving, instant, children }: { leaving: boolean; instant: boolean; children: ReactNode }) {
  // a chat that's already open when the app loads is simply there, it doesn't slide in
  const [skip] = useState(instant);
  return (
    <div className="m-chat-layer absolute inset-0 z-10 flex flex-col bg-panel" data-state={leaving ? "out" : "in"} data-skip={skip || undefined}>
      {children}
    </div>
  );
}

function Workspace() {
  const me = useStore((s) => s.me);
  const load = useStore((s) => s.load);
  const userId = me?.user.id;
  const handle = useStore((s) => s.handle);
  const setConnected = useStore((s) => s.setConnected);
  const newTaskOpen = useStore((s) => s.newTaskOpen);
  const newChatOpen = useStore((s) => s.newChatOpen);
  const channelBrowser = useStore((s) => s.channelBrowser);
  // the first load is in (me, chats and agents arrive together)
  const loaded = useStore((s) => !!s.me);
  const asked = routeForRole(useRoute(), me?.role);
  const phone = useIsPhone();
  // desktops: an agent's profile opens as a panel beside the chat (board ProfileSide), which stays usable
  const profiled = !phone && asked.view === "agents" && !!asked.agentId && !isAgentApp(asked);
  // desktops: most other places pop up over the page you were on (the chat), which stays under them
  const popped = !phone && isDialogRoute(asked) && !profiled;
  // the app it runs on opens in a pop-up over that; the profile it was opened from stays beside the chat under it
  const beneath = popped ? profileUnder() : null;
  const under = popped || profiled ? routeForRole(parseRoute(appHashBeforeSettings()), me?.role) : asked;
  // desktops open on the chat you were last in (#/), never on a list of places
  const home = useStore((s) => (phone ? null : homeChat(s.channels)));
  const route: Route = !phone && under.view === "chat" && !under.channelId && home ? { view: "chat", channelId: home, threadId: null } : under;
  const features = useFeatures();
  const popPresence = usePresence(popped, 140);
  const heldPop = useRef<{ route: Route; node: ReactNode } | null>(null);
  const sidePresence = usePresence(profiled || !!beneath, 200);
  const heldSide = useRef<ReactNode>(null);
  // Memory's graph asks for the whole window while it shows (it is a canvas you drag around)
  const [popFull, setPopFull] = useState(false);
  // a pop-up showing something smaller or bigger than its usual size (one thing to add, nothing yet)
  const [popAsked, setPopAsked] = useState<DialogSize | null>(null);
  const [error, setError] = useState<string | null>(null);
  // the call that is on goes with you: its page, or the small bar on every other one
  const onCall = useLive((l) => l.call);
  const onCallPage = asked.view === "chat" && !!asked.call && asked.channelId === onCall?.channelId;
  // a compact single-chat window of the desktop app: the same chat, without the workspace around it
  const [compact] = useState(isCompactWindow);
  // an agent's computer floating above other apps (views/FloatingComputer.tsx)
  const [floating] = useState(isFloatingWindow);
  // either is a small window beside the app: notifications, launches and calls stay the main window's
  const apart = compact || floating;

  useEffect(() => {
    // the desktop app sends Settings to its own This computer window when this fails (the error screen has none)
    const report = apart ? undefined : window.wispDesktop?.settings?.workspace;
    report?.("loading");
    load().then(
      () => report?.("ready"),
      (e) => {
        report?.("failed");
        setError(e.message);
      },
    );
    // the main window owns notifications and sounds; a small window only keeps what it shows current
    return connectEvents(apart ? (e) => handle(e, false) : handle, setConnected);
  }, [load, handle, setConnected, apart]);
  // the rest of the app's files come in the background once it's up (a floating computer goes nowhere else)
  useEffect(() => {
    if (userId && !floating) preloadViews();
  }, [userId, floating]);
  // so a task finishing later can be told apart from one that was already done (notifications)
  useEffect(() => {
    if (userId && !floating) primeTasks();
  }, [userId, floating]);
  useUnreadBadge(!floating);
  useDesktopAgents(!apart, useSettingUp());
  useDesktopLaunches(loaded && !apart);
  useCompanionCall(!apart);
  // round 8: one background behind the whole window. A chat puts its own on (ChannelView); every other
  // page on desktops shows the person's default
  usePageBackground(!floating && !phone && !!me && !(route.view === "chat" && route.channelId), null);

  // --- motion: tabs cross-fade, lists stagger, a chat slides in over the list on phones ---------------
  const shellRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const baseRef = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  const heldChat = useRef<ReactNode>(null);
  useEffect(() => {
    if (me) started.current = true;
  }, [me]);
  const group = tabGroup(route);
  const chatKey = route.view === "chat" ? route.channelId : null;
  const chatOpen = phone && route.view === "chat" && !!route.channelId;
  const chatPresence = usePresence(chatOpen, 320);
  const was = useRef({ group, chatKey });
  // runs when the tab or the open chat changes, never on a plain re-render
  useLayoutEffect(() => {
    const before = was.current;
    was.current = { group, chatKey };
    if (!started.current) return;
    const groupChanged = before.group !== group;
    if (!groupChanged && before.chatKey === chatKey) return;
    if (phone) {
      if (groupChanged) {
        enterPane(baseRef.current, tabOrder(group) > tabOrder(before.group) ? 8 : -8);
        staggerRows(shellRef.current);
      }
      return;
    }
    const panes = Array.from(mainRef.current?.children ?? []);
    if (groupChanged) {
      enterDeskPane(panes, 8, 180);
      staggerRows(shellRef.current);
    } else enterDeskPane(panes, 6, 160);
  }, [group, chatKey, phone]);

  useEffect(() => {
    if (route.view === "chat") rememberChat(route.channelId);
    // the first run, opened from inside the app, has a Back to where it was opened from
    if (asked.view !== "welcome") noteAppPage(location.hash);
  }, [route, asked]);

  // the phone-only pages have desktop equivalents, and the bare root is the chats list on phones
  useEffect(() => {
    // the floating computer stays on the address it was opened with
    if (floating) return;
    // the first run was left halfway (the app quit): opening the app goes on with it
    if (me && asked.view === "chat" && !asked.channelId && firstRunOpen(me.workspace.id)) return location.replace(href({ view: "welcome" }));
    // the bare root on desktops: the chat you were last in (replace, so Back doesn't bounce here
    // again). Not while a pop-up is open over it: that would close it
    if (!phone && !compact && loaded && !popped && asked.view === "chat" && !asked.channelId && home) location.replace(href({ view: "chat", channelId: home, threadId: null }));
    // the phone's Profile addresses (and the old More tab) land on the Profile
    if (!phone && (asked.view === "you" || asked.view === "more")) location.replace(href({ view: "settings", page: null }));
    // Explore is a menu on desktops, not a page
    if (!phone && asked.view === "explore") location.replace("#/");
    // Tasks board is a Marketplace item: until it's added, its address (the desktop's Go › Tasks, an old link) shows its page there
    if (loaded && asked.view === "tasks" && !features.tasks) goReplace({ view: "marketplace", app: "m:tasks" });
    // a compact window is narrow like a phone, but waits for its own chat (CompactChat) instead
    if (phone && !compact && route.view === "chat" && !route.channelId) go({ view: "chats" });
  }, [phone, route, asked, loaded, popped, home, features.tasks, me, compact, floating]);
  // a different pop-up starts at its own size
  const popKey = popped ? popupKey(asked) : null;
  useEffect(() => {
    if (popKey !== "vault") setPopFull(false);
    setPopAsked(null);
  }, [popKey]);

  // A pop-out keeps its drag bar and Close around these screens (CompactFrame is eager, so it shows
  // even when the hub is down): otherwise a failed load leaves a window you can't move or close.
  if (error && floating)
    return inFloatingFrame(
      <div className="flex-1 grid place-items-center p-6 text-center text-sm">
        <div className="space-y-3">
          <p>Couldn't reach Bubble AI.</p>
          <button className="underline" onClick={() => location.reload()}>
            Retry
          </button>
        </div>
      </div>,
    );
  if (error)
    return inCompactFrame(
      compact,
      <div className={cx("h-full grid place-items-center p-6 text-center text-sm", compact && "flex-1")}>
        <div className="space-y-3">
          <p>Couldn't reach the Bubble AI hub: {error}</p>
          <button className="underline" onClick={() => location.reload()}>
            Retry
          </button>
          {!compact && window.wispDesktop?.settings?.openThisComputer && (
            <button className="underline ml-4" onClick={() => window.wispDesktop?.settings?.openThisComputer?.()}>
              This computer settings
            </button>
          )}
        </div>
      </div>,
    );
  if (!me) return floating ? inFloatingFrame(<Loader />) : inCompactFrame(compact, <Loader launch />);
  if (floating)
    return (
      <Suspense fallback={inFloatingFrame(<Loader />)}>
        <FloatingComputer />
      </Suspense>
    );
  // sharing this screen with an agent (the desktop app only): the main window follows the Mac app
  const sharing = (
    <>
      {window.wispDesktop?.live && <Suspense fallback={null}><LiveHost main={!compact} /></Suspense>}
      <LiveNote />
    </>
  );
  if (compact)
    // the chat brings its own frame (with Pin and Expand); until its chunk loads, the plain one stands in
    return (
      <>
        <Suspense fallback={inCompactFrame(true, <Loader />)}>
          <CompactChat route={asked} />
        </Suspense>
        {sharing}
      </>
    );

  const toChats = () => goBack({ view: "chats" });
  // phones (round 11, board 8 C): the five tabs' own pages sit under the tab bar and need no Back
  // the Vault's files and passwords start on the same tab as its notes
  const vaultFront = (route.view === "files" && !route.path) || (route.view === "passwords" && !route.itemId);
  const tab = phone ? phoneTab(vaultFront ? { view: "vault", path: null } : route) : null;
  const toYouFn = () => goBack({ view: "you" });
  // every page but your settings is opened from Explore
  const toExploreFn = () => goBack({ view: "explore" });
  const toExplore = tab ? undefined : toExploreFn;
  // phones have no tab bar: a page whose own header has no Back gets a slim bar with one
  const backBar = (node: ReactNode, pull = true, to: Route = { view: "explore" }) => (phone ? <PhoneBack to={to} pull={pull}>{node}</PhoneBack> : node);
  const viewFor = (route: Route): ReactNode => {
    switch (route.view) {
      case "chat":
        // the bare root: the chats list on phones; on desktops the last chat (above), or with no chats at all, what needs you
        if (!route.channelId) return phone ? <ChatsPage route={route} /> : <DashboardView />;
        // the chat keeps its own type sizes (tokens.css)
        return (
          <div className="type-chat contents">
            <ChannelView route={route} onBack={phone ? toChats : undefined} />
          </div>
        );
      case "chats":
        return <div className="type-chat contents">{phone ? <ChatsPage route={route} /> : <DesktopChats route={route} />}</div>;
      case "you":
      case "more":
        return <YouPage />;
      case "explore":
        return <ExplorePage />;
      case "dashboard":
        return <DashboardView placed onBack={phone ? toExploreFn : undefined} />;
      case "activity":
        return <ActivityView onBack={phone ? toExplore : undefined} />;
      case "teams":
        return <TeamsView onBack={phone ? toExplore : undefined} />;
      case "marketplace":
        if (route.section === "mods") return <ModsView />;
        return <MarketplaceView section={route.section ?? "all"} app={route.app ?? null} forAgent={route.forAgent ?? null} device={route.device ?? null} onBack={phone ? toExplore : undefined} />;
      // older addresses: a sign-in coming back lands on what's installed
      case "connectors":
        return <MarketplaceView section={new URLSearchParams(location.search).has("signin") ? "installed" : "apps"} onBack={phone ? toExplore : undefined} />;
      case "skills":
        return <MarketplaceView section="skills" onBack={phone ? toExplore : undefined} />;
      case "vault":
        return (
          <div data-tour="vault-page" className="contents">
            <VaultView path={route.path} onBack={phone ? toExplore : undefined} />
          </div>
        );
      case "agents":
        // one agent's page has its own Back to the list
        return route.agentId ? <AgentsView agentId={route.agentId} tab={route.tab ?? null} /> : <AgentsView agentId={null} tab={null} onBack={phone ? toExplore : undefined} />;
      case "about":
        return <AboutView onBack={phone ? toExplore : undefined} />;
      case "tasks":
        return <TasksView onBack={phone ? toExplore : undefined} />;
      case "files":
        return <FilesView path={route.path} onBack={phone ? toExplore : undefined} />;
      case "passwords":
        return <PasswordsView itemId={route.itemId} onBack={phone ? toExplore : undefined} />;
      case "working":
        return <WorkingView onBack={phone ? toExplore : undefined} />;
      case "shared":
        return <SharedAgentView code={route.code} onBack={phone ? toExplore : undefined} />;
      case "code":
        // its Back sits in Code's own bar, beside the pill, so there is no empty row above it
        return <CodeView back={phone ? href({ view: "computers", computerId: null }) : undefined} />;
      case "computers": {
        const computers = (
          <div data-tour="computers-page" className="contents">
            <ComputersView computerId={route.computerId} teach={route.teach ?? null} deviceId={route.deviceId ?? null} watch={route.watch} />
          </div>
        );
        // one computer or device has its own Back to the list; the list itself is a tab on phones
        return route.computerId || route.deviceId || tab ? computers : backBar(computers);
      }
      case "settings":
        return <SettingsView page={route.page ?? null} onBack={toYouFn} fullWindow={!phone} />;
      case "welcome":
        return <WelcomeView intro={route.intro} />;
      case "here":
        return backBar(<HereView agentId={route.agentId} />, false, { view: "chats" });
      case "help":
        return <HelpView onBack={phone ? toExplore : undefined} />;
      case "taught":
        // its own Back: to where they came from, else the agent's routines
        return <TaughtPage taskId={route.taskId} />;
      case "buddy":
      case "authorize":
      case "signin":
      case "forgot":
      case "reset":
        return null;
    }
  };
  const view = viewFor(route);
  // a page whose file isn't in yet (only in the app's first moments) holds its place, empty, until it is
  // the first run covers the whole window from its first frame: the workspace never shows under it while it loads
  const page = <Suspense fallback={route.view === "welcome" ? <div className="fixed inset-0 win:top-(--wc-h) z-40 bg-panel" /> : <div className="flex-1 min-h-0" />}>{view}</Suspense>;
  if (chatOpen) heldChat.current = page;
  const chatLayer = chatOpen || chatPresence.mounted;
  // the pop-up keeps what it showed while it closes
  if (popped) heldPop.current = { route: asked, node: <Suspense fallback={<div className="flex-1" />}>{viewFor(asked)}</Suspense> };
  // the profile panel keeps what it showed while it slides shut
  if (profiled || beneath) heldSide.current = <Suspense fallback={<div className="flex-1" />}>{viewFor(beneath ? parseRoute(beneath) : asked)}</Suspense>;
  const side = (profiled || beneath || sidePresence.mounted) && heldSide.current && (
    <ProfileSide closing={!profiled && !beneath} under={!!beneath} over={route.view !== "chat"} label="Agent profile">
      {heldSide.current}
    </ProfileSide>
  );
  const held = heldPop.current?.route;
  const popSize = held ? popupSize(held) : "large";
  const pop =
    (popped || popPresence.mounted) &&
    heldPop.current &&
    held &&
    (
      <SettingsDialog label={popupLabel(held)} closing={!popped} onClose={closePopup} size={popFull && held.view === "vault" ? "full" : (popAsked ?? popSize)} swapKey={popupKey(held)} setFull={setPopFull} setSize={setPopAsked}>
        {heldPop.current.node}
      </SettingsDialog>
    );
  const dialogs = (
    <>
      <CommandPalette />
      <JoinApproval />
      <HelpPopup />
      <TourOverlay />
      <UpdatedBanner phone={phone} />
      {newChatOpen && <NewChatPicker onClose={() => useStore.setState({ newChatOpen: false })} />}
      {newTaskOpen && (
        <Suspense fallback={null}>
          <NewTask onClose={() => useStore.setState({ newTaskOpen: false })} />
        </Suspense>
      )}
      {channelBrowser && <ChannelBrowser sectionId={channelBrowser.sectionId} create={channelBrowser.create} name={channelBrowser.name} template={channelBrowser.template} onClose={() => useStore.setState({ channelBrowser: null })} />}
      {/* teaching a task, wherever it was started (never in the bubble's or a small chat's window) */}
      <Suspense fallback={null}>
        <TeachingHost />
      </Suspense>
      {/* an agent's computer, full, whichever view asked for it */}
      <Suspense fallback={null}>
        <FullViewHost />
      </Suspense>
    </>
  );


  return (
    <div ref={shellRef} className="app-shell h-full flex overflow-hidden bg-app">
      <div className="titlebar-drag" aria-hidden />
      {/* working on a screen together takes the whole window */}
      {!phone && !(route.view === "chat" && route.screen) && <Rail route={route} popup={popped ? asked : null} />}
      <div className="flex-1 min-w-0 flex flex-col">
        {onCall && !onCallPage && (
          // above the page (and a pop-up's shade), so Mute and End are always in reach
          <div className="relative z-[65] shrink-0 bg-app px-3 pb-2 pt-[max(0.625rem,env(safe-area-inset-top))] max-md:mb-[calc(-1*env(safe-area-inset-top))]">
            <Suspense fallback={<div className="h-14" />}><CallBar /></Suspense>
          </div>
        )}
        <div className="relative flex-1 min-h-0 flex">
          <main ref={mainRef} inert={popped} className="app-main flex-1 min-w-0 min-h-0 flex flex-col bg-panel overflow-hidden">
            <OfflineBanner phone={phone} />
            {phone ? (
              // phones: the page, and over it the open chat. The page shifts back 96px and dims as the chat slides in
              <div className="relative flex-1 min-h-0 min-w-0 overflow-hidden">
                <div ref={baseRef} data-open={chatOpen} inert={chatOpen} className={cx("m-under absolute inset-0 flex flex-col", route.view !== "vault" && "[&_.overflow-y-auto]:pb-[max(1.5rem,env(safe-area-inset-bottom))]")}>
                  {chatOpen ? <ChatsPage route={route} /> : page}
                </div>
                {tab && !chatOpen && <PhoneTabs on={tab} />}
                <div className="m-dim" data-open={chatOpen} aria-hidden />
                {chatLayer && heldChat.current && (
                  <ChatLayer leaving={!chatOpen} instant={!started.current}>
                    {heldChat.current}
                  </ChatLayer>
                )}
              </div>
            ) : (
              page
            )}
          </main>
          {side}
        </div>
      </div>
      {dialogs}
      {pop}
      {onCall && <Suspense fallback={null}><CallHost /></Suspense>}
      {sharing}
    </div>
  );
}

/** What a pop-up is called, for people who can't see it. */
function popupLabel(r: Route): string {
  switch (r.view) {
    case "agents":
      return r.agentId ? "The app it runs on" : "Agents";
    case "computers":
      return "Computers";
    case "activity":
    case "dashboard":
    case "tasks":
    case "working":
      return "Activity";
    case "teams":
      return "Agents";
    case "shared":
      return "Add an agent";
    case "marketplace":
    case "connectors":
    case "skills":
      return "Apps";
    case "help":
      return "Help";
    case "about":
      return "What agents know";
    case "settings":
      return r.page ? "Settings" : "Profile";
    default:
      return "Settings";
  }
}

/**
 * Phones: a slim bar with Back, over a page whose own header has none. `pull` takes back the room
 * the page's header leaves for the status bar, which this bar already left.
 */
function PhoneBack({ to, pull, children }: { to: Route; pull: boolean; children: ReactNode }) {
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="relative z-10 shrink-0 flex items-center bg-panel px-4 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <BackButton fallback={to} className="circle">
          <ChevronLeft size={22} aria-hidden />
        </BackButton>
      </div>
      <div className={cx("flex-1 min-h-0 flex flex-col", pull && "mt-[calc(-1*max(0px,env(safe-area-inset-top)_-_0.75rem))]")}>{children}</div>
    </div>
  );
}

/** Desktops: every chat, with search, sections and pins (the rail's search opens it). */
function DesktopChats({ route }: { route: Route }) {
  return (
    <div className="flex-1 min-h-0 flex justify-center px-7">
      <div className="w-full max-w-[720px] min-h-0">
        <ChatList route={route} />
      </div>
    </div>
  );
}

/** Phones: the home screen is the chats list. */
function ChatsPage({ route }: { route: Route }) {
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <h1 className="sr-only">Chats</h1>
      <ChatList route={route} variant="page" />
    </div>
  );
}

export { logout };

// the page this address opens on: ask for its file now, alongside the first requests
if (typeof location !== "undefined") {
  void (isFloatingWindow() ? FloatingComputer.preload() : preloadRoute(parseRoute(location.hash)));
  if (!getToken()) void AuthScreen.preload();
}
