// Phase 5 lab: runs the speech model off the page's main thread (as the real engine will).
// Messages in:  {type:"load", model, threads} | {type:"run", file, seconds?} | {type:"featcheck"}
// Messages out: {id, ok, ...result} | {id, ok:false, error}
import { loadAsr, parseWav } from "../engine/asr.js";

const base = new URL("../model/", import.meta.url);
const clips = new URL("./clips/", import.meta.url);
let asr = null;

const wav = async (file) => parseWav(await (await fetch(new URL(file, clips))).arrayBuffer());

const jobs = {
  async load({ model, threads }) {
    asr = await loadAsr({ base, model, threads });
    return { threads: asr.threads, ms: asr.ms, mb: +(asr.bytes / 1e6).toFixed(1), isolated: self.crossOriginIsolated };
  },

  // Transcribe a clip (or only its first `seconds`, to time the first caption)
  async run({ file, seconds }) {
    let x = await wav(file);
    if (seconds) x = x.subarray(0, Math.round(seconds * 16000));
    const r = await asr.transcribe(x);
    return { file, dur: x.length / 16000, text: r.text, conf: r.conf, ms: r.ms, sentences: r.sentences.length };
  },

  // Compare our features with NeMo's for clip 00
  async featcheck() {
    const x = await wav("00.wav");
    const { data, frames } = asr.featurize(x);
    const [mels, n] = asr.manifest.preproc.ref_00_shape;
    const ref = new Float32Array(await (await fetch(new URL("ref_00.bin", base))).arrayBuffer());
    let max = 0, sum = 0;
    for (let m = 0; m < mels; m++)
      for (let t = 0; t < n; t++) {
        const d = Math.abs(data[m * frames + t] - ref[m * n + t]);
        max = Math.max(max, d); sum += d;
      }
    return { frames, refFrames: n, maxDiff: max, meanDiff: sum / (mels * n) };
  },
};

self.onmessage = async ({ data }) => {
  try { self.postMessage({ id: data.id, ok: true, ...(await jobs[data.type](data)) }); }
  catch (e) { self.postMessage({ id: data.id, ok: false, error: String(e?.message || e) }); }
};
