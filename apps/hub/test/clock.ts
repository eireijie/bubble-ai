/**
 * A clock for tests that check "today". Tests make time pass by handing the hub a later time
 * (`deliver(later(3))`, `tick(later(5))`), while the runs that time is checked against are stamped by
 * the real clock. A few minutes before midnight the two fall on different days, so what an agent used
 * "today" no longer counts and a limit that should hold doesn't.
 *
 * `runClockFrom(at)` makes `Date` (and only `Date`) read as if it were `at`, running on in real time
 * from there: timers, timeouts and the order things happen in stay as they are, unlike a frozen fake
 * clock. Returns the undo.
 */
const RealDate = Date;
let offset = 0;

const ShiftedDate = new Proxy(RealDate, {
  construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [target.now() + offset], newTarget),
  // `Date()` called without `new` gives the time as a string
  apply: (target) => new target(target.now() + offset).toString(),
  get: (target, prop, receiver) => (prop === "now" ? () => target.now() + offset : Reflect.get(target, prop, receiver)),
});

export function runClockFrom(at: Date | string): () => void {
  offset = new RealDate(at).getTime() - RealDate.now();
  globalThis.Date = ShiftedDate;
  return () => {
    offset = 0;
    globalThis.Date = RealDate;
  };
}

/** Today (UTC, on the real clock) at `hh:mm` UTC. */
export function todayAt(hhmm: string): Date {
  return new RealDate(`${new RealDate(RealDate.now()).toISOString().slice(0, 10)}T${hhmm}:00.000Z`);
}
