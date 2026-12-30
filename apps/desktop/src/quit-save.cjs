// A page with words the server doesn't have asks to stay, which would silently cancel a quit, after
// the hub it saves to was already stopped. So the page is asked to save first, and only then quit.

// the page saves on beforeunload and refuses it while something is still unsaved
const ASK = '!window.dispatchEvent(new Event("beforeunload", { cancelable: true }))';

/**
 * `page()`: the window's webContents when it shows Bubble AI, else null.
 * `hurry()`: true while the computer logs out or shuts down. Holding the quit could call that off,
 * and what isn't saved stays on this device.
 */
function createQuitSave({ page, quit, hurry = () => false, every = 150, most = 4000 }) {
  let state = "idle";
  async function saved(contents) {
    let gaveUp = false;
    let timer;
    const asking = (async () => {
      while (!gaveUp && (await contents.executeJavaScript(ASK))) await new Promise((done) => setTimeout(done, every));
    })();
    // offline, or a page that doesn't answer: what was typed stays on this device
    await Promise.race([asking.catch(() => {}), new Promise((done) => (timer = setTimeout(done, most)))]);
    gaveUp = true;
    clearTimeout(timer);
  }
  /** Call from before-quit. True: the quit waits, and is asked for again once the page has saved. */
  return function hold(event) {
    if (state === "ready") {
      state = "idle";
      return false;
    }
    const contents = hurry() ? null : page();
    if (!contents) return false;
    event.preventDefault();
    if (state === "idle") {
      state = "saving";
      void saved(contents).then(() => {
        state = "ready";
        quit();
      });
    }
    return true;
  };
}

module.exports = { createQuitSave };
