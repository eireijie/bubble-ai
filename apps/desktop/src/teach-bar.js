// The recording bar while a task is taught here (teach-bar.html). The Mac app says what to show; this only
// says what was pressed, by a real click or key, and words from a screen are shown as text. It opens the
// microphone for voice notes while the app says so, and hands the app its sound.
"use strict";

(() => {
  const $ = (id) => document.getElementById(id);
  const desk = window.wispTeachBar;
  const { setIcon } = window.Look;
  let now = { mode: "recording", count: 0 };

  const text = (node, words) => { if (node.textContent !== words) node.textContent = words; };
  /** While someone speaks the newest words are the ones to see: the oldest go until it fits. */
  function newest(node, words) {
    let kept = words.split(" ");
    node.textContent = words;
    while (node.scrollWidth > node.clientWidth && kept.length > 1) {
      kept = kept.slice(1);
      node.textContent = `…${kept.join(" ")}`;
    }
  }
  const named = (node, words) => { node.setAttribute("aria-label", words); node.title = words; };
  const press = (node, fn) => node.addEventListener("click", (e) => { if (e.isTrusted) fn(); });
  const command = (type, more) => desk.command({ type, ...more });
  const field = $("text");

  press($("pause"), () => command(now.mode === "paused" ? "resume" : "pause"));
  press($("mic"), () => command("mic"));
  press($("undo"), () => command("undo"));
  press($("important"), () => command("important"));
  press($("note"), () => command(now.noting ? "note-close" : "note-open"));
  // a note still being typed goes with Done
  press($("done"), () => command("done", now.noting && field.value.trim() ? { text: field.value.trim() } : {}));
  press($("x"), () => command("close"));
  press($("use"), () => command("use"));
  press($("drop"), () => command("discard"));
  press($("yes"), () => command("discard"));
  press($("no"), () => command("keep"));

  field.addEventListener("keydown", (e) => {
    if (!e.isTrusted || e.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
    e.preventDefault();
    e.stopPropagation();
    const words = field.value.trim();
    if (e.key === "Enter" && words) command("note", { text: words });
    else command("note-close");
    field.value = "";
  });
  document.addEventListener("keydown", (e) => {
    if (!e.isTrusted || e.key !== "Escape") return;
    e.preventDefault();
    if (now.asking) command("keep");
    else if (now.noting) command("note-close");
    else if (now.mode === "recording" || now.mode === "paused") command("close");
  });

  // --- the microphone: 16 kHz mono PCM to the app, as apps/web/src/voice/native.ts sends a call's -----------
  let open = null, wanted = false, opening = false, sending = false;
  const queue = [];

  /** One piece on its way at a time: the app answers when the helper has taken it. */
  async function send() {
    if (sending) return;
    sending = true;
    try {
      while (open && queue.length) await desk.audio(queue.shift());
    } catch {
      // the app says why through the state
    } finally {
      sending = false;
    }
  }
  function heard(pcm) {
    queue.push(pcm);
    // ten seconds waiting means the app has stopped taking it; the oldest goes
    if (queue.length > 100) queue.shift();
    void send();
  }
  function shut({ stream, context }) {
    for (const track of stream.getTracks()) track.stop();
    void context.close().catch(() => {});
  }
  function pcm16(samples) {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) out[i] = Math.max(-1, Math.min(1, samples[i])) * 32767;
    return out.buffer;
  }
  /** The worklet (teach-pcm.js), or the older processor where a page from a file can't load one. */
  async function tap(context) {
    try {
      await context.audioWorklet.addModule("teach-pcm.js");
      const node = new AudioWorkletNode(context, "teach-pcm", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
      node.port.onmessage = (e) => heard(e.data);
      return node;
    } catch {
      const node = context.createScriptProcessor(2048, 1, 1);
      node.onaudioprocess = (e) => heard(pcm16(e.inputBuffer.getChannelData(0)));
      return node;
    }
  }
  async function start() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    let context = null;
    try {
      context = new AudioContext({ sampleRate: 16_000 });
      const node = await tap(context);
      context.createMediaStreamSource(stream).connect(node);
      node.connect(context.destination); // its output is silence; this only keeps it running
      await context.resume();
      // the microphone went away, or macOS took the yes back
      for (const track of stream.getAudioTracks()) track.addEventListener("ended", () => command("mic-failed"));
      return { stream, context, node };
    } catch (e) {
      if (context) shut({ stream, context });
      else for (const track of stream.getTracks()) track.stop();
      throw e;
    }
  }
  async function listen(on) {
    wanted = on;
    if (!on) {
      if (open) shut(open);
      open = null;
      queue.length = 0;
      return;
    }
    if (open || opening) return;
    opening = true;
    try {
      const opened = await start();
      if (wanted) open = opened;
      else shut(opened);
    } catch {
      if (wanted) command("mic-failed");
    } finally {
      opening = false;
    }
  }

  // --- dragging it by anywhere that isn't a control -------------------------------------------------------
  let drag = null;
  const bar = $("bar");
  bar.addEventListener("pointerdown", (e) => {
    if (!e.isTrusted || e.button !== 0 || e.target.closest("button, input")) return;
    drag = { id: e.pointerId, x: e.screenX, y: e.screenY, moving: false };
  });
  function drop() {
    if (drag?.moving) desk.drag("end");
    drag = null;
  }
  window.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (!(e.buttons & 1)) return drop();
    if (!drag.moving) {
      if (Math.hypot(e.screenX - drag.x, e.screenY - drag.y) <= 3) return;
      drag.moving = true;
      bar.setPointerCapture?.(drag.id);
      desk.drag("start");
    }
    desk.drag("move");
  });
  window.addEventListener("pointerup", drop);
  window.addEventListener("pointercancel", drop);

  // --- clicks around it go to whatever is underneath --------------------------------------------------------
  let ignoring = true;
  const pass = (ignore) => { if (ignore !== ignoring && !drag?.moving) desk.ignoreMouse((ignoring = ignore)); };
  window.addEventListener("mousemove", (e) => pass(!e.target.closest?.(".hit")));
  document.documentElement.addEventListener("mouseleave", () => pass(true));

  // --- what it shows ------------------------------------------------------------------------------------------
  const MIC = { on: "Turn microphone off", off: "Turn microphone on", blocked: "Allow the microphone", failed: "Voice notes stopped. Try again" };
  const RECORDING = ["pause", "mic", "sep", "undo", "important", "note", "done", "x"];

  function render(s) {
    const before = now;
    now = s;
    const offer = s.mode === "offer", paused = s.mode === "paused", ending = s.mode === "ending";
    const steps = `${s.count} ${s.count === 1 ? "step" : "steps"}`;

    bar.classList.toggle("offer", offer);
    bar.setAttribute("aria-label", `Recording a task for ${s.name}`);
    $("dot").classList.toggle("hollow", paused || offer);
    named($("dot"), offer ? "Not recording" : paused ? "Paused" : "Recording");
    text($("count"), steps);
    $("count").hidden = !s.count || offer;
    if (s.speaking) newest($("line"), s.line);
    else text($("line"), s.line);
    $("line").classList.toggle("quiet", !s.count && !s.speaking && s.mode === "recording");

    for (const id of RECORDING) $(id).hidden = offer;
    $("mic").hidden = offer || !s.mic;
    $("use").hidden = $("drop").hidden = !offer;
    text($("use"), `Use ${steps}`);

    setIcon($("pause"), paused ? "play" : "pause", paused ? 14 : 15, { fill: true });
    named($("pause"), paused ? "Carry on" : "Pause");
    const muted = s.mic !== "on";
    setIcon($("mic"), muted ? "mic-off" : "mic", 16);
    $("mic").classList.toggle("off", muted);
    named($("mic"), MIC[s.mic] ?? MIC.off);

    $("important").classList.toggle("on", s.important);
    $("important").setAttribute("aria-pressed", String(s.important === true));
    $("note").setAttribute("aria-expanded", String(s.noting === true));
    for (const id of ["pause", "mic", "done", "x"]) $(id).disabled = ending;
    $("undo").disabled = $("note").disabled = ending || !s.count;
    $("important").disabled = ending || !s.canImportant;

    $("notebox").hidden = !s.noting;
    if (s.noting && !before.noting) {
      field.value = "";
      field.focus();
    }
    $("ask").hidden = !s.asking;
    text($("question"), `Throw away ${steps}?`);
    // the safe answer is the one Return presses
    if (s.asking && !before.asking) $("no").focus();
    void listen(s.listen === true);
  }

  desk.onState(render);
})();
