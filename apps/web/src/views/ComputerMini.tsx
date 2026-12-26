import { useState } from "react";
import { plainStep } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { ScreenThumb } from "../components/Screen.tsx";
import { PillButton } from "../components/kit.tsx";
import { inControl, useComputerState, watchBlock, watchHref } from "./computerState.ts";
import "../components/ComputerCard.css";

/** "https://hollismill.example/orders?x=1" → "hollismill.example/orders" */
export const addressLine = (url: string) => url.replace(/^[a-z]+:\/\//i, "").replace(/[?#].*$/, "").replace(/\/$/, "");

/**
 * The card for an agent's computer in a chat (board "ComputerCard"): a picture of its screen, what
 * it's doing, whose it is, and Take over / Watch. With `request` the agent asked for a hand; once
 * it was handed back the card says so. With `agentId` on the shared computer, that agent's screen.
 */
export function ComputerMini({ computer, request, agentName, agentId }: { computer: ComputerInfo; request?: string; agentName?: string; agentId?: string }) {
  const me = useStore((s) => s.me);
  const agent = useStore((s) => s.agents.find((a) => a.id === agentId));
  const run = useStore((s) => Object.values(s.live).find((r) => r.agentId === agentId));
  const state = useComputerState(computer);
  const [page, setPage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const own = computer.screens ? agentId : undefined;
  const watch = watchHref(computer.id, own);
  const name = agent?.name ?? agentName;
  const whose = computer.kind === "window" && name ? `${name}'s window` : own && name ? `${name}'s screen` : computer.name;
  // a hand asked for while it works shows on the live card too
  const ask = request ?? (computer.help && computer.help.agentId === agentId ? computer.help.request : undefined);
  const asking = !!ask && !!computer.help;
  const controller = computer.controller;
  const held = !!controller && controller.id === me?.user.id;
  const mine = inControl(computer, me?.user.id, agentId);
  const block = watchBlock(computer);
  // the same rule as the computer's own page: nothing to take over until its screen is there, and never a device's own
  const canControl = !!me && me.role !== "guest" && computer.kind !== "device" && computer.online && !computer.paused && !block && computer.status !== "error" && (!controller || held);

  // its latest move on this computer, while it's fresh; else the tool its run is on
  const act = computer.activity;
  const moved = act && act.agentId === agentId && Date.now() - new Date(act.at).getTime() < 60_000 ? act.text : null;
  const doing = ask || moved || (run?.last ? plainStep(run.last.name, run.last.input) : "Using its computer");
  // why it can't be used right now, or who has it, after whose it is
  const why = asking ? "Needs you" : state.working || state.label === "Ready" || (held && !mine) ? (ask ? "Helped" : null) : state.label;

  const control = async (take: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await api("POST", `/api/computers/${computer.id}/control`, { take, ...(own ? { agent: own } : {}) });
      if (take) location.hash = watch;
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="cc" aria-label={`${whose}: ${doing}`}>
      {/* the picture opens it too; the Watch pill is the one for keyboards and screen readers */}
      <a href={watch} className="cc-screen" tabIndex={-1} aria-hidden>
        {page && <span className="cc-address"><span>{addressLine(page)}</span></span>}
        <ScreenThumb computer={computer} refreshMs={3000} agentId={agentId} quiet className="cc-shot" onPage={setPage} />
      </a>
      <div className="cc-foot">
        <div className="cc-words">
          <div className="cc-doing">{doing}</div>
          <div className="cc-whose">
            {whose}
            {why && <span className={asking ? "text-st-needs" : undefined}> · {why}</span>}
          </div>
          {error && <div className="text-xs text-bad" role="alert">{error}</div>}
        </div>
        <div className="cc-acts">
          {canControl && (
            <PillButton main={asking && !mine} disabled={busy} onClick={() => void control(!mine)}>
              {mine ? "Hand back" : "Take over"}
            </PillButton>
          )}
          <a href={watch} className={`kit-pill${asking && canControl && !mine ? "" : " is-main"}`}>
            Watch
          </a>
        </div>
      </div>
    </section>
  );
}
