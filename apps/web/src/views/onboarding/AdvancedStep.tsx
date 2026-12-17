import { ChevronRight } from "lucide-react";
import type { Agent } from "@bubble-ai/core";
import type { Route } from "../../router.ts";
import { BubbleSlot } from "./Stage.tsx";

/** Reuse the later editors, with no duplicate setup settings or automatic grants. */
export function AdvancedStep({ agent, onOpen, onNext }: { agent: Agent; onOpen(route: Route): void; onNext(): void }) {
  const rows: { title: string; text: string; route: Route }[] = [
    { title: "AI, model and sessions", text: "Harness, provider account, model, effort and run history", route: { view: "agents", agentId: agent.id, tab: "model" } },
    { title: "Server and execution devices", text: "Where Bubble lives and which devices run your agents", route: { view: "settings", page: "devices" } },
    { title: "Private agent desktops", text: "One shared computer, a separate display and browser profile for each agent", route: { view: "computers", computerId: null } },
    { title: "Shared memory vault", text: "Choose a folder, import notes and review who can read or edit", route: { view: "settings", page: "security" } },
    { title: "Memory access rules", text: "See and change effective note-sharing defaults", route: { view: "settings", page: "memory" } },
    { title: "Password vault · 1Password", text: "Optional service-account connection; keep secrets out of chat", route: { view: "settings", page: "logins" } },
    { title: "Skills, apps and mods", text: "Add capabilities deliberately; review each connection's permissions", route: { view: "marketplace", section: "all" } },
    { title: "Permissions and approvals", text: "What this agent may do, and when it must ask", route: { view: "agents", agentId: agent.id, tab: "permissions" } },
    { title: "External remote desktop", text: "Opt in to your own remote-desktop app and its separate login", route: { view: "marketplace", app: "m:remoteDesktop" } },
  ];
  return <div className="flex w-full max-w-[640px] flex-col items-center">
    <BubbleSlot size={64} />
    <h1 className="ob-title mt-4">Make room for bigger things</h1>
    <p className="ob-sub">Everything here is optional. You can change it later in Settings.</p>
    <div className="mt-5 w-full overflow-hidden rounded-xl border border-line">
      {rows.map(row => <button key={row.title} type="button" className="flex w-full items-center gap-3 border-b border-line px-4 py-3 text-left last:border-0 hover:bg-hover" onClick={() => onOpen(row.route)}>
        <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">{row.title}</span><span className="mt-0.5 block text-xs leading-5 text-muted">{row.text}</span></span><ChevronRight size={16} className="shrink-0 text-muted" />
      </button>)}
    </div>
    <button type="button" className="ob-primary mt-6 w-full max-w-[280px]" onClick={onNext}>Continue</button>
  </div>;
}
