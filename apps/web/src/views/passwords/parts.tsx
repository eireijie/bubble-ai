import { useEffect, type RefObject } from "react";
import { Braces, KeyRound, StickyNote } from "lucide-react";
import type { Agent, VaultItemType } from "@bubble-ai/core";
import { AgentAvatar, cx } from "../../components/ui.tsx";
import { href } from "../../router.ts";
import { accessOf, groupsOf, lastUse, promise, subLabel, whenUsed, type Access, type Entry } from "./logic.ts";

/** The drawn parts of the Passwords screen. Each takes what it shows, so every state can be drawn alone. */

export const TYPE_ICON: Record<VaultItemType, typeof KeyRound> = { login: KeyRound, credential: Braces, note: StickyNote };

const icon = { strokeWidth: 1.75, "aria-hidden": true } as const;

export function ItemList({ entries, agents, query, selected, owner = true }: { entries: Entry[]; agents: Agent[]; query: string; selected: string | null; owner?: boolean }) {
  const groups = groupsOf(entries, query);
  if (!groups.length) return <p className="px-3 pt-4 text-sm text-muted">Nothing matches</p>;
  return (
    <>
      {groups.map((g) => (
        <section key={g.type} aria-label={g.title}>
          <h2 className="px-3 pt-3.5 pb-1 text-[12px] font-medium text-faint">{g.title}</h2>
          <ul>
            {g.items.map((e) => {
              const Icon = TYPE_ICON[e.type];
              const on = e.id === selected;
              return (
                <li key={e.ref}>
                  <a
                    href={href({ view: "passwords", itemId: e.id })}
                    aria-current={on ? "true" : undefined}
                    className={cx("flex h-[52px] items-center gap-3 rounded-[10px] px-3 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60", on && "md:bg-side-active md:hover:bg-side-active")}
                  >
                    <Icon size={17} {...icon} className="shrink-0 text-muted" />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium leading-5">{e.name}</span>
                      <span className="block truncate text-[12px] leading-4 text-faint">{subLabel(e, agents, owner)}</span>
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </>
  );
}

/** One line of an item's card: what it is, what it says, and the one button that changes it. */
export function FieldRow({ label, children, action }: { label: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex min-h-11 items-center gap-2 px-3.5 py-1">
      <dt className="w-[120px] shrink-0 text-muted max-md:w-[96px]">{label}</dt>
      <dd className="min-w-0 flex-1 break-words">{children}</dd>
      {action}
    </div>
  );
}

export function RowButton({ children, label, onClick, buttonRef }: { children: string; label: string; onClick: () => void; buttonRef?: RefObject<HTMLButtonElement | null> }) {
  return (
    <button ref={buttonRef} type="button" aria-label={label} onClick={onClick} className="btn btn-secondary btn-sm shrink-0 max-md:h-11">
      {children}
    </button>
  );
}

/** A saved secret: dots, never the value (the hub doesn't send it). */
export function Dots() {
  return (
    <>
      <span aria-hidden className="tracking-[0.08em]">
        ••••••••••••
      </span>
      <span className="sr-only">Saved, hidden</span>
    </>
  );
}

export type Replacing = { what: "password" } | { what: "value"; key: string } | { what: "note" } | { what: "totp" } | { what: "edit" };

export function ItemFields({ entry: e, canChange, onChange }: { entry: Entry; canChange: boolean; onChange: (r: Replacing) => void }) {
  const mine = canChange && e.source === "vault";
  const replace = (r: Replacing, label: string) => (mine ? <RowButton label={label} onClick={() => onChange(r)}>Replace</RowButton> : null);
  return (
    <dl className="divide-y divide-line overflow-hidden rounded-[12px] bg-card">
      {e.type === "login" && (
        <>
          <FieldRow label="Site">{e.site}</FieldRow>
          <FieldRow label="Username">{e.username || <span className="text-faint">None</span>}</FieldRow>
          <FieldRow label="Password" action={replace({ what: "password" }, "Replace password")}>
            <Dots />
          </FieldRow>
          {/* 1Password doesn't say in advance whether a login has a code */}
          {e.source === "vault" && (
            <FieldRow label="Phone code" action={!e.hasTotp && mine ? <RowButton label="Set up the phone code" onClick={() => onChange({ what: "totp" })}>Set up</RowButton> : null}>
              {e.hasTotp ? "Filled in for you" : <span className="text-faint">Not set up</span>}
            </FieldRow>
          )}
        </>
      )}
      {e.type === "credential" && (
        <>
          <FieldRow label="Used with">{e.hosts.length ? e.hosts.join(", ") : <span className="text-faint">Commands only</span>}</FieldRow>
          {e.keys.map((k) => (
            <FieldRow key={k} label={k} action={replace({ what: "value", key: k }, `Replace ${k}`)}>
              <Dots />
            </FieldRow>
          ))}
        </>
      )}
      {e.type === "note" && (
        <FieldRow label="Note" action={replace({ what: "note" }, "Replace note")}>
          <Dots />
        </FieldRow>
      )}
    </dl>
  );
}

const CHOICES: [Access, string][] = [
  ["always", "Always"],
  ["ask", "Ask me"],
  ["no", "No"],
];

/** Who can use it: Always, Ask me or No for each agent. Members read the same as words. */
export function AccessList({ entry: e, agents, canChange, busy, onSet }: { entry: Entry; agents: Agent[]; canChange: boolean; busy: string | null; onSet: (agentId: string, next: Access) => void }) {
  if (!agents.length) return <p className="text-sm text-muted">No agents yet</p>;
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-[12px] bg-card">
      {agents.map((a) => {
        const now = accessOf(e, a.id);
        return (
          <li key={a.id} className="flex min-h-12 flex-wrap items-center gap-x-2.5 gap-y-1 py-1 pl-3.5 pr-2.5">
            <AgentAvatar agent={a} size={26} interactive={false} />
            <span className="min-w-0 flex-1 truncate font-medium">{a.name}</span>
            {canChange ? (
              <span role="group" aria-label={`Can ${a.name} use it`} className="flex shrink-0 rounded-[8px] bg-panel p-0.5 max-md:basis-full">
                {CHOICES.map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={now === value}
                    disabled={busy === a.id}
                    onClick={() => onSet(a.id, value)}
                    className={cx("h-7 rounded-[6px] px-[11px] text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/60 max-md:h-11 max-md:flex-1", now === value ? "bg-side-active text-ink" : "text-muted hover:text-ink")}
                  >
                    {label}
                  </button>
                ))}
              </span>
            ) : (
              <span className="shrink-0 pr-1 text-muted">{CHOICES.find(([v]) => v === now)![1]}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function LastUsed({ history, entry, agents, time }: { history: Parameters<typeof lastUse>[0] | null; entry: Entry; agents: Agent[]; time: (d: Date) => string }) {
  if (history === null) return <p className="min-h-5 text-[13px] text-faint" />;
  const use = lastUse(history, entry, agents);
  if (!use) return <p className="text-[13px] text-muted">Not used yet</p>;
  const agent = agents.find((a) => a.id === use.agentId);
  return (
    <div className="flex items-center gap-2.5 text-[13px] text-muted">
      {agent && <AgentAvatar agent={agent} size={18} interactive={false} />}
      <span className="min-w-0 flex-1 break-words">{use.text}</span>
      <time dateTime={use.at} className="shrink-0 text-faint">
        {whenUsed(use.at, time)}
      </time>
    </div>
  );
}

export function ItemTitle({ entry: e, children }: { entry: Entry; children?: React.ReactNode }) {
  const Icon = TYPE_ICON[e.type];
  return (
    <div className="flex items-center gap-3">
      <span className="grid size-10 shrink-0 place-items-center rounded-[10px] bg-card">
        <Icon size={20} {...icon} className="text-muted" />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="line-clamp-2 break-words text-[17px] font-semibold leading-6 md:line-clamp-1">{e.name}</h2>
        <p className="text-[13px] leading-[18px] text-muted">
          {promise(e.type)}
          {e.source === "1password" && " Change it in 1Password."}
        </p>
      </div>
      {children}
    </div>
  );
}

/**
 * The shared Menu is drawn on the page itself, so Tab from its button doesn't reach it: opening it
 * moves to its first choice, the arrows move between choices, and closing it goes back to the button.
 */
export function MenuKeys({ open, button }: { open: boolean; button: RefObject<HTMLButtonElement | null> }) {
  useEffect(() => {
    if (!open) return;
    const items = () => [...document.querySelectorAll<HTMLElement>('[role="menu"]:not([data-closing]) [role="menuitem"]')];
    // the menu measures itself before it shows
    const first = setTimeout(() => items()[0]?.focus(), 30);
    const move = (e: KeyboardEvent) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const all = items();
      const at = all.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      all[(at + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
    };
    window.addEventListener("keydown", move);
    return () => {
      clearTimeout(first);
      window.removeEventListener("keydown", move);
      const at = document.activeElement;
      if (!at || at === document.body || at.closest('[role="menu"]')) button.current?.focus({ preventScroll: true });
    };
  }, [open, button]);
  return null;
}

/** The line at the foot of the list: connecting 1Password, or how the connection is doing. */
export function SourceLine({ source, problem, connectedBy, owner, onConnect, onDisconnect }: { source: { label: string } | null; problem: string | null; connectedBy: string | null; owner: boolean; onConnect: () => void; onDisconnect: () => void }) {
  if (!source && !owner) return null;
  const link = "rounded-[6px] font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60 max-md:min-h-11";
  return (
    <div className="shrink-0 px-3 py-2 text-[13px] text-muted">
      {!source ? (
        <button type="button" onClick={onConnect} className={cx(link, "hover:text-ink")}>
          Connect 1Password
        </button>
      ) : (
        <>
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
        </>
      )}
    </div>
  );
}
