import { useStore } from "../store.ts";
import type { TeamTemplate } from "@bubble-ai/core";

/**
 * Making a team, from a pop-up or a page. The builder sits over the app but under pop-ups, so the
 * pop-up it was asked from (`close`) closes first.
 */
export function openTeamFlow(from: { name?: string; template?: TeamTemplate }, close?: () => void): void {
  const open = () => useStore.setState({ channelBrowser: { sectionId: null, create: true, ...from } });
  if (!close) return open();
  // the builder closes when the address changes: open it once the pop-up's address is gone
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    window.removeEventListener("hashchange", later);
    open();
  };
  const later = () => setTimeout(run, 0);
  window.addEventListener("hashchange", later);
  setTimeout(run, 400);
  close();
}
