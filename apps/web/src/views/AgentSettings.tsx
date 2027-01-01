import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, Layers, MessageCircle, Monitor, Phone, X } from "lucide-react";
import { harnessLabel } from "@bubble-ai/core";
import { ConnectionInstructions } from "../components/ConnectionInstructions.tsx";
import { useAccess } from "../access.ts";
import { connectorBlocker, connectorOrigin } from "../components/Access.tsx";
import { api } from "../api.ts";
import { useStore } from "../store.ts";
import { closePopup, go, goBack, goReplace, guardLeaving, hashBeside, href, mayLeave, parseRoute, type AgentTab, stepBack } from "../router.ts";
import { useFeatures } from "../features.ts";
import { callAgent, openDm } from "../openDm.ts";
import { openSessions, useAgentSessions } from "../sessions.ts";
import { ProfileTabs, TabPage } from "../components/ProfileTabs.tsx";
import { useNarrow } from "../components/SetupShell.tsx";
import { KitCard, PillButton, RoundButton } from "../components/kit.tsx";
import { AgentAvatar, CopyBlock, cx, timeAgo } from "../components/ui.tsx";
import { setupNextStep } from "../components/AgentPanel.tsx";
import { agentReadiness, useDevices, type DeviceInfo } from "../devices.ts";
import { PAGES, PROFILE_TABS, TAB_ROUTE, agentPlace, depthOf, heldBy, pageIn, type AgentPage } from "../agentPages.ts";
import { AccessPanel, AppsPage, Group, Line, Problem, RemoveConfirm } from "./AgentSections.tsx";
import { useInflight } from "../components/inflight.ts";
import { WatchingPage } from "./AgentWatches.tsx";
import { RoutinesPanel } from "./AgentComputer.tsx";
import { TaughtList } from "../taught/TaughtList.tsx";
import { RunsOn } from "./AgentRunsOn.tsx";
import { BackgroundPart } from "./AgentBackground.tsx";
import { ActivityTab, BackgroundPage, FilesPage, MemoryPage, VoicePage } from "./AgentProfile.tsx";
import { ComputerStage, LookPage, computerRow } from "./AgentShort.tsx";
import { InfoTab, InstructionsPanel, SoulPanel, type FullAgent } from "./AgentPersonality.tsx";
import { AgentPermissions } from "./AgentPermissions.tsx";
import { AppPart } from "./AgentThinking.tsx";
import { SetupTab } from "./AgentSetup.tsx";
import { AppScreen } from "./AgentApp.tsx";
import { useComputerNow } from "./agentHooks.ts";
import "./agent-settings.css";

export type NodeInfo = DeviceInfo;

export { runStatusLabel, runTitle, tookFor } from "./AgentProfile.tsx";
export { harnessChoices } from "./AgentThinking.tsx";
export { mergeSavedFields } from "./AgentPersonality.tsx";

/** What keeps the words you typed while you look elsewhere in the profile: its instructions, SOUL.md, and what it checks (on Routines). */
const KEPT = ["instructions", "soul", "background"] as const;
type Kept = (typeof KEPT)[number];

/**
 * One agent's profile (board "A. Three tabs", 2026-12-28): its bubble and what you can do with it, then
 * Info, Setup and Activity. Beside the chat on desktops, a page on phones. A row says what it's set to,
 * and anything with more to it opens a page. What you type stays while you look elsewhere in the profile.
 */
export function AgentDetail({ agent, nodes, tab }: { agent: FullAgent; nodes: NodeInfo[]; tab: AgentTab | null }) {
  const features = useFeatures();
  const place = agentPlace(tab);
  const at = place.at === "tab" ? place.tab : null;
  const page = place.at === "tab" ? place.page : null;
  const [dirty, setDirty] = useState<Partial<Record<Kept, boolean>>>({});
  const hasDirty = Object.values(dirty).some(Boolean);
  useEffect(() => {
    if (!hasDirty) return;
    // what's typed stays mounted, so moving round this agent's profile keeps all edits (its computer's screen takes its place)
    const stays = (hash: string) => {
      const to = parseRoute(hash);
      return to.view === "agents" && to.agentId === agent.id && agentPlace(to.tab).at === "tab";
    };
    const unguard = guardLeaving((to) => (to !== undefined && stays(to) ? null : `${agent.name} has unsaved changes. Leave without saving them?`));
    const beforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = (e.target as Element).closest<HTMLAnchorElement>("a[href]");
      if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
      const url = new URL(link.href, location.href);
      if (url.origin !== location.origin || url.pathname !== location.pathname || url.search !== location.search) return;
      if (stays(url.hash)) return;
      if (!mayLeave(url.hash)) e.preventDefault();
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", onClick);
    return () => {
      unguard();
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", onClick);
    };
  }, [hasDirty, agent.id, agent.name]);
  const markDirty = useCallback((t: Kept) => (d: boolean) => setDirty((cur) => (cur[t] === d ? cur : { ...cur, [t]: d })), []);

  const devices = useDevices();
  const list = devices ?? nodes;
  const device = list.find((n) => n.id === agent.nodeId);
  const guest = useStore((s) => s.me?.role === "guest");
  // on someone else's own device only they can change it: it shows what's set, with no dead controls
  const held = guest ? null : heldBy(agent, device);
  const canEdit = !guest && !held;
  const [removing, setRemoving] = useState(false);

  // mounted the first time they're opened, then kept
  const opened = useRef(new Set<Kept>()).current;
  if (page === "instructions" || page === "soul") opened.add(page);

  if (place.at === "screen")
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-black">
        <ComputerStage agent={agent} />
      </div>
    );
  const asking = removing || (place.at === "tab" && place.removing);
  return (
    <div className="ap">
      {page ? <PageTop agent={agent} page={page} depth={depthOf(place)} /> : <Head agent={agent} devices={devices ?? (nodes.length ? nodes : null)} held={held ? `Only ${held} can change ${agent.name}, because it runs on ${device?.name}.` : null} canEdit={canEdit} />}
      {/* the tabs wait under an open page, where you left them */}
      <ProfileTabs tabs={PROFILE_TABS} value={at!} label={`${agent.name}'s profile`} covered={!!page} onChange={(t) => goReplace({ view: "agents", agentId: agent.id, tab: TAB_ROUTE[t] })}>
        <TabPage index={0}>
          <InfoTab agent={agent} device={device} canEdit={canEdit} unsaved={dirty} onRemove={() => setRemoving(true)} />
        </TabPage>
        <TabPage index={1}>
          <SetupTab agent={agent} nodes={list} canEdit={canEdit} active={at === "setup" && !page} unsaved={!!dirty.background} />
        </TabPage>
        <TabPage index={2}>
          <ActivityTab agent={agent} />
        </TabPage>
      </ProfileTabs>
      <div className={cx("as-body", page === "app" && "is-app")} hidden={!page}>
        <Page show={page === "look"}>
          <LookPage agent={agent} canEdit={canEdit} />
        </Page>
        <Page show={page === "wallpaper"}>
          <BackgroundPage agent={agent} />
        </Page>
        <Page show={page === "voice"}>
          <VoicePage agent={agent} />
        </Page>
        <Page show={page === "access"}>
          <AccessPanel agent={agent} device={device} canEdit={canEdit} />
        </Page>
        <Page show={page === "connect"}>
          <ConnectPanel agent={agent} canEdit={canEdit} />
        </Page>
        <Page show={page === "harness"}>
          <AppPart agent={agent} nodes={list} canEdit={canEdit} />
        </Page>
        <Page show={page === "app"}>
          <AppScreen agent={agent} device={device} />
        </Page>
        <Page show={page === "computer"}>
          <RunsOn agent={agent} nodes={list} canEdit={canEdit} />
        </Page>
        <Page show={page === "permissions"}>
          <AgentPermissions agent={agent} nodes={list} canEdit={canEdit} />
        </Page>
        <Page show={page === "apps"}>
          <AppsPage agent={agent} canEdit={canEdit} />
        </Page>
        <Page show={page === "routines"} keep={!!dirty.background}>
          <TaughtList agent={agent} active={page === "routines"} />
          {features.routines && <RoutinesPanel agent={agent} active={page === "routines"} canEdit={!guest} />}
          <WatchingPage agent={agent} canEdit={!guest} />
          <BackgroundPart agent={agent} nodes={list} added={features.background} active={page === "routines"} canEdit={!guest} onDirty={markDirty("background")} />
        </Page>
        <Page show={page === "memory"}>
          <MemoryPage agent={agent} />
        </Page>
        <Page show={page === "library"}>
          <FilesPage agent={agent} />
        </Page>
        <Page show={page === "instructions"} keep={opened.has("instructions")}>
          <InstructionsPanel agent={agent} onDirty={markDirty("instructions")} active={page === "instructions"} canEdit={canEdit} />
        </Page>
        <Page show={page === "soul"} keep={opened.has("soul")}>
          <SoulPanel agent={agent} onDirty={markDirty("soul")} active={page === "soul"} canEdit={canEdit} />
        </Page>
      </div>
      {asking && <RemoveConfirm agent={agent} onClose={() => (setRemoving(false), place.at === "tab" && place.removing && goReplace({ view: "agents", agentId: agent.id, tab: "overview" }))} />}
    </div>
  );
}

/** Desktops: the app it runs on, in a pop-up of its own over the profile (a terminal needs the width). */
export function AgentAppPop({ agent, nodes }: { agent: FullAgent; nodes: NodeInfo[] }) {
  const devices = useDevices() ?? nodes;
  return (
    <div className="ap is-pop">
      <header className="as-top">
        <h1>{harnessLabel(agent.harness)}</h1>
      </header>
      <div className="as-body is-app">
        <AppScreen agent={agent} device={devices.find((n) => n.id === agent.nodeId)} />
      </div>
    </div>
  );
}

/** One page's content. `keep`: it stays mounted out of sight, so what was typed in it is kept. */
function Page({ show, keep = false, children }: { show: boolean; keep?: boolean; children: ReactNode }) {
  if (!show && !keep) return null;
  return (
    <div hidden={!show} className="as-page">
      {children}
    </div>
  );
}

/** Its bubble and name in the middle, what's wrong when something is, and four things to do: message, call, watch, sessions. */
function Head({ agent, devices, held, canEdit }: { agent: FullAgent; /** null until the list has arrived */ devices: DeviceInfo[] | null; held: string | null; canEdit: boolean }) {
  const phone = useNarrow("(max-width: 767px)");
  const guest = useStore((s) => s.me?.role === "guest");
  const computer = useStore((s) => s.computers.find((c) => c.id === agent.computerId));
  const where = computerRow(agent, computer, useComputerNow(agent));
  const ready = agentReadiness(agent, devices);
  const fix = setupNextStep(agent, devices);
  const size = phone ? 52 : 44;
  const icon = { size: phone ? 23 : 19, strokeWidth: 1.8, "aria-hidden": true } as const;
  const face = <AgentAvatar agent={agent} size={phone ? 92 : 84} live hero />;
  return (
    <header className="ap-head">
      <span className="ap-close">{phone ? <RoundButton icon={<ChevronLeft size={20} aria-hidden />} label="Back" onClick={() => goBack({ view: "agents", agentId: null })} /> : <RoundButton icon={<X size={17} strokeWidth={1.8} aria-hidden />} label="Close" title="Close (Esc)" onClick={closePopup} />}</span>
      {canEdit ? (
        <button type="button" className="ap-face" aria-label={`Change ${agent.name}'s look`} title="Change its look" onClick={() => go({ view: "agents", agentId: agent.id, tab: "look" })}>
          {face}
        </button>
      ) : (
        <span className="ap-face">{face}</span>
      )}
      <h2>{agent.name}</h2>
      <p className="ap-app">{harnessLabel(agent.harness)}</p>
      {!ready.ready ? (
        <p className="ap-why">
          {ready.problem}. {fix && !guest && <a href={fix.href}>{fix.action}</a>}
        </p>
      ) : (
        held && <p className="ap-held">{held}</p>
      )}
      <div className="ap-do">
        <RoundButton size={size} icon={<MessageCircle {...icon} />} label="Message" onClick={() => void openDm(agent.id)} />
        <RoundButton size={size} icon={<Phone {...icon} />} label="Call" onClick={() => void callAgent(agent.id)} />
        <RoundButton size={size} icon={<Monitor {...icon} />} label={computer ? `Watch ${where.label}` : "Computer"} onClick={() => go({ view: "agents", agentId: agent.id, tab: computer ? "screen" : "computer" })} />
        {!guest && <SessionsButton agentId={agent.id} size={size} icon={<Layers {...icon} />} />}
      </div>
    </header>
  );
}

/** Its sessions, with how many are going on. */
function SessionsButton({ agentId, size, icon }: { agentId: string; size: 44 | 52; icon: ReactNode }) {
  const count = useAgentSessions(agentId).going.length;
  return (
    <span className="relative">
      <RoundButton size={size} icon={icon} label={count ? `Sessions, ${count} going on` : "Sessions"} onClick={() => void openSessions(agentId)} />
      {count > 0 && (
        <span className="ap-count" aria-hidden>
          {count}
        </span>
      )}
    </span>
  );
}

/** The top of a page: back to what it's inside, and what the page is. */
function PageTop({ agent, page, depth }: { agent: FullAgent; page: AgentPage; /** how many steps in it is */ depth: number }) {
  const phone = useNarrow("(max-width: 767px)");
  // back through history when you came from further out in the profile, so Back doesn't pile up
  const up = () => {
    const over = pageIn(page);
    const to = { view: "agents" as const, agentId: agent.id, tab: over in TAB_ROUTE ? TAB_ROUTE[over as keyof typeof TAB_ROUTE] : (over as AgentPage) };
    const before = parseRoute(hashBeside(-1) ?? "");
    const was = before.view === "agents" && before.agentId === agent.id ? agentPlace(before.tab) : null;
    if (was?.at === "tab" && depthOf(was) < depth) stepBack();
    else goReplace(to);
  };
  return (
    <header className="as-top">
      <RoundButton icon={<ChevronLeft size={18} aria-hidden />} label="Back" onClick={up} />
      <h1>{PAGES[page].title ?? harnessLabel(agent.harness)}</h1>
      {!phone && <RoundButton icon={<X size={17} strokeWidth={1.8} aria-hidden />} label="Close" title="Close (Esc)" onClick={closePopup} />}
    </header>
  );
}

// --- Connect another app ------------------------------------------------------------------

/** Another app as this agent: a sign-in key for a session that is already running, the address for apps that connect by link, and the apps connected so far. */
function ConnectPanel({ agent, canEdit }: { agent: FullAgent; canEdit: boolean }) {
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [getting, once] = useInflight();
  // one key per press: each call makes a new one
  const get = () =>
    once(async () => {
      setError(null);
      await api<{ token: string }>("POST", `/api/agents/${agent.id}/token`).then((r) => setToken(r.token), (e) => setError((e as Error).message));
    });
  return (
    <>
      {canEdit && (
        <Group label="An app that's already open">
          {token ? (
            <ConnectionInstructions token={token} harness={agent.harness} />
          ) : (
            <KitCard>
              <Line label="Sign-in key" sub={error ? <span className="text-bad">{error}</span> : `Lets that app work as ${agent.name}`}>
                <PillButton onClick={() => void get()} disabled={getting}>Get one</PillButton>
              </Line>
            </KitCard>
          )}
        </Group>
      )}
      <RemoteMcp agent={agent} canEdit={canEdit} />
    </>
  );
}

/** The hub's remote MCP address, for Grok, ChatGPT and Claude connectors, and the apps connected as this agent. */
function RemoteMcp({ agent, canEdit }: { agent: FullAgent; canEdit: boolean }) {
  const info = useAccess();
  // a private address (Tailscale without its public door, or home Wi-Fi) is never offered: the apps' servers can't reach it
  const origin = connectorOrigin(info);
  const [apps, setApps] = useState<{ id: string; name: string; approvedBy: string | null; lastUsed: string | null; createdAt: string; /** older hubs don't say */ canDisconnect?: boolean }[]>([]);
  const load = useCallback(() => {
    api<typeof apps>("GET", `/api/agents/${agent.id}/apps`).then(setApps, () => {});
  }, [agent.id]);
  useEffect(load, [load]);
  const [removing, once] = useInflight();
  const [error, setError] = useState<string | null>(null);
  const disconnect = (id: string) =>
    once(async () => {
      setError(null);
      await api("DELETE", `/api/agents/${agent.id}/apps/${id}`).then(load, (e) => setError((e as Error).message));
    });
  return (
    <>
      <Group label="An app that connects by link">
        {origin ? (
          <CopyBlock text={`${origin}/mcp`} />
        ) : (
          <KitCard>
            {/* the switch is Settings › Agents › Outside apps */}
            <Line label="Off" sub={connectorBlocker(info)} to={href({ view: "settings", page: "connections" })} />
          </KitCard>
        )}
      </Group>
      {apps.length > 0 && (
        <Group label="Connected now">
          <KitCard>
            {apps.map((a) => (
              <Line key={a.id} label={a.name} sub={`${a.lastUsed ? `Used ${timeAgo(a.lastUsed)}` : `Added ${timeAgo(a.createdAt)}`}${a.approvedBy ? ` · ${a.approvedBy}` : ""}`}>
                {(a.canDisconnect ?? canEdit) && <PillButton onClick={() => void disconnect(a.id)} disabled={removing}>Disconnect</PillButton>}
              </Line>
            ))}
          </KitCard>
          <Problem text={error} />
        </Group>
      )}
    </>
  );
}
