/**
 * The screen in a view of an agent's computer: the live picture, in the screen's own shape, the frame while
 * you have control, and in its place, when it can't show, why and what to do about it. Files dropped on it
 * go to the computer, and copy and paste work across while you have control.
 */
import { useState, type ReactNode } from "react";
import { Loader2, Monitor, MonitorOff } from "lucide-react";
import { remotePlatform, useClipboardSync } from "../components/ComputerSync.tsx";
import { LiveScreen, ScreenThumb, type ScreenInput } from "../components/Screen.tsx";
import { cx } from "../components/ui.tsx";
import { UNSEEN } from "./control.ts";
import { useFullView } from "./fullView.ts";
import { useUnwatched } from "../seen.ts";
import type { Viewer } from "./useViewer.tsx";
import "./computer.css";

export interface ScreenProps {
  viewer: Viewer;
  className?: string;
  /** a click on the picture takes control (that click doesn't reach the computer) */
  clickTakes?: boolean;
  /** what's done on it, while a task is taught */
  taught?: { input(i: ScreenInput): void; typing(): void; press(): void };
  /** something over the picture */
  children?: ReactNode;
}

/** Why the screen can't show, with the one press that would help. */
export function ScreenOff({ viewer: v }: { viewer: Viewer }) {
  if (v.state.shows) return null;
  const Icon = v.wake || !v.computer.online ? MonitorOff : Monitor;
  return (
    <div className="cv-off" data-testid="screen-off">
      {v.state.waiting ? <Loader2 size={20} className="animate-spin" aria-hidden /> : <Icon size={20} aria-hidden />}
      <p>{v.state.text}</p>
      {v.wake && (
        <button type="button" className="cv-pill" disabled={v.wake.busy} onClick={v.wake.run}>
          {v.wake.busy && <Loader2 size={14} className="animate-spin" aria-hidden />}
          {v.wake.label}
        </button>
      )}
    </div>
  );
}

export function ComputerScreen({ viewer: v, className, clickTakes, taught, children }: ScreenProps) {
  const { computer: c, control } = v;
  const sync = useClipboardSync(c, control.mine && !taught, remotePlatform(c, null), v.screenOf);
  const [size, setSize] = useState({ width: 16, height: 10 });
  const [dropping, setDropping] = useState(false);
  const ratio = size.width / size.height;
  // the full view is over this page: one live picture is enough
  const covered = useFullView((s) => !!s.open) && v.where === "page" && !taught;
  // nor for nobody: a computer that's being watched stays on, and its picture costs both ends. It's back once this
  // window is. While you have control it stays until the window is put away (seen.ts). While you point it waits
  // longer: what you've picked goes with the picture
  const unseen = useUnwatched(control.mine, v.pointing ? 5 * 60_000 : UNSEEN) && !taught;
  return (
    <div className={cx("cv-area", className)}>
      <div className="cv-fit" data-control={(control.mine && v.state.shows) || undefined} style={v.state.shows ? { aspectRatio: `${ratio}`, width: `min(100cqw, 100cqh * ${ratio})` } : { width: "100%", height: "100%" }}>
        {v.state.shows ? (
          <div
            className="absolute inset-0"
            onKeyDownCapture={sync.onKeyDownCapture}
            onDragOver={(e) => {
              if (!v.files || !e.dataTransfer.types.includes("Files")) return;
              e.preventDefault();
              setDropping(true);
            }}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropping(false)}
            onDrop={(e) => {
              setDropping(false);
              if (!v.files || !e.dataTransfer.files.length) return;
              e.preventDefault();
              void v.send([...e.dataTransfer.files]);
            }}
          >
            {unseen ? null : covered ? <ScreenThumb computer={c} agentId={v.screenOf} quiet className="size-full rounded-none" /> : <LiveScreen
              key={`${c.id}/${v.screenOf ?? ""}`}
              ref={v.screen}
              computer={c}
              agentId={v.screenOf}
              control={control.mine}
              noRing
              compact
              pointing={v.pointing}
              drawing={v.drawing}
              onStopPointing={() => v.point(false)}
              onPicks={v.picked}
              onPicture={v.onPicture}
              onSize={setSize}
              onInput={taught?.input}
              onTyping={taught?.typing}
              onPress={taught?.press}
              onTakeControl={clickTakes && control.can && !control.mine && !taught ? () => void control.take() : undefined}
              onActivity={control.used}
            />}
          </div>
        ) : (
          <ScreenOff viewer={v} />
        )}
        {control.mine && v.state.shows && <div className="cv-frame" data-testid="control-frame" />}
        {dropping && <div className="cv-drop">Drop to send</div>}
        {sync.note && (
          <span className="pointer-events-none absolute left-1/2 top-2 z-20 max-w-[90%] -translate-x-1/2 truncate rounded-[8px] bg-black/70 px-3 py-1 text-xs text-white" role="status">
            {sync.note}
          </span>
        )}
        {children}
      </div>
    </div>
  );
}
