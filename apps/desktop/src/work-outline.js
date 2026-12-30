// The frame round the window an agent works in: the tag says which app, and the agent's pointer, inside the
// frame only, shows the thing it just used.
"use strict";

(() => {
  const { icon, pointer, glideMs } = window.Look;
  const $ = (id) => document.getElementById(id);
  $("tag").prepend(icon("mouse-pointer-2", 12, { fill: true }));
  const agent = pointer();
  agent.el.hidden = true;
  document.body.append(agent.el);
  let at = null;

  /** The tip and the side its bubble rides on, so all of it stays inside the frame's line. */
  function inside({ x, y }) {
    const left = 8, top = 19, right = innerWidth - 8, bottom = innerHeight - 8;
    const tip = { x: Math.max(left, Math.min(x, right - 26)), y: Math.max(top, Math.min(y, bottom - 30)) };
    return { tip, side: `${tip.y + 52 > bottom ? "t" : "b"}${tip.x + 50 > right ? "l" : "r"}` };
  }

  window.wispWorkOutline.onDraw(({ app, color, at: used }) => {
    $("where").textContent = `Working in ${app}`;
    $("tag").hidden = false;
    if (!used) {
      agent.el.hidden = true;
      at = null;
      return;
    }
    const { tip, side } = inside(used);
    agent.update({ color, side });
    agent.el.hidden = false;
    if (at && at.x === tip.x && at.y === tip.y) return;
    // it appears where it is, and glides to the next thing
    const ms = at ? glideMs(at, tip) : 0;
    agent.el.classList.toggle("glide", ms > 0);
    agent.el.style.setProperty("--glide", `${ms}ms`);
    agent.el.style.transform = `translate(${tip.x}px, ${tip.y}px)`;
    at = tip;
  });
})();
