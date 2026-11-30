import { useState } from "react";
import { UserCheck } from "lucide-react";
import type { Agent } from "@bubble-ai/core";
import { AgentAvatar, cx } from "../components/ui.tsx";
import { ADD_KINDS, type AddKind } from "./flow.ts";
import { ShapeGlyph } from "./parts.tsx";

type Shape = "beside" | "review" | "handOut" | "branch" | "handoff" | "custom";
const title = (k: AddKind) => ADD_KINDS.find((x) => x.kind === k)?.title ?? k;
const blurb = (k: AddKind) => ADD_KINDS.find((x) => x.kind === k)?.blurb ?? "";

/**
 * Add a step: the team's agents as bubbles first (one = that agent's step; You = Ask me), then the
 * shapes, each with a small picture. On a desktop, pointing at a shape shows a bigger one beside it.
 * `phone`: bigger rows, for a sheet.
 */
export function AddMenu({ people, you, shapes, onPick, phone = false }: { people: Agent[]; you: boolean; shapes: AddKind[]; onPick: (kind: AddKind, agentId?: string) => void; phone?: boolean }) {
  const [hover, setHover] = useState<AddKind | null>(null);
  const size = phone ? 52 : 34;
  return (
    <div className="relative">
      <div role="group" aria-label="Add a step for" className={cx("grid grid-cols-4", phone ? "gap-1 pb-4 pt-1.5" : "gap-0.5 px-0.5 pb-1.5 pt-1")}>
        {people.map((a) => (
          <button key={a.id} type="button" role="menuitem" onClick={() => onPick("agent", a.id)} className={cx("flex min-w-0 flex-col items-center gap-[5px] rounded-[9px] pb-1.5 pt-2 outline-none hover:bg-hover focus-visible:bg-hover", phone ? "text-[13px]" : "text-[12px]")}>
            <AgentAvatar agent={a} size={size} interactive={false} />
            <span className="w-full truncate text-center">{a.name}</span>
          </button>
        ))}
        {you && (
          <button type="button" role="menuitem" onClick={() => onPick("ask")} className={cx("flex min-w-0 flex-col items-center gap-[5px] rounded-[9px] pb-1.5 pt-2 outline-none hover:bg-hover focus-visible:bg-hover", phone ? "text-[13px]" : "text-[12px]")}>
            <span className="grid shrink-0 place-items-center rounded-full bg-chip text-muted" style={{ width: size, height: size }} aria-hidden>
              <UserCheck size={phone ? 20 : 16} strokeWidth={1.9} />
            </span>
            You
          </button>
        )}
      </div>
      <div className={cx(phone ? "overflow-hidden rounded-xl bg-card divide-y divide-line" : "border-t border-line pt-1.5")}>
        {shapes.map((k) => (
          <button
            key={k}
            type="button"
            role="menuitem"
            title={phone ? undefined : blurb(k)}
            onClick={() => onPick(k)}
            onMouseEnter={() => setHover(k)}
            onMouseLeave={() => setHover((h) => (h === k ? null : h))}
            onFocus={() => setHover(k)}
            className={cx("flex w-full items-center text-left outline-none hover:bg-hover focus-visible:bg-hover", phone ? "h-[50px] gap-3.5 px-3.5 text-body" : "h-9 gap-2.5 rounded-[9px] px-2 text-[13.5px]")}
          >
            <ShapeGlyph kind={k as Shape} className="text-faint" />
            <span className="min-w-0 truncate">{title(k)}</span>
          </button>
        ))}
      </div>
      {!phone && hover && (
        <div aria-hidden className="pop-glass pointer-events-none absolute left-[calc(100%+14px)] top-0 w-[236px] p-3.5">
          <ShapeGlyph kind={hover as Shape} big className="mx-auto h-16 w-40 text-muted" />
          <div className="mt-2 text-[12.5px] text-muted">{blurb(hover)}</div>
        </div>
      )}
    </div>
  );
}
