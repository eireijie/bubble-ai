import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Building2, Check, Cpu, KeyRound, Laptop, Pencil, Plus, Server, TabletSmartphone, User, Users, type LucideIcon } from "lucide-react";
import { DEVICE_KINDS, appleAgentAllowed, type DeviceKind, type AccessRule, type Agent, type AppleView, type Connector, type Skill, type VaultGrant } from "@bubble-ai/core";
import { api, observeEvents } from "../api.ts";
import { useFeature } from "../features.ts";
import { AppleLogo } from "../components/AppleParts.tsx";
import { KitCard, KitRow, Label, Switch } from "../components/kit.tsx";
import { useStore, useTeams } from "../store.ts";
import { ConfirmDialog } from "../components/InboxParts.tsx";
import { go, href } from "../router.ts";
import { LEVEL_LABEL, pathLabel, subjectLabel } from "../components/AccessDialog.tsx";
import { whoCanAsk, type DeviceInfo } from "../devices.ts";
import { cx } from "../components/ui.tsx";
import { OtherWorkspaces } from "./AgentWorkspaces.tsx";
import "./agent-settings.css";

// --- Rows -----------------------------------------------------------------------

/** A soft card of rows, as every page of the app draws them (kit.css). */
export const CARD = "kit-card";
/** A small picker at the end of a row. */
export const SELECT = "as-select";
/** Every row's icon. */
export const ICON = { size: 18, strokeWidth: 1.8, "aria-hidden": true } as const;

/** A quiet label over what it names. */
export function Group({ label, end, children }: { label?: string; /** a word at the label's right end */ end?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={label} className="as-group">
      {label && (
        <div className="as-group-head">
          <Label as="h3">{label}</Label>
          {end}
        </div>
      )}
      {children}
    </section>
  );
}

/** The line that says a change didn't save, or why something isn't there. */
export function Problem({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  return (
    <p role="alert" className="as-note text-bad">
      {text}
    </p>
  );
}

/**
 * One setting on one line: its name, its value or control at the end. With `to` or `onClick` the
 * whole row opens something (a chevron shows it); a state that needs fixing is in the warning colour.
 */
export function Line({ label, sub, value, warn, to, onClick, icon, children }: { label: ReactNode; sub?: ReactNode; value?: ReactNode; warn?: boolean; to?: string; onClick?: () => void; icon?: ReactNode; children?: ReactNode }) {
  return <KitRow icon={icon} label={warn ? <span className="text-st-needs">{label}</span> : label} sub={sub} value={value === "" || value === null ? undefined : value} href={to} onClick={onClick} end={children ? <span className="as-end">{children}</span> : undefined} />;
}

/** Something to do, said in words alone, as on a person's card in Messages: Share, Remove. */
export function TextRow({ bad = false, onClick, children }: { bad?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={cx("kit-row is-press text-[14px] max-md:text-[16px]", bad ? "text-bad!" : "text-wisp-strong!")}>
      {children}
    </button>
  );
}

/** The design guide's role icons: Server, Compute, Personal, Thin. */
export const KIND_ICON: Record<DeviceKind, LucideIcon> = { server: Server, compute: Cpu, personal: Laptop, thin: TabletSmartphone };

/** A device's role icon (a laptop when its role isn't known). */
export function KindIcon({ kind, size = 16 }: { kind?: DeviceKind | null; size?: number }) {
  const Icon = KIND_ICON[kind ?? "personal"] ?? Laptop;
  return <Icon size={size} strokeWidth={1.8} aria-hidden />;
}

/** Can agents run on this device? Thin ones can't, so no picker offers them. */
export const hostsAgents = (d: { effectiveKind?: DeviceKind | null }) => DEVICE_KINDS[d.effectiveKind ?? "personal"]?.hostsAgents !== false;

/** On or off, as every page draws it. */
export const Toggle = Switch;

/** One of a list, picked with a tap: the check says which. One that can't be picked says why in its second line. */
export function PickRow({ on, label, sub, tone, icon, busy, disabled, onPick, expanded }: { on: boolean; label: ReactNode; sub?: ReactNode; tone?: "needs"; icon?: ReactNode; busy?: boolean; disabled?: boolean; onPick?: () => void; /** it opens how to turn it on instead of being picked */ expanded?: boolean }) {
  return (
    <button type="button" {...(expanded === undefined ? { role: "radio", "aria-checked": on } : { "aria-expanded": expanded })} aria-busy={busy || undefined} disabled={disabled} onClick={onPick} className={cx("kit-row is-press", expanded !== undefined && "as-blocked")}>
      {icon && <span className="kit-row-icon">{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] leading-5 max-md:text-[16px] max-md:leading-6">
          {label}
          {on && expanded !== undefined && <span className="sr-only"> (picked)</span>}
        </span>
        {sub && <span className={cx("block text-[12.5px] leading-[17px] max-md:text-[13.5px]", tone === "needs" ? "text-st-needs" : "text-faint")}>{sub}</span>}
      </span>
      <Check size={17} strokeWidth={2} className={cx("shrink-0", !on && "invisible")} aria-hidden />
    </button>
  );
}

/**
 * Text edited where it stands: it saves when you leave the field or press Enter; Escape puts it back. A save that fails puts it back too.
 * By default it looks like a field you can tell is editable: a hairline border and a pencil at the end; while typing the border
 * darkens and the pencil hides. `look="well"` is the soft box at a row's end; "bare" a plain line for spots that already sit in a box.
 */
export function InPlace({ value, onSave, label, placeholder, maxLength, className, look = "field" }: { value: string; onSave: (v: string) => Promise<unknown>; label: string; placeholder?: string; maxLength?: number; className?: string; look?: "field" | "bare" | "well" }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const save = async () => {
    const v = draft.trim();
    if (v === value) return setDraft(value);
    try {
      await onSave(v);
    } catch {
      setDraft(value);
    }
  };
  const input = (
    <input
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => void save()}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setDraft(value);
      }}
      aria-label={label}
      placeholder={placeholder}
      maxLength={maxLength}
      className={
        look === "well"
          ? cx("as-well", className)
          : look === "bare"
          ? cx("min-w-0 rounded-md bg-transparent px-1.5 outline-none placeholder:text-faint hover:bg-hover focus:bg-hover", className)
          : cx(className, "h-12! w-full min-w-0 flex-1 rounded-[12px] bg-transparent! pl-3.5! pr-10! text-[16px]! outline-none placeholder:text-faint")
      }
    />
  );
  if (look !== "field") return input;
  return (
    <span data-inplace-field className="group/ip relative flex w-full min-w-0 items-center rounded-[12px] bg-card shadow-[inset_0_0_0_1px_var(--line)] focus-within:shadow-[inset_0_0_0_1.5px_var(--ink)]">
      {input}
      <Pencil size={16} strokeWidth={1.8} aria-hidden className="pointer-events-none absolute right-3.5 text-muted group-focus-within/ip:hidden" />
    </span>
  );
}

/** Its @handle, edited in place. Only a free handle with a letter a to z is saved. */
export function HandleLine({ agent, icon, canEdit = true }: { agent: Agent; icon?: ReactNode; canEdit?: boolean }) {
  const agents = useStore((s) => s.agents);
  const refreshAgents = useStore((s) => s.refreshAgents);
  const [handle, setHandle] = useState(agent.handle);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setHandle(agent.handle), [agent.handle]);
  const clean = handle.trim().toLowerCase();
  const badHandle = !/^[a-z][a-z0-9-]{0,31}$/.test(clean);
  const taken = clean !== agent.handle && agents.some((a) => a.handle === clean);
  const save = async () => {
    if (clean === agent.handle) return setHandle(agent.handle);
    if (badHandle || taken) return;
    setError(null);
    try {
      await api("PATCH", `/api/agents/${agent.id}`, { handle: clean });
      await refreshAgents();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const problem = taken ? `@${clean} is taken` : badHandle ? "Start with a letter a to z" : error;
  if (!canEdit) return <Line icon={icon} label="Handle" value={`@${agent.handle}`} />;
  return (
    <Line icon={icon} label="Handle" sub={problem ? <span className="text-bad">{problem}</span> : undefined}>
      <span className="as-field">
        <span className="text-faint" aria-hidden>
          @
        </span>
        <input
          value={handle}
          onChange={(e) => setHandle(e.target.value.replace(/^@/, ""))}
          onBlur={() => void save()}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") setHandle(agent.handle);
          }}
          aria-label="Handle"
          aria-invalid={badHandle || taken}
        />
      </span>
    </Line>
  );
}

// --- Can use ----------------------------------------------------------------------

interface Usable {
  id: string;
  name: string;
  agentIds: string[];
  allAgents?: boolean;
  kind: "skills" | "connectors";
}

/** How many saved sign-ins and keys it may use (null: not known, or none of the person's business). */
function useSignIns(agentId: string, may: boolean): number | null {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    if (!may) return;
    let live = true;
    // a one-time yes that ran out doesn't count
    const mine = (x: { grants: VaultGrant[] }) => x.grants.some((g) => g.agentId === agentId && (!g.until || Date.parse(g.until) > Date.now()));
    api<{ items?: { grants: VaultGrant[] }[]; logins?: { grants: VaultGrant[] }[] }>("GET", "/api/vault/items").then((r) => live && setN([...(r.items ?? []), ...(r.logins ?? [])].filter(mine).length), () => {});
    return () => {
      live = false;
    };
  }, [agentId, may]);
  return n;
}

/** Apps and skills: what it can use, and which of your saved passwords. */
export function AppsPage({ agent, canEdit }: { agent: Agent; canEdit: boolean }) {
  const guest = useStore((s) => s.me?.role === "guest");
  const signIns = useSignIns(agent.id, !guest);
  return (
    <>
      <CanUse agent={agent} canEdit={canEdit} />
      {!guest && (
        <Group>
          <KitCard>
            <Line icon={<KeyRound {...ICON} />} label="Passwords it may use" value={signIns || undefined} to={href({ view: "passwords", itemId: null })} />
          </KitCard>
        </Group>
      )}
    </>
  );
}

/** Apps, then skills, a switch each, the ones it has first; Add opens the marketplace for this agent alone. */
function CanUse({ agent, canEdit = true }: { agent: Agent; canEdit?: boolean }) {
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [apps, setApps] = useState<Connector[] | null>(null);
  const skillsVersion = useStore((s) => s.skillsVersion);
  const [local, setLocal] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Skill[]>("GET", "/api/skills").then(setSkills, () => setSkills([]));
    api<Connector[]>("GET", "/api/connectors").then(setApps, () => setApps([]));
  }, [agent.id, skillsVersion]);
  // what it already has comes first, as the hub last said (a flip here doesn't reorder the list under the pointer)
  const has = (i: { agentIds: string[]; allAgents?: boolean }) => !!i.allAgents || i.agentIds.includes(agent.id);
  const sorted = <T extends { agentIds: string[]; allAgents?: boolean }>(items: T[], kind: Usable["kind"]) => [...items].sort((a, b) => Number(has(b)) - Number(has(a))).map((i) => ({ ...i, kind }) as T & Usable);
  const appRows = useMemo(() => sorted(apps ?? [], "connectors"), [apps, agent.id]);
  const skillRows = useMemo(() => sorted(skills ?? [], "skills"), [skills, agent.id]);
  if (!skills || !apps) return <p role="status" className="sr-only">Loading</p>;
  // an empty list means no agent has it yet, not every agent
  const isOn = (i: Usable) => local[`${i.kind}:${i.id}`] ?? i.agentIds.includes(agent.id);
  const flip = async (i: Usable, on: boolean) => {
    const key = `${i.kind}:${i.id}`;
    setError(null);
    setLocal((l) => ({ ...l, [key]: on }));
    try {
      await api(on ? "PUT" : "DELETE", `/api/${i.kind}/${i.id}/agents/${agent.id}`);
    } catch (e) {
      setLocal((l) => ({ ...l, [key]: !on }));
      setError((e as Error).message);
    }
  };
  const row = (i: Usable) => {
    // on for all agents: set where the item is, not per agent
    if (i.allAgents) return <Line key={`${i.kind}:${i.id}`} label={i.name} value="On for every agent" />;
    if (!canEdit) return <Line key={`${i.kind}:${i.id}`} label={i.name} value={isOn(i) ? "On" : "Off"} />;
    return (
      <Line key={`${i.kind}:${i.id}`} label={i.name}>
        <Toggle label={`${i.name} for ${agent.name}`} on={isOn(i)} onChange={(v) => void flip(i, v)} />
      </Line>
    );
  };
  return (
    <>
      <Group>
        <KitCard>
          <AppleForAgent agent={agent} />
        </KitCard>
      </Group>
      {appRows.length > 0 && (
        <Group label="Apps">
          <KitCard>{appRows.map(row)}</KitCard>
        </Group>
      )}
      {skillRows.length > 0 && (
        <Group label="Skills">
          <KitCard>{skillRows.map(row)}</KitCard>
        </Group>
      )}
      {canEdit && (
        <Group>
          <KitCard>
            <Line label="Add an app or skill" icon={<Plus {...ICON} />} to={href({ view: "marketplace", forAgent: agent.id })} />
          </KitCard>
        </Group>
      )}
      <Problem text={error} />
    </>
  );
}

/**
 * Apple, once it's added: every agent has it unless switched off here (the Marketplace's Apple page
 * says "All but …" and links to this row). Owners flip it; it's one set of Mac permissions for everyone.
 */
function AppleForAgent({ agent }: { agent: Agent }) {
  const added = useFeature("apple");
  const owner = useStore((s) => s.me?.role) === "owner";
  const [view, setView] = useState<AppleView | null>(null);
  const [error, setError] = useState<string | null>(null);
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
  if (!added || !view) return null;
  const on = appleAgentAllowed(view.settings, agent.id);
  const flip = async (next: boolean) => {
    setError(null);
    try {
      setView(await api<AppleView>(next ? "PUT" : "DELETE", `/api/apple/agents/${agent.id}`));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const about = { icon: <AppleLogo size={18} />, label: "Apple", sub: error ? <span className="text-bad">{error}</span> : "iMessage, Contacts, Calendar, Reminders, Location" };
  if (!owner) return <Line {...about} value={on ? "On" : "Off"} />;
  return (
    <Line {...about}>
      <Toggle label={`Apple for ${agent.name}`} on={on} onChange={(v) => void flip(v)} />
    </Line>
  );
}

// --- Knows --------------------------------------------------------------------------

/** Which memory folders and notes it can use and through what, and who its own folder is shared with (Memory). */
export function NotesAccess({ agent }: { agent: Agent }) {
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  const [memory, setMemory] = useState<{ rules: AccessRule[]; sharedOut: AccessRule[] } | null>(null);
  useEffect(() => {
    api<{ rules: AccessRule[]; sharedOut: AccessRule[] }>("GET", `/api/access/agents/${agent.id}`).then(setMemory, () => setMemory({ rules: [], sharedOut: [] }));
  }, [agent.id]);
  if (!memory) return null;
  const where = (r: AccessRule) => (r.path === `agents/${agent.id}` ? "Its own notes" : pathLabel(r.path, agents, members) || "All memory");
  const how = (r: AccessRule) => [r.subject.kind === "agent" ? null : `Through ${subjectLabel(r.subject, agents, members)}`, r.createdBy?.kind === "agent" ? `Shared by ${subjectLabel({ kind: "agent", id: r.createdBy.id }, agents, members)}` : null, r.startup ? "Always loaded" : null].filter(Boolean).join(" \u00b7 ") || undefined;
  const rules = [...memory.rules].sort((a, b) => a.path.toLowerCase().localeCompare(b.path.toLowerCase()));
  return (
    <>
      {rules.length > 0 && (
        <Group label="What it can read">
          <KitCard>
            {rules.map((r) => (
              <Line key={`${r.path}|${r.subject.kind}|${r.id ?? "default"}`} label={where(r)} sub={how(r)} value={LEVEL_LABEL[r.level]} />
            ))}
          </KitCard>
        </Group>
      )}
      <Group label="Who can read its folder">
        <KitCard>
          {memory.sharedOut.length ? memory.sharedOut.map((r) => <Line key={`${r.path}|${subjectLabel(r.subject, agents, members)}`} label={subjectLabel(r.subject, agents, members)} sub={where(r) === "Its own notes" ? undefined : where(r)} value={LEVEL_LABEL[r.level]} />) : <Line label="No one else" />}
        </KitCard>
      </Group>
    </>
  );
}

// --- Who can ask it ---------------------------------------------------------------

/** "Only you", "Anyone", or the people picked: whose messages wake it. */
export function whoWord(agent: Agent, device: DeviceInfo | undefined, me: { id: string; role: string } | null, members: { id: string; name: string }[]): string {
  const respond = whoCanAsk(agent, device);
  if (respond === "anyone") return "Anyone";
  const mine = agent.settings.createdBy ? agent.settings.createdBy === me?.id : me?.role === "owner";
  if (respond === "me") return mine ? "Only you" : "Only its creator";
  const picked = (agent.settings.respondPeople ?? []).map((id) => members.find((m) => m.id === id)?.name).filter(Boolean);
  return picked.length ? `${mine ? "You, " : ""}${picked.join(", ")}` : "People you pick";
}

/** Who it answers: you, anyone or people you pick; then the teams it's on and the other workspaces it was let into. */
export function AccessPanel({ agent, device, canEdit = true }: { agent: Agent; device: DeviceInfo | undefined; canEdit?: boolean }) {
  const refreshAgents = useStore((s) => s.refreshAgents);
  const members = useStore((s) => s.members);
  const me = useStore((s) => s.me);
  const teams = useTeams();
  const [error, setError] = useState<string | null>(null);
  const respond = whoCanAsk(agent, device);
  // on someone else's private device only they can open it up, whatever was picked here
  const locked = !!device && !device.mine && !device.shared && !agent.settings.anyoneCanAsk && respond === "me" && !(agent.settings.runIn === "computer" && agent.computerId);
  const picked = agent.settings.respondPeople ?? [];
  const save = async (settings: { respondTo?: "me" | "anyone" | "people"; respondPeople?: string[] }) => {
    setError(null);
    try {
      await api("PATCH", `/api/agents/${agent.id}`, { settings });
      await refreshAgents();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const others = members.filter((m) => m.id !== me?.user.id);
  const options: ["me" | "anyone" | "people", string, ReactNode][] = [
    ["me", locked ? `Only ${device?.ownerName ?? "its owner"}` : "Only you", <User key="me" {...ICON} />],
    ["anyone", "Anyone", <Building2 key="any" {...ICON} />],
    ["people", "People you pick", <Users key="some" {...ICON} />],
  ];
  const onTeams = teams.filter((t) => t.members.some((m) => m.agentId === agent.id)).map((t) => t.name);
  return (
    <>
      <Group>
        {!canEdit || locked ? (
          <KitCard>
            <Line icon={<User {...ICON} />} label={canEdit ? options[0]![1] : whoWord(agent, device, me ? { id: me.user.id, role: me.role } : null, members)} sub={locked ? `It runs on ${device?.name}` : undefined} />
          </KitCard>
        ) : (
          <div role="radiogroup" aria-label="Who it answers" className={CARD}>
            {options.map(([v, title, icon]) => (
              <PickRow key={v} on={respond === v} label={title} icon={icon} onPick={() => void save({ respondTo: v })} />
            ))}
          </div>
        )}
      </Group>
      {canEdit && !locked && respond === "people" && (
        <Group label="People">
          <KitCard>
            {others.length ? (
              others.map((p) => {
                const on = picked.includes(p.id);
                return (
                  <button key={p.id} type="button" role="checkbox" aria-checked={on} onClick={() => void save({ respondPeople: on ? picked.filter((x) => x !== p.id) : [...picked, p.id] })} className="kit-row is-press">
                    <span className="min-w-0 flex-1 truncate text-[14px] max-md:text-[16px]">{p.name}</span>
                    <span className="shrink-0 text-[13.5px] capitalize text-muted">{p.role}</span>
                    <Check size={17} strokeWidth={2} className={cx("shrink-0", !on && "invisible")} aria-hidden />
                  </button>
                );
              })
            ) : (
              <Line label="Nobody else is here yet" />
            )}
          </KitCard>
        </Group>
      )}
      <Problem text={error} />
      {onTeams.length > 0 && (
        <Group label="Teams">
          <KitCard>
            <Line label={onTeams.join(", ")} />
          </KitCard>
        </Group>
      )}
      <OtherWorkspaces agent={agent} />
    </>
  );
}

// --- Remove -----------------------------------------------------------------------------

/** Removing it: a confirm over the page, with Cancel. */
export function RemoveConfirm({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const refreshAgents = useStore((s) => s.refreshAgents);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("DELETE", `/api/agents/${agent.id}`);
      await refreshAgents();
      go({ view: "agents", agentId: null });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <ConfirmDialog
      title={`Remove ${agent.name}?`}
      body={error ? <span className="text-bad">{error}</span> : "Its notes and personality stay in memory. Its routines and chats stop."}
      confirm={busy ? "Removing…" : "Remove"}
      keep="Cancel"
      danger
      busy={busy}
      onConfirm={() => void remove()}
      onClose={onClose}
    />
  );
}
