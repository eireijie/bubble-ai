// The corner brackets that say an agent can see: on a whole screen, below its menu bar, or round one window.
"use strict";

(() => {
  let kind = null;

  function layout() {
    if (!kind) return;
    const screenSign = kind === "display";
    // short arms on a small window, so two corners never meet and close the line
    const arm = Math.max(8, Math.min(44, Math.floor(Math.min(innerWidth, innerHeight) / 3)));
    const r = Math.min(screenSign ? 12 : 14, arm * 0.6);
    // a screen's window covers the menu bar: its top corners start below it
    const menuBar = screenSign ? Math.max(0, (screen.availTop ?? 0) - screenY) : 0;
    const side = screenSign ? 4.5 : 0.5;
    document.body.style.setProperty("--side", `${side}px`);
    document.body.style.setProperty("--top", `${menuBar + side}px`);
    for (const svg of document.querySelectorAll("svg")) {
      svg.setAttribute("width", arm + 3);
      svg.setAttribute("height", arm + 3);
      svg.firstElementChild.setAttribute("d", `M1.5 ${arm + 1.5}V${r + 1.5}A${r} ${r} 0 0 1 ${r + 1.5} 1.5H${arm + 1.5}`);
    }
  }

  window.addEventListener("resize", layout);
  window.wispWorkBrackets.onDraw((data) => {
    kind = data.kind;
    document.body.classList.toggle("recording", data.recording === true);
    layout();
  });
})();
