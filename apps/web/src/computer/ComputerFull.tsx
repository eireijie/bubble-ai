/**
 * The full view of an agent's computer (board ComputerFull): black, over everything, in real full screen
 * where the browser allows it. Escape leaves it only while you don't have control; with control it belongs
 * to the computer.
 */
import { useEffect, useRef } from "react";
import type { Agent } from "@bubble-ai/core";
import { isTopOverlay, toBody, useOverlay } from "../overlays.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { BarNote, ComputerBar } from "./ComputerBar.tsx";
import { ComputerScreen } from "./ComputerScreen.tsx";
import { KeysRow, SidePanel } from "./Panels.tsx";
import { useFloat } from "./float.ts";
import { closeFull, keepEscape, useFullView } from "./fullView.ts";
import { liveOne } from "./liveOne.ts";
import { useViewer } from "./useViewer.tsx";

export function ComputerFull({ computer, agent, request, panel, onClose }: { computer: ComputerInfo; agent?: Agent; request?: string; panel?: "files"; onClose: () => void }) {
  // a computer that's gone from the list stays as it was, and says so
  const now = useStore((s) => s.computers.find((c) => c.id === computer.id));
  const close = useRef(onClose);
  close.current = onClose;
  const leave = () => close.current();
  const v = useViewer({ computer: now ?? { ...computer, online: false }, agent, where: "full", request, done: leave });
  const float = useFloat(v, leave);
  const { mine } = v.control;
  const mineRef = useRef(mine);
  mineRef.current = mine;
  const box = useRef<HTMLDivElement>(null);
  const id = useRef(Symbol("screen")).current;
  useOverlay(id, "screen");

  useEffect(() => liveOne.big(), []);
  useEffect(() => {
    if (panel) v.open(panel);
    const from = document.activeElement as HTMLElement | null;
    box.current?.focus({ preventScroll: true });
    return () => {
      if (from?.isConnected) from.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !mineRef.current && isTopOverlay(id)) leave();
    };
    // leaving the browser's full screen (its own Escape, the green button) leaves this too, unless you have control
    let whole = !!document.fullscreenElement;
    const onWhole = () => {
      if (whole && !document.fullscreenElement && !mineRef.current) leave();
      whole = !!document.fullscreenElement;
      if (whole && mineRef.current) keepEscape(true);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onWhole);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("fullscreenchange", onWhole);
    };
  }, []);
  useEffect(() => {
    if (!mine) return;
    keepEscape(true);
    return () => keepEscape(false);
  }, [mine]);
  // Tab stays inside it: what's under it can't be seen
  const onTab = (e: React.KeyboardEvent) => {
    // on the screen, with control, Tab is for the page there
    if (e.key !== "Tab" || e.defaultPrevented || !isTopOverlay(id) || (e.target as Element).closest?.("[data-control]")) return;
    const all = [...(box.current?.querySelectorAll<HTMLElement>("button:not(:disabled), [href], input, [tabindex]:not([tabindex='-1'])") ?? [])].filter((el) => el.offsetParent !== null);
    if (!all.length) return;
    const at = document.activeElement;
    const to = e.shiftKey ? (at === all[0] || at === box.current ? all.at(-1) : null) : at === all.at(-1) ? all[0] : null;
    if (!to) return;
    e.preventDefault();
    to.focus();
  };

  return toBody(
    <div ref={box} className="cv-full cv-dark safe-top safe-bottom" role="dialog" aria-modal="true" aria-label={v.whose} tabIndex={-1} data-computer onKeyDown={onTab} style={{ outline: "none" }}>
      <ComputerBar viewer={v} face={28} heading float={float} full={{ label: "Leave full screen", on: true, onSelect: leave }} />
      <BarNote viewer={v} />
      <ComputerScreen viewer={v} />
      <SidePanel viewer={v} />
      <KeysRow viewer={v} />
    </div>,
  );
}

/** Whichever computer is open full, over the app. One place for all the views that open one. */
export function FullViewHost() {
  const open = useFullView((s) => s.open);
  const computer = useStore((s) => s.computers.find((c) => c.id === open?.computerId));
  const agent = useStore((s) => s.agents.find((a) => a.id === open?.agentId));
  // keeps showing one that has just been removed, until it's closed
  const last = useRef<ComputerInfo | undefined>(undefined);
  if (computer) last.current = computer;
  const shown = computer ?? (last.current?.id === open?.computerId ? last.current : undefined);
  useEffect(() => {
    if (!open) last.current = undefined;
  }, [open]);
  if (!open || !shown) return null;
  return <ComputerFull key={open.n} computer={shown} agent={agent} panel={open.panel} onClose={closeFull} />;
}
