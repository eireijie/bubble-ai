import { useEffect, useState, type ReactNode } from "react";
import { AppWindow, Check, CirclePlus, GraduationCap, KeyRound, Laptop, Loader2, Monitor, MonitorOff, Power, SquareTerminal, Users } from "lucide-react";
import { harnessLabel, runsInVm, type Agent } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { go, href } from "../router.ts";
import { computerKindLabel, orderShared, type DeviceInfo } from "../devices.ts";
import { useComputerMode } from "../computerMode.ts";
import { useFeature } from "../features.ts";
import { ScreenThumb } from "../components/Screen.tsx";
import { KitCard, PillButton, Seg } from "../components/kit.tsx";
import { cx, timeAgo } from "../components/ui.tsx";
import { AddComputer, useComputerState } from "./ComputersView.tsx";
import { runsOnDevice } from "./AgentComputer.tsx";
import { Group, ICON, KIND_ICON, Line, Problem, SELECT, hostsAgents } from "./AgentSections.tsx";
import { distinct } from "../agentPages.ts";
import { useComputerNow } from "./agentHooks.ts";

/** One place it can run: a computer on a device, that device's own screen, or the device alone. */
export interface Place {
  key: string;
  title: string;
  sub?: string;
  icon?: ReactNode;
  disabled?: boolean;
  /** the device it's listed under, when there are several */
  under?: string;
  /** the device it runs on there, when picking this moves it */
  nodeId: string | null;
  how: { kind: "shared"; computerId?: string } | { kind: "own" } | { kind: "window" } | { kind: "none" } | { kind: "computer"; id: string };
}

const isShared = (c: ComputerInfo, sharedId: string | null) => c.id === sharedId || !!(c.config as { shared?: boolean }).shared;

/** The workspace's shared computers, its default first. */
export function sharedList(computers: ComputerInfo[], sharedId: string | null): ComputerInfo[] {
  return orderShared(computers.filter((c) => isShared(c, sharedId) && c.kind !== "device"), sharedId);
}

/** Which of the places below it is on now (null: nowhere yet). */
export function currentPlace(agent: Pick<Agent, "computerId" | "nodeId" | "settings">, computers: ComputerInfo[], sharedId: string | null): string | null {
  const c = computers.find((x) => x.id === agent.computerId);
  if (c) {
    if (isShared(c, sharedId)) {
      const list = sharedList(computers, sharedId);
      return list.length > 1 && list[0]!.id !== c.id ? `shared:${c.id}` : "shared";
    }
    if (c.kind === "vm") return `own:${c.nodeId}`;
    if (c.kind === "window") return `window:${c.nodeId}`;
    if (c.kind === "device") return `screen:${c.nodeId}`;
    return `c:${c.id}`;
  }
  return agent.nodeId && agent.settings.headless ? `none:${agent.nodeId}` : null;
}

/**
 * Every place it can work: the shared computer, then on each device its own computer, its own window,
 * or no computer; then any other computer there is. With several devices each one's places sit under
 * its name (`under`).
 */
export function places({ agent, nodes, computers, agents, sharedId, isOwner }: { agent: Pick<Agent, "id" | "computerId" | "nodeId" | "settings">; nodes: DeviceInfo[]; computers: ComputerInfo[]; agents: Pick<Agent, "id" | "handle">[]; sharedId: string | null; isOwner: boolean }): Place[] {
  const current = computers.find((c) => c.id === agent.computerId);
  const sharedAll = sharedList(computers, sharedId);
  const shared = sharedAll[0];
  const others = (c: ComputerInfo) => agents.filter((a) => c.agents.includes(a.id) && a.id !== agent.id).map((a) => `@${a.handle}`);
  const out: Place[] = [];
  const aiDevice = nodes.find((n) => n.id === agent.nodeId);
  // thin devices never host computers, so their shared computers aren't offered
  const hostable = sharedAll.filter((c) => !nodes.some((n) => n.id === c.nodeId && !hostsAgents(n)));
  if (hostable.length > 1) {
    // several: each one listed, the default first; one on another device than its AI tool can't be picked
    hostable.forEach((c, i) => {
      const elsewhere = !!agent.nodeId && !!c.nodeId && c.nodeId !== agent.nodeId;
      const with_ = others(c);
      const sub = elsewhere ? `On ${nodes.find((n) => n.id === c.nodeId)?.name ?? "another device"}, not ${aiDevice?.name ?? "its AI's device"}` : with_.length ? `With ${with_.join(", ")}` : i === 0 ? "Default" : "Shared computer";
      out.push({ key: i === 0 ? "shared" : `shared:${c.id}`, title: i === 0 ? `${c.name} · Default` : c.name, sub, disabled: !isOwner || elsewhere, nodeId: c.nodeId ?? null, how: { kind: "shared", computerId: c.id } });
    });
  } else if (isOwner || (current && isShared(current, sharedId))) {
    const with_ = shared ? others(shared) : [];
    out.push({ key: "shared", title: "Shared computer", sub: with_.length ? `With ${with_.join(", ")}` : "One your agents share", icon: <Users {...ICON} />, disabled: !isOwner, nodeId: shared?.nodeId ?? null, how: { kind: "shared" } });
  }
  const devices = nodes.filter((n) => (n.mine || n.shared || n.id === agent.nodeId) && hostsAgents(n));
  const one = devices.length === 1;
  for (const d of devices) {
    const where = one ? {} : { under: d.name };
    const off = d.online ? "" : `${d.name} is offline`;
    const ownHere = current && current.kind === "vm" && !isShared(current, sharedId) && current.nodeId === d.id;
    if (d.capabilities?.vm.ok !== false || ownHere) out.push({ key: `own:${d.id}`, title: "Its own computer", sub: ownHere ? current!.name : off || (one ? `On ${d.name}` : undefined), icon: <Monitor {...ICON} />, nodeId: d.id, how: { kind: "own" }, ...where });
    const windowHere = current?.kind === "window" && current.nodeId === d.id;
    if (d.capabilities?.window?.ok || windowHere) out.push({ key: `window:${d.id}`, title: "Its own window", sub: off || "A browser of its own, apart from yours", icon: <AppWindow {...ICON} />, nodeId: d.id, how: { kind: "window" }, ...where });
    out.push({ key: `none:${d.id}`, title: "No computer", sub: off || `Answers from ${d.name}, with no screen`, icon: <MonitorOff {...ICON} />, nodeId: d.id, how: { kind: "none" }, ...where });
  }
  const listed = new Set(out.map((p) => p.key));
  // any other computer, and the one it's on when the list above doesn't have it
  for (const c of computers) {
    if (c.kind === "device" || isShared(c, sharedId)) continue;
    const key = currentPlace({ ...agent, computerId: c.id }, computers, sharedId)!;
    if (c.id === agent.computerId && listed.has(key)) continue;
    const users = others(c);
    out.push({ key: `c:${c.id}`, title: c.name, sub: `${computerKindLabel(c, nodes)}${users.length ? ` · ${users.join(", ")}` : ""}`, nodeId: c.nodeId ?? null, how: { kind: "computer", id: c.id }, under: "Other computers" });
    listed.add(`c:${c.id}`);
  }
  return out;
}

/**
 * Computers: where the agent works, one list to pick from (what is missing first, with its fix); its
 * screen; where its AI runs and signs in; and which of your own computers it may use.
 */
export function RunsOn({ agent, nodes, problem, fix, canEdit = true }: { agent: Agent; nodes: DeviceInfo[]; problem?: string | null; fix?: { href: string; action: string } | null; canEdit?: boolean }) {
  const mode = useComputerMode();
  const teachOn = useFeature("teach");
  const computers = useStore((s) => s.computers);
  const agents = useStore((s) => s.agents);
  const isOwner = useStore((s) => s.me?.role === "owner");
  const refreshAgents = useStore((s) => s.refreshAgents);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const hub = useComputerNow(agent);
  if (!mode.loaded) return null;
  const current = computers.find((c) => c.id === agent.computerId);
  const list = places({ agent, nodes, computers, agents, sharedId: mode.sharedComputerId, isOwner });
  // with no computer set, the hub says whether it gets the shared one when a task needs it, or has none
  const at = currentPlace(agent, computers, mode.sharedComputerId) ?? (hub?.kind === "shared" ? "shared" : hub?.kind === "none" && agent.nodeId ? `none:${agent.nodeId}` : null);
  const now = current && !list.some((p) => p.key === at) ? `c:${current.id}` : at;
  const device = nodes.find((n) => n.id === agent.nodeId);

  const refresh = () => Promise.all([refreshAgents(), useStore.getState().refreshComputers()]);
  const patch = (body: object) => api("PATCH", `/api/agents/${agent.id}`, body);
  const pick = async (p: Place) => {
    if (p.key === now) return;
    setBusy(p.key);
    setError(null);
    try {
      if (p.nodeId && p.nodeId !== agent.nodeId && p.how.kind !== "shared" && p.how.kind !== "computer") await patch({ nodeId: p.nodeId });
      const how = p.how;
      if (how.kind === "shared" && how.computerId && sharedList(computers, mode.sharedComputerId).length > 1) await api("POST", `/api/agents/${agent.id}/where`, { where: "shared", computerId: how.computerId });
      else if (how.kind === "shared") await patch({ computerId: (await api<ComputerInfo>("POST", "/api/computers/shared")).id });
      else if (how.kind === "computer") await patch({ computerId: how.id });
      else if (how.kind === "none") await patch({ computerId: null, settings: { headless: true } });
      else {
        // its own: one it had before on that device, else a new one; a harness that comes with the computer moves in with it
        const kind = how.kind === "window" ? "window" : "vm";
        const name = kind === "window" ? `${agent.name}'s window` : `${agent.name}'s computer`;
        const mine = computers.find((c) => c.kind === kind && !isShared(c, mode.sharedComputerId) && c.agents.length === 0 && c.nodeId === p.nodeId && c.name === name);
        const c = mine ?? (await api<ComputerInfo>("POST", "/api/computers", { kind, nodeId: p.nodeId, name }));
        await patch({ computerId: c.id, ...(kind === "vm" && runsInVm(agent.harness) && !agent.settings.runIn ? { settings: { runIn: "computer" } } : {}) });
      }
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const groups = [...new Set(list.map((p) => p.under))].map((under) => ({ under, items: list.filter((p) => p.under === under) }));
  // on a person's own computer itself (its files): that isn't a place to pick here any more, so it's said
  const onDevice = current?.kind === "device" ? current : undefined;

  return (
    <>
      {problem && (
        <Group>
          <KitCard>
            <Line label={problem} warn>
              {fix && (
                <a href={fix.href} className="kit-pill">
                  {fix.action}
                </a>
              )}
            </Line>
          </KitCard>
        </Group>
      )}
      {current && !onDevice && <ScreenTile computer={current} />}
      <Group label="Runs on">
        <KitCard>
          <Line icon={<RunsIcon device={device} />} label={device?.name ?? (agent.nodeId ? "A computer that's gone" : "Nothing yet")} sub={device && !device.online ? "Offline" : undefined} to={device ? href({ view: "computers", computerId: null, deviceId: device.id }) : href({ view: "computers", computerId: null })} />
        </KitCard>
      </Group>
      {!canEdit ? (
        <Group label="Works in">
          <KitCard>
            <Line label={list.find((p) => p.key === now)?.title ?? current?.name ?? "No computer"} />
          </KitCard>
        </Group>
      ) : (
        <>
          {onDevice && (
            <Group label="Works in">
              <KitCard>
                <Line icon={<Laptop {...ICON} />} label={onDevice.name} sub="Its files, asking first" />
              </KitCard>
            </Group>
          )}
          {groups.map(({ under, items }) => (
            <Group key={under ?? ""} label={under ?? "Works in"}>
              <div role="radiogroup" aria-label={under ?? "Works in"} className="kit-card">
                {items.map((p) => {
                  const on = p.key === now;
                  return (
                    <button key={p.key} type="button" role="radio" aria-checked={on} disabled={p.disabled || !!busy} onClick={() => void pick(p)} className="kit-row is-press">
                      {(p.icon || busy === p.key) && <span className="kit-row-icon">{busy === p.key ? <Loader2 size={18} className="animate-spin" aria-label="Moving it" /> : p.icon}</span>}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] leading-5 max-md:text-[16px] max-md:leading-6">{p.title}</span>
                        {p.sub && <span className="block truncate text-[12.5px] leading-[17px] text-faint max-md:text-[13.5px]">{p.sub}</span>}
                      </span>
                      <Check size={17} strokeWidth={2} className={cx("shrink-0", !on && "invisible")} aria-hidden />
                    </button>
                  );
                })}
              </div>
            </Group>
          ))}
          <Problem text={error} />
          <Group>
            <KitCard>
              <Line label="Add a computer" icon={<CirclePlus {...ICON} />} onClick={() => setAdding(true)} />
              {teachOn && current && !onDevice && <Line label="Teach it a task" icon={<GraduationCap {...ICON} />} to={href({ view: "computers", computerId: current.id, teach: agent.id })} />}
            </KitCard>
          </Group>
        </>
      )}
      <AiPlace agent={agent} device={device} canEdit={canEdit} />
      <UseMyComputers agent={agent} nodes={nodes} />
      {adding && (
        <AddComputer
          devices={nodes}
          nodeId={agent.nodeId}
          defaultName={`${agent.name}'s desk`}
          onClose={() => setAdding(false)}
          onCreated={(c) => {
            setAdding(false);
            void pick({ key: `c:${c.id}`, title: c.name, nodeId: c.nodeId ?? null, how: { kind: "computer", id: c.id } });
          }}
        />
      )}
    </>
  );
}

function RunsIcon({ device }: { device: DeviceInfo | undefined }) {
  const Icon = KIND_ICON[device?.effectiveKind ?? "personal"] ?? Laptop;
  return <Icon {...ICON} />;
}

/** Its screen, small: click to watch (a computer that is off turns on first). */
function ScreenTile({ computer }: { computer: ComputerInfo }) {
  const state = useComputerState(computer);
  const off = computer.kind === "vm" && computer.status === "stopped";
  // nothing to say about one that's simply there
  const word = off ? (computer.activity ? `Last used ${timeAgo(computer.activity.at)}` : "Starts when needed") : state.label === "Ready" ? null : state.label;
  return (
    <Group label={computer.name} end={word ? <span className="as-group-end">{word}</span> : undefined}>
      <a href={href({ view: "computers", computerId: computer.id })} aria-label={off ? `Turn on and watch ${computer.name}` : `Watch ${computer.name}`} className="block max-w-[300px] overflow-hidden rounded-[14px] outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {off ? (
          <div className="grid aspect-[16/10] place-items-center bg-neutral-800 text-white/85">
            <span className="flex flex-col items-center gap-1.5">
              <Power size={22} strokeWidth={1.6} aria-hidden />
              <span className="text-[13px] font-semibold">Off</span>
            </span>
          </div>
        ) : (
          <ScreenThumb computer={computer} refreshMs={3000} />
        )}
      </a>
    </Group>
  );
}

interface HarnessPlace {
  possible: boolean;
  inComputer: boolean;
  signedIn: boolean | null;
  computerId: string | null;
}

/** Where its AI runs when it has a computer of its own (in there, or on the device), and signing it in there when it isn't. */
function AiPlace({ agent, device, canEdit }: { agent: Agent; device: DeviceInfo | undefined; canEdit: boolean }) {
  const refreshAgents = useStore((s) => s.refreshAgents);
  const [info, setInfo] = useState<HarnessPlace | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = harnessLabel(agent.harness);
  useEffect(() => {
    api<HarnessPlace>("GET", `/api/agents/${agent.id}/harness`).then(setInfo, () => setInfo(null));
  }, [agent.id, agent.computerId, agent.settings.runIn, agent.harness]);
  if (!info || !info.possible || !runsOnDevice(agent.harness) || !device || !canEdit) return null;
  const needsSignIn = info.inComputer && info.signedIn === false;

  const set = async (runIn: "computer" | "device") => {
    setBusy(true);
    setError(null);
    try {
      await api("PATCH", `/api/agents/${agent.id}`, { settings: { runIn } });
      await refreshAgents();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const signIn = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ computerId: string }>("POST", `/api/agents/${agent.id}/signin`);
      go({ view: "computers", computerId: r.computerId });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Group label={label}>
      <KitCard>
        <Line icon={<SquareTerminal {...ICON} />} label={`${label} runs`}>
          <select aria-label={`Where ${label} runs`} className={SELECT} disabled={busy} value={info.inComputer ? "computer" : "device"} onChange={(e) => void set(e.target.value as "computer" | "device")}>
            <option value="computer">In its computer</option>
            <option value="device">On {device.name}</option>
          </select>
        </Line>
        {needsSignIn && (
          <Line icon={<KeyRound {...ICON} />} label={`${label} isn't signed in there`} warn>
            <PillButton main disabled={busy} onClick={() => void signIn()}>
              Sign in
            </PillButton>
          </Line>
        )}
      </KitCard>
      <Problem text={error} />
    </Group>
  );
}

const USE = [
  ["off", "Off"],
  ["ask", "Ask first"],
  ["tell", "Always"],
] as const;

/**
 * Your computers: which of your own it may use when a task needs your files there, and whether it
 * asks first. Not where it runs: a permission, and only yours to give.
 */
function UseMyComputers({ agent, nodes }: { agent: Agent; nodes: DeviceInfo[] }) {
  const refreshAgents = useStore((s) => s.refreshAgents);
  const guest = useStore((s) => s.me?.role === "guest");
  const [ahead, setAhead] = useState<Record<string, "ask" | "tell"> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mine = nodes.filter((n) => n.mine && n.effectiveKind !== "thin");
  const allowed: Record<string, "ask" | "tell" | undefined> = ahead ?? agent.settings.useDevices ?? {};
  if (!mine.length || guest) return null;
  const set = async (nodeId: string, how: (typeof USE)[number][0]) => {
    const next = { ...(ahead ?? agent.settings.useDevices) };
    if (how === "off") delete next[nodeId];
    else next[nodeId] = how;
    setAhead(next);
    setError(null);
    try {
      await api("PATCH", `/api/agents/${agent.id}`, { settings: { useDevices: next } });
      await refreshAgents();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAhead(null);
    }
  };
  const icons = mine.map((n) => KIND_ICON[n.effectiveKind ?? "personal"] ?? Laptop);
  const own = distinct(icons);
  return (
    <Group label="Your computers it may use">
      <KitCard>
        {mine.map((n, i) => {
          const Icon = icons[i]!;
          const how: (typeof USE)[number][0] = allowed[n.id] ?? "off";
          // its files are one switch at the computer itself
          const shut = n.capabilities?.files === false;
          const why = shut ? "Its files are closed to agents" : !n.online ? "Offline" : undefined;
          return (
            <Line key={n.id} icon={own ? <Icon {...ICON} /> : undefined} label={n.name} sub={why} value={shut && how === "off" ? "Off" : undefined}>
              {(!shut || how !== "off") && <Seg label={`${agent.name} on ${n.name}`} value={how} options={USE} onChange={(v) => v !== how && void set(n.id, v)} />}
            </Line>
          );
        })}
      </KitCard>
      <Problem text={error} />
    </Group>
  );
}
