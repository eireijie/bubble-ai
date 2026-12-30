/**
 * What was pointed at, inside the message that was sent: pictures three across, above the words, the
 * number on each and the name on hover. One without a picture is a small quiet tile with its name,
 * saying so (unless Words only, when none has one). A click opens it over the chat.
 */
import { useState, type CSSProperties } from "react";
import type { ScreenPick } from "@bubble-ai/core";
import { PickViewer } from "./PickViewer.tsx";
import { usePicture, useWordsOnly } from "./composer/pickStore.ts";
import "./composer/picks.css";

function Tile({ pick, noPicture, onOpen }: { pick: ScreenPick; /** say when it has none */ noPicture: boolean; onOpen?: () => void }) {
  const { url, failed } = usePicture(pick);
  const pictured = !failed && (!!url || !!pick.fileId);
  const none = noPicture && !pick.fileId;
  const Tag = onOpen ? "button" : "div";
  return (
    <Tag {...(onOpen ? { type: "button" as const, onClick: onOpen } : { role: "img" })} className="msg-pick" aria-label={pictured ? `Picture ${pick.n}, ${pick.name}` : `${pick.n}, ${pick.name}${none ? ", no picture" : ""}`}>
      {pictured && url && <img src={url} alt="" draggable={false} />}
      {!pictured && (
        <span className="msg-pick-words" aria-hidden>
          <span>{pick.name}</span>
          {none && <small>No picture</small>}
        </span>
      )}
      <span className="msg-pick-n" aria-hidden>{pick.n}</span>
      {pictured && <span className="msg-pick-name" aria-hidden>{pick.name}</span>}
    </Tag>
  );
}

/** `inert`: just the pictures, for the message menu's copy of a message. */
export function MessagePicks({ picks, inert }: { picks: ScreenPick[]; inert?: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  const noPicture = useWordsOnly(picks.some((p) => !p.fileId)) === false;
  return (
    <>
      <div className="msg-picks" style={{ "--cols": Math.min(3, picks.length) } as CSSProperties}>
        {picks.map((p, i) => (
          <Tile key={p.id} pick={p} noPicture={noPicture} onOpen={inert ? undefined : () => setOpen(i)} />
        ))}
      </div>
      {open !== null && <PickViewer picks={picks} start={open} onClose={() => setOpen(null)} />}
    </>
  );
}
