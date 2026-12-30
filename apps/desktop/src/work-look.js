// What the Mac app's own floating pages draw: lucide's icons (stroke 1.8), the agent's bubble with the ring
// and dot of what it's doing, and its pointer. Built with the DOM's own calls, so nothing that came from
// outside is ever read as markup.
"use strict";

window.Look = (() => {
  const NS = "http://www.w3.org/2000/svg";
  const make = (tag, attrs = {}, ...children) => {
    const node = document.createElementNS(NS, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
    node.append(...children);
    return node;
  };
  const el = (tag, className, ...children) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.append(...children);
    return node;
  };

  /** lucide: a string is a path, the rest [tag, attributes] */
  const ICONS = {
    "app-window": [["rect", { x: 2, y: 4, width: 20, height: 16, rx: 2 }], "M10 4v4", "M2 8h20", "M6 4v4"],
    check: ["M20 6 9 17l-5-5"],
    "chevron-down": ["m6 9 6 6 6-6"],
    "chevron-up": ["m18 15-6-6-6 6"],
    ear: ["M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0", "M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 1 0 4"],
    laptop: ["M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"],
    lock: [["rect", { x: 3, y: 11, width: 18, height: 11, rx: 2 }], "M7 11V7a5 5 0 0 1 10 0v4"],
    mic: ["M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z", "M19 10v2a7 7 0 0 1-14 0v-2", "M12 19v3"],
    "mic-off": ["M2 2l20 20", "M18.89 13.23A7.12 7.12 0 0 0 19 12v-2", "M5 10v2a7 7 0 0 0 12 5", "M15 9.34V5a3 3 0 0 0-5.68-1.33", "M9 9v3a3 3 0 0 0 5.12 2.12", "M12 19v3"],
    monitor: [["rect", { x: 2, y: 3, width: 20, height: 14, rx: 2 }], "M8 21h8", "M12 17v4"],
    "monitor-smartphone": ["M18 8V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h8", "M10 19v-3.96 3.15", "M7 19h5", ["rect", { x: 16, y: 12, width: 6, height: 10, rx: 2 }]],
    "mouse-pointer-2": ["M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z"],
    "mouse-pointer-click": ["M14 4.1 12 6", "m5.1 8-2.9-.8", "m6 12-1.9 2", "M7.2 2.2 8 5.1", "M9.037 9.69a.498.498 0 0 1 .653-.653l11 4.5a.5.5 0 0 1-.074.949l-4.349 1.041a1 1 0 0 0-.74.739l-1.04 4.35a.5.5 0 0 1-.95.074z"],
    pause: [["rect", { x: 14, y: 4, width: 4, height: 16, rx: 1 }], ["rect", { x: 6, y: 4, width: 4, height: 16, rx: 1 }]],
    play: ["M6 3l14 9-14 9z"],
    "scan-eye": ["M3 7V5a2 2 0 0 1 2-2h2", "M17 3h2a2 2 0 0 1 2 2v2", "M21 17v2a2 2 0 0 1-2 2h-2", "M7 21H5a2 2 0 0 1-2-2v-2", ["circle", { cx: 12, cy: 12, r: 1 }], "M18.944 12.33a1 1 0 0 0 0-.66 7.5 7.5 0 0 0-13.888 0 1 1 0 0 0 0 .66 7.5 7.5 0 0 0 13.888 0"],
    square: [["rect", { x: 3, y: 3, width: 18, height: 18, rx: 2 }]],
    x: ["M18 6 6 18", "m6 6 12 12"],
    "volume-2": ["M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z", "M16 9a5 5 0 0 1 0 6", "M19.364 18.364a9 9 0 0 0 0-12.728"],
    "volume-x": ["M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z", "M22 9l-6 6", "M16 9l6 6"],
  };

  function icon(name, size = 16, { weight = 1.8, fill = false } = {}) {
    const parts = (ICONS[name] ?? []).map((p) => (typeof p === "string" ? make("path", { d: p }) : make(p[0], p[1])));
    return make("svg", { class: fill ? "i fill" : "i", width: size, height: size, viewBox: "0 0 24 24", "stroke-width": weight, "aria-hidden": "true" }, ...parts);
  }
  /** Puts an icon in `node`, only when it isn't the one already there. */
  function setIcon(node, name, size, options = {}) {
    const key = `${name} ${size} ${options.fill === true}`;
    if (node.dataset.icon === key) return;
    node.dataset.icon = key;
    node.replaceChildren(icon(name, size, options));
  }

  /** The eyes of each face and where it looks, as the approved boards draw them (a 100 x 100 bubble). */
  const EYES = {
    "neutral:rest": ["M52.9 45.3L51.4 42.7L49.8 40.2L48.1 37.8L46.4 35.4L44.6 33.1L43.4 29.8L44.6 26.6L47.8 24.6L51.9 24.8L55.1 26.9L56.9 29.2L58.6 31.6L60.2 34.0L61.8 36.5L63.4 39.1L64.2 42.9L62.7 46.5L59.4 48.4L55.7 47.9Z", "M74.5 33.8L73.0 31.2L71.4 28.7L69.7 26.3L68.0 23.9L66.3 21.6L64.8 18.6L65.4 16.3L67.7 15.6L70.9 16.7L73.8 19.3L75.6 21.5L77.3 23.9L79.0 26.3L80.6 28.8L82.1 31.4L83.3 34.9L82.6 37.4L80.3 38.1L77.2 36.8Z"],
    "neutral:front": ["M30.6 57.5L30.6 54.5L30.6 51.5L30.6 48.4L30.6 45.4L30.6 42.4L31.7 38.7L34.6 36.4L38.3 36.4L41.4 38.7L42.6 42.4L42.6 45.4L42.6 48.4L42.6 51.5L42.6 54.5L42.6 57.5L41.4 61.2L38.3 63.5L34.6 63.5L31.7 61.2Z", "M57.3 57.5L57.3 54.5L57.3 51.5L57.3 48.4L57.3 45.4L57.3 42.4L58.5 38.7L61.6 36.4L65.3 36.4L68.2 38.7L69.3 42.4L69.3 45.4L69.3 48.4L69.3 51.5L69.3 54.5L69.3 57.5L68.2 61.2L65.3 63.5L61.6 63.5L58.5 61.2Z"],
    "neutral:down": ["M30.6 67.5L30.6 64.7L30.6 61.8L30.6 58.9L30.6 56.0L30.6 53.0L31.7 49.4L34.6 47.4L38.3 47.7L41.4 50.3L42.6 54.1L42.6 57.1L42.6 60.0L42.6 62.9L42.6 65.8L42.6 68.6L41.4 71.9L38.3 73.8L34.6 73.4L31.7 71.0Z", "M57.3 68.6L57.3 65.8L57.3 62.9L57.3 60.0L57.3 57.1L57.3 54.1L58.5 50.3L61.6 47.7L65.3 47.4L68.2 49.4L69.3 53.0L69.3 56.0L69.3 58.9L69.3 61.8L69.3 64.7L69.3 67.5L68.2 71.0L65.3 73.4L61.6 73.8L58.5 71.9Z"],
    "neutral:upleft": ["M18.8 46.9L19.0 43.9L19.2 41.0L19.5 38.1L19.8 35.2L20.2 32.4L21.7 28.9L24.4 26.5L27.4 26.1L29.6 28.0L30.1 31.3L29.7 34.1L29.4 37.0L29.1 39.9L28.9 42.8L28.7 45.8L27.5 49.6L24.8 52.2L21.8 52.5L19.5 50.5Z", "M42.6 45.8L42.8 42.8L43.0 39.9L43.3 37.0L43.6 34.1L44.0 31.3L45.8 28.0L49.3 26.1L53.2 26.5L55.9 28.9L56.6 32.4L56.2 35.2L55.8 38.1L55.6 41.0L55.3 43.9L55.1 46.9L53.8 50.5L50.6 52.5L46.7 52.2L43.6 49.6Z"],
    "neutral:upright": ["M44.8 46.9L44.6 43.9L44.4 41.0L44.1 38.1L43.7 35.2L43.3 32.4L44.0 28.9L46.7 26.5L50.6 26.1L54.2 28.0L55.9 31.3L56.3 34.1L56.6 37.0L56.9 39.9L57.1 42.8L57.3 45.8L56.3 49.6L53.2 52.2L49.3 52.5L46.1 50.5Z", "M71.2 45.8L71.0 42.8L70.8 39.9L70.5 37.0L70.2 34.1L69.8 31.3L70.3 28.0L72.5 26.1L75.5 26.5L78.2 28.9L79.7 32.4L80.1 35.2L80.4 38.1L80.7 41.0L80.9 43.9L81.1 46.9L80.4 50.5L78.1 52.5L75.1 52.2L72.4 49.6Z"],
    "neutral:downleft": ["M20.0 66.3L19.7 63.5L19.4 60.6L19.1 57.6L18.9 54.7L18.8 51.7L19.6 48.0L21.8 46.0L24.9 46.3L27.5 48.8L28.7 52.6L28.8 55.6L29.0 58.6L29.3 61.5L29.6 64.4L29.9 67.3L29.4 70.7L27.1 72.6L24.1 72.3L21.4 69.9Z", "M43.8 67.3L43.4 64.4L43.1 61.5L42.9 58.6L42.7 55.6L42.5 52.6L43.6 48.8L46.8 46.3L50.7 46.0L53.8 48.0L55.1 51.7L55.3 54.7L55.5 57.6L55.7 60.6L56.0 63.5L56.4 66.3L55.7 69.9L52.9 72.3L49.0 72.6L45.5 70.7Z"],
    "neutral:downright": ["M43.5 66.3L43.9 63.5L44.2 60.6L44.5 57.6L44.7 54.7L44.8 51.7L46.1 48.0L49.3 46.0L53.2 46.3L56.3 48.8L57.4 52.6L57.2 55.6L57.0 58.6L56.8 61.5L56.5 64.4L56.1 67.3L54.4 70.7L50.9 72.6L47.0 72.3L44.2 69.9Z", "M70.0 67.3L70.4 64.4L70.7 61.5L70.9 58.6L71.1 55.6L71.2 52.6L72.4 48.8L75.0 46.3L78.1 46.0L80.4 48.0L81.1 51.7L81.0 54.7L80.8 57.6L80.6 60.6L80.2 63.5L79.9 66.3L78.5 69.9L75.8 72.3L72.8 72.6L70.5 70.7Z"],
    "calm:up": ["M52.4 36.8L51.6 33.3L49.4 30.3L46.1 28.0L42.0 26.8L37.7 26.7L33.5 27.9L30.0 30.0L27.3 33.0L25.7 36.4L25.3 40.1L26.0 43.5L27.8 46.4L30.6 48.5L34.2 49.6L38.4 49.6L42.8 48.6L46.7 46.5L49.8 43.8L51.8 40.4Z", "M81.0 40.1L80.4 36.4L78.7 33.0L76.2 30.0L72.9 27.9L69.0 26.7L65.1 26.8L61.3 28.0L58.4 30.3L56.5 33.3L55.9 36.8L56.8 40.4L58.8 43.8L62.0 46.5L65.8 48.6L69.8 49.6L73.6 49.6L76.8 48.5L79.2 46.4L80.6 43.5Z"],
    "inspecting:left": ["M30.5 45.5L29.7 39.9L27.0 35.5L23.2 33.1L19.1 33.4L15.6 36.1L13.2 40.8L12.2 46.5L12.7 52.1L14.7 56.5L18.0 58.8L22.1 58.6L26.1 55.9L29.2 51.2Z", "M56.7 46.2L56.0 42.4L53.9 39.3L50.5 37.5L46.6 37.3L43.0 38.9L40.4 41.8L39.3 45.6L40.0 49.4L42.4 52.5L45.9 54.3L49.8 54.5L53.3 52.9L55.7 50.0Z"],
    "surprised:front": ["M27.3 59.2L27.2 54.9L27.2 50.6L27.2 46.4L27.3 42.1L27.3 37.8L29.0 31.8L33.6 28.1L39.5 28.1L44.5 31.8L46.4 37.8L46.4 42.1L46.4 46.4L46.4 50.6L46.4 54.9L46.4 59.2L44.5 65.2L39.5 68.9L33.6 68.9L29.0 65.2Z", "M53.5 59.2L53.5 54.9L53.5 50.6L53.5 46.4L53.5 42.1L53.5 37.8L55.4 31.8L60.4 28.1L66.3 28.1L70.9 31.8L72.6 37.8L72.7 42.1L72.7 46.4L72.7 50.6L72.7 54.9L72.6 59.2L70.9 65.2L66.4 68.9L60.4 68.9L55.4 65.2Z"],
    "sleepy:front": ["M44.4 54.1L41.4 55.8L37.8 56.8L34.2 56.8L30.8 55.8L28.1 54.1L26.0 51.2L25.8 47.3L27.5 43.9L30.6 42.4L34.1 43.3L35.2 44.0L35.8 44.2L36.2 44.2L36.8 44.0L37.9 43.3L41.6 42.4L45.2 43.9L47.2 47.3L46.9 51.2Z", "M62.0 43.3L63.2 44.0L63.7 44.2L64.1 44.2L64.7 44.0L65.8 43.3L69.3 42.4L72.4 43.9L74.2 47.3L73.9 51.2L71.8 54.1L69.1 55.8L65.7 56.8L62.1 56.8L58.5 55.8L55.5 54.1L53.0 51.2L52.7 47.3L54.7 43.9L58.3 42.4Z"],
    "sad:front": ["M31.0 52.1L32.0 50.1L33.0 48.0L34.0 46.0L35.0 43.9L36.1 41.8L38.7 39.1L42.5 38.6L45.9 40.4L47.6 43.9L47.0 47.8L45.9 49.8L44.8 51.9L43.7 54.0L42.6 56.0L41.5 58.1L38.8 60.8L35.1 61.3L31.9 59.5L30.4 56.0Z", "M58.4 58.1L57.3 56.0L56.2 54.0L55.1 51.9L54.0 49.8L52.9 47.8L52.3 43.9L54.0 40.4L57.4 38.6L61.2 39.1L63.9 41.8L64.9 43.9L65.9 46.0L66.9 48.0L67.9 50.1L68.9 52.1L69.5 56.0L68.0 59.5L64.8 61.3L61.1 60.8Z"],
  };

  /** How each state looks: eyes, ring and dot. */
  const STATES = {
    idle: { eyes: "neutral:rest" },
    listening: { eyes: "calm:up", ring: "hear" },
    thinking: { eyes: "neutral:rest", dots: true },
    speaking: { eyes: "neutral:front", ring: "speak" },
    watching: { eyes: "inspecting:left", ring: "see" },
    working: { eyes: "neutral:down", ring: "act" },
    away: { eyes: "neutral:down", dot: "else" },
    needs: { eyes: "surprised:front", dot: "need" },
    paused: { eyes: "sleepy:front", dot: "pause" },
    offline: { eyes: "sad:front", grey: true },
  };
  const COLOR = /^#[0-9a-f]{6}$/i;
  const tint = (color) => (COLOR.test(color ?? "") ? color : "#8fc7f5");

  /** Where the rainbow rim starts and ends on a bubble of radius `r` (as the app's softRim). */
  function rim(r) {
    const solid = Math.max(0.04 * r, 1.2), fade = Math.max(0.12 * r, 1.4);
    return [1 - (solid + fade) / r, 1 - solid / r];
  }

  let blinking = false;
  /** One blink now and then for every bubble here; nothing moves between, and nothing at all with reduced motion. */
  function blink() {
    if (blinking) return;
    blinking = true;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    setInterval(() => {
      if (still?.matches) return;
      const awake = [...document.querySelectorAll(".bub:not(.away)")];
      for (const b of awake) b.classList.add("blink");
      setTimeout(() => awake.forEach((b) => b.classList.remove("blink")), 130);
    }, 4600);
  }

  /** An agent's bubble of `size` px: `update` sets its state (and where the eyes look, if not the state's own). */
  function bubble(size, { solid = false } = {}) {
    const root = el("span", solid ? "bub solid" : "bub");
    root.setAttribute("aria-hidden", "true");
    const [from, to] = rim(size / 2);
    root.style.setProperty("--bub-size", `${size}px`);
    root.style.setProperty("--ra", `${(from * 100).toFixed(1)}%`);
    root.style.setProperty("--rb", `${(to * 100).toFixed(1)}%`);
    const eyes = [make("path", { class: "bub-e" }), make("path", { class: "bub-e" })];
    const body = [el("i", "bub-f"), el("i", "bub-r"), el("i", "bub-h"), make("svg", { class: "bub-eyes", viewBox: "0 0 100 100" }, ...eyes)];
    const rings = make("svg", {});
    const dot = el("span", "bub-dot");
    const dots = el("span", "bub-dots", el("i"), el("i"), el("i"));
    root.append(...body, rings, dot, dots);
    let drawn = {};

    function ring(kind) {
      rings.replaceChildren();
      if (!kind) return;
      const gap = Math.max(3, size * 0.09), radius = size / 2 + gap, box = size + 2 * (gap + 8), mid = box / 2;
      for (const [name, value] of [["width", box], ["height", box], ["viewBox", `0 0 ${box} ${box}`]]) rings.setAttribute(name, value);
      rings.style.left = rings.style.top = `${-(gap + 8)}px`;
      const thin = Math.max(1.5, Math.round(size * 0.072) / 2), thick = Math.max(2, Math.round(size * 0.108) / 2);
      const circle = (r, width, stroke, attrs = {}) => {
        const c = make("circle", { cx: mid, cy: mid, r, fill: "none", "stroke-width": width, ...attrs });
        c.style.stroke = stroke;
        rings.append(c);
      };
      const voice = { class: "bub-ring-swell", "stroke-opacity": 0.95 };
      if (kind === "hear") circle(radius, thin, "var(--c)", voice);
      if (kind === "speak") {
        circle(radius, thin, "var(--c)", voice);
        circle(radius + thin * 2.2, thin * 0.75, "var(--c)", { ...voice, "stroke-opacity": 0.5 });
      }
      if (kind === "see") {
        const around = 2 * Math.PI * radius;
        circle(radius, thin, "var(--sees)", { "stroke-linecap": "round", "stroke-dasharray": `${around * 0.135} ${around * 0.115}`, "stroke-dashoffset": -around * 0.0575 });
      }
      if (kind === "act") circle(radius, thick, "var(--acts)");
    }

    function corner(kind) {
      dot.hidden = !kind;
      if (!kind) return;
      const pause = kind === "pause";
      const d = pause ? Math.max(12, Math.round(size * 0.34)) : Math.max(8, Math.round(size * 0.26));
      dot.className = pause ? "bub-dot low" : "bub-dot";
      dot.style.setProperty("--dot", `${d}px`);
      dot.style.setProperty("--dot-off", `${Math.round(size * 0.03)}px`);
      dot.style.setProperty("--dot-gap", size >= 36 ? "2px" : "1.5px");
      dot.style.setProperty("--dot-c", { need: "#ff9f0a", else: "var(--ink)", pause: "var(--well)" }[kind]);
      const bars = make("path", { d: "M7.6 6v8M12.4 6v8", "stroke-width": 2.4, "stroke-linecap": "round", fill: "none" });
      bars.style.stroke = "var(--ink)";
      dot.replaceChildren(...(pause ? [make("svg", { width: d, height: d, viewBox: "0 0 20 20" }, bars)] : []));
    }

    function update({ state = "idle", eyes: look, color, level = 0 }) {
      const s = STATES[state] ?? STATES.idle;
      const face = look ?? s.eyes;
      root.style.setProperty("--c", tint(color));
      root.classList.toggle("away", !!s.grey);
      for (const part of body) part.style.display = s.dots ? "none" : "";
      dots.hidden = !s.dots;
      if (drawn.face !== face) EYES[face].forEach((d, i) => eyes[i].setAttribute("d", d));
      if (drawn.ring !== (s.ring ?? "")) ring(s.ring);
      if (drawn.dot !== (s.dot ?? "")) corner(s.dot);
      drawn = { face, ring: s.ring ?? "", dot: s.dot ?? "" };
      const swell = 1 + 0.1 * Math.max(0, Math.min(1, Number(level) || 0));
      for (const c of rings.children) if (c.classList.contains("bub-ring-swell")) c.style.transform = `scale(${swell})`;
    }

    update({});
    blink();
    return { el: root, update };
  }

  /** The agent's pointer, tip at (0, 0), its bubble riding on the `side` with room: "br", "bl", "tr" or "tl". */
  function pointer() {
    const face = bubble(30, { solid: true });
    const arrow = make("svg", { class: "ptr-arrow", width: 26, height: 30, viewBox: "0 0 22 26" }, make("path", { d: "M2 2l6.5 20 3.6-8.2L20 10z" }));
    const root = el("span", "ptr", arrow, el("span", "ptr-bub", face.el));
    root.setAttribute("aria-hidden", "true");
    // its eyes look back at what it points at
    const toward = { br: "neutral:upleft", bl: "neutral:upright", tr: "neutral:downleft", tl: "neutral:downright" };
    function update({ color, side = "br" }) {
      root.style.setProperty("--c", tint(color));
      root.setAttribute("data-side", side);
      face.update({ eyes: toward[side], color });
    }
    return { el: root, update };
  }

  /** Gliding to a new thing takes 220 to 420 ms, by how far it is. */
  const glideMs = (from, to) => Math.round(220 + Math.min(1, Math.hypot(to.x - from.x, to.y - from.y) / 1000) * 200);

  return { make, el, icon, setIcon, bubble, pointer, glideMs, tint };
})();
