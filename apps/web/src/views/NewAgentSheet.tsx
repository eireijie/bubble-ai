import { useEffect, useState } from "react";
import { Check, LayoutGrid, Monitor } from "lucide-react";
import { useDevices, type RunsOnChoice } from "../devices.ts";
import { cx } from "../components/ui.tsx";
import { DEVICES_WAIT_MS, devicesToShow } from "../team/NewAgent.tsx";
import { CreateAgent } from "./CreateAgent.tsx";

/**
 * New agent, from the + menu: one sheet. Its bubble and name, the AI app and model it runs on, and
 * where it runs, in view; everything else (its look, templates, role, instructions, computer,
 * apps, skills, who can ask it, bringing one in) under one More options. It is made with exactly
 * what is shown, and its chat opens, where it says hello. A sheet on phones, a pop-up on desktops.
 * It is the New agent form in its compact form, so what is picked stays when More options opens.
 */
export function NewAgentSheet({ onClose }: { onClose: () => void }) {
  const devices = useDevices(15_000);
  // the device list can fail to load; the sheet still has to open (an agent can be made without one)
  const [gaveUp, setGaveUp] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setGaveUp(true), DEVICES_WAIT_MS);
    return () => clearTimeout(t);
  }, []);
  const nodes = devicesToShow(devices, gaveUp);
  if (!nodes) return null;
  return <CreateAgent compact nodes={nodes} onClose={onClose} />;
}

/** The choices themselves: an icon, the name and its state, a tick on the one picked. */
export function RunsOnList({ choices, value, onPick, className }: { choices: RunsOnChoice[]; value: string | null; onPick: (key: string) => void; className?: string }) {
  return (
    <div role="listbox" aria-label="Runs on" className={cx("side-menu flex flex-col p-[5px]", className)}>
      {choices.map((c) => (
        <button key={c.key} type="button" role="option" aria-selected={c.key === value} onClick={() => onPick(c.key)} className="flex min-h-[52px] w-full items-center gap-2.5 rounded-[10px] px-[11px] text-left outline-none hover:bg-hover focus-visible:bg-hover">
          {c.key === "shared" ? <LayoutGrid size={19} strokeWidth={1.8} className="shrink-0" aria-hidden /> : <Monitor size={19} strokeWidth={1.8} className="shrink-0" aria-hidden />}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14.5px] text-ink">{c.label}</span>
            <span className="block truncate text-[12px] text-muted">{c.sub}</span>
          </span>
          {c.key === value && <Check size={16} strokeWidth={2.4} className="shrink-0" aria-hidden />}
        </button>
      ))}
    </div>
  );
}
