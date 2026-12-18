import { FolderOpen, KeyRound, Lock, Monitor, Puzzle, Server, ScreenShare, ShieldCheck, SlidersHorizontal } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { Agent } from "@bubble-ai/core";
import type { Route } from "../../router.ts";
import { BubbleSlot } from "./Stage.tsx";

interface Row { title: string; text: string; route: Route; Icon: LucideIcon }
interface Group { label: string; rows: Row[] }

/** Every destination the later editors offer, in three short groups. Nothing here duplicates a setting or grants anything. */
export function advancedGroups(agent: Pick<Agent, "id">): Group[] {
  return [
    { label: "AI", rows: [
      { title: "AI and model", text: "App, account, model, effort", route: { view: "agents", agentId: agent.id, tab: "model" }, Icon: SlidersHorizontal },
      { title: "Permissions", text: "What it may do", route: { view: "agents", agentId: agent.id, tab: "permissions" }, Icon: ShieldCheck },
    ] },
    { label: "Devices", rows: [
      { title: "Server and devices", text: "Where agents run", route: { view: "settings", page: "devices" }, Icon: Server },
      { title: "Agent computers", text: "Shared desktops for agents", route: { view: "computers", computerId: null }, Icon: Monitor },
      { title: "Remote desktop app", text: "Your own app, opt-in", route: { view: "marketplace", app: "m:remoteDesktop" }, Icon: ScreenShare },
    ] },
    { label: "Memory and tools", rows: [
      { title: "Memory vault", text: "Folder, import, sharing", route: { view: "settings", page: "security" }, Icon: FolderOpen },
      { title: "Access rules", text: "Who reads and edits", route: { view: "settings", page: "memory" }, Icon: Lock },
      { title: "Passwords", text: "1Password connection", route: { view: "settings", page: "logins" }, Icon: KeyRound },
      { title: "Skills, apps and mods", text: "Add capabilities", route: { view: "marketplace", section: "all" }, Icon: Puzzle },
    ] },
  ];
}

export function AdvancedStep({ agent, onOpen, onNext }: { agent: Agent; onOpen(route: Route): void; onNext(): void }) {
  const [ai, devices, memory] = advancedGroups(agent);
  const list = (g: Group) => <section key={g.label} aria-label={g.label}>
    <h2 className="mb-2 px-1 text-xs font-medium text-muted">{g.label}</h2>
    <div className="overflow-hidden rounded-xl border border-line bg-panel">
      {g.rows.map(row => <button key={row.title} type="button" className="flex min-h-11 w-full items-center gap-3 border-b border-line px-3.5 py-1.5 text-left last:border-0 hover:bg-hover" onClick={() => onOpen(row.route)}>
        <row.Icon size={16} className="shrink-0 text-muted" aria-hidden />
        <span className="min-w-0 flex-1"><span className="block text-[15px] leading-5 sm:text-sm">{row.title}</span><span className="block truncate text-xs leading-4 text-muted">{row.text}</span></span>
      </button>)}
    </div>
  </section>;
  return <div className="flex w-full max-w-[720px] flex-col items-center">
    <BubbleSlot size={64} />
    <h1 className="ob-title mt-4">Fine-tune your setup</h1>
    <p className="ob-sub">All optional.</p>
    <div className="mt-6 grid w-full gap-6 md:grid-cols-2">
      <div className="flex flex-col gap-6">{list(ai)}{list(devices)}</div>
      <div>{list(memory)}</div>
    </div>
    <button type="button" className="ob-primary mt-8 w-full max-w-[280px]" onClick={onNext}>Continue</button>
  </div>;
}
