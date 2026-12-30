/** Who can open a folder, said plainly, from what the server says. */
import { useState } from "react";
import { Users } from "lucide-react";
import { AgentAvatar, Modal, UserAvatar } from "../../components/ui.tsx";
import { useStore } from "../../store.ts";
import { drive } from "./driveApi.ts";
import { useLoad } from "./hooks.ts";
import { rootName, rootOf, type Who } from "./paths.ts";
import { Quiet, ToolButton } from "./parts.tsx";

const SAYS = { edit: "Can change", read: "Read only" };

export function PeopleDialog({ path, who, access, onClose }: { path: string; who: Who; access: "read" | "edit"; onClose: () => void }) {
  const guest = useStore((s) => s.me?.role === "guest");
  const root = rootOf(path);
  const list = useLoad(guest ? null : `access:${root}`, () => drive.access(root));
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  const row = "flex items-center gap-3 min-h-11";
  return (
    <Modal title={`Who can open ${rootName(root, who)}`} onClose={onClose}>
      {guest ? (
        <p className="text-sm">{access === "edit" ? "You can change what’s here." : "You can read what’s here. You can’t change it."}</p>
      ) : list.error ? (
        <p className="text-sm text-bad">{list.error.message}</p>
      ) : !list.data ? (
        <Quiet />
      ) : (
        <ul className="max-h-[50vh] overflow-y-auto">
          {list.data.people.map((p) => {
            const m = members.find((x) => x.id === p.id);
            return (
              <li key={p.id} className={row}>
                <UserAvatar name={m?.name ?? "?"} id={p.id} size={24} />
                <span className="min-w-0 flex-1 truncate text-sm">{p.id === who.meId ? "You" : (m?.name ?? "Someone")}</span>
                <span className="text-xs text-muted">{SAYS[p.level]}</span>
              </li>
            );
          })}
          {list.data.agents.map((p) => {
            const a = agents.find((x) => x.id === p.id);
            return (
              <li key={p.id} className={row}>
                <AgentAvatar agent={a} size={24} />
                <span className="min-w-0 flex-1 truncate text-sm">{a?.name ?? "Agent"}</span>
                <span className="text-xs text-muted">{SAYS[p.level]}</span>
              </li>
            );
          })}
          {root.startsWith("people/") && <li className="pt-2 text-xs text-muted">Agents can open this only while they work for {root === `people/${who.meId}` ? "you" : "this person"}.</li>}
        </ul>
      )}
    </Modal>
  );
}

export function PeopleButton({ path, who, access }: { path: string; who: Who; access: "read" | "edit" }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ToolButton label="Who can open this folder" onClick={() => setOpen(true)}>
        <Users size={16} strokeWidth={1.75} />
      </ToolButton>
      {open && <PeopleDialog path={path} who={who} access={access} onClose={() => setOpen(false)} />}
    </>
  );
}
