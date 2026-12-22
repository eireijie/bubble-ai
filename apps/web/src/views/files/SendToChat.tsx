/** Put a file from Files in a chat's message box, ready to send. */
import { useState } from "react";
import { Users } from "lucide-react";
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import { AgentAvatar, Modal } from "../../components/ui.tsx";
import { useStore } from "../../store.ts";
import { attachToDraft } from "../ChannelView.tsx";
import { chatFor, openChat } from "./doc/chats.ts";
import { drive } from "./driveApi.ts";

export function SendToChat({ entry, before, onClose }: { entry: DriveEntry; before?(): Promise<unknown>; onClose(): void }) {
  const agents = useStore((s) => s.agents);
  const channels = useStore((s) => s.channels);
  const teams = channels.filter((c) => c.kind === "channel" && !c.archivedAt);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const share = async (chat: () => Promise<string>) => {
    setBusy(true);
    setError(null);
    try {
      await before?.();
      const channelId = await chat();
      attachToDraft(channelId, await drive.share(entry.id ?? entry.path, channelId));
      onClose();
      openChat(channelId);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const row = "flex w-full items-center gap-3 min-h-11 px-2 rounded-[8px] text-sm text-left hover:bg-hover disabled:opacity-50 outline-none focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <Modal title="Send to a chat" onClose={onClose}>
      {error && (
        <p role="alert" className="pb-2 text-sm text-bad">
          {error}
        </p>
      )}
      <ul className="max-h-[45vh] overflow-y-auto -mx-2">
        {agents.map((a) => (
          <li key={a.id}>
            <button type="button" disabled={busy} className={row} onClick={() => void share(() => chatFor(a.id))}>
              <AgentAvatar agent={a} size={24} interactive={false} />
              <span className="truncate">{a.name}</span>
            </button>
          </li>
        ))}
        {teams.map((c) => (
          <li key={c.id}>
            <button type="button" disabled={busy} className={row} onClick={() => void share(async () => c.id)}>
              <span className="grid size-6 place-items-center text-muted" aria-hidden>
                <Users size={16} />
              </span>
              <span className="truncate">{c.name}</span>
            </button>
          </li>
        ))}
      </ul>
      {!agents.length && !teams.length && <p className="text-sm text-muted">No chats yet.</p>}
    </Modal>
  );
}
