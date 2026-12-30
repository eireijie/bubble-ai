import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button, Modal } from "../components/ui.tsx";
import { go } from "../router.ts";
import { useStore } from "../store.ts";
import { sendTaught } from "./sending.ts";
import { recorder, sentence, startTeaching, takeAgain, useNotNow, type NotNow } from "./startTeaching.ts";

/** The Mac app's pictures are JPEG bytes by step id. */
const jpegs = (images: Record<string, Uint8Array>) => Object.fromEntries(Object.entries(images).map(([id, bytes]) => [id, new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "image/jpeg" })]));

/** A small dialog with what it couldn't do and one button for what to do instead. */
function Why({ title, why, action, onAction, onClose }: { title: string; why: string; action: string; onAction: () => void; onClose: () => void }): ReactNode {
  return (
    <Modal title={title} onClose={onClose} still>
      <div className="space-y-4">
        <p className="text-[14px] leading-5">{why}</p>
        <div className="flex justify-end">
          <Button variant="primary" autoFocus onClick={onAction}>
            {action}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Teaching a task, wherever it was started: hands a recording the Mac app finished to `sendTaught`, and
 * says why one couldn't start or stopped. Mounted once in the app (not in the bubble's or a small chat's
 * window), since the Mac app hands a recording to whichever page asks.
 */
export function TeachingHost() {
  const notNow = useSyncExternalStore(useNotNow.subscribe, () => useNotNow.getState().now);
  const whose = useSyncExternalStore(useStore.subscribe, () => recorder(useStore.getState().me));
  const [stopped, setStopped] = useState<string | null>(null);

  useEffect(() => {
    const teach = window.wispDesktop?.teach;
    if (!teach) return;
    const done = teach.onDone((t) => void sendTaught({ agentId: t.agentId, recording: t.recording, pictures: jpegs(t.images) }), whose);
    const over = teach.onOver(({ why }) => {
      // nothing comes of it, so neither does what it was for (Record again)
      takeAgain();
      if (why) setStopped(why);
    });
    return () => {
      done();
      over();
    };
  }, [whose]);

  const close = () => useNotNow.setState({ now: null });
  const instead = ({ agentId, offer, again }: NotNow) => {
    close();
    if (offer === "computer") void startTeaching({ agentId, where: "computer", ...(again ? { again } : {}) });
    else if (offer === "set-up") go({ view: "agents", agentId, tab: "computer" });
  };
  if (notNow) {
    const action = notNow.offer === "computer" ? `Use ${notNow.agentName}'s computer` : notNow.offer === "set-up" ? "Set up a computer" : "OK";
    return <Why title={`Show ${notNow.agentName} a task`} why={notNow.why} action={action} onAction={() => instead(notNow)} onClose={close} />;
  }
  return stopped ? <Why title="Teach a task" why={sentence(stopped)} action="OK" onAction={() => setStopped(null)} onClose={() => setStopped(null)} /> : null;
}
