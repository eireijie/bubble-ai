/**
 * "Ask Atlas to change this PDF": a normal message to that agent in your chat with it, with the
 * file's path the way agents' file tools take it.
 */
import { useState, type FormEvent } from "react";
import { ArrowUp, Mic, Square } from "lucide-react";
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import { api } from "../../api.ts";
import { AgentAvatar, cx } from "../../components/ui.tsx";
import { useStore } from "../../store.ts";
import { useDictation } from "../ChannelView.tsx";
import { chatFor, openChat } from "./doc/chats.ts";
import { drive } from "./driveApi.ts";
import { useLoad } from "./hooks.ts";
import { fail, notify } from "./notice.tsx";
import { PointMenu, type MenuAt } from "./parts.tsx";
import { agentPath, rootOf, type Who } from "./paths.ts";

const KEY = "wisp.files.askAgent";

type Access = { agents: { id: string; level: "read" | "edit" }[] };
type Asked = { id: string; settings?: { access?: string } };

/**
 * Which agents can be asked: the ones who can change this folder. A person's own folder opens to any
 * agent while it works for them; `access` is what the server says about the others, and without it
 * every agent that isn't set to Read only is offered (the server still checks what each one does).
 */
export function askable<T extends Asked>(agents: T[], path: string, meId: string | undefined, access: Access | null): T[] {
  const root = rootOf(path);
  if (root.startsWith("people/") && root !== `people/${meId}`) return [];
  const writers = agents.filter((a) => a.settings?.access !== "read-only" || root === `agents/${a.id}`);
  if (root.startsWith("people/") || !access) return writers;
  return writers.filter((a) => access.agents.some((x) => x.id === a.id && x.level === "edit"));
}

export const askMessage = (words: string, thing: string, path: string, agentId: string, who: Who) => `${words.trim()}\n\nThe ${thing}: \`${agentPath(path, agentId, who)}\``;

export function AskAgent({ entry, who, thing, before, className }: {
  entry: DriveEntry;
  who: Who;
  /** what it is, in the placeholder and the message: "PDF" */
  thing: string;
  /** save first, so the agent reads what's on screen */
  before(): Promise<unknown>;
  className?: string;
}) {
  const agents = useStore((s) => s.agents);
  const root = rootOf(entry.path);
  const access = useLoad(`access:${root}`, () => drive.access(root).catch(() => ({ root, people: [], agents: agents.map((a) => ({ id: a.id, level: "edit" as const })) })));
  const [chosen, setChosen] = useState(() => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  });
  const [words, setWords] = useState("");
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const dictation = useDictation((t) => t && setWords((w) => `${w}${w && !/\s$/.test(w) ? " " : ""}${t}`), entry.id ?? entry.path);
  const list = access.data || root.startsWith("people/") ? askable(agents, entry.path, who.meId, access.data) : [];
  const editor = entry.updatedBy?.kind === "agent" ? entry.updatedBy.id : null;
  const agent = list.find((a) => a.id === chosen) ?? list.find((a) => a.id === editor) ?? list[0];
  if (!agent) return null;

  const pick = (id: string) => {
    setChosen(id);
    try {
      localStorage.setItem(KEY, id);
    } catch {}
  };
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!words.trim() || busy) return;
    setBusy(true);
    try {
      await before();
      const channelId = await chatFor(agent.id);
      await api("POST", `/api/channels/${channelId}/messages`, { body: askMessage(words, thing, entry.path, agent.id, who), threadId: null, fileIds: [] });
      setWords("");
      notify({ text: `Sent to ${agent.name}.`, action: { label: "Open chat", run: () => openChat(channelId) } });
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };
  const round = "grid place-items-center shrink-0 size-7 max-md:size-11 pointer-coarse:size-11 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring";
  const label = `Ask ${agent.name} to change this ${thing}`;
  return (
    <form onSubmit={send} className={cx("flex items-center gap-2.5 h-11 max-md:h-[52px] pl-2 max-md:pl-1 pr-2 max-md:pr-1 rounded-full border border-line bg-card shadow-[var(--shadow-float)] focus-within:border-ring", className)}>
      <button
        type="button"
        className={round}
        aria-label={`Asking ${agent.name}. Choose another agent`}
        title="Choose an agent"
        aria-haspopup="menu"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ x: r.left, y: r.top - 4, items: list.map((a) => ({ label: a.name, icon: <AgentAvatar agent={a} size={18} interactive={false} />, onSelect: () => pick(a.id) })) });
        }}
      >
        <AgentAvatar agent={agent} size={28} interactive={false} />
      </button>
      <input value={words} onChange={(e) => setWords(e.target.value)} placeholder={label} aria-label={label} enterKeyHint="send" className="min-w-0 flex-1 bg-transparent text-sm max-md:text-base outline-none placeholder:text-faint" />
      {dictation.supported && (
        <button type="button" className={cx(round, dictation.on ? "bg-ink text-panel" : "bg-(--selected) text-muted hover:text-ink")} aria-label={dictation.on ? "Stop dictating" : "Dictate"} aria-pressed={dictation.on} title={dictation.on ? "Stop dictating" : "Dictate"} onClick={dictation.toggle}>
          {dictation.on ? <Square size={12} fill="currentColor" /> : <Mic size={14} />}
        </button>
      )}
      {words.trim() && (
        <button type="submit" disabled={busy} className={cx(round, "bg-ink text-panel disabled:opacity-40")} aria-label="Send" title="Send">
          <ArrowUp size={15} />
        </button>
      )}
      {menu && <PointMenu at={menu} onClose={() => setMenu(null)} />}
    </form>
  );
}
