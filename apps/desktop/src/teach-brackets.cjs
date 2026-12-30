// The red corners round what's recorded while a task is taught, and the watch that keeps them there: they
// follow the window, go while it's out of sight, and say when it closed or turned private. The same signs
// and follower as sharing a screen has (work-signs.cjs, work-shared.cjs), in the recording's red: what's
// seen here is kept.
const { createSigns } = require("./work-signs.cjs");
const { createShared } = require("./work-shared.cjs");

function createBrackets({ BrowserWindow, screen, preload, eyes, log = () => {}, signs = createSigns({ BrowserWindow, preload, log }) }) {
  let lost = () => {};
  const followed = createShared({
    eyes, screen,
    signs: { see: (target) => signs.see(target && { ...target, recording: true }) },
    // nothing is read for an agent here
    see: { share() {} },
    isPrivate: (app, _pid, window) => eyes.isPrivate({ app, window }),
    onLost: (why) => lost(why),
  });
  return {
    /** `choice`: { surface, bundle, frame? }, as the picker gives it. Watches it too, so bubble-eyes tells what changes. */
    show: (choice) => followed.set(choice),
    /** Over: their window goes too, rather than staying hidden until Bubble AI quits. */
    hide() {
      followed.set(null);
      signs.close();
    },
    /** Pausing takes them down and stops watching; what's recorded is kept for carrying on. */
    pause: (on) => followed.pause(on),
    /** While they point at something: over the picture of the screen that covers everything meanwhile. */
    raise: (on) => signs.raise(on),
    onLost(fn) { lost = fn; },
  };
}

module.exports = { createBrackets };
