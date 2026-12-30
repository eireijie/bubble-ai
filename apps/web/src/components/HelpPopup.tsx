import { useEffect, useRef, useState } from "react";
import { toBody, useOverlay } from "../overlays.ts";
import { Monitor } from "lucide-react";
import { openFull, useFullView } from "../computer/fullView.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { ScreenThumb } from "./Screen.tsx";
import { AgentAvatar, timeAgo } from "./ui.tsx";
import { CardButton, dismissHelp, helpKey, useHelpSeen } from "./InboxParts.tsx";
import { useWaitingOnYou } from "../store.ts";

/**
 * An agent asked you to do something on its computer (sign in, type a code): a card says who
 * and what, with a look at its screen. "Open computer" opens its full view, where you take control;
 * "Not now" means later: the request stays in the chat, on Computers and in the Inbox.
 */
export function HelpPopup() {
  const { help } = useWaitingOnYou();
  const agents = useStore((s) => s.agents);
  const seen = useHelpSeen();
  const full = useFullView((s) => s.open);
  // the request whose computer you opened: done with once that view closes again
  const [opened, setOpened] = useState<ComputerInfo | null>(null);
  useEffect(() => {
    if (!opened || full) return;
    dismissHelp(opened);
    setOpened(null);
  }, [full]);
  const c = opened ? undefined : help.find((x) => !seen.includes(helpKey(x)));
  const agent = c && agents.find((a) => a.id === c.help!.agentId);
  const id = useRef(Symbol("help")).current;
  useOverlay(id, "help", !!c && !!agent);
  if (!c || !agent) return null;
  return toBody(
    <div className="fixed inset-0 win:top-(--wc-h) z-50 bg-black/60 flex items-start md:items-center justify-center px-3.5 pt-[150px] md:pt-0" role="presentation">
      <div role="dialog" aria-modal="true" aria-label={`${agent.name} needs your help`} className="w-full max-w-[460px] rounded-xl bg-card border border-control-line shadow-panel p-5 flex flex-col gap-3.5">
        <div className="flex items-center gap-3">
          <AgentAvatar agent={agent} size={44} live />
          <div className="min-w-0 flex-1">
            <h2 className="t-title">{agent.name} needs your help</h2>
            <p className="text-sm text-faint">
              On {c.name} · {timeAgo(c.help!.at)}
            </p>
          </div>
        </div>
        {c.help!.request && <p className="rounded-xl bg-panel p-3.5 text-body leading-snug">“{c.help!.request}”</p>}
        <div className="rounded-xl overflow-hidden border border-line bg-black/40 h-[120px] grid place-items-center text-sm text-faint">
          {c.online ? (
            <ScreenThumb computer={c} refreshMs={4000} className="w-full h-full object-cover" />
          ) : (
            <span className="inline-flex items-center gap-2">
              <Monitor size={20} strokeWidth={1.8} /> {c.name} screen
            </span>
          )}
        </div>
        <CardButton
          tone="primary"
          className="h-[50px] md:h-11"
          onClick={() => {
            // in the click itself, or the browser won't give it the whole screen
            openFull({ computerId: c.id, agentId: c.help!.agentId });
            setOpened(c);
          }}
        >
          Open computer
        </CardButton>
        <CardButton tone="ghost" onClick={() => dismissHelp(c)}>
          Not now
        </CardButton>
      </div>
    </div>,
  );
}
