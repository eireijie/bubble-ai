/**
 * Does `job` every `ms`, until it's stopped. Gives what stops it.
 *
 * One that's still at it then (waiting for an app to answer, say) isn't waited for, and finds the database closed when
 * it goes on. That's the end of it, not a fault: nobody is there to catch it, and it would take the hub down before the
 * rest is put away. Any other failure is said, as always.
 */
export function repeat(ms: number, job: () => Promise<unknown>): () => void {
  let on = true;
  const timer = setInterval(() => {
    job().catch((e) => {
      if (on) throw e;
    });
  }, ms);
  timer.unref();
  return () => {
    on = false;
    clearInterval(timer);
  };
}
