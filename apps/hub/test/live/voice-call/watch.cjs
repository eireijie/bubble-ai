// Notes, from inside the page, when the microphone opened, when a voice was heard, and what the page showed.
const tell = (m) => console.log("@@" + JSON.stringify({ at: performance.timeOrigin + performance.now(), ...m }));
// the recording plays into the call as if it were said; nothing here ever listens to a real microphone
const recording = require("node:fs").readFileSync(JSON.parse(process.env.VOICE_CALL).mic);
navigator.mediaDevices.getUserMedia = async () => {
  const ctx = new AudioContext({ sampleRate: 48_000 }), out = ctx.createMediaStreamDestination(), src = ctx.createBufferSource();
  await ctx.resume();
  src.buffer = await ctx.decodeAudioData(new Uint8Array(recording).buffer);
  src.connect(out);
  src.start();
  tell({ type: "mic" });
  return out.stream;
};
const { ipcRenderer } = require("electron");
if (JSON.parse(process.env.VOICE_CALL).listen) window.wispDesktop = { platform: "darwin", setBadge() {}, focus() {}, info: async () => ({}), buddy: { agents() {}, onOpen: () => () => {} }, listen: { start: (x) => ipcRenderer.invoke("listen-start", x), audio: (id, c) => ipcRenderer.invoke("listen-audio", id, new Uint8Array(c)), sent: (id) => ipcRenderer.send("listen-sent", id), stop: (id) => ipcRenderer.send("listen-stop", id), onEvent: (fn) => { const f = (_e, x) => fn(x); ipcRenderer.on("listen-event", f); return () => ipcRenderer.off("listen-event", f); } } };
// Bubble's own voice plays through Web Audio: its pieces are noted as they start
const start = AudioBufferSourceNode.prototype.start;
let until = 0;
const said = [];
/** What it said, as one 24 kHz recording from the first word on, with the silences between. */
window.__said = () => {
  if (!said.length) return null;
  const from = said[0].at, at = (p) => Math.round(((p.at - from) / 1000) * 24_000);
  const all = new Int16Array(Math.max(...said.map((p) => at(p) + p.data.length)));
  for (const p of said) p.data.forEach((v, i) => (all[at(p) + i] = Math.max(-1, Math.min(1, v)) * 32_767));
  const b = new Uint8Array(all.buffer);
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
};
AudioBufferSourceNode.prototype.start = function (at = 0, ...rest) {
  if (this.buffer?.sampleRate === 24_000) {
    const now = performance.now(), begins = now + Math.max(0, at - this.context.currentTime) * 1000;
    if (begins > until + 250) tell({ type: "voice", on: true, at: performance.timeOrigin + begins });
    until = Math.max(until, begins + this.buffer.duration * 1000);
    said.push({ at: performance.timeOrigin + begins, data: this.buffer.getChannelData(0).slice() });
  }
  return start.call(this, at, ...rest);
};
const stopNode = AudioBufferSourceNode.prototype.stop;
AudioBufferSourceNode.prototype.stop = function (...a) { if (this.buffer?.sampleRate === 24_000) until = 0; return stopNode.apply(this, a); };
const Real = window.RTCPeerConnection;
window.RTCPeerConnection = class extends Real {
  constructor(...a) {
    super(...a);
    this.addEventListener("track", (e) => {
      const ctx = new AudioContext(), src = ctx.createMediaStreamSource(new MediaStream([e.track])), an = ctx.createAnalyser(), out = ctx.createMediaStreamDestination();
      an.fftSize = 1024; src.connect(an); src.connect(out);
      const rec = new MediaRecorder(out.stream), parts = [];
      rec.ondataavailable = (x) => parts.push(x.data);
      rec.start();
      window.__stop = () => new Promise((r) => { rec.onstop = async () => { const b = new Uint8Array(await new Blob(parts).arrayBuffer()); let s = ""; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); r(btoa(s)); }; rec.stop(); });
      const d = new Float32Array(1024);
      let on = false, last = 0;
      setInterval(() => {
        an.getFloatTimeDomainData(d);
        const loud = Math.sqrt(d.reduce((n, v) => n + v * v, 0) / d.length) > 0.006, now = performance.now();
        if (loud) { last = now; if (!on) { on = true; tell({ type: "voice", on }); } } else if (on && now - last > 700) { on = false; tell({ type: "voice", on }); }
      }, 15);
    });
  }
};
// the system plays its own voice outside the page, where muting the window doesn't reach: here it only takes its time
let quiet;
window.speechSynthesis.speak = (u) => { tell({ type: "read-out", text: u.text }); u.onstart?.(); quiet = setTimeout(() => u.onend?.(), u.text.length * 60); };
window.speechSynthesis.cancel = () => clearTimeout(quiet);
let shown = "";
setInterval(() => { const t = document.querySelector('section[aria-label^="Call with"]')?.innerText.replace(/\s+/g, " ").trim() ?? ""; const key = t.replace(/\d+:\d\d/, ""); if (key !== shown) { shown = key; tell({ type: "page", text: t.slice(0, 240) }); } }, 500);
