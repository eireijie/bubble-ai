/** A short line at the bottom of the Files screen: what just happened, or what went wrong. */
import { useSyncExternalStore } from "react";
import { cx } from "../../components/ui.tsx";
import { LAYER } from "../../components/layers.ts";

export interface Notice {
  text: string;
  bad?: boolean;
  action?: { label: string; run(): void };
}

let current: (Notice & { n: number }) | null = null;
let n = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const emit = () => listeners.forEach((l) => l());

export function notify(notice: Notice | null) {
  clearTimeout(timer);
  current = notice && { ...notice, n: ++n };
  if (notice) timer = setTimeout(() => notify(null), notice.bad || notice.action ? 8000 : 4000);
  emit();
}
export const fail = (e: unknown) => notify({ text: (e as Error).message, bad: true });

export function Notices() {
  const notice = useSyncExternalStore(
    subscribe,
    () => current,
    () => current,
  );
  return (
    <div role="status" aria-live="polite" className={cx("pointer-events-none fixed inset-x-0 bottom-20 flex justify-center px-4", LAYER.toast)}>
      {notice && (
        <div className="pointer-events-auto flex items-center gap-3 max-w-[520px] rounded-xl border border-line bg-card shadow-panel pl-4 pr-2 py-2 text-sm">
          <span className={cx("py-1", notice.bad && "text-bad")}>{notice.text}</span>
          {notice.action && (
            <button
              type="button"
              className="btn btn-ghost max-md:h-11"
              onClick={() => {
                notify(null);
                notice.action!.run();
              }}
            >
              {notice.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
