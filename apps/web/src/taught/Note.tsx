import type { ReactNode } from "react";
import type { Agent } from "@bubble-ai/core";
import { AgentAvatar, cx } from "../components/ui.tsx";

/** A quiet line about the whole task: what's going on, and what to do about it. */
export function Note({ agent, bad, children, actions }: { agent?: Agent; bad?: boolean; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className={cx("tt-note", bad && "is-bad")} role={bad ? "alert" : "status"}>
      {agent && <AgentAvatar agent={agent} size={22} live />}
      <span className="tt-grow">{children}</span>
      {actions}
    </div>
  );
}

export const Say = ({ onClick, children }: { onClick(): void; children: ReactNode }) => (
  <button type="button" className="tt-link" onClick={onClick}>
    {children}
  </button>
);
