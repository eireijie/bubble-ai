import { Braces, KeyRound, StickyNote } from "lucide-react";
import type { Agent, VaultItemType } from "@bubble-ai/core";
import { KitCard, PillButton, Seg } from "../../components/kit.tsx";
import { AgentAvatar, cx } from "../../components/ui.tsx";
import { href } from "../../router.ts";
import { accessOf, groupsOf, subLabel, usesOf, whenUsed, type Access, type Entry } from "./logic.ts";

/** The drawn parts of the Passwords page. Each takes what it shows, so every state can be drawn alone. */

export const TYPE_ICON: Record<VaultItemType, typeof KeyRound> = { login: KeyRound, credential: Braces, note: StickyNote };

/** The column's list: sign-ins, then keys, then notes, by name. */
export function ItemList({ entries, agents, query, selected, owner = true }: { entries: Entry[]; agents: Agent[]; query: string; selected: string | null; owner?: boolean }) {
  const shown = groupsOf(entries, query).flatMap((g) => g.items);
  if (!shown.length) return <p className="px-3 py-2 text-sm text-muted">Nothing matches</p>;
  return (
    <ul className="flex flex-col gap-[3px]">
      {shown.map((e) => {
        const Icon = TYPE_ICON[e.type];
        const on = e.id === selected;
        return (
          <li key={e.ref}>
            <a href={href({ view: "passwords", itemId: e.id })} aria-current={on ? "true" : undefined} className={cx("pw-row", on && "is-on")}>
              <Icon size={17} strokeWidth={1.8} className="shrink-0 text-muted" aria-hidden />
              <span className="min-w-0">
                <span className="block truncate text-[14px] font-semibold leading-[19px] max-md:text-[16px] max-md:leading-[22px]">{e.name}</span>
                <span className="block truncate text-[12.5px] leading-[17px] text-faint max-md:text-[13.5px]">{subLabel(e, agents, owner)}</span>
              </span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/** One line of an item's card: what it is, what it says, and the one button that changes it. */
export function FieldRow({ label, children, action }: { label: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex min-h-[52px] items-center gap-3.5 py-1.5 pl-4 pr-3 text-[14px] leading-[19px] max-md:text-[15px]">
      <dt className="w-24 shrink-0 text-[13.5px] text-muted max-md:w-[88px]">{label}</dt>
      <dd className="min-w-0 flex-1 break-words">{children}</dd>
      {action}
    </div>
  );
}

/** A saved secret: dots, never the value (the hub doesn't send it). */
export function Dots() {
  return (
    <>
      <span aria-hidden className="tracking-[3px]">
        ••••••••••
      </span>
      <span className="sr-only">Saved, hidden</span>
    </>
  );
}

export function ItemFields({ entry: e, canChange, onAddCode }: { entry: Entry; canChange: boolean; onAddCode: () => void }) {
  const mine = canChange && e.source === "vault";
  const none = <span className="text-muted">None</span>;
  return (
    <dl className="kit-card">
      {e.type === "login" && (
        <>
          <FieldRow label="Site">{e.site}</FieldRow>
          <FieldRow label="Username">{e.username || none}</FieldRow>
          <FieldRow label="Password">
            <Dots />
          </FieldRow>
          {/* 1Password doesn't say in advance whether a login has a code */}
          {e.source === "vault" && (
            <FieldRow
              label="Login code"
              action={
                !e.hasTotp && mine ? (
                  <PillButton aria-label="Add the login code" onClick={onAddCode}>
                    Add
                  </PillButton>
                ) : null
              }
            >
              {e.hasTotp ? "Filled in for you" : mine ? <span className="text-muted">The 6 digits it asks for after your password</span> : none}
            </FieldRow>
          )}
        </>
      )}
      {e.type === "credential" && (
        <>
          <FieldRow label="Used with">{e.hosts.length ? e.hosts.join(", ") : <span className="text-muted">Commands only</span>}</FieldRow>
          {e.keys.map((k) => (
            <FieldRow key={k} label={k}>
              <Dots />
            </FieldRow>
          ))}
        </>
      )}
      {e.type === "note" && (
        <FieldRow label="Note">
          <Dots />
        </FieldRow>
      )}
    </dl>
  );
}

const CHOICES = [
  ["always", "Always"],
  ["ask", "Ask me"],
  ["no", "No"],
] as const satisfies readonly (readonly [Access, string])[];

/** Who can use it: Always, Ask me or No for each agent. Members read the same as words. */
export function AccessList({ entry: e, agents, canChange, busy, onSet }: { entry: Entry; agents: Agent[]; canChange: boolean; busy: string | null; onSet: (agentId: string, next: Access) => void }) {
  if (!agents.length) return <p className="px-1 text-sm text-muted">No agents yet</p>;
  return (
    <KitCard as="ul">
      {agents.map((a) => {
        const now = accessOf(e, a.id);
        return (
          <li key={a.id} className="flex min-h-[54px] flex-wrap items-center gap-x-3 gap-y-1 py-[9px] pl-3.5 pr-2.5 max-md:pb-3">
            <AgentAvatar agent={a} size={26} interactive={false} />
            <span className="min-w-0 flex-1 truncate text-[14px] max-md:text-[16px]">{a.name}</span>
            {canChange ? (
              <span className="shrink-0 max-md:basis-full [&>.kit-seg]:max-md:flex [&_button]:max-md:flex-1">
                <Seg label={`Can ${a.name} use it`} value={now} options={CHOICES} disabled={busy === a.id} onChange={(next) => onSet(a.id, next)} />
              </span>
            ) : (
              <span className="shrink-0 pr-1.5 text-[13.5px] text-muted">{CHOICES.find(([v]) => v === now)![1]}</span>
            )}
          </li>
        );
      })}
    </KitCard>
  );
}

/** Who used it, newest first (the owner's to read). */
export function UseList({ history, entry, agents, time }: { history: Parameters<typeof usesOf>[0] | null; entry: Entry; agents: Agent[]; time: (d: Date) => string }) {
  if (history === null)
    return (
      <p role="status" className="text-sm text-faint">
        Loading…
      </p>
    );
  const uses = usesOf(history, entry, agents);
  if (!uses.length) return <p className="text-sm text-muted">Not used yet</p>;
  return (
    <ul className="kit-card max-h-[50vh] overflow-y-auto">
      {uses.map((use) => {
        const agent = agents.find((a) => a.id === use.agentId);
        return (
          <li key={use.id} className="flex min-h-[50px] items-center gap-3 px-3.5 py-2 text-[13.5px]">
            {agent ? <AgentAvatar agent={agent} size={22} interactive={false} /> : <span className="w-[22px] shrink-0" />}
            <span className="min-w-0 flex-1 break-words">{use.text}</span>
            <time dateTime={use.at} className="shrink-0 text-[12.5px] text-faint">
              {whenUsed(use.at, time)}
            </time>
          </li>
        );
      })}
    </ul>
  );
}

/** At the foot of the list once 1Password is connected: how it's doing. Connecting it is in the + menu. */
export function SourceLine({ source, problem, connectedBy, owner, onConnect, onDisconnect }: { source: { label: string } | null; problem: string | null; connectedBy: string | null; owner: boolean; onConnect: () => void; onDisconnect: () => void }) {
  if (!source) return null;
  const link = "rounded-[6px] font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60 max-md:min-h-11";
  return (
    <div className="shrink-0 px-3 pt-2 text-[13px] text-muted">
      <div className="flex items-center gap-3">
        <span className={cx("min-w-0 flex-1 truncate", problem && "text-bad")} title={connectedBy ? `Connected by ${connectedBy}` : undefined}>
          {problem ? `${source.label} isn't answering` : `${source.label} connected`}
          {connectedBy && <span className="sr-only">, by {connectedBy}</span>}
        </span>
        {owner && problem && (
          <button type="button" onClick={onConnect} className={cx(link, "text-ink")}>
            New token
          </button>
        )}
        {owner && (
          <button type="button" onClick={onDisconnect} className={cx(link, "hover:text-ink")}>
            Disconnect
          </button>
        )}
      </div>
      {problem && <p className="mt-1 break-words text-[12px] text-faint">{problem}</p>}
    </div>
  );
}
