import { useState } from "react";
import { MessageCircle, Trash2 } from "lucide-react";
import { goBack } from "../router.ts";
import { useStore } from "../store.ts";
import { DeleteDialog } from "./Ask.tsx";
import { openTaskChat } from "./dm.ts";
import { forgetKeeper, saidBy, type Keeper, type KeeperState } from "./keeper.ts";
import { Note, Say } from "./Note.tsx";
import { RowMenu } from "./RowMenu.tsx";
import { Shown } from "./Shown.tsx";

/** Before there's a plan: the agent is writing it up, or it stopped; the recorded steps meanwhile. */
export function Writing({ keeper, state }: { keeper: Keeper; state: KeeperState }) {
  const view = state.view!;
  const agent = useStore((s) => s.agents.find((a) => a.id === view.agentId));
  const agentName = agent?.name ?? "Your agent";
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const openChat = () => void openTaskChat(view.agentId, view.chat);
  const run = (change: () => Promise<unknown>) => {
    setError(null);
    change().catch((e) => setError(saidBy(e)));
  };
  const name = view.recording.name || "New task";
  return (
    <>
      <header className="tt-head">
        <div className="tt-title">
          <h1>
            <span className="tt-name" title={name}>
              {name}
            </span>
          </h1>
        </div>
        <div className="tt-actions">
          <RowMenu
            label="More"
            size={18}
            className="tt-head-more"
            items={[
              { key: "chat", label: "Open chat", icon: <MessageCircle size={16} />, onSelect: openChat },
              { key: "delete", label: "Delete", icon: <Trash2 size={16} />, danger: true, line: true, onSelect: () => setDeleting(true) },
            ]}
          />
        </div>
      </header>
      {view.writing ? (
        <Note agent={agent} actions={<Say onClick={openChat}>Open chat</Say>}>
          {agentName} is writing it up
        </Note>
      ) : (
        <Note
          bad={!!view.stopped}
          actions={
            <>
              <button type="button" className="kit-pill" onClick={() => run(() => keeper.act("POST", "/write", {}))}>
                Try again
              </button>
              <Say onClick={openChat}>Open chat</Say>
            </>
          }
        >
          {view.stopped ?? "It isn't written up yet."}
        </Note>
      )}
      {error && <Note bad>{error}</Note>}
      <Shown recording={view.recording} onMark={view.version ? undefined : (id, patch) => run(() => keeper.act("PATCH", "/steps", { id, ...patch }))} />
      {deleting && (
        <DeleteDialog
          name={name}
          agentName={agentName}
          scheduled={false}
          onClose={() => setDeleting(false)}
          onDelete={async () => {
            try {
              await keeper.remove();
            } catch (e) {
              return saidBy(e);
            }
            forgetKeeper(view.id);
            goBack({ view: "agents", agentId: view.agentId, tab: "routines" });
            return null;
          }}
        />
      )}
    </>
  );
}
