import { useState, type KeyboardEvent } from "react";
import type { TaskPlan } from "@bubble-ai/core";
import { Seg } from "../components/kit.tsx";
import { EditRefused, commonOtherwise, readable, setList, setOtherwiseAll, setText } from "./planEdit.ts";
import { SayEditor, SayText } from "./StepText.tsx";

type Row = { field: "description" | "result"; label: string } | { field: "says" | "needs" | "logins"; label: string; quoted?: boolean };
/** The rest of what the agent follows. Each shows only when there's something in it. */
const ROWS: Row[] = [
  { field: "description", label: "What it's for" },
  { field: "says", label: "You can say", quoted: true },
  { field: "needs", label: "Uses" },
  { field: "logins", label: "Sign-ins" },
  { field: "result", label: "At the end" },
];

/** One of those rows: its words, pressed to change them in place (a list has one to a line). */
function Words({ row, plan, onChange }: { row: Row; plan: TaskPlan; onChange(plan: TaskPlan): void }) {
  const [editing, setEditing] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const list = row.field === "says" || row.field === "needs" || row.field === "logins" ? plan[row.field] : null;
  const text = list ? list.map((x) => ("quoted" in row && row.quoted ? `“${x}”` : x)).join(", ") : (plan[row.field] as string);
  if (!editing && !text) return null;
  const keep = (change: () => TaskPlan): boolean => {
    try {
      const next = change();
      if (next !== plan) onChange(next);
      setWhy(null);
      setEditing(false);
      return true;
    } catch (e) {
      if (!(e instanceof EditRefused)) throw e;
      setWhy(e.message);
      return false;
    }
  };
  const drop = () => {
    setWhy(null);
    setEditing(false);
    return true;
  };
  return (
    <div className="tt-row tt-words">
      <span>{row.label}</span>
      <div>
        {!editing ? (
          <button type="button" className="tt-bare tt-say" aria-label={`${row.label}: ${list ? text : readable(text, plan.inputs)}. Change it`} onClick={() => setEditing(true)}>
            {list ? text : <SayText text={text} inputs={plan.inputs} />}
          </button>
        ) : list ? (
          <textarea
            autoFocus
            className="tt-lines"
            aria-label={`${row.label}, one to a line`}
            rows={Math.min(6, list.length + 1)}
            defaultValue={list.join("\n")}
            onBlur={(e) => keep(() => setList(plan, row.field as "says", e.target.value.split("\n")))}
            onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => {
              if (e.key !== "Escape") return;
              e.stopPropagation();
              drop();
            }}
          />
        ) : (
          <SayEditor value={text} inputs={plan.inputs} label={row.label} onDone={(now, how) => (how === "escape" ? drop() : keep(() => setText(plan, row.field as "result", now)))} />
        )}
        {why && (
          <p className="tt-sub is-bad" role="alert">
            {why}
          </p>
        )}
      </div>
    </div>
  );
}

/** "If something goes wrong" (for every step), "Runs on", and the rest of what the agent goes by. */
export function EndCard({ plan, agentName, mac, onChange }: { plan: TaskPlan; agentName: string; /** this screen is on a Mac */ mac: boolean; onChange(plan: TaskPlan): void }) {
  return (
    <div className="tt-card tt-end">
      <div className="tt-row">
        <span>If something goes wrong</span>
        <Seg
          label="If something goes wrong"
          value={commonOtherwise(plan)}
          options={[["ask", "Ask me"], ["again", "Try once more"], ["skip", "Skip it"]] as const}
          onChange={(v) => onChange(setOtherwiseAll(plan, v))}
        />
      </div>
      <div className="tt-row">
        <span>Runs on</span>
        <Seg
          label="Runs on"
          value={plan.runs}
          options={[["own", `${agentName}'s computer`], ["mine", mac ? "This Mac" : "Your Mac"]] as const}
          onChange={(runs) => onChange(runs === plan.runs ? plan : { ...plan, runs })}
        />
      </div>
      {ROWS.map((row) => (
        <Words key={row.field} row={row} plan={plan} onChange={onChange} />
      ))}
    </div>
  );
}
