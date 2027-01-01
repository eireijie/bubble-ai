import { useEffect, useState, type ReactNode } from "react";
import { Apple, AppWindow, Bot, Boxes, Check, ChevronLeft, Cloud, Download, History, KeyRound, Laptop, Link2, Monitor, MonitorSmartphone, MoreHorizontal, PackageSearch, Pencil, Plus, Power, Shield, ShieldQuestion, Smartphone, Trash2, Users } from "lucide-react";
import { APPLE_APPS, DEVICE_KINDS, HARNESSES, HOST_CONTROL_REMOVED, harnessLabel, oneTapInstall, runsInVm, skillTitle, type Actor, type Agent, type AppleView, type DeviceKind, type HarnessInfo } from "@bubble-ai/core";
import { api, errorDetails, observeEvents } from "../api.ts";
import { usePrefs, useStore, type ComputerInfo } from "../store.ts";
import { go, href } from "../router.ts";
import { isSharedComputer, useDevices } from "../devices.ts";
import { useFeature } from "../features.ts";
import { toBody } from "../overlays.ts";
import { BackButton } from "../components/BackButton.tsx";
import { useFoundOn } from "../components/ConnectParts.tsx";
import { ConfirmDialog } from "../components/InboxParts.tsx";
import { KitCard, KitRow, PillButton, PopTop, RoundButton, Switch } from "../components/kit.tsx";
import { activeMac, askMac } from "./settings/apple.tsx";
import { CreateAgent } from "./CreateAgent.tsx";
import { HowToInstall, installedNote } from "./settings/runtimes.tsx";
import { HarnessLogo } from "../components/HarnessLogo.tsx";
import { StartProblem, TilePicture, startComputer, useAddFlow, usePhones, useTileStatus } from "./ComputersParts.tsx";
import { control, takeControl } from "../computer/useControl.ts";
import { ASK_LEVELS, activityDot, askLevel, inControl, sizeLine, updateExists, watchBlock, watchHref, type SheetTarget } from "./computerState.ts";
import { RoleIcon, roleOf, roleOptions, type NodeInfo } from "./deviceBits.tsx";
import { ComputerLevels, fullAccessLine, levelRows } from "./ComputerLevels.tsx";
import { useThisComputer, type ThisComputer } from "../thisComputer.ts";
import { OtherApps, RemoteApps, SavedIds, savedApps, wordFor } from "./RemoteApps.tsx";
import { AgentAvatar, Button, CopyBlock, Input, Menu, Modal, Problem, clockTime, timeAgo } from "../components/ui.tsx";
import "./computer.css";

const LIST = { view: "computers", computerId: null } as const;
const icon = { size: 18, strokeWidth: 1.8, "aria-hidden": true } as const;

/** The pop-up's page: Back and the name in the title line, then cards. */
function Page({ title, back, actions, children }: { title: string; /** back to the computer from one of its own pages; without it, to the list */ back?: { label: string; onClick: () => void }; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="cp">
      <PopTop
        title={title}
        back={
          back ? (
            <RoundButton key={title} autoFocus icon={<ChevronLeft size={18} aria-hidden />} label={back.label} onClick={back.onClick} />
          ) : (
            <BackButton fallback={LIST} label="Back to Computers" className="kit-round">
              <ChevronLeft size={18} aria-hidden />
            </BackButton>
          )
        }
      >
        {actions}
      </PopTop>
      <div className="cp-body">{children}</div>
    </div>
  );
}

/** The one line under the name, only when something needs saying. */
function Now({ text, tone, action, busy, onAction }: { text: string; tone?: "bad" | "needs"; action?: string; busy?: boolean; onAction?: () => void }) {
  return (
    <div className="cp-now">
      <p role="status" className={tone === "bad" ? "text-bad" : tone === "needs" ? "text-st-needs" : "text-muted"}>
        {text}
      </p>
      {action && (
        <button type="button" disabled={busy} onClick={onAction}>
          {action}
        </button>
      )}
    </div>
  );
}

const Failed = ({ error }: { error: string | null }) =>
  error ? (
    <p role="alert" className="cp-error">
      {error}
    </p>
  ) : null;

/** "Offline since 3:12 PM", or the day when it wasn't today. */
export function offlineLine(lastSeen: string | null, clock?: "auto" | "12h" | "24h", now = new Date()): string {
  if (!lastSeen) return "Never connected";
  const at = new Date(lastSeen);
  return `Offline since ${at.toDateString() === now.toDateString() ? clockTime(lastSeen, clock) : at.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

/** What stands between a device and running agents' own computers, in a few words. */
export function setupNeed(platform: string | undefined, detail: string): string {
  if (/not running/i.test(detail)) return `Start ${/podman/i.test(detail) ? "Podman" : "Docker"} first`;
  if (platform === "darwin") return "Needs Docker or Apple's container tool first";
  if (platform === "win32") return "Needs Docker Desktop first";
  if (platform) return "Needs Docker or Podman first";
  return detail || "Can't yet";
}

type Sub = "levels" | "ask" | "more" | "tools" | "agents" | "activity" | "saved" | "other" | "setup";
const SUB_TITLE: Record<Sub, string> = { levels: "What agents may do", ask: "Ask me first", more: "More", tools: "AI apps", agents: "Agents here", activity: "Activity", saved: "Saved remote IDs", other: "Other remote apps", setup: "Set up" };

/** One computer, in its own pop-up (a whole page on phones). */
export function ComputerSheet({ target, refresh }: { target: SheetTarget<NodeInfo>; refresh: () => Promise<void> }) {
  if (target.kind === "phones") return <PhonesSheet />;
  if (target.kind === "loading" || target.kind === "gone")
    return (
      <Page title="Computers">
        <p className="cp-foot" role="status">{target.kind === "loading" ? "Loading…" : "That computer is gone."}</p>
      </Page>
    );
  return target.kind === "device" ? <DeviceSheet node={target.node} screen={target.screen} refresh={refresh} /> : <ComputerPage computer={target.computer} host={target.host} />;
}

/** "Agents can use this Mac": on unless it's paused. Only the desktop app on that very computer can change it. */
export function AgentsCanUse({ node: n, running, setPaused, busy, run }: { node: NodeInfo; /** agents on it right now: switching off stops them */ running: string[]; /** null: only the desktop app on that very computer can pause it (the hub just hears that it is) */ setPaused: ThisComputer["setPaused"] | null; busy: boolean; run: (fn: () => Promise<unknown>) => void }) {
  const word = wordFor(n.capabilities?.platform);
  // what the app answered, shown until the device reports it: saying no to its question leaves it off
  const [answer, setAnswer] = useState<boolean | null>(null);
  useEffect(() => setAnswer(null), [n.paused]);
  const paused = answer ?? n.paused;
  const elsewhere = n.capabilities?.platform === "linux" ? `Turn it ${paused ? "on" : "off"} on it: bubble-ai node ${paused ? "resume" : "pause"}` : `Turn it ${paused ? "on" : "off"} in Bubble AI's settings on that ${word}`;
  const sub = !setPaused ? elsewhere : paused ? "New work waits until it's on" : running.length ? `Turning this off stops ${running.join(", ")}` : undefined;
  return <KitRow icon={<Bot {...icon} />} label={`Agents can use this ${word}`} sub={sub} end={<Switch on={!paused} disabled={!setPaused || busy} label={`Agents can use this ${word}`} onChange={(on) => run(async () => setAnswer(await setPaused!(!on)))} />} />;
}

/** A device: the two or three switches that matter, how to reach it from elsewhere, and the rest behind "…". */
function DeviceSheet({ node: n, screen: c, refresh }: { node: NodeInfo; screen?: ComputerInfo; refresh: () => Promise<void> }) {
  const me = useStore((s) => s.me)!;
  const agents = useStore((s) => s.agents);
  const computers = useStore((s) => s.computers);
  const { clock } = usePrefs();
  const [sub, setSub] = useState<Sub | null>(null);
  const [from, setFrom] = useState<"more" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const here = useThisComputer(n.id);
  const isOwner = me.role === "owner";
  const open = (next: Sub) => (setFrom(sub === "more" ? "more" : null), setSub(next));

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const patch = (body: object) => run(() => api("PATCH", `/api/nodes/${n.id}`, body));
  const retry = () =>
    run(async () => {
      await api("POST", `/api/nodes/${n.id}/refresh`).catch(() => {});
      await new Promise((r) => setTimeout(r, 1500));
    });
  const update = () => run(() => api("POST", `/api/nodes/${n.id}/update`));

  if (sub) {
    const back = () => (setSub(from), setFrom(null));
    return (
      <Page title={sub === "setup" ? `Set up ${n.name}` : SUB_TITLE[sub]} back={{ label: from ? "Back to More" : `Back to ${n.name}`, onClick: back }}>
        {sub === "more" && <DeviceMore node={n} screen={c} open={open} refresh={refresh} />}
        {sub === "levels" && n.mine && <ComputerLevels node={n} here={here} refresh={refresh} />}
        {sub === "ask" && <AskSheet node={n} />}
        {sub === "tools" && <Harnesses node={n} />}
        {sub === "agents" && <AgentsHere node={n} />}
        {sub === "activity" && c && <ActivityLog computer={c} />}
        {sub === "saved" && n.mine && <SavedIds node={n} onChange={() => void refresh()} />}
        {sub === "other" && n.mine && <OtherApps node={n} onChange={() => void refresh()} />}
        {sub === "setup" && <SetUp node={n} busy={busy} onCheck={() => void retry()} />}
        <Failed error={error} />
      </Page>
    );
  }

  const updating = n.update?.state === "updating" || n.update?.state === "restarting";
  const updateFailed = n.update?.state === "failed";
  // who's on it right now: a switch-off stops them
  const busyHere = agents.filter((a) => a.status === "busy" && (a.nodeId === n.id || computers.some((x) => x.id === a.computerId && x.nodeId === n.id))).map((a) => a.name);
  const vm = n.capabilities?.vm;
  const thin = roleOf(n) === "thin";
  const hostNo = thin ? "It's set up as a light computer" : !vm ? "Not checked yet" : !vm.ok ? setupNeed(n.capabilities?.platform, vm.detail) : null;
  const hosts = !hostNo && n.role !== "headless" && n.role !== "screen";

  return (
    <Page title={n.name} actions={<RoundButton icon={<MoreHorizontal size={18} aria-hidden />} label="More" onClick={() => open("more")} />}>
      {!n.online && <Now text={offlineLine(n.lastSeen, clock)} action={n.mine || isOwner ? "Retry" : undefined} busy={busy} onAction={() => void retry()} />}
      {(updating || updateFailed || n.update?.message) && <Now tone={updateFailed ? "bad" : undefined} text={n.update?.message || (updateFailed ? "The update failed" : "Updating…")} action={updateFailed && isOwner && n.online ? "Retry" : undefined} busy={busy} onAction={() => void update()} />}
      {c?.status === "error" && c.statusText && <Now tone="bad" text={c.statusText} />}
      {n.mine ? (
        <KitCard>
          <AgentsCanUse node={n} running={busyHere} setPaused={here ? (paused) => here.setPaused(paused) : null} busy={busy} run={(fn) => void run(fn)} />
          <KitRow icon={<Shield {...icon} />} label="What agents may do" sub={fullAccessLine(levelRows(agents, n))} tone="needs" onClick={() => open("levels")} />
          <KitRow icon={<Users {...icon} />} label="Share it with the workspace" end={<Switch on={n.shared} disabled={busy} label="Share it with the workspace" onChange={(shared) => void patch({ shared })} />} />
          <div className="kit-row cp-tall">
            <span className="kit-row-icon">
              <Boxes {...icon} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] leading-5 max-md:text-[16px] max-md:leading-6">Run agents' own computers on it</span>
              {hostNo && <span className="block text-[12.5px] leading-[17px] text-faint max-md:text-[13.5px]">{hostNo}</span>}
            </span>
            {hostNo ? (
              <PillButton onClick={() => open(thin ? "more" : "setup")}>Set up</PillButton>
            ) : (
              <Switch on={hosts} disabled={busy} label="Run agents' own computers on it" onChange={(on) => void patch({ role: on ? "vms" : "headless" })} />
            )}
          </div>
        </KitCard>
      ) : (
        <KitCard>
          <KitRow icon={<Users {...icon} />} label="Shared with" value={n.shared ? "The workspace" : `Just ${n.ownerName ?? "its owner"}`} />
          <KitRow icon={<Bot {...icon} />} label="Agents can use it" value={n.paused ? "No" : "Yes"} />
          <KitRow icon={<Boxes {...icon} />} label="Agents' own computers" value={hosts ? "Yes" : "No"} />
        </KitCard>
      )}
      <Failed error={error} />
      {n.mine && <RemoteApps node={n} onChange={() => void refresh()} onOther={() => open("other")} />}
    </Page>
  );
}

/** The one or two real steps before a device can run agents' own computers, by system. */
function SetUp({ node: n, busy, onCheck }: { node: NodeInfo; busy: boolean; onCheck: () => void }) {
  const platform = n.capabilities?.platform;
  const detail = n.capabilities?.vm.detail ?? "";
  const stopped = /not running/i.test(detail);
  const download = platform === "linux" ? "https://docs.docker.com/engine/install/" : "https://www.docker.com/products/docker-desktop/";
  if (n.capabilities?.vm.ok) return <p className="cp-foot" role="status">It's ready to use. Go back and switch it on.</p>;
  return (
    <>
      {!n.capabilities ? (
        <p className="cp-foot">Connect {n.name} first.</p>
      ) : stopped ? (
        <p className="cp-foot">Open {/podman/i.test(detail) ? "Podman" : "Docker"} on {n.name}, then check again.</p>
      ) : (
        <>
          {platform !== "win32" && (
            <>
              <p className="cp-foot">In a terminal on {n.name}, run:</p>
              <CopyBlock text="bubble-ai setup" />
            </>
          )}
          <p className="cp-foot">{platform === "win32" ? "Install Docker Desktop on it:" : "Or install Docker yourself:"}</p>
          <a className="kit-pill self-start" href={download} target="_blank" rel="noopener noreferrer">
            Get Docker
          </a>
        </>
      )}
      <PillButton main className="self-start" disabled={busy || !n.online} onClick={onCheck}>
        {busy ? "Checking…" : "Check again"}
      </PillButton>
    </>
  );
}

/** The paired phones: the hub knows how many get notifications, not which. Pair another, or see their sign-ins. */
function PhonesSheet() {
  const phones = usePhones();
  const add = useAddFlow();
  return (
    <Page title={phones > 1 ? `${phones} phones` : "Phone"}>
      <KitCard>
        <KitRow icon={<Smartphone {...icon} />} label="Pair a phone" onClick={() => add.start("phone")} />
        <KitRow icon={<KeyRound {...icon} />} label="Phone sign-ins" href={href({ view: "settings", page: "security" })} />
      </KitCard>
      {add.element}
    </Page>
  );
}

/** Every time, once per task, or tell me after: how the agents allowed on this device ask before using it. */
function AskSheet({ node: n }: { node: NodeInfo }) {
  const agents = useStore((s) => s.agents);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { level, agents: allowed } = askLevel(agents, n.id);
  const pick = async (next: "ask" | "tell") => {
    if (next === level) return;
    setBusy(true);
    setError(null);
    try {
      for (const a of allowed) if (a.settings.useDevices?.[n.id] !== next) await api("PATCH", `/api/agents/${a.id}`, { settings: { useDevices: { ...a.settings.useDevices, [n.id]: next } } });
      await useStore.getState().refreshAgents();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div role="radiogroup" aria-label="Ask me" className="kit-card">
        {/* "Every time" has nothing behind it on the hub yet: shown, not pickable */}
        {ASK_LEVELS.map((l) => (
          <button key={l.id} type="button" role="radio" aria-checked={level === l.id} disabled={busy || l.id === "always" || !n.mine || !allowed.length} onClick={() => l.id !== "always" && void pick(l.id)} className="kit-row is-press">
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] leading-5 max-md:text-[16px]">{l.label}</span>
              {l.id === "always" && <span className="block text-[12.5px] leading-[17px] text-faint">Not yet</span>}
            </span>
            {level === l.id && <Check size={16} aria-hidden />}
          </button>
        ))}
      </div>
      <p className="cp-foot">{allowed.length ? allowed.map((a) => a.name).join(", ") : "No agents use it yet."}</p>
      <Failed error={error} />
    </>
  );
}

/** "Found on it": what this device's AI tools have that Bubble AI doesn't yet; it opens This computer in the Marketplace, showing only this device. */
function FoundOnIt({ node: n }: { node: NodeInfo }) {
  const canEdit = useStore((s) => s.me?.role) !== "guest";
  const found = useFoundOn(n.id, canEdit);
  if (!found?.length) return null;
  const names = found.map((i) => (i.kind === "skill" ? skillTitle(i.name) : i.name));
  return <KitRow icon={<PackageSearch {...icon} />} label="Found on it" sub={<span className="block truncate">{names.join(", ")}</span>} href={href({ view: "marketplace", section: "devices", device: n.id })} />;
}

/**
 * A Mac's Apple row, once Apple is added: which Mac answers for it (one at a time: it is your
 * Messages account), and Use this Mac for owners, which switches it and asks this Mac for permission.
 */
function AppleHere({ node: n }: { node: NodeInfo }) {
  const added = useFeature("apple");
  const owner = useStore((s) => s.me?.role) === "owner";
  const [view, setView] = useState<AppleView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!added) return;
    let live = true;
    const load = () => api<AppleView>("GET", "/api/apple").then((v) => void (live && setView(v)), () => {});
    void load();
    const stop = observeEvents((e) => e.type === "apple_changed" && void load());
    return () => {
      live = false;
      stop();
    };
  }, [added]);
  const here = view?.macs.find((m) => m.nodeId === n.id);
  if (!added || !view || !here) return null;
  const active = activeMac(view);
  const answers = active?.nodeId === n.id;
  const use = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await api<AppleView>("PUT", "/api/apple/settings", { macNodeId: n.id });
      setView(next);
      // what this Mac isn't allowed to do yet: asked here, or fixed on Apple's page
      if (await askMac(next, APPLE_APPS.filter((a) => next.settings.levels[a] > 0), setView)) go({ view: "marketplace", section: null, app: "m:apple" });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="kit-row">
      <span className="kit-row-icon">
        <Apple {...icon} />
      </span>
      <a href={href({ view: "marketplace", section: null, app: "m:apple" })} className="min-w-0 flex-1 hover:underline">
        <span className="block text-[14px] leading-5 max-md:text-[16px]">Apple</span>
        <span className="block truncate text-[12.5px] leading-[17px] text-faint">{error ?? (answers ? "Through this Mac" : `Through ${active?.name ?? "no Mac yet"}`)}</span>
      </a>
      {owner && !answers && (
        <PillButton onClick={() => void use()} disabled={busy}>
          Use this Mac
        </PillButton>
      )}
    </div>
  );
}

/** What a device is for: Server, Compute, Personal or Thin. Options the viewer can't set are disabled, and say why. */
export function RoleRow({ node: n, workspaceOwner, onPick }: { node: NodeInfo; workspaceOwner: boolean; onPick: (kind: DeviceKind) => void }) {
  const value = roleOf(n);
  const options = roleOptions(n, workspaceOwner);
  const locked = options.every((o) => o.disabled || o.kind === value);
  const reasons = [...new Set(options.filter((o) => o.disabled && o.kind !== value && o.reason).map((o) => o.reason!))];
  return (
    <KitRow
      icon={<RoleIcon kind={value} size={18} />}
      label="What it's for"
      // why some can't be picked, said once where phones can see it (an option's tooltip is desktop only)
      sub={[DEVICE_KINDS[value].description, ...reasons].join(". ").replace(/\.\./g, ".")}
      end={
        <select aria-label="What it's for" value={value} disabled={locked} onChange={(e) => onPick(e.target.value as DeviceKind)} className="cp-select">
          {options.map((o) => (
            <option key={o.kind} value={o.kind} disabled={o.disabled} title={o.reason}>
              {o.label}
              {o.reason && o.kind !== value ? ` (${o.reason.replace(/\.$/, "")})` : ""}
            </option>
          ))}
        </select>
      }
    />
  );
}

/** Everything else a device has, behind "…": who uses it, then the computer itself, then taking it away. */
export function DeviceMore({ node: n, screen, open, refresh }: { node: NodeInfo; screen?: ComputerInfo; open: (s: Sub) => void; refresh: () => Promise<void> }) {
  const me = useStore((s) => s.me)!;
  const isOwner = me.role === "owner";
  const agents = useStore((s) => s.agents);
  const here = agents.filter((a) => a.nodeId === n.id);
  const ask = askLevel(agents, n.id);
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const updating = n.update?.state === "updating" || n.update?.state === "restarting";
  const installed = (n.harnesses ?? []).map((h) => harnessLabel(h.id));

  const patch = async (body: object) => {
    setError(null);
    await api("PATCH", `/api/nodes/${n.id}`, body).catch((e) => setError((e as Error).message));
    await refresh();
  };
  const update = async () => {
    setError(null);
    await api("POST", `/api/nodes/${n.id}/update`).catch((e) => setError((e as Error).message));
    await refresh();
  };
  const remove = async () => {
    setRemoving(false);
    try {
      await api("DELETE", `/api/nodes/${n.id}`);
      go(LIST);
      void refresh();
    } catch (e) {
      setError(`Couldn't remove ${n.name}: ${(e as Error).message}`);
    }
  };

  return (
    <>
      <KitCard>
        <KitRow icon={<ShieldQuestion {...icon} />} label="Ask me first" value={ask.level ? ASK_LEVELS.find((l) => l.id === ask.level)!.label : "Not used yet"} onClick={() => open("ask")} />
        <KitRow icon={<Bot {...icon} />} label="Agents here" value={here.map((a) => a.name).join(", ") || "None yet"} onClick={() => open("agents")} />
        <KitRow icon={<AppWindow {...icon} />} label="AI apps" value={installed.join(", ") || "None yet"} onClick={() => open("tools")} />
        <FoundOnIt node={n} />
        <AppleHere node={n} />
      </KitCard>
      <KitCard>
        <RoleRow node={n} workspaceOwner={isOwner} onPick={(kind) => void patch({ kind })} />
        {screen && <KitRow icon={<History {...icon} />} label="Activity" onClick={() => open("activity")} />}
        {n.mine && <KitRow icon={<MonitorSmartphone {...icon} />} label="Another remote app" onClick={() => open("other")} />}
        {n.mine && savedApps(n).length + (n.capabilities?.rustdesk ? 1 : 0) > 0 && <KitRow icon={<Link2 {...icon} />} label="Saved remote IDs" onClick={() => open("saved")} />}
        {n.mine && <KitRow icon={<Pencil {...icon} />} label="Rename" onClick={() => setRenaming(true)} />}
        {isOwner && n.online && (updating || updateExists(n)) && <KitRow icon={<Download {...icon} />} label={updating ? "Updating…" : "Update Bubble AI"} onClick={() => void update()} disabled={updating} end={null} />}
      </KitCard>
      {(n.mine || isOwner) && (
        <KitCard>
          <KitRow icon={<Trash2 {...icon} className="text-bad" />} label={<span className="text-bad">Remove this computer</span>} onClick={() => setRemoving(true)} end={null} />
        </KitCard>
      )}
      <Failed error={error} />
      {renaming && <Rename current={n.name} onSave={(name) => patch({ name })} onClose={() => setRenaming(false)} />}
      {removing && toBody(<ConfirmDialog title={`Remove ${n.name}?`} body="It stops working with Bubble AI until you connect it again." confirm="Remove" keep="Cancel" danger onConfirm={() => void remove()} onClose={() => setRemoving(false)} />)}
    </>
  );
}

/** An agent's own computer: its picture with Watch and Take control, then its few rows. */
function ComputerPage({ computer: c, host }: { computer: ComputerInfo; host?: NodeInfo }) {
  const me = useStore((s) => s.me)!;
  const agents = useStore((s) => s.agents);
  const kind = c.kind === "orgo" ? "cloud" : c.kind === "window" ? "vm" : c.kind;
  const status = useTileStatus({ kind, computer: c });
  const [sub, setSub] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const canEdit = me.role !== "guest";
  const canRemove = c.kind === "device" ? c.ownerId === me.user.id : c.kind === "vm" ? me.role === "owner" || !!host?.mine : true;
  const users = agents.filter((a) => c.agents.includes(a.id));
  // off, or it couldn't start: Start (Try again); otherwise Stop
  const startable = c.status === "stopped" || c.status === "error";
  const size = sizeLine(c);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // why Watch can't show the screen right now: a VM that's off or still starting
  const block = watchBlock(c, host);
  const ready = c.kind !== "device" && c.online && !c.paused && !(block && !block.start && !block.starting);
  // control only to sign an app in leaves agents with screens of their own working: Take control stops them
  const mine = inControl(c, me.user.id) && !(c.screens && c.controller?.signin);
  const watch = async (take: boolean) => {
    // it opens the shared screen: that one is taken, even while you hold an agent's
    if (take) await takeControl(c.id);
    location.hash = watchHref(c.id);
  };
  // through the page's keeper of control, so another window that shows it knows you pressed this
  const handBack = async () => {
    const view = control().join({ computerId: c.id, agentId: null });
    await view.handBack().finally(view.leave);
  };
  const remove = async () => {
    setRemoving(false);
    try {
      await api("DELETE", `/api/computers/${c.id}`);
      go(LIST);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (sub)
    return (
      <Page title="Activity" back={{ label: `Back to ${c.name}`, onClick: () => setSub(false) }}>
        <ActivityLog computer={c} />
      </Page>
    );

  const items = [...(canEdit ? [{ label: "Rename", icon: <Pencil size={16} strokeWidth={1.8} />, onSelect: () => setRenaming(true) }] : []), ...(canRemove && canEdit ? [{ label: "Remove", danger: true, icon: <Trash2 size={16} strokeWidth={1.8} />, onSelect: () => setRemoving(true) }] : [])];
  // nothing to say while all is well
  const line = !c.online || c.paused || status.working || status.tone === "warn";
  return (
    <Page
      title={c.name}
      actions={items.length > 0 && <Menu align="right" items={items} trigger={(isOpen, toggle) => <RoundButton icon={<MoreHorizontal size={18} aria-hidden />} label="More" aria-haspopup="menu" aria-expanded={isOpen} onClick={toggle} />} />}
    >
      {block && !block.starting ? (
        <div data-testid="watch-block">
          <Now text={block.text} action={block.start && canEdit ? "Start" : undefined} busy={busy} onAction={() => void run(() => startComputer(c.id))} />
        </div>
      ) : c.status === "error" ? (
        <StartProblem computer={c} className="px-1" />
      ) : block?.starting ? (
        <Now text={block.text} />
      ) : line ? (
        <Now tone={status.tone === "warn" ? "needs" : undefined} text={status.text} />
      ) : null}
      <TilePicture tile={{ kind, computer: c }} status={status} className="aspect-[16/10] w-full" ghost={26} />
      {c.kind !== "device" && (
        <div className="flex gap-2">
          <PillButton main className="flex-1" disabled={busy || !ready} onClick={() => void run(() => watch(false))}>
            Watch
          </PillButton>
          <PillButton className="flex-1" disabled={busy || !canEdit || !ready || (!!c.controller && c.controller.id !== me.user.id)} onClick={() => void run(() => (mine ? handBack() : watch(true)))}>
            {mine ? "Hand back" : "Take control"}
          </PillButton>
        </div>
      )}
      <KitCard>
        <KitRow icon={c.kind === "orgo" ? <Cloud {...icon} /> : <Monitor {...icon} />} label={c.kind === "orgo" ? "Cloud computer" : c.kind === "device" ? "Own screen" : isSharedComputer(c) ? "Shared desktop" : "Own desktop"} value={size ?? undefined} />
        {host && <KitRow icon={<Laptop {...icon} />} label="Runs on" value={host.name} href={href({ view: "computers", computerId: null, deviceId: host.id })} />}
        {users.length > 0 && <KitRow icon={<Bot {...icon} />} label="Used by" value={users.map((a) => a.name).join(", ")} />}
        {c.kind !== "device" && canEdit && <KitRow icon={<Power {...icon} />} label={c.status === "error" ? "Try again" : startable ? "Start" : "Stop"} disabled={busy} end={null} onClick={() => void run(() => api("POST", `/api/computers/${c.id}/${startable ? "start" : "stop"}`))} />}
        <KitRow icon={<History {...icon} />} label="Activity" onClick={() => setSub(true)} />
      </KitCard>
      <Failed error={error} />
      {renaming && <Rename current={c.name} onSave={(name) => run(() => api("PATCH", `/api/computers/${c.id}`, { name }))} onClose={() => setRenaming(false)} />}
      {removing && toBody(<ConfirmDialog title={`Remove ${c.name}?`} body={c.kind === "vm" ? "Its desktop and everything on it are deleted." : c.kind === "orgo" ? "It is deleted in Orgo too." : "Agents can't use this screen any more."} confirm="Remove" keep="Cancel" danger onConfirm={() => void remove()} onClose={() => setRemoving(false)} />)}
    </Page>
  );
}

function Rename({ current, onSave, onClose }: { current: string; onSave: (name: string) => Promise<unknown>; onClose: () => void }) {
  const [name, setName] = useState(current);
  return (
    <Modal title="Rename" onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          await onSave(name.trim());
          onClose();
        }}
      >
        <Input value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" />
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={!name.trim()}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Who did what on this computer, newest first. */
function ActivityLog({ computer: c }: { computer: ComputerInfo }) {
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  const [log, setLog] = useState<{ actor: Actor; text: string; at: string }[] | null>(null);
  const activityAt = c.activity?.at;
  useEffect(() => {
    api<{ actor: Actor; text: string; at: string }[]>("GET", `/api/computers/${c.id}/log`).then(setLog, () => setLog([]));
  }, [c.id, activityAt, c.controller?.id]);
  const who = (a: Actor) => (a.kind === "agent" ? (agents.find((x) => x.id === a.id)?.name ?? "An agent") : (members.find((m) => m.id === a.id)?.name ?? "Someone"));
  if (!log) return null;
  if (!log.length) return <p className="cp-foot">Nothing yet.</p>;
  return (
    <ol className="space-y-2 px-1 text-[13px] leading-5" aria-label="Activity">
      {log.slice(0, 50).map((l, i) => (
        <li key={i} className="flex items-baseline gap-2">
          <span className="size-[7px] shrink-0 self-center rounded-full" style={{ background: activityDot(l.text) }} aria-hidden="true" />
          <span className="min-w-0 flex-1">
            {l.actor.id === "system" ? (
              // things that happened on their own (wrong codes) read as a sentence
              <span className="text-muted">{l.text}</span>
            ) : (
              <>
                <span className="font-medium">{who(l.actor)}</span> <span className="text-muted">{l.text.charAt(0).toLowerCase() + l.text.slice(1)}</span>
              </>
            )}
          </span>
          <span className="shrink-0 text-xs tabular-nums text-faint">{timeAgo(l.at)}</span>
        </li>
      ))}
    </ol>
  );
}

/** The AI tools this device can run, with Install for the ones Bubble AI can install, and how to sign each in. */
function Harnesses({ node: n }: { node: NodeInfo }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ text: string; details: string | null } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [howTo, setHowTo] = useState<HarnessInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const installed = new Map((n.harnesses ?? []).map((h) => [h.id, h.version]));
  const list = HARNESSES.filter((h) => h.protocol !== "mcp");
  const install = async (h: HarnessInfo) => {
    setBusy(h.id);
    setError(null);
    setNote(null);
    try {
      const result = await api("POST", `/api/nodes/${n.id}/install`, { harness: h.id });
      setNote(h.install?.installer === "hermes" ? installedNote(h, n.name, result) : `${h.label} is installed. Sign it in on ${n.name}: ${h.login ?? h.binary}`);
    } catch (e) {
      setError({ text: (e as Error).message, details: errorDetails(e) });
    } finally {
      setBusy(null);
    }
  };
  const refresh = async () => {
    setChecking(true);
    await api("POST", `/api/nodes/${n.id}/refresh`).catch((e) => setError({ text: (e as Error).message, details: null }));
    await new Promise((r) => setTimeout(r, 2500));
    setChecking(false);
  };
  return (
    <>
      {error && <Problem className="px-1" text={error.text} details={error.details} />}
      {note && <p className="rounded-[10px] bg-ok/10 px-3 py-2 text-[13px] text-ok">{note}</p>}
      <KitCard>
        {list.map((h) => {
          const here = n.harnesses?.find((x) => x.id === h.id);
          return (
            <KitRow
              key={h.id}
              icon={<HarnessLogo harness={h.id} size={18} />}
              label={h.label}
              end={
                !here ? (
                  oneTapInstall(h.id) && n.mine ? (
                    <PillButton disabled={busy === h.id || !n.online} onClick={() => void install(h)} aria-label={`Install ${h.label}`}>
                      {busy === h.id ? "Installing…" : "Install"}
                    </PillButton>
                  ) : (
                    <PillButton onClick={() => setHowTo(h)} aria-label={`How to install ${h.label}`}>
                      How to install
                    </PillButton>
                  )
                ) : here.accounts?.default === false ? (
                  // installed, nobody signed in: the same sheet says how
                  <PillButton onClick={() => setHowTo(h)} aria-label={`Sign in to ${h.label}`}>
                    Sign in
                  </PillButton>
                ) : (
                  <span className="shrink-0 text-[13px] text-muted">{installed.get(h.id) ? `Version ${installed.get(h.id)}` : "Installed"}</span>
                )
              }
            />
          );
        })}
      </KitCard>
      <PillButton className="self-start" onClick={() => void refresh()} disabled={checking || !n.online}>
        {checking ? "Looking…" : "Look again"}
      </PillButton>
      {howTo && <HowToInstall h={howTo} device={n} onClose={() => setHowTo(null)} />}
    </>
  );
}

/** The new-agent dialog, starting on this device. */
function CreateAgentHere({ nodeId, onClose }: { nodeId: string; onClose: () => void }) {
  const devices = useDevices();
  return devices ? <CreateAgent nodes={devices} nodeId={nodeId} onClose={onClose} /> : null;
}

/** What an agent can work on from this device: its screen, a VM here, or nothing. */
type WorksOn = { kind: "screen" } | { kind: "computer"; id: string } | { kind: "new-vm" } | { kind: "none" };

/** The agents whose harness runs on this device, and what each one works on. */
function AgentsHere({ node: n }: { node: NodeInfo }) {
  const agents = useStore((s) => s.agents).filter((a) => a.nodeId === n.id);
  const computers = useStore((s) => s.computers);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const screen = computers.find((c) => c.kind === "device" && c.nodeId === n.id);
  const vms = computers.filter((c) => c.kind === "vm" && c.nodeId === n.id);
  const canAdd = n.mine || n.shared;

  const set = async (a: Agent, choice: WorksOn) => {
    if (choice.kind === "none" && !confirm(`Run ${a.name} without a computer? It won't be able to use apps or websites.`)) return;
    setBusy(a.id);
    setError(null);
    try {
      if (choice.kind === "none") await api("PATCH", `/api/agents/${a.id}`, { computerId: null, settings: { headless: true } });
      else if (choice.kind === "screen") throw new Error(HOST_CONTROL_REMOVED); else if (choice.kind === "new-vm") {
        const c = await api<ComputerInfo>("POST", "/api/computers", { kind: "vm", nodeId: n.id, name: `${a.name}'s desk`, cpus: 2, memoryGb: 4 });
        // a harness that comes with the VM moves in with it, unless someone already chose where it runs
        await api("PATCH", `/api/agents/${a.id}`, { computerId: c.id, ...(runsInVm(a.harness) && !a.settings.runIn ? { settings: { runIn: "computer" } } : {}) });
      } else await api("PATCH", `/api/agents/${a.id}`, { computerId: choice.id });
      await Promise.all([useStore.getState().refreshAgents(), useStore.getState().refreshComputers()]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {agents.length > 0 && (
        <KitCard as="ul">
          {agents.map((a) => (
            <li key={a.id} className="kit-row">
              <AgentAvatar agent={a} size={24} live={n.online} />
              <a href={href({ view: "agents", agentId: a.id, tab: null })} className="min-w-0 flex-1 truncate text-[14px] hover:underline max-md:text-[16px] max-md:leading-[44px]">
                {a.name}
              </a>
              {n.mine ? <WorksOnPicker agent={a} node={n} screen={screen} vms={vms} busy={busy === a.id} onPick={(c) => set(a, c)} /> : <span className="shrink-0 text-[13px] text-muted">{worksOnLabel(a, computers)}</span>}
            </li>
          ))}
        </KitCard>
      )}
      <Failed error={error} />
      {canAdd && (
        <PillButton className="self-start" icon={<Plus size={15} aria-hidden />} onClick={() => setCreating(true)}>
          Add an agent
        </PillButton>
      )}
      {creating && <CreateAgentHere nodeId={n.id} onClose={() => setCreating(false)} />}
    </>
  );
}

function worksOnLabel(a: Agent, computers: ComputerInfo[]): string {
  const c = computers.find((x) => x.id === a.computerId);
  if (c?.kind === "device") return "This screen";
  if (c) return c.name;
  return a.computerId ? "Its owner's screen" : "No screen";
}

/** "This screen", a VM here, a new VM, or no computer; the agent's current one shows first. */
function WorksOnPicker({ agent: a, node: n, screen, vms, busy, onPick }: { agent: Agent; node: NodeInfo; screen: ComputerInfo | undefined; vms: ComputerInfo[]; busy: boolean; onPick: (c: WorksOn) => void }) {
  const computers = useStore((s) => s.computers);
  const current = computers.find((c) => c.id === a.computerId);
  const caps = n.capabilities;
  const value = current?.kind === "device" ? "screen" : current ? current.id : "none";
  // a computer it already has somewhere else (a cloud computer) stays pickable
  const elsewhere = current && current.kind !== "device" && current.nodeId !== n.id ? current : undefined;
  return (
    <select
      aria-label={`What ${a.name} works on`}
      disabled={busy}
      value={value}
      onChange={(e) => {
        const v = e.target.value;
        onPick(v === "screen" ? { kind: "screen" } : v === "new-vm" ? { kind: "new-vm" } : v === "none" ? { kind: "none" } : { kind: "computer", id: v });
      }}
      className="cp-select shrink-0"
    >
      {vms.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
      {elsewhere && <option value={elsewhere.id}>{elsewhere.name}</option>}
      {caps?.vm.ok && <option value="new-vm">New desktop</option>}
      <option value="none">No screen</option>
    </select>
  );
}
