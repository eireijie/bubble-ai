/**
 * The open line of a live call: the microphone goes out and the voice comes in over WebRTC, straight
 * between this page and OpenAI. The browser takes the voice out of the microphone (echo cancellation),
 * since it plays through the page. What's said and what's handed over arrives as events beside it.
 */
import { MIC_NEEDS_SECURE, micAvailable } from "./engine.ts";

/** What the line reports. Unknown kinds are ignored. */
export type LineEvent =
  | { type: "turn.created"; turn: { id: string; role: "user" | "assistant"; transcript?: string } }
  | { type: "turn.delta"; turn_id: string; delta: string }
  | { type: "turn.done"; turn: { id: string; role: "user" | "assistant"; transcript?: string } }
  | { type: "delegation.created"; item: { id: string; user_bidi_turn_id?: string; content?: { type: string; text?: string }[] } };

export interface Line {
  mute(muted: boolean): void;
  /** its voice isn't played: what it says comes as words only */
  hush(on: boolean): void;
  close(): void;
}
export interface LineOptions {
  /** give OpenAI's answer for this offer */
  answer(sdp: string): Promise<string>;
  event(e: LineEvent): void;
  /** loudness of the person and of the voice, 0 to 1 */
  levels(mic: number, speech: number): void;
  /** it dropped after it was open */
  lost(): void;
  /** no microphone: only to hear a voice */
  deaf?: boolean;
}

export const canGoLive = () => typeof RTCPeerConnection !== "undefined" && micAvailable();

const OPEN_MS = 12_000;
/** Losing the network for a moment is not the end of the call. */
const LOST_MS = 6000;

export async function openLine(o: LineOptions): Promise<Line> {
  if (!o.deaf && !micAvailable()) throw new Error(MIC_NEEDS_SECURE);
  const context = new AudioContext();
  const pc = new RTCPeerConnection();
  const voice = new Audio();
  voice.autoplay = true;
  let stream: MediaStream | undefined, frame = 0, over = false, open = false;
  let gone: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    if (over) return;
    over = true;
    clearTimeout(gone);
    cancelAnimationFrame(frame);
    stream?.getTracks().forEach((t) => t.stop());
    voice.srcObject = null;
    pc.close();
    void context.close().catch(() => {});
  };
  const lost = () => { if (over) return; close(); if (open) o.lost(); };
  try {
    // resumed before anything is awaited, so autoplay rules see the press that started the call
    const resumed = context.resume();
    if (o.deaf) {
      const silence = context.createMediaStreamDestination();
      const hush = context.createConstantSource();
      hush.offset.value = 0;
      hush.connect(silence);
      hush.start();
      stream = silence.stream;
    } else stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    await resumed;
    if (over) throw new Error("The call ended");
    const meter = (source: MediaStream) => {
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(source).connect(analyser);
      const data = new Float32Array(analyser.fftSize);
      return () => { analyser.getFloatTimeDomainData(data); let sum = 0; for (const v of data) sum += v * v; return Math.sqrt(sum / data.length); };
    };
    const mic = meter(stream);
    let speech = () => 0;
    for (const track of stream.getAudioTracks()) {
      pc.addTrack(track, stream);
      // unplugged, or taken back in the system's settings
      track.addEventListener("ended", lost);
    }
    pc.ontrack = (e) => {
      const incoming = e.streams[0] ?? new MediaStream([e.track]);
      voice.srcObject = incoming;
      void voice.play().catch(() => {});
      speech = meter(incoming);
    };
    const events = pc.createDataChannel("oai-events");
    events.onmessage = (e) => {
      if (over) return;
      let event: LineEvent;
      try { event = JSON.parse(String(e.data)); } catch { return; }
      if (event && typeof event === "object") o.event(event);
    };
    const opened = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Live voice took too long to connect")), OPEN_MS);
      events.onopen = () => { clearTimeout(timer); resolve(); };
      pc.onconnectionstatechange = () => {
        clearTimeout(gone);
        if (pc.connectionState === "failed" || pc.connectionState === "closed") { clearTimeout(timer); reject(new Error("Live voice couldn't connect")); lost(); }
        else if (pc.connectionState === "disconnected") gone = setTimeout(lost, LOST_MS);
      };
      events.onclose = () => { clearTimeout(timer); reject(new Error("Live voice hung up")); lost(); };
    });
    opened.catch(() => {});
    await pc.setLocalDescription(await pc.createOffer());
    // the addresses this computer can be reached at go in the offer; a slow one isn't waited for
    if (pc.iceGatheringState !== "complete") await new Promise<void>((resolve) => { const done = () => { if (pc.iceGatheringState === "complete") resolve(); }; pc.addEventListener("icegatheringstatechange", done); setTimeout(resolve, 400); });
    const answer = await o.answer(pc.localDescription!.sdp);
    if (over) throw new Error("The call ended");
    await pc.setRemoteDescription({ type: "answer", sdp: answer });
    await opened;
    open = true;
    const tick = () => { if (over) return; o.levels(Math.min(1, mic() * 7), Math.min(1, speech() * 5)); frame = requestAnimationFrame(tick); };
    tick();
    return { mute: (muted) => stream?.getAudioTracks().forEach((t) => { t.enabled = !muted; }), hush: (on) => { voice.muted = on; }, close };
  } catch (e) {
    close();
    throw (e as Error).name === "NotAllowedError" ? new Error("Microphone access was denied. Allow the microphone in your browser or system settings, then call again.") : e;
  }
}
