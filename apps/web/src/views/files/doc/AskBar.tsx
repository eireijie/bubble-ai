/** "Ask Atlas to change this doc": a normal message to that agent, with the doc's path. */
import { useState, type FormEvent } from "react";
import { ArrowUp, Mic, Square } from "lucide-react";
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import { api } from "../../../api.ts";
import { AgentAvatar, cx } from "../../../components/ui.tsx";
import { useStore } from "../../../store.ts";
import { useDictation } from "../../ChannelView.tsx";
import { drive } from "../driveApi.ts";
import { useLoad } from "../hooks.ts";
import { fail, notify } from "../notice.tsx";
import { agentPath, rootOf, type Who } from "../paths.ts";
import { PointMenu, under, type MenuAt } from "../parts.tsx";
import { chatFor, openChat } from "./chats.ts";

export const ASK_AGENT_KEY = "wisp.files.askAgent";

/**
 * Which agents can be asked: the ones who can change this folder. A person's own folder opens to any
 * agent while it works for them, and to nobody working for someone else.
 */
export function askable<T extends { id: string }>(agents: T[], path: string, meId: string | undefined, access: { agents: { id: string; level: "read" | "edit" }[] } | null): T[] {
  const root = rootOf(path);
  if (root.startsWith("people/")) return root === `people/${meId}` ? agents : [];
  if (!access) return [];
  return agents.filter((a) => access.agents.some((x) => x.id === a.id && x.level === "edit"));
}

export function askMessage(words: string, path: string, agentId: string, who: Who): string {
  return `${words.trim()}\n\nThe doc: \`${agentPath(path, agentId, who)}\``;
}

export function AskBar({ entry, who, before }: { entry: DriveEntry; who: Who; before: () => Promise<unknown> }) {
  const agents = useStore((s) => s.agents);
  const root = rootOf(entry.path);
  const access = useLoad(`access:${root}`, () => drive.access(root));
  const [chosen, setChosen] = useState(() => {
    try {
      return localStorage.getItem(ASK_AGENT_KEY);
    } catch {
      return null;
    }
  });
  const [words, setWords] = useState("");
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const dictation = useDictation((t) => t && setWords((w) => `${w}${w && !/\s$/.test(w) ? " " : ""}${t}`), entry.id ?? entry.path);
  const list = askable(agents, entry.path, who.meId, access.data);
  const editor = entry.updatedBy?.kind === "agent" ? entry.updatedBy.id : null;
  const agent = list.find((a) => a.id === chosen) ?? list.find((a) => a.id === editor) ?? list[0];
  if (!agent) return null;

  const pick = (id: string) => {
    setChosen(id);
    try {
      localStorage.setItem(ASK_AGENT_KEY, id);
    } catch {}
  };
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!words.trim() || busy) return;
    setBusy(true);
    try {
      // so it reads what's on screen, not what was there a second ago
      await before();
      const channelId = await chatFor(agent.id);
      await api("POST", `/api/channels/${channelId}/messages`, { body: askMessage(words, entry.path, agent.id, who), threadId: null, fileIds: [] });
      setWords("");
      notify({ text: `Sent to ${agent.name}.`, action: { label: "Open chat", run: () => openChat(channelId) } });
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };
  const round = "grid place-items-center shrink-0 size-7 max-md:size-11 pointer-coarse:size-11 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <form onSubmit={send} className="absolute left-1/2 -translate-x-1/2 bottom-[18px] w-[min(560px,calc(100%-32px))] h-11 max-md:h-[52px] flex items-center gap-2.5 pl-2 max-md:pl-1 pr-2 max-md:pr-1 rounded-full border border-line bg-card shadow-[0_8px_30px_rgb(0_0_0/0.25)] focus-within:border-ring">
      <button
        type="button"
        className={cx(round, "size-7")}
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
      <input value={words} onChange={(e) => setWords(e.target.value)} placeholder={`Ask ${agent.name} to change this doc`} aria-label={`Ask ${agent.name} to change this doc`} enterKeyHint="send" className="min-w-0 flex-1 bg-transparent text-sm max-md:text-base outline-none placeholder:text-faint" />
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
