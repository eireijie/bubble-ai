/** Your signature: drawn, typed or from a picture. Only you can put it on a page. */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Button, cx, Input, Modal } from "../../../components/ui.tsx";
import { clearPaper, cut, remember, remembered, type Signature } from "./signature.ts";

const INK = "#10162f";
const SCRIPT = '"Snell Roundhand", "Segoe Script", "Brush Script MT", "Apple Chancery", cursive';
type Way = "draw" | "type" | "picture";

export function SignDialog({ userId, onUse, onClose }: { userId: string; onUse(signature: Signature): void; onClose(): void }) {
  const [last, setLast] = useState(() => remembered(userId));
  const [way, setWay] = useState<Way>("draw");
  const [name, setName] = useState("");
  const [picture, setPicture] = useState<Signature | null>(null);
  const [drawn, setDrawn] = useState(false);
  const [keep, setKeep] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const pad = useRef<HTMLCanvasElement>(null);
  const pen = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const c = pad.current;
    if (!c) return;
    const density = Math.min(3, window.devicePixelRatio || 1);
    c.width = c.clientWidth * density;
    c.height = c.clientHeight * density;
    const ctx = c.getContext("2d")!;
    ctx.scale(density, density);
    ctx.lineWidth = 2.4;
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.strokeStyle = ctx.fillStyle = INK;
    setDrawn(false);
  }, [way]);

  const spot = (e: ReactPointerEvent) => {
    const r = pad.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const down = (e: ReactPointerEvent) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pen.current = spot(e);
    const ctx = pad.current!.getContext("2d")!;
    ctx.beginPath();
    ctx.arc(pen.current.x, pen.current.y, 1.2, 0, Math.PI * 2);
    ctx.fill();
    setDrawn(true);
  };
  const move = (e: ReactPointerEvent) => {
    if (!pen.current) return;
    const next = spot(e);
    const ctx = pad.current!.getContext("2d")!;
    ctx.beginPath();
    ctx.moveTo(pen.current.x, pen.current.y);
    ctx.lineTo(next.x, next.y);
    ctx.stroke();
    pen.current = next;
  };
  const up = () => (pen.current = null);

  const typed = (): Signature | null => {
    const text = name.trim();
    if (!text) return null;
    const c = document.createElement("canvas");
    const ctx = c.getContext("2d")!;
    const font = `96px ${SCRIPT}`;
    ctx.font = font;
    c.width = Math.min(2000, Math.ceil(ctx.measureText(text).width) + 80);
    c.height = 180;
    ctx.font = font;
    ctx.fillStyle = INK;
    ctx.textBaseline = "middle";
    ctx.fillText(text, 30, 90);
    return cut(c);
  };

  const chosen = async (file: File | undefined) => {
    setError(null);
    setPicture(null);
    if (!file) return;
    try {
      const bitmap = await createImageBitmap(file);
      const shrink = Math.min(1, 1000 / Math.max(bitmap.width, bitmap.height));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(bitmap.width * shrink));
      c.height = Math.max(1, Math.round(bitmap.height * shrink));
      const ctx = c.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0, c.width, c.height);
      const pixels = ctx.getImageData(0, 0, c.width, c.height);
      clearPaper(pixels.data);
      ctx.putImageData(pixels, 0, 0);
      const out = cut(c);
      if (!out) setError("That picture looks blank.");
      setPicture(out);
    } catch {
      setError("That picture can't be read. Use a PNG or JPG.");
    }
  };

  const use = (signature: Signature | null) => {
    if (!signature) return setError("There's nothing there yet.");
    remember(userId, keep ? signature : null);
    onUse(signature);
  };
  const ready = way === "draw" ? drawn : way === "type" ? !!name.trim() : !!picture;
  const tab = (id: Way, label: string) => (
    <button type="button" role="tab" id={`sign-${id}`} aria-selected={way === id} className="chip max-md:h-11" onClick={() => (setWay(id), setError(null))}>
      {label}
    </button>
  );
  const paper = "w-full h-40 rounded-xl border border-line bg-white";

  return (
    <Modal title="Your signature" onClose={onClose}>
      <div className="flex flex-col gap-4">
        {last && (
          <div className="flex flex-col gap-2">
            <div className="grid place-items-center h-20 rounded-xl border border-line bg-white p-2">
              <img src={last.data} alt="Your last signature" className="max-h-full max-w-full" />
            </div>
            <div className="flex gap-2">
              <Button variant="primary" className="max-md:h-11" autoFocus onClick={() => onUse(last)}>
                Use this one
              </Button>
              <Button variant="ghost" className="max-md:h-11" onClick={() => (remember(userId, null), setLast(null))}>
                Forget it
              </Button>
            </div>
          </div>
        )}
        <div role="tablist" aria-label="How to sign" className="flex gap-2">
          {tab("draw", "Draw")}
          {tab("type", "Type")}
          {tab("picture", "Picture")}
        </div>
        <div role="tabpanel" aria-labelledby={`sign-${way}`} className="flex flex-col gap-2">
          {way === "draw" && (
            <>
              <canvas ref={pad} aria-label="Draw your signature here" className={cx(paper, "touch-none cursor-crosshair")} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
              <button
                type="button"
                className="btn btn-ghost self-start -ml-2 max-md:h-11"
                onClick={() => {
                  pad.current!.getContext("2d")!.clearRect(0, 0, pad.current!.width, pad.current!.height);
                  setDrawn(false);
                }}
              >
                Clear
              </button>
            </>
          )}
          {way === "type" && (
            <>
              <Input aria-label="Your name" placeholder="Your name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && use(typed())} />
              <div className={cx(paper, "grid place-items-center overflow-hidden text-[40px] text-[#10162f]")} style={{ fontFamily: SCRIPT }} aria-hidden>
                <span className="whitespace-nowrap">{name}</span>
              </div>
            </>
          )}
          {way === "picture" && (
            <>
              <label className="btn btn-secondary self-start max-md:h-11 cursor-pointer focus-within:ring-2 focus-within:ring-ring">
                Choose a picture
                <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" onChange={(e) => void chosen(e.target.files?.[0])} />
              </label>
              <div className={cx(paper, "grid place-items-center p-3")}>{picture && <img src={picture.data} alt="The signature from your picture" className="max-h-full max-w-full" />}</div>
            </>
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        )}
        <label className="flex items-center gap-2.5 min-h-11 text-sm">
          <input type="checkbox" className="size-4 accent-(--ink)" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
          Remember on this device
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" className="max-md:h-11" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={last ? "default" : "primary"} className="max-md:h-11" disabled={!ready} onClick={() => use(way === "draw" ? cut(pad.current!) : way === "type" ? typed() : picture)}>
            Use signature
          </Button>
        </div>
      </div>
    </Modal>
  );
}
