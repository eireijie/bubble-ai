import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Cloud, Loader2, Monitor } from "lucide-react";
import { type Agent } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { BackButton } from "../components/BackButton.tsx";
import { HOME, flipTo, go, href } from "../router.ts";
import { useNarrow } from "../components/SetupShell.tsx";
import { useFeature } from "../features.ts";
import { osName, usableDevices, vmAvailabilityNote, type DeviceInfo } from "../devices.ts";
import { ComputersHome, StartProblem, useNodes } from "./ComputersParts.tsx";
import { ComputerSheet } from "./DevicePage.tsx";
import { ScreenThumb, type ScreenInput } from "../components/Screen.tsx";
import { agentFor } from "../components/pointing/chat.ts";
import { TeachBar, teachSink } from "../taught/TeachBar.tsx";
import { BarNote, ComputerBar } from "../computer/ComputerBar.tsx";
import { ComputerScreen } from "../computer/ComputerScreen.tsx";
import { useFloat } from "../computer/float.ts";
import { fullAsked, openFull, type FullWanted } from "../computer/fullView.ts";
import { liveOne } from "../computer/liveOne.ts";
import { KeysRow, SidePanel } from "../computer/Panels.tsx";
import { useViewer } from "../computer/useViewer.tsx";
import { AgentAvatar, Button, Field, Input, Modal, cx } from "../components/ui.tsx";

export { computerState, useComputerState, KIND_ICON, stateColor, activityDot } from "./computerState.ts";
import { sheetTarget, watchBlock, watchHref, watchedAgent } from "./computerState.ts";

const onHash = (on: () => void) => {
  window.addEventListener("hashchange", on);
  window.addEventListener("popstate", on);
  return () => {
    window.removeEventListener("hashchange", on);
    window.removeEventListener("popstate", on);
  };
};

/** The agent whose own screen the live view shows (#/computers/<id>/watch/<agentId>), if any. */
function useWatchedAgent(): string | null {
  return watchedAgent(useSyncExternalStore(onHash, () => location.hash, () => ""));
}

/** The full view an address asks for (#/computers/<id>/full/<agent>, as another window of the app does): opened once. */
function useFullAsked(): FullWanted | null {
  const hash = useSyncExternalStore(onHash, () => location.hash, () => "");
  const asked = fullAsked(hash);
  useEffect(() => {
    if (!asked) return;
    openFull(asked);
    // the page under it takes the address, so Back and reload don't open the full view again
    history.replaceState(history.state, "", watchHref(asked.computerId, asked.agentId));
    window.dispatchEvent(new Event("hashchange"));
  }, [hash]);
  return asked;
}

/**
 * Computers: one page of tiles. #/computers/<id> and #/computers/d/<nodeId> open that computer's
 * own page; #/computers/<id>/watch (and teaching a task) is its live view, which
 * gets the whole area. `watch` comes from the route this was opened for, not the address: the pop-up
 * with a computer's own page is still closing while its live view opens.
 */
export function ComputersView({ computerId, teach, deviceId, watch }: { computerId: string | null; teach: string | null; deviceId?: string | null; watch?: boolean }) {
  const computers = useStore((s) => s.computers);
  const me = useStore((s) => s.me);
  const [nodes, refreshNodes] = useNodes();
  const asked = useFullAsked();
  const watching = !!watch || !!asked;
  const watchedScreen = useWatchedAgent() ?? asked?.agentId ?? null;
  const selected = computers.find((c) => c.id === computerId);

  const [computersChecked, setComputersChecked] = useState(false);
  useEffect(() => {
    if (me?.role !== "guest") void Promise.resolve(useStore.getState().refreshComputers()).finally(() => setComputersChecked(true));
  }, [me?.role]);

  // a computer that was just added opens as it is now, not as the last look a few seconds ago had it
  useEffect(() => {
    if (deviceId) void refreshNodes();
  }, [deviceId, refreshNodes]);

  if (me?.role === "guest") return null;

  if (selected && (teach || watching)) return <ComputerLive key={selected.id} computer={selected} devices={nodes} teach={teach} screenOf={teach ? null : watchedScreen} />;

  const target = sheetTarget({ computerId, deviceId }, nodes, computers, computersChecked);
  return target ? <ComputerSheet key={target.key} target={target} refresh={refreshNodes} /> : <ComputersHome nodes={nodes} />;
}

// --- adding a computer ------------------------------------------------------------------------------

type Kind = "vm" | "orgo";

/** New VMs are medium unless someone changes the size. */
export const DEFAULT_SIZE = "medium" as const;

const SIZES = { small: { cpus: 1, memoryGb: 2, ram: 4, cpu: 1 }, medium: { cpus: 2, memoryGb: 4, ram: 8, cpu: 2 }, large: { cpus: 4, memoryGb: 8, ram: 16, cpu: 4 } };
const SIZE_LABEL = { small: "Small", medium: "Medium", large: "Large" };

/** Whether the Orgo cloud option can be used yet: it needs an API key saved in Settings → Computers. */
export function orgoStatus(orgo: { configured: boolean } | null): "checking" | "needs-key" | "ready" {
  return orgo === null ? "checking" : orgo.configured ? "ready" : "needs-key";
}

/** What the Add list's row narrowed the dialog to: this computer (its screen or a desktop on it), a Linux computer, or a cloud computer. */
export type AddOnly = "here" | "linux" | "cloud";

/** What the dialog starts on: a cloud computer when that is all it offers, a Linux computer when asked for one, else the agent's own desktop when a device can run one. */
export function startKind(only: AddOnly | undefined, usable: DeviceInfo[]): Kind | null {
  if (only === "cloud") return "orgo";
  if (only === "linux") return "vm";
  return usable.some((d) => d.capabilities?.vm.ok) ? "vm" : null;
}

/**
 * Make a computer for agents: its own desktop (a VM on one of your devices), your own screen, or
 * a cloud computer. Where it lives, its name and its size are filled in; Change opens them.
 * `only` narrows it to what the Add list's row was: this computer, or a cloud computer.
 */
export function AddComputer({ devices, onClose, onCreated, nodeId: preferNode, defaultName, only }: { devices: DeviceInfo[]; onClose: () => void; onCreated: (c: ComputerInfo) => void; nodeId?: string | null; defaultName?: string; only?: AddOnly }) {
  const usable = usableDevices(devices);
  const [picked, setPicked] = useState<Kind | null>(null);
  const kind = picked ?? startKind(only, usable);
  const [pickedNode, setPickedNode] = useState<string | null>(null);
  const [name, setName] = useState(defaultName ?? "");
  const [size, setSize] = useState<"small" | "medium" | "large">(DEFAULT_SIZE);
  const [orgo, setOrgo] = useState<{ configured: boolean } | null>(null);
  const [existing, setExisting] = useState("");
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ orgo: { configured: boolean } }>("GET", "/api/settings/computers").then((s) => setOrgo(s.orgo), () => setOrgo({ configured: false }));
  }, []);
  const choices = usable;
  const has = (id: string | null | undefined) => !!id && choices.some((d) => d.id === id);
  const nodeId = has(pickedNode) ? pickedNode! : has(preferNode) ? preferNode! : ((kind === "vm" ? choices.find((d) => d.online && d.capabilities?.vm.ok) : undefined) ?? choices.find((d) => d.online) ?? choices[0])?.id ?? "";
  const device = choices.find((d) => d.id === nodeId);
  const orgoState = orgoStatus(orgo);
  const fallbackName = kind === "vm" ? (only === "linux" ? "Linux computer" : `${device?.name ?? "VM"} desktop`) : kind === "orgo" ? "Cloud computer" : (device?.name ?? "");

  const create = async () => {
    if (!kind || (kind === "orgo" && orgoState !== "ready")) return;
    setBusy(true);
    setError(null);
    try {
      const s = SIZES[size];
      const body = kind === "vm"
        ? { kind, nodeId, name: name || fallbackName, cpus: s.cpus, memoryGb: s.memoryGb }
        : { kind, name: name || fallbackName, ...(existing.trim() ? { computerId: existing.trim() } : { ram: s.ram, cpu: s.cpu }) };
      const c = await api<ComputerInfo>("POST", "/api/computers", body);
      await useStore.getState().refreshComputers();
      onCreated(c);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const option = (k: Kind, icon: ReactNode, title: string, note?: string, disabled?: boolean) => (
    <button key={k} type="button" role="radio" aria-checked={kind === k} disabled={disabled} onClick={() => setPicked(k)} className={cx("flex min-h-[51px] w-full items-center gap-3 rounded-[12px] border px-3.5 py-2 text-left disabled:cursor-not-allowed disabled:opacity-60", kind === k ? "border-ink bg-card" : cx("border-line", !disabled && "hover:bg-hover"))}>
      <span className="shrink-0 text-muted">{icon}</span>
      <span className="min-w-0">
        <span className="block text-[14px] font-medium">{title}</span>
        {note && <span className="block text-xs text-warn">{note}</span>}
      </span>
    </button>
  );

  // what stands in the way, only when something does
  const caps = kind && kind !== "orgo" ? device?.capabilities : undefined;
  const problem = !caps ? (only === "linux" && !usable.length ? "Connect an execution device with Docker or Apple containers first." : null) : caps.vm.ok ? null : caps.vm.detail;
  const sized = (kind === "vm" || kind === "orgo") && !existing.trim();
  const summary = !kind ? null : kind === "orgo" ? [name || fallbackName, existing.trim() ? "One you have" : SIZE_LABEL[size], "Orgo"].join(" · ") : device ? [kind === "vm" ? name || fallbackName : null, kind === "vm" ? SIZE_LABEL[size] : null, `On ${device.name}`].filter(Boolean).join(" · ") : null;

  return (
    <Modal title={only === "cloud" ? "A cloud computer" : only === "here" ? "This computer" : only === "linux" ? "Private Linux desktop" : "Add a computer"} onClose={onClose}>
      <div className="space-y-4">
        {only !== "cloud" && only !== "linux" && (
          <div role="radiogroup" aria-label="What to add" className="space-y-2">
            {option("vm", <Monitor size={18} strokeWidth={1.8} />, "Its own desktop", vmAvailabilityNote(usable))}
            {!only && option("orgo", <Cloud size={18} strokeWidth={1.8} />, "A cloud computer", orgoState === "checking" ? "Checking…" : undefined, orgoState !== "ready")}
          </div>
        )}
        {only === "cloud" && orgoState === "checking" && <p className="text-sm text-muted">Checking…</p>}
        {(only === "cloud" || !only) && orgoState === "needs-key" && (
          <p className="text-sm text-warn">
            Add your Orgo API key first.{" "}
            <a href={href({ view: "settings", page: "devices", item: "cloud" })} onClick={onClose} className="underline text-accent-text">
              Open settings
            </a>
          </p>
        )}
        {problem && <p className="text-sm text-bad">{problem}{" "}<a href={href({ view: "settings", page: "devices" })} onClick={onClose} className="underline">Connect a device</a></p>}
        {summary && !changing && (
          <p className="text-[13px] text-muted">
            {summary}{" "}
            <button type="button" onClick={() => setChanging(true)} className="font-medium text-ink underline underline-offset-2">
              Change
            </button>
          </p>
        )}
        {kind && changing && (
          <div className="grid sm:grid-cols-2 gap-3">
            {kind !== "orgo" && choices.length > 1 && (
              <Field label="On">
                <select value={nodeId} onChange={(e) => setPickedNode(e.target.value)} className="h-9 w-full rounded-lg border border-line bg-panel px-2 text-sm">
                  {choices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({osName(d.capabilities?.platform)}, {d.online ? "online" : "offline"})
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={fallbackName} />
            </Field>
            {sized && (
              <Field label="Size">
                <select value={size} onChange={(e) => setSize(e.target.value as typeof size)} className="h-9 w-full rounded-lg border border-line bg-panel px-2 text-sm">
                  <option value="small">Small: 1 CPU, {kind === "vm" ? "2" : "4"} GB</option>
                  <option value="medium">Medium: 2 CPUs, {kind === "vm" ? "4" : "8"} GB</option>
                  <option value="large">Large: 4 CPUs, {kind === "vm" ? "8" : "16"} GB</option>
                </select>
              </Field>
            )}
            {kind === "orgo" && (
              <Field label="One you have in Orgo">
                <Input value={existing} onChange={(e) => setExisting(e.target.value)} placeholder="Its ID" />
              </Field>
            )}
          </div>
        )}
        {error && <p className="text-sm text-bad">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!kind || busy || (kind !== "orgo" && !nodeId) || (kind === "orgo" && orgoState !== "ready")} onClick={create}>
            {busy && <Loader2 size={15} className="animate-spin" />} Add
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// --- one computer, live ---------------------------------------------------------------------------------

/**
 * A computer's live view: the screen gets the whole area under the one bar (computer/ComputerBar.tsx),
 * with Back in front of it. `screenOf`: on the shared computer, the agent whose own screen to show (null:
 * the shared screen). While a task is taught (`teach`), the recording bar takes the bar's place.
 */
export function ComputerLive({ computer: c, devices, teach, screenOf: wanted = null }: { computer: ComputerInfo; devices: DeviceInfo[] | null; teach: string | null; screenOf?: string | null }) {
  const me = useStore((s) => s.me)!;
  const agents = useStore((s) => s.agents);
  const teachOn = useFeature("teach");
  const [pickTeach, setPickTeach] = useState(false);
  const phone = useNarrow("(max-width: 767px)");
  const on = agents.filter((a) => c.agents.includes(a.id));
  // the shared computer gives each agent a screen of its own: a strip to switch between them
  const ownScreens = !!c.screens && !teach;
  const screenOf = ownScreens && wanted && c.agents.includes(wanted) ? wanted : undefined;
  const teacher = teach ? agents.find((a) => a.id === teach) : undefined;
  // whose view it is: the screen watched on the shared computer, elsewhere the one agent on this one
  const agent = c.screens ? on.find((a) => a.id === screenOf) : on.length === 1 ? on[0] : undefined;
  // opening an agent's screen here starts it when it isn't up, so it counts as one that shows
  const shown = screenOf && !c.screens!.includes(screenOf) ? { ...c, screens: [...c.screens!, screenOf] } : c;
  const v = useViewer({ computer: shown, agent, where: "page", teaching: !!teacher, askTo: agentFor(c, agents, screenOf) });
  const float = useFloat(v);
  // no card in a chat is live while this is up
  useEffect(() => liveOne.big(), []);
  // teaching needs control of the screen it shows, the shared one
  useEffect(() => {
    if (teacher && c.online && !v.control.mine && (!c.controller || c.controller.id === me.user.id)) void v.control.take();
  }, [teacher?.id, c.online]);

  // a device and its own screen are one computer
  const own = c.kind === "device" ? devices?.find((d) => d.id === c.nodeId) : undefined;
  const up = !watchBlock(c, own) && !(c.kind !== "device" && c.status === "error");
  // yours may be another screen of this computer than the one shown: say which
  const other = v.control.otherScreen ? `${c.controller!.screen ? `${agents.find((a) => a.id === c.controller!.screen)?.name ?? "an agent"}'s screen` : "the shared screen"}` : null;
  const viewer = other && v.state.shows && !v.control.cutOff && !v.words.needs ? { ...v, words: { title: `You have control of ${other}`, sub: v.whose } } : v;
  // the agent a task is taught to where no one agent's screen is shown: the one on this computer, else the only one there is, else a pick
  const teachTo = on[0] ?? (agents.length === 1 ? agents[0] : undefined);
  const startTeach = () => (teachTo ? v.host.teach(c.id, teachTo.id) : setPickTeach(true));
  const taught = teacher ? { input: (i: ScreenInput) => v.screen.current && teachSink.current?.input(i), typing: () => teachSink.current?.typing(), press: () => teachSink.current?.press() } : undefined;

  return (
    <div className="flex-1 min-h-0 flex flex-col safe-top safe-bottom">
      {teacher ? (
        <TeachBar agent={teacher} computer={c} screen={v.screen} />
      ) : (
        <ComputerBar
          viewer={viewer}
          face={24}
          heading
          float={float}
          full={{ label: "Full screen", onSelect: () => openFull({ computerId: c.id, agentId: agent?.id ?? null }) }}
          teach={teachOn && v.control.can && v.state.shows && agents.length > 0 ? startTeach : undefined}
          lead={
            // on a phone the computer's own page is the one above; on a desktop that's only a pop-up, so it's the chat
            <BackButton fallback={!phone ? HOME : own ? { view: "computers", computerId: null, deviceId: own.id } : { view: "computers", computerId: c.id }} className="cv-round">
              <ChevronLeft size={18} />
            </BackButton>
          }
        />
      )}
      <BarNote viewer={v} />
      {c.kind === "device" && c.status === "error" && c.statusText && <p className="shrink-0 mx-3 mb-2 text-sm text-bad">{c.statusText}</p>}

      {/* the panels and Keys sit beside the screen (not inside its keyboard capture), so local copy and paste in them stays local */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {c.kind !== "device" && c.status === "error" ? (
          // why it didn't start, with the device's own words under Details
          <div className="cv-area cv-dark flex-1">
            <StartProblem computer={c} className="w-full max-w-md px-4" />
          </div>
        ) : (
          <ComputerScreen viewer={v} className="flex-1" clickTakes taught={taught} />
        )}
        <SidePanel viewer={v} />
      </div>

      {ownScreens && up && on.length > 0 && <ScreenStrip computer={c} agents={on} current={screenOf ?? null} />}

      {!teacher && <KeysRow viewer={v} />}

      {pickTeach && (
        <Modal title="Who should learn it?" onClose={() => setPickTeach(false)}>
          <div className="space-y-1 text-sm">
            {agents.map((a) => (
              <button key={a.id} onClick={() => (setPickTeach(false), go({ view: "computers", computerId: c.id, teach: a.id }))} className="w-full flex items-center gap-2 rounded-xl px-2 py-2 hover:bg-hover text-left">
                <AgentAvatar agent={a} size={28} badge={false} />
                <span className="flex-1">{a.name}</span>
                <ChevronRight size={14} className="text-faint" />
              </button>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}

/**
 * The shared computer's screens side by side: the shared one, then each agent's own. A screen that
 * isn't up says so instead of being started for a picture; picking it opens it live.
 */
function ScreenStrip({ computer: c, agents, current }: { computer: ComputerInfo; agents: Agent[]; current: string | null }) {
  const tiles: { id: string | null; name: string; agent?: Agent }[] = [{ id: null, name: "Shared" }, ...agents.map((a) => ({ id: a.id, name: a.name, agent: a }))];
  return (
    <nav aria-label="Screens" data-testid="screen-strip" className="shrink-0 flex gap-2 overflow-x-auto px-2 md:px-3 py-2 border-t border-line bg-panel">
      {tiles.map((t) => {
        const selected = t.id === current;
        const working = !!t.id && c.activity?.agentId === t.id && Date.now() - Date.parse(c.activity.at) < 15_000;
        return (
          <a
            key={t.id ?? "shared"}
            href={watchHref(c.id, t.id)}
            // flipping through the screens isn't going somewhere: Back leaves the computer, whichever is showing
            onClick={(e) => {
              if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              flipTo(watchHref(c.id, t.id));
            }}
            aria-current={selected ? "page" : undefined}
            className={cx("group shrink-0 w-32 rounded-[10px] p-1 transition-colors", selected ? "bg-hover ring-2 ring-accent" : "hover:bg-hover")}
          >
            {t.id && !c.screens?.includes(t.id) ? (
              <span className="grid aspect-[16/10] place-items-center rounded-[7px] bg-black text-[11px] text-white/50">Idle</span>
            ) : (
              <ScreenThumb computer={c} agentId={t.id ?? undefined} refreshMs={4000} quiet className="rounded-[7px]!" />
            )}
            <span className="mt-1 flex items-center gap-1.5 px-0.5 text-[12px] leading-4">
              {t.agent ? <AgentAvatar agent={t.agent} size={14} badge={false} /> : <Monitor size={13} className="text-muted" aria-hidden />}
              <span className={cx("truncate", selected ? "font-medium text-ink" : "text-muted")}>{t.name}</span>
              {working && <span className="ml-auto size-1.5 shrink-0 rounded-full bg-st-working m-wait" aria-label="working" />}
            </span>
          </a>
        );
      })}
    </nav>
  );
}

// in a file of its own, so a chat that shows the card doesn't bring this whole page with it
export { ComputerMini } from "./ComputerMini.tsx";
