import { useRef, useState } from "react";

/** Drops a call for a key that is already running (a double click). Pure, so it can be tested without a DOM. */
export function createFlight(onChange?: (keys: ReadonlySet<string>) => void) {
  const keys = new Set<string>();
  return {
    has: (key = "") => keys.has(key),
    /** Runs fn unless the same key is in flight; resolves undefined when dropped. The key is freed even if fn throws. */
    async run<T>(key: string, fn: () => Promise<T>): Promise<T | undefined> {
      if (keys.has(key)) return undefined;
      keys.add(key);
      onChange?.(new Set(keys));
      try {
        return await fn();
      } finally {
        keys.delete(key);
        onChange?.(new Set(keys));
      }
    },
  };
}

/** Which keys are running, plus run(key, fn) that ignores a second call for the same key. */
export function useInFlight() {
  const [active, setActive] = useState<ReadonlySet<string>>(new Set());
  const flight = useRef<ReturnType<typeof createFlight>>(null);
  flight.current ??= createFlight(setActive);
  return { active, has: (key = "") => active.has(key), run: flight.current.run };
}

/** One in-flight action: busy for disabling the button, run(fn) drops re-entrant calls. */
export function useBusy() {
  const f = useInFlight();
  return { busy: f.has(), run: <T,>(fn: () => Promise<T>) => f.run("", fn) };
}

/** Runs `fn` unless one is already running on this lock (a second click or Enter while the first is in flight does nothing). */
export async function runOnce<T>(lock: { current: boolean }, fn: () => Promise<T>): Promise<T | undefined> {
  if (lock.current) return undefined;
  lock.current = true;
  try {
    return await fn();
  } finally {
    lock.current = false;
  }
}

/** [busy, run]: the same as useBusy, as a pair. */
export function useInflight(): [boolean, <T>(fn: () => Promise<T>) => Promise<T | undefined>] {
  const { busy, run } = useBusy();
  return [busy, run];
}
