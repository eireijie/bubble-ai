import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Bell, BookOpen, ChevronLeft, History, Laptop, MoreHorizontal, Plug, Share, ShieldCheck, Smile, Sparkles, SquareTerminal, Trash2, type LucideIcon } from "lucide-react";
import { harnessLabel } from "@bubble-ai/core";
import { ConnectionInstructions } from "../components/ConnectionInstructions.tsx";
import { ShareAgent } from "../components/ShareAgent.tsx";
import { useAccess } from "../access.ts";
import { mayShare } from "../agentShare.ts";
import { connectorBlocker, connectorOrigin } from "../components/Access.tsx";
import { api } from "../api.ts";
import { useStore } from "../store.ts";
import { go, goBack, guardLeaving, hashBeside, href, isAgentSettings, mayLeave, parseRoute, type AgentTab } from "../router.ts";
import { useFeatures } from "../features.ts";
import { useInPopup } from "../components/SettingsDialog.tsx";
import { KitCard, PillButton, RoundButton } from "../components/kit.tsx";
import { AgentAvatar, CopyBlock, Menu, cx, timeAgo } from "../components/ui.tsx";
import { setupNextStep } from "../components/AgentPanel.tsx";
import { agentReadiness, useDevices, type DeviceInfo } from "../devices.ts";
import { PAGE_TITLE, agentPlace, heldBy, type AgentPlace, type AgentSection } from "../agentPages.ts";
import { AccessPanel, CanUse, Group, Line, RemoveConfirm } from "./AgentSections.tsx";
import { WatchingPage } from "./AgentWatches.tsx";
import { RoutinesPanel } from "./AgentComputer.tsx";
import { RunsOn } from "./AgentRunsOn.tsx";
import { NotificationsPart } from "./AgentBackground.tsx";
import { BackgroundTab, LibraryTab, MemoryTab, RecentRuns, VoiceTab } from "./AgentProfile.tsx";
import { BubbleLook, ComputerStage, ShortProfile } from "./AgentShort.tsx";
import { InstructionsPanel, PersonalityPart, SoulPanel, type FullAgent } from "./AgentPersonality.tsx";
import { KnowledgePart } from "./AgentKnowledge.tsx";
import { AgentPermissions } from "./AgentPermissions.tsx";
import { AppPart, ThinksWith } from "./AgentThinking.tsx";
import { AppScreen } from "./AgentApp.tsx";
import "./agent-settings.css";

export type NodeInfo = DeviceInfo;

export { runStatusLabel, runTitle, tookFor } from "./AgentProfile.tsx";
export { ThinksWith, harnessChoices } from "./AgentThinking.tsx";
export { mergeSavedFields } from "./AgentPersonality.tsx";

/** The places down the left, in order; the app it runs on sits at the bottom, by its own name. */
const NAV: [Exclude<AgentSection, "harness">, string, LucideIcon][] = [
  ["settings", "Personality", Smile],
  ["model", "Thinking", Sparkles],
  ["permissions", "Permissions", ShieldCheck],
  ["knowledge", "Knowledge", BookOpen],
  ["computer", "Computers", Laptop],
  ["notifications", "Notifications", Bell],
];
const icon = { size: 18, strokeWidth: 1.8, "aria-hidden": true } as const;

/** Pages that keep what you typed while you look elsewhere in the settings. */
const KEPT = ["instructions", "soul", "background"] as const;
type Kept = (typeof KEPT)[number];

/**
 * One agent: its profile (beside the chat on desktops, a page on phones), its computer's screen, and
 * its settings (boards Profile and Settings, 2026-12-23): a pop-up with its places down the left on
 * desktops; on phones the places are the first page and each opens from it. Pages you type in stay
 * mounted once opened, so a draft survives looking elsewhere.
 */
export function AgentDetail({ agent, nodes, tab }: { agent: FullAgent; nodes: NodeInfo[]; tab: AgentTab | null }) {
  const features = useFeatures();
  // a page for an item that isn't added isn't there; its old address lands on its place
  const place = agentPlace(tab, features.routines ? [] : ["routines"]);
  const page = place.at === "settings" ? place.page : null;
  const section = place.at === "settings" ? place.section : null;
  const [dirty, setDirty] = useState<Partial<Record<Kept, boolean>>>({});
  const hasDirty = Object.values(dirty).some(Boolean);
  useEffect(() => {
    if (!hasDirty) return;
    // pages stay mounted, so moving between this agent's settings keeps all edits
    const stays = (hash: string) => {
      const to = parseRoute(hash);
      return to.view === "agents" && to.agentId === agent.id && isAgentSettings(to);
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
  const readiness = agentReadiness(agent, devices);
  const next = setupNextStep(agent, devices);
  // a fix that lives in its settings is the Computers page right there
  const fixHere = !!next && next.href.startsWith(`#/agents/${agent.id}/`);
  const [lookError, setLookError] = useState<string | null>(null);

  // mounted the first time they're opened, then kept
  const opened = useRef(new Set<Kept>()).current;
  if (page === "instructions" || page === "soul") opened.add(page);
  if (section === "notifications") opened.add("background");

  if (place.at === "profile")
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <ShortProfile agent={agent} nodes={list} />
      </div>
    );
  if (place.at === "screen")
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-black">
        <ComputerStage agent={agent} />
      </div>
    );
  // desktops never show the list alone: it's always there on the left, so its address opens the first place
  return (
    <SettingsFrame agent={agent} place={place} unsaved={!!dirty.instructions || !!dirty.soul} canEdit={canEdit}>
      {held && <p className="as-note mt-0! mb-[22px]">{`Only ${held} can change ${agent.name}, because it runs on ${device?.name}.`}</p>}
      <Page show={(place.at === "list" || section === "settings") && !page}>
        <PersonalityPart agent={agent} canEdit={canEdit} unsaved={dirty} />
      </Page>
      <Page show={section === "model" && !page}>
        <ThinksWith agent={agent} nodes={list} canEdit={canEdit} />
      </Page>
      <Page show={section === "permissions" && !page}>
        <AgentPermissions agent={agent} nodes={list} canEdit={canEdit} />
      </Page>
      <Page show={section === "knowledge" && !page}>
        <KnowledgePart agent={agent} />
      </Page>
      <Page show={section === "computer" && !page}>
        <RunsOn agent={agent} nodes={list} canEdit={canEdit} problem={readiness.ready ? null : (readiness.problem ?? "Setup incomplete")} fix={fixHere || guest ? null : next} />
      </Page>
      <Page show={section === "harness" && !page}>
        <AppPart agent={agent} nodes={list} canEdit={canEdit} />
      </Page>
      <Page show={page === "look"}>
        <BubbleLook agent={agent} onError={setLookError} />
        {lookError && <p role="alert" className="as-note text-center text-bad">{lookError}</p>}
      </Page>
      <Page show={page === "wallpaper"}>
        <BackgroundTab agent={agent} />
      </Page>
      <Page show={page === "voice"}>
        <VoiceTab agent={agent} />
      </Page>
      <Page show={page === "app"}>
        <AppScreen agent={agent} device={device} />
      </Page>
      <Page show={page === "access"}>
        <AccessPanel agent={agent} device={device} canEdit={canEdit} />
      </Page>
      <Page show={page === "notes"}>
        <MemoryTab agent={agent} />
      </Page>
      <Page show={page === "library"}>
        <LibraryTab agent={agent} />
      </Page>
      <Page show={page === "apps"}>
        <CanUse agent={agent} canEdit={canEdit} />
      </Page>
      <Page show={page === "routines"}>
        <RoutinesPanel agent={agent} active={page === "routines"} />
      </Page>
      <Page show={page === "watches"}>
        <WatchingPage agent={agent} backgroundOn={features.background} canEdit={!guest} />
      </Page>
      <Page show={page === "connect"}>
        <ConnectPanel agent={agent} canEdit={canEdit} />
      </Page>
      <Page show={page === "runs"}>
        <RecentRuns agent={agent} />
      </Page>
      {/* drafts live on while another page shows */}
      <Page show={section === "notifications" && !page} keep={opened.has("background")}>
        <NotificationsPart agent={agent} nodes={list} checks={features.background} active={section === "notifications"} canEdit={!guest} onDirty={markDirty("background")} />
      </Page>
      <Page show={page === "instructions"} keep={opened.has("instructions")}>
        <InstructionsPanel agent={agent} onDirty={markDirty("instructions")} active={page === "instructions"} canEdit={canEdit} />
      </Page>
      <Page show={page === "soul"} keep={opened.has("soul")}>
        <SoulPanel agent={agent} onDirty={markDirty("soul")} active={page === "soul"} canEdit={canEdit} />
      </Page>
    </SettingsFrame>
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

/** The frame round a page: its places on the left and the page's name over it on desktops; one or the other on phones. */
function SettingsFrame({ agent, place, unsaved, canEdit, children }: { agent: FullAgent; place: Extract<AgentPlace, { at: "list" | "settings" }>; unsaved: boolean; canEdit: boolean; children: ReactNode }) {
  const desktop = !!useInPopup();
  const body = useRef<HTMLDivElement>(null);
  const page = place.at === "settings" ? place.page : null;
  const section: AgentSection | null = place.at === "list" ? "settings" : place.section;
  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
  }, [page, section]);
  const [removing, setRemoving] = useState(false);
  const app = harnessLabel(agent.harness);
  const title = page ? (page === "app" ? app : PAGE_TITLE[page]) : section === "harness" ? app : NAV.find(([t]) => t === section)?.[1];
  const parent = { view: "agents" as const, agentId: agent.id, tab: page && section ? section : ("more" as const) };
  const list = place.at === "list";
  // desktops: up to the place it's in, back through history when that's where you came from
  const up = () => (desktop ? (hashBeside(-1) === href(parent) ? goBack(parent) : go(parent)) : goBack(parent));
  const side = <Places agent={agent} canEdit={canEdit} unsaved={unsaved} at={desktop ? section : null} onRemove={() => setRemoving(true)} />;
  const confirm = (removing || (list && place.removing)) && <RemoveConfirm agent={agent} onClose={() => (setRemoving(false), list && place.removing && go({ view: "agents", agentId: agent.id, tab: "more" }))} />;
  const back = (go: () => void) => <RoundButton size={32} icon={<ChevronLeft size={18} aria-hidden />} label="Back" onClick={go} />;
  return (
    <div className="as">
      {desktop ? (
        side
      ) : list ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <header className="as-top">{back(() => goBack({ view: "agents", agentId: agent.id }))}</header>
          {side}
        </div>
      ) : null}
      {/* always here, out of sight behind a phone's list, so a page with a draft in it is never taken down */}
      <div className="as-main" hidden={!desktop && list}>
        <header className="as-top">
          {(page || !desktop) && back(up)}
          <h1>{title}</h1>
        </header>
        <div ref={body} className={cx("as-body", page === "app" && "is-app")}>
          {children}
        </div>
      </div>
      {confirm}
    </div>
  );
}

/** The left column: whose settings these are, with what else can be done with it, its places, and the app it runs on. */
function Places({ agent, at, canEdit, unsaved, onRemove }: { agent: FullAgent; at: AgentSection | null; canEdit: boolean; unsaved: boolean; onRemove: () => void }) {
  const to = (tab: AgentTab) => href({ view: "agents", agentId: agent.id, tab });
  const open = (tab: AgentTab) => go({ view: "agents", agentId: agent.id, tab });
  const size = useInPopup() ? 36 : 44;
  const [canShare, setCanShare] = useState(false);
  const [sharing, setSharing] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  // Share is there for whoever the hub lets share it (the same people who can change it)
  useEffect(() => {
    let on = true;
    if (canEdit) void mayShare(agent.id).then((may) => on && setCanShare(may));
    return () => {
      on = false;
    };
  }, [agent.id, canEdit]);
  const mi = { size: 16, strokeWidth: 1.8 };
  return (
    <div className="as-side">
      <div className="as-who">
        <AgentAvatar agent={agent} size={size} live />
        <h2>{agent.name}</h2>
        <Menu
          align="right"
          items={[
            ...(canShare && canEdit ? [{ label: "Share", icon: <Share {...mi} />, onSelect: () => setSharing(true) }] : []),
            { label: "Recent work", icon: <History {...mi} />, onSelect: () => open("runs") },
            ...(canEdit ? [{ label: "Connect another app", icon: <Plug {...mi} />, onSelect: () => open("connect") }, "divider" as const, { label: `Remove ${agent.name}`, icon: <Trash2 {...mi} />, danger: true, onSelect: onRemove }] : []),
          ]}
          trigger={(isOpen, toggle) => (
            <button ref={more} type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={isOpen} className="as-more" aria-label={`More for ${agent.name}`} title="More">
              <MoreHorizontal size={17} strokeWidth={1.9} aria-hidden />
            </button>
          )}
        />
      </div>
      <nav aria-label={`${agent.name}'s settings`} className="flex min-h-0 flex-1 flex-col gap-[3px]">
        {NAV.map(([tab, label, Icon]) => (
          <a key={tab} href={to(tab)} aria-current={at === tab ? "page" : undefined} className="as-nav">
            <Icon {...icon} />
            <span>{label}</span>
            {tab === "settings" && unsaved && <span className="size-1.5 shrink-0 rounded-full bg-st-needs" role="img" aria-label="not saved" />}
          </a>
        ))}
        <span className="flex-1" aria-hidden />
        <a href={to("harness")} aria-current={at === "harness" ? "page" : undefined} className="as-nav">
          <SquareTerminal {...icon} />
          <span>{harnessLabel(agent.harness)}</span>
        </a>
      </nav>
      {sharing && (
        <ShareAgent
          agent={agent}
          onClose={() => {
            setSharing(false);
            more.current?.focus();
          }}
        />
      )}
    </div>
  );
}

// --- Connect another app ------------------------------------------------------------------

/** Another app as this agent: a sign-in key for a session that is already running, the address for apps that connect by link, and the apps connected so far. */
function ConnectPanel({ agent, canEdit }: { agent: FullAgent; canEdit: boolean }) {
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const get = () => api<{ token: string }>("POST", `/api/agents/${agent.id}/token`).then((r) => setToken(r.token), (e) => setError((e as Error).message));
  return (
    <>
      {canEdit && (
        <Group label="An app that's already open">
          {token ? (
            <ConnectionInstructions token={token} harness={agent.harness} />
          ) : (
            <KitCard>
              <Line label="Sign-in key" sub={error ? <span className="text-bad">{error}</span> : `Lets that app work as ${agent.name}`}>
                <PillButton onClick={() => void get()}>Get one</PillButton>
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
  const [apps, setApps] = useState<{ id: string; name: string; approvedBy: string | null; lastUsed: string | null; createdAt: string }[]>([]);
  const load = useCallback(() => {
    api<typeof apps>("GET", `/api/agents/${agent.id}/apps`).then(setApps, () => {});
  }, [agent.id]);
  useEffect(load, [load]);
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
                {canEdit && <PillButton onClick={() => void api("DELETE", `/api/agents/${agent.id}/apps/${a.id}`).then(load, () => {})}>Disconnect</PillButton>}
              </Line>
            ))}
          </KitCard>
        </Group>
      )}
    </>
  );
}
