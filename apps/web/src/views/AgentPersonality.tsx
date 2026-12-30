import { useCallback, useEffect, useRef, useState } from "react";
import { AtSign, BriefcaseBusiness, GitCommitHorizontal, MessageCircle, Palette, ScrollText, Tag, UserPen } from "lucide-react";
import type { Agent } from "@bubble-ai/core";
import { soulPath, soulTemplate } from "@bubble-ai/core/src/soul.ts";
import { ApiError, api } from "../api.ts";
import { useStore } from "../store.ts";
import { go, href, type AgentTab } from "../router.ts";
import { mayShare } from "../agentShare.ts";
import type { DeviceInfo } from "../devices.ts";
import { ShareAgent } from "../components/ShareAgent.tsx";
import { KitCard, PillButton } from "../components/kit.tsx";
import { agentColor, cx, timeAgo } from "../components/ui.tsx";
import { TellMe } from "./AgentBackground.tsx";
import { merge } from "./files/doc/merge.ts";
import { SaveBar } from "./SettingsParts.tsx";
import { Group, HandleLine, ICON, InPlace, Line, Problem, TextRow, whoWord } from "./AgentSections.tsx";

export type FullAgent = Agent & { instructions?: string };

/**
 * Info: its name, what it does and its handle; its instructions, character, look and voice; what it may
 * tell you and who it answers; then sharing it, connecting another app as it, and removing it. Names save
 * as you leave them; everything longer has a page.
 */
export function InfoTab({ agent, device, canEdit, unsaved, onRemove }: { agent: FullAgent; device: DeviceInfo | undefined; canEdit: boolean; unsaved: Partial<Record<AgentTab, boolean>>; onRemove: () => void }) {
  const refreshAgents = useStore((s) => s.refreshAgents);
  const members = useStore((s) => s.members);
  const me = useStore((s) => s.me);
  const [error, setError] = useState<string | null>(null);
  const [canShare, setCanShare] = useState(false);
  const [sharing, setSharing] = useState(false);
  const share = useRef<HTMLSpanElement>(null);
  // Share is there for whoever the hub lets share it (the same people who can change it)
  useEffect(() => {
    let on = true;
    if (canEdit) void mayShare(agent.id).then((may) => on && setCanShare(may));
    return () => {
      on = false;
    };
  }, [agent.id, canEdit]);
  const to = (tab: AgentTab) => href({ view: "agents", agentId: agent.id, tab });
  const save = async (patch: object) => {
    setError(null);
    try {
      await api("PATCH", `/api/agents/${agent.id}`, patch);
      await refreshAgents();
    } catch (e) {
      setError((e as Error).message);
      throw e;
    }
  };
  const draft = (tab: AgentTab) => (unsaved[tab] ? <span className="text-st-needs">Not saved</span> : undefined);
  return (
    <>
      <Group>
        <KitCard>
          <Line icon={<Tag {...ICON} />} label="Name" value={canEdit ? undefined : agent.name}>
            {canEdit && (
              <InPlace
                look="well"
                value={agent.name}
                onSave={(name) => {
                  if (name) return save({ name });
                  setError("It needs a name.");
                  return Promise.reject(new Error());
                }}
                label="Name"
                maxLength={80}
              />
            )}
          </Line>
          <Line icon={<BriefcaseBusiness {...ICON} />} label="What it does" value={canEdit ? undefined : agent.settings.role}>
            {canEdit && <InPlace look="well" value={agent.settings.role ?? ""} onSave={(role) => save({ settings: { role } })} label="What it does" placeholder="In a few words" maxLength={60} />}
          </Line>
          <HandleLine agent={agent} icon={<AtSign {...ICON} />} canEdit={canEdit} />
        </KitCard>
      </Group>
      <Problem text={error} />
      <Group>
        <KitCard>
          <Line icon={<ScrollText {...ICON} />} label="Instructions" value={draft("instructions")} to={to("instructions")} />
          <Line icon={<UserPen {...ICON} />} label="SOUL.md" sub="Its character, in its own words" value={draft("soul")} to={to("soul")} />
          <Line icon={<Palette {...ICON} />} label="Look and voice" value={<span className="as-swatch" style={{ background: agentColor(agent) }} aria-hidden />} to={to("look")} />
        </KitCard>
      </Group>
      <Group>
        <KitCard>
          <TellMe agent={agent} />
          <Line icon={<MessageCircle {...ICON} />} label="Who it answers" value={whoWord(agent, device, me ? { id: me.user.id, role: me.role } : null, members)} to={to("access")} />
        </KitCard>
      </Group>
      {canEdit && (
        <Group>
          <KitCard>
            {canShare && (
              <span ref={share} className="block">
                <TextRow onClick={() => setSharing(true)}>Share {agent.name}</TextRow>
              </span>
            )}
            <TextRow onClick={() => go({ view: "agents", agentId: agent.id, tab: "connect" })}>Connect another app</TextRow>
            <TextRow bad onClick={onRemove}>
              Remove {agent.name}
            </TextRow>
          </KitCard>
        </Group>
      )}
      {sharing && (
        <ShareAgent
          agent={agent}
          onClose={() => {
            setSharing(false);
            share.current?.querySelector("button")?.focus();
          }}
        />
      )}
    </>
  );
}

// --- SOUL.md ------------------------------------------------------------------------

interface Commit {
  hash: string;
  author: string;
  date: string;
  message: string;
}

/** Its personality (SOUL.md), as text. Whether it may rewrite it itself is a switch under Permissions. */
export function SoulPanel({ agent, onDirty, active, canEdit = true }: { agent: FullAgent; onDirty: (d: boolean) => void; active: boolean; canEdit?: boolean }) {
  const path = soulPath(agent.id);
  /** the noteVersion this text was read at (0: not written yet) */
  const version = useRef(0);
  const [saved, setSaved] = useState<string | null>(null); // null = no soul yet
  const [draft, setDraft] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [last, setLast] = useState<Commit | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** `sent`: the text just saved. What was typed since goes on top of what's there now. */
  const load = useCallback(async (sent?: string) => {
    try {
      const n = await api<{ content: string; version: number }>("GET", `/api/vault/note?path=${encodeURIComponent(path)}`);
      version.current = n.version;
      setSaved(n.content);
      setDraft((d) => (sent === undefined || d === sent ? n.content : (merge(sent, d, n.content, true) as { text: string }).text));
      const h = await api<Commit[]>("GET", `/api/vault/history?path=${encodeURIComponent(path)}`);
      setLast(h[0] ?? null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        version.current = 0;
        setSaved(null);
        setDraft("");
      } else setError((e as Error).message);
    } finally {
      setLoaded(true);
    }
  }, [path]);

  useEffect(() => {
    load();
  }, [load]);
  // pick up the agent's own edits when coming back to it
  useEffect(() => {
    if (active && saved !== null && draft === saved) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const dirty = saved === null ? draft.trim() !== "" : draft !== saved;
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);

  const save = async () => {
    setSaving(true);
    setError(null);
    const put = (content: string, at: number) => api("PUT", "/api/vault/note", { path, content, version: at, message: `Update soul of @${agent.handle}` });
    try {
      try {
        await put(draft, version.current);
      } catch (e) {
        const status = e instanceof ApiError ? e.status : 0;
        // deleted since it was read: this writes it again
        if (status === 404) await put(draft, 0);
        else if (status !== 409) throw e;
        else {
          // changed since it was read (the agent rewrites it too): join the two, or show both
          const theirs = await api<{ content: string; version: number }>("GET", `/api/vault/note?path=${encodeURIComponent(path)}`);
          const joined = merge(saved ?? "", draft, theirs.content);
          if (!joined.ok) {
            version.current = theirs.version;
            setSaved(theirs.content);
            setDraft((merge(saved ?? "", draft, theirs.content, true) as { text: string }).text);
            setError("Someone else changed the same lines. Both are here: keep what you want, then save.");
            return false;
          }
          await put(joined.text, theirs.version);
        }
      }
      await load(draft);
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const by = last && (last.author === `@${agent.handle}` ? `${agent.name} changed it` : `${last.author} changed it`);

  return (
    <div>
      {!loaded ? (
        <p role="status" className="sr-only">
          Loading
        </p>
      ) : saved === null && !draft ? (
        <div className="kit-card flex items-center gap-3 px-4 py-3">
          <span className="min-w-0 flex-1 text-[14px] text-muted">Not written yet</span>
          {canEdit && <PillButton onClick={() => setDraft(soulTemplate(agent.name, agent.handle))}>Start from a template</PillButton>}
        </div>
      ) : (
        <textarea value={draft} readOnly={!canEdit} data-draft={dirty || undefined} onChange={(e) => setDraft(e.target.value)} spellCheck aria-label="SOUL.md" className="as-text is-code min-h-[460px]" />
      )}
      {last && (
        <p className="as-note flex items-center gap-1.5 text-faint">
          <GitCommitHorizontal size={14} aria-hidden />
          <span className="min-w-0 truncate">
            {by} {timeAgo(last.date)}
          </span>
          <a className="as-link inline-flex shrink-0 items-center" href={`#/vault/${path}`}>
            See every version
          </a>
        </p>
      )}
      <Problem text={error} />
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => setDraft(saved ?? "")} active={active} />
    </div>
  );
}

// --- Instructions -------------------------------------------------------------

/** Follow remote saves only for fields still equal to their previous saved value. */
export function mergeSavedFields<T extends object>(draft: T, previous: T, saved: T): T {
  return Object.fromEntries(Object.keys(saved).map((key) => {
    const k = key as keyof T;
    return [k, Object.is(draft[k], previous[k]) ? saved[k] : draft[k]];
  })) as T;
}

function useSavedDraft<T extends object>(saved: T) {
  const [draft, setDraft] = useState(saved);
  const previous = useRef(saved);
  useEffect(() => {
    const before = previous.current;
    if (Object.keys(saved).every((k) => Object.is(saved[k as keyof T], before[k as keyof T]))) return;
    previous.current = saved;
    setDraft((current) => {
      const next = mergeSavedFields(current, before, saved);
      return Object.keys(next).every((k) => Object.is(next[k as keyof T], current[k as keyof T])) ? current : next;
    });
  }, [saved]);
  return [draft, setDraft] as const;
}

/** The most instructions the hub keeps; the count shows once most of it is used. */
const INSTRUCTIONS_MAX = 20_000;

/** Its job in full: what the role covers, and the instructions sent with every request. The one-line role is on the page before. */
export function InstructionsPanel({ agent, onDirty, active, canEdit = true }: { agent: FullAgent; onDirty: (d: boolean) => void; active: boolean; canEdit?: boolean }) {
  const refreshAgents = useStore((s) => s.refreshAgents);
  const others = useStore((s) => s.agents).filter((a) => a.id !== agent.id);
  const saved = agent.instructions ?? "";
  const savedNotes = agent.settings.roleNotes ?? "";
  const [form, setForm] = useSavedDraft({ draft: saved, roleNotes: savedNotes });
  const { draft, roleNotes } = form;
  const setDraft = (value: string | ((d: string) => string)) => setForm((f) => ({ ...f, draft: typeof value === "function" ? value(f.draft) : value }));
  const setRoleNotes = (value: string) => setForm((f) => ({ ...f, roleNotes: value }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const notesDirty = roleNotes !== savedNotes;
  const dirty = draft !== saved || notesDirty;
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);

  const helper = others[0] ? `@${others[0].handle}` : "@another-agent";
  const snippets = [
    { label: "What it owns", text: `## What you own\nYou own <area>. You decide <what>, and you ask before <what>.` },
    { label: "Memory habits", text: `## Memory\n- Search memory before answering questions about past work.\n- After finishing something, append one line to me/log.md: what changed and why.\n- Put decisions everyone needs in shared/.` },
    { label: "Handing work on", text: `## Working with others\n- Hand work outside your area to ${helper} with task_delegate. Include what "done" means.\n- Mark your own tasks done with task_update and a short result.` },
    { label: "Reply style", text: `## Replies\n- Lead with the answer.\n- Say what you changed and where, with file paths.` },
  ];

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await api("PATCH", `/api/agents/${agent.id}`, { instructions: draft, ...(notesDirty ? { settings: { roleNotes } } : {}) });
      await refreshAgents();
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <Group label="What the role covers">
        <input value={roleNotes} readOnly={!canEdit} onChange={(e) => setRoleNotes(e.target.value)} maxLength={2000} placeholder={canEdit ? "Runs the shop's orders. Send it anything about suppliers." : "Nothing written"} aria-label="What the role covers" className="as-text h-[44px]! py-0!" />
      </Group>
      <Group label="Instructions">
        <textarea
          rows={16}
          value={draft}
          readOnly={!canEdit}
          data-draft={dirty || undefined}
          onChange={(e) => setDraft(e.target.value)}
          aria-label="Instructions"
          placeholder={canEdit ? `Keep notes on what we decide in me/decisions.md, and hand the newsletter to ${helper}.` : "Nothing written"}
          className="as-text min-h-[300px]"
        />
        {draft.length > INSTRUCTIONS_MAX * 0.8 && (
          <p className={cx("as-note text-right", draft.length > INSTRUCTIONS_MAX ? "text-bad" : "text-faint")}>
            {draft.length.toLocaleString()} / {INSTRUCTIONS_MAX.toLocaleString()}
          </p>
        )}
      </Group>
      {canEdit && (
        <Group label="Add a start for">
          <div className="flex flex-wrap gap-2">
            {snippets.map((s) => (
              <PillButton key={s.label} onClick={() => setDraft((d) => (d.trim() ? d.replace(/\s*$/, "\n\n") : "") + s.text + "\n")}>
                {s.label}
              </PillButton>
            ))}
          </div>
        </Group>
      )}
      <Problem text={error} />
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => (setDraft(saved), setRoleNotes(savedNotes))} active={active} />
    </div>
  );
}
