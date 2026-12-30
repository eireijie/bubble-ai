// The recording bar's microphone, on the audio thread: 100 ms pieces of 16-bit PCM at 16 kHz, as
// apps/web/src/voice/native.ts makes them for a call. A file of its own, since the bar's page takes no
// blob or inline script.
"use strict";

registerProcessor("teach-pcm", class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Int16Array(1600);
    this.length = 0;
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (input)
      for (let i = 0; i < input.length; i++) {
        this.buffer[this.length++] = Math.max(-1, Math.min(1, input[i])) * 32767;
        if (this.length === 1600) {
          this.port.postMessage(this.buffer.buffer, [this.buffer.buffer]);
          this.buffer = new Int16Array(1600);
          this.length = 0;
        }
      }
    return true;
  }
});
