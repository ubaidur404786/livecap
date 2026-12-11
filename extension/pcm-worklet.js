// Downmix to mono, resample to 16 kHz (linear), Float32 → Int16, post ~100 ms frames.
const TARGET = 16000;
const FRAME = 1600;

class PcmWorklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / TARGET;
    this.pos = 0;            // fractional read position into the incoming stream
    this.prev = 0;           // last sample of the previous block
    this.out = new Int16Array(FRAME);
    this.n = 0;
  }

  process(inputs) {
    const ch = inputs[0];
    if (!ch || ch.length === 0) return true;
    const len = ch[0].length;
    const mono = new Float32Array(len);
    for (const c of ch) for (let i = 0; i < len; i++) mono[i] += c[i] / ch.length;

    // pos is relative to this block; index -1 refers to this.prev
    while (this.pos < len - 1) {
      const i = Math.floor(this.pos);
      const f = this.pos - i;
      const a = i < 0 ? this.prev : mono[i];
      const s = a + (mono[i + 1] - a) * f;
      this.out[this.n++] = Math.max(-1, Math.min(1, s)) * 32767;
      if (this.n === FRAME) {
        this.port.postMessage(this.out.buffer, [this.out.buffer]);
        this.out = new Int16Array(FRAME);
        this.n = 0;
      }
      this.pos += this.ratio;
    }
    this.pos -= len;
    this.prev = mono[len - 1];
    return true;
  }
}

registerProcessor("pcm-worklet", PcmWorklet);
