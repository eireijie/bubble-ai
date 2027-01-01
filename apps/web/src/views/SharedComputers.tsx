import { useCallback, useEffect, useState } from "react";
import { DEVICE_KINDS } from "@bubble-ai/core";
import { Loader2, MoreHorizontal, Monitor, Plus } from "lucide-react";
import { api } from "../api.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { href } from "../router.ts";
import { useComputerModeStore } from "../computerMode.ts";
import { Button, Field, Input, Menu, Modal, cx } from "../components/ui.tsx";
import { RoleIcon, roleLabel, roleOf, type NodeInfo } from "./deviceBits.tsx";

interface SharedList {
  computers: ComputerInfo[];
  defaultId: string | null;
}

/** The workspace's shared computers and which one is the default (GET /api/computers/shared), looked up again whenever `tick` changes. */
export function useSharedComputers(tick?: unknown): [SharedList | null, () => Promise<void>] {
  const [list, setList] = useState<SharedList | null>(null);
  const load = useCallback(() => api<SharedList>("GET", "/api/computers/shared").then(setList, () => setList({ computers: [], defaultId: null })), []);
  useEffect(() => {
    void load();
  }, [load, tick]);
  return [list, load];
}

/** "Shared computer 2": the first number nobody has used. */
export function nextSharedName(existing: { name: string }[]): string {
  const taken = new Set(existing.map((c) => c.name.toLowerCase()));
  for (let n = existing.length + 1; ; n++) {
    const name = n === 1 ? "Shared computer" : `Shared computer ${n}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

export interface HostChoice {
  device: NodeInfo;
  /** why it can't host a shared computer; null when it can */
  reason: string | null;
}

/**
 * Every device as a place for a shared computer, checked as the hub checks it (vmHostProblem): its role
 * must host computers, it must be yours or shared by its owner, and it must be able to run VMs. The
 * ones you can't pick stay listed, disabled, and say why.
 */
export function hostChoices(devices: NodeInfo[]): HostChoice[] {
  return devices.map((device) => {
    if (!DEVICE_KINDS[roleOf(device)].hostsComputers) return { device, reason: "Thin devices can't host computers." };
    if (!device.mine && !device.shared) return { device, reason: `${device.ownerName ?? "Its owner"} hasn't shared it.` };
    const vm = device.capabilities?.vm;
    if (!vm) return { device, reason: "Can't run VMs yet." };
    if (!vm.ok) return { device, reason: vm.detail || "Can't run VMs yet." };
    return { device, reason: null };
  });
}

/** The device New shared computer starts on: the first one that can host, online ones first. */
export function defaultHost(choices: HostChoice[]): string {
  const ok = choices.filter((c) => !c.reason);
  return (ok.find((c) => c.device.online) ?? ok[0])?.device.id ?? "";
}

/** A small sheet: name it, pick the device it lives on, Create. The hub's 409 shows under the fields. */
export function NewSharedComputer({ devices, existing, onClose, onCreated }: { devices: NodeInfo[]; existing: { name: string }[]; onClose: () => void; onCreated: () => void }) {
  const choices = hostChoices(devices);
  const [name, setName] = useState(nextSharedName(existing));
  const [nodeId, setNodeId] = useState(defaultHost(choices));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("POST", "/api/computers/shared/new", { name: name.trim(), ...(nodeId ? { nodeId } : {}) });
      await useStore.getState().refreshComputers();
      onCreated();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="New shared computer" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && !busy) void create();
        }}
      >
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
        </Field>
        <Field label="Device">
          <select aria-label="Device" value={nodeId} onChange={(e) => setNodeId(e.target.value)} className="h-9 w-full rounded-lg border border-line bg-panel px-2 text-sm max-sm:h-11">
            {choices.map(({ device, reason }) => (
              <option key={device.id} value={device.id} disabled={!!reason} title={reason ?? undefined}>
                {device.name} · {roleLabel(device)}
                {reason ? ` (${reason})` : ""}
              </option>
            ))}
          </select>
        </Field>
        {error && (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!name.trim() || busy}>
            {busy && <Loader2 size={15} className="animate-spin" />} Create
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Make one shared computer the default. */
export async function makeDefault(id: string): Promise<void> {
  const r = await api<{ sharedComputerId?: string | null }>("PUT", "/api/settings/computers", { defaultSharedId: id });
  useComputerModeStore.setState({ sharedComputerId: r?.sharedComputerId ?? id });
}

/** One bordered list of the shared computers; the default says so, an owner can make another the default or add one. */
export function SharedComputersList({ list, nodes, owner, reload }: { list: SharedList; nodes: NodeInfo[] | null; owner: boolean; reload: () => Promise<void> }) {
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!list.computers.length && !owner) return null;
  const host = (c: ComputerInfo) => nodes?.find((n) => n.id === c.nodeId);
  return (
    <section aria-label="Shared computers" className="space-y-2">
      <div className="flex items-center gap-2 px-0.5">
        <h2 className="min-w-0 flex-1 text-xs font-medium text-muted">Shared computers</h2>
        {owner && (
          <button type="button" onClick={() => setAdding(true)} aria-label="New shared computer" className="flex h-7 items-center gap-1 rounded-[8px] px-2 text-xs font-medium text-muted hover:bg-hover hover:text-ink max-sm:-my-2 max-sm:h-11 max-sm:min-w-11 max-sm:justify-center">
            <Plus size={14} strokeWidth={1.8} aria-hidden />
            New
          </button>
        )}
      </div>
      {list.computers.length > 0 && (
        <div className="divide-y divide-line overflow-hidden rounded-[12px] border border-line">
          {list.computers.map((c) => {
            const isDefault = c.id === list.defaultId;
            const on = host(c);
            return (
              <div key={c.id} className="flex min-h-[46px] items-center gap-3 px-3.5 text-[14px]">
                <a href={href({ view: "computers", computerId: c.id })} className="flex min-w-0 flex-1 items-center gap-3 py-2 hover:underline">
                  <Monitor size={16} strokeWidth={1.7} className="shrink-0 text-muted" aria-hidden />
                  <span className="min-w-0 truncate font-medium">{c.name}</span>
                  {isDefault && <span className="shrink-0 text-xs text-muted">Default</span>}
                  {on && <span className="ml-auto flex shrink-0 items-center gap-1.5 text-[13px] text-muted max-sm:hidden">
                    <RoleIcon kind={roleOf(on)} size={14} />
                    {on.name}
                  </span>}
                </a>
                {owner && !isDefault && (
                  <Menu
                    align="right"
                    trigger={(_open, toggle) => (
                      <button type="button" onClick={toggle} aria-label={`More for ${c.name}`} className={cx("grid size-8 place-items-center rounded-[8px] text-muted hover:bg-hover hover:text-ink max-sm:-mr-2 max-sm:size-11")}>
                        <MoreHorizontal size={16} />
                      </button>
                    )}
                    items={[
                      {
                        label: "Make default",
                        onSelect: () => {
                          setError(null);
                          makeDefault(c.id).then(reload, (e) => setError((e as Error).message));
                        },
                      },
                    ]}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
      {error && (
        <p role="alert" className="px-0.5 text-[13px] text-bad">
          {error}
        </p>
      )}
      {adding && <NewSharedComputer devices={nodes ?? []} existing={list.computers} onClose={() => setAdding(false)} onCreated={() => void reload()} />}
    </section>
  );
}

/** The Computers page's shared section: loads the list and shows it. */
export function SharedComputers({ nodes }: { nodes: NodeInfo[] | null }) {
  const owner = useStore((s) => s.me?.role === "owner");
  const computers = useStore((s) => s.computers);
  const [list, reload] = useSharedComputers(computers);
  if (!list) return null;
  return <SharedComputersList list={list} nodes={nodes} owner={owner} reload={reload} />;
}
