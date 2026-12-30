import { useEffect, useRef, useState, type RefObject } from "react";
import type { TaughtStep } from "@bubble-ai/core";
import { X } from "lucide-react";
import { fileUrl } from "../api.ts";
import { useBackCloses } from "../components/FilePreview.tsx";
import { Modal } from "../components/ui.tsx";
import { cropFor } from "./pictureCrop.ts";

/** Once it has been near the screen, so a long list only loads what's looked at. */
function useSeen(ref: RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !ref.current) return;
    if (typeof IntersectionObserver === "undefined") return setSeen(true);
    const watch = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: "300px" });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [seen]); // eslint-disable-line react-hooks/exhaustive-deps
  return seen;
}

/** A private picture's own address while it's shown, let go of afterwards. */
function usePicture(id: string | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!id) return;
    let mine: string | null = null;
    let gone = false;
    fileUrl(id).then(
      (u) => {
        if (gone) return URL.revokeObjectURL(u);
        mine = u;
        setUrl(u);
      },
      // a picture that's gone is no picture
      () => {},
    );
    return () => {
      gone = true;
      setUrl(null);
      if (mine) URL.revokeObjectURL(mine);
    };
  }, [id]);
  return url;
}

type Part = NonNullable<TaughtStep["on"]>["part"];
type Size = { width: number; height: number };

/** The small picture of where a step was done: the part round it with a mark, else the whole screen. Press it to see it large. */
export function StepPicture({ step, label }: { step: TaughtStep; label: string }) {
  const button = useRef<HTMLButtonElement>(null);
  const seen = useSeen(button);
  const url = usePicture(seen ? step.imageFileId : undefined);
  const [natural, setNatural] = useState<(Size & { box: Size }) | null>(null);
  const [large, setLarge] = useState(false);
  const crop = natural && cropFor(natural, natural.box, step.on?.part);
  return (
    <>
      <button ref={button} type="button" className="tt-th" aria-label={`Show the picture of ${label}`} disabled={!url} onClick={() => setLarge(true)}>
        {url && (
          <img
            src={url}
            alt=""
            draggable={false}
            style={crop ? { width: crop.width, height: crop.height, left: crop.left, top: crop.top } : { visibility: "hidden" }}
            onLoad={(e) => {
              const box = button.current!;
              setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight, box: { width: box.clientWidth, height: box.clientHeight } });
            }}
          />
        )}
        {crop?.mark && <i className="tt-tap" style={{ left: crop.mark.x, top: crop.mark.y }} />}
      </button>
      {large && url && <Large url={url} part={step.on?.part} label={label} onClose={() => setLarge(false)} />}
    </>
  );
}

function Large({ url, part, label, onClose }: { url: string; part: Part; label: string; onClose: () => void }) {
  useBackCloses(onClose);
  return (
    <Modal title={label} label={`The picture of ${label}`} headerless still wide onClose={onClose} className="tt-sheet is-picture">
      <div className="tt-foot">
        <button type="button" className="kit-round" aria-label="Close" onClick={onClose}>
          <X size={16} aria-hidden />
        </button>
      </div>
      <figure className="tt-large">
        <img src={url} alt={`The screen at ${label}`} />
        {part && <i className="tt-tap" style={{ left: `${(part.x + part.width / 2) * 100}%`, top: `${(part.y + part.height / 2) * 100}%` }} />}
      </figure>
    </Modal>
  );
}
