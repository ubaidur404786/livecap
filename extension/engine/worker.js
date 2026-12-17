// Speech worker: keeps the French speech model loaded and transcribes audio windows,
// off the offscreen document's main thread. One model load per worker (~3 s).
// In:  {id, type:"load"} | {id, type:"transcribe", audio: Float32Array (16 kHz), offset: seconds}
// Out: {id, ok:true, ...} | {id, ok:false, error}
import { loadAsr } from "./asr.js";

const MODEL = new URL("../model/", import.meta.url);   // shipped inside the extension
let asr = null;

const jobs = {
  async load() {
    asr ??= await loadAsr({ base: MODEL });
    return { threads: asr.threads, ms: asr.ms };
  },
  async transcribe({ audio, offset }) {
    await jobs.load();
    const r = await asr.transcribe(audio, offset);
    return { sentences: r.sentences, conf: r.conf, ms: r.ms };
  },
};

self.onmessage = async ({ data }) => {
  try { self.postMessage({ id: data.id, ok: true, ...(await jobs[data.type](data)) }); }
  catch (e) { self.postMessage({ id: data.id, ok: false, error: String(e?.message || e) }); }
};
