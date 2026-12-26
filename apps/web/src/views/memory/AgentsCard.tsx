import { useState } from "react";
import { ScrollText } from "lucide-react";
import type { AccessRule } from "@bubble-ai/core";
import { api } from "../../api.ts";
import { PillButton } from "../../components/kit.tsx";
import { useStore } from "../../store.ts";
import { AGENTS_NOTE, canManage, everyoneStarts, isAgentsNote, startEveryone } from "./agentStarts.ts";
import { type NoteMeta } from "./Sidebar.tsx";

/**
 * AGENTS.md, the note every agent starts with, at the top of the column. Edit makes it when it isn't
 * there yet, and makes sure every agent really starts with it (a "load at startup" rule for all
 * agents on shared/AGENTS.md; memory.ts puts it in each prompt).
 */
export function AgentsCard({ notes, rules, onEdit, onOpen, refresh }: { notes: NoteMeta[]; rules: AccessRule[]; onEdit: (path: string) => void; onOpen: (path: string) => void; refresh: () => Promise<void> | void }) {
  const me = useStore((s) => s.me);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const note = notes.find((n) => isAgentsNote(n.path));
  const on = everyoneStarts(rules);
  const guest = me?.role === "guest";
  const may = !!me && canManage({ id: me.user.id, role: me.role }, rules)(AGENTS_NOTE);
  if (guest && !note) return null;
  const edit = async () => {
    setBusy(true);
    setFailed(null);
    try {
      // already made somewhere else is fine: it opens as it is
      if (!note)
        await api("PUT", "/api/vault/note", { path: AGENTS_NOTE, content: "# For every agent\n\n", version: 0 }).catch((e: { status?: number }) => {
          if (e.status !== 409) throw e;
        });
      const start = startEveryone();
      if (!on && may) await api(start.method, start.path, start.body);
      if (!note || (!on && may)) await refresh();
      onEdit(note?.path ?? AGENTS_NOTE);
    } catch (e) {
      setFailed((e as Error).message);
    }
    setBusy(false);
  };
  // it only says so when it's true: until the rule is there, agents don't start with it
  const says = failed ?? (on && note ? "For every agent" : may ? (note ? "Not on yet" : "Not written yet") : note ? "An owner turns it on" : "Not written yet");
  return (
    <div className="mb-2.5 flex shrink-0 items-center gap-[11px] rounded-[13px] bg-(--kit-card) py-2.5 pl-[13px] pr-2.5">
      <ScrollText size={18} strokeWidth={1.8} className="shrink-0 text-wisp-strong" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-semibold leading-[19px] max-md:text-[16px]">AGENTS.md</span>
        <span role={failed ? "alert" : undefined} className={failed ? "block text-[12.5px] leading-[17px] text-bad" : "block truncate text-[12.5px] leading-[17px] text-faint max-md:text-[13.5px]"}>
          {says}
        </span>
      </span>
      {guest ? (
        <PillButton className="md:h-[30px]!" onClick={() => onOpen(note!.path)} aria-label="Open AGENTS.md">
          Open
        </PillButton>
      ) : (
        <PillButton className="md:h-[30px]!" disabled={busy} onClick={() => void edit()} aria-label="Edit AGENTS.md">
          Edit
        </PillButton>
      )}
    </div>
  );
}
