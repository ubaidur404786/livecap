// Speech → French text, on the CPU (WebAssembly SIMD + threads).
// In:  16 kHz mono Float32Array
// Out: { text, words, sentences, conf, ms: {features, model, decode} }
//
// Loads once: the ONNX model, its tokens, and the preprocessor files exported by tools/export_model.py.

import * as ort from "../vendor/ort/ort.wasm.min.mjs";
import { makeFeaturizer } from "./features.js";
import { decode } from "./ctc.js";

const now = () => performance.now();

export async function loadAsr({ base, model = "model.int8.onnx", threads }) {
  // ORT finds its .wasm next to its .mjs; threads need cross-origin isolation (see manifest)
  ort.env.wasm.wasmPaths = new URL("../vendor/ort/", import.meta.url).href;
  ort.env.wasm.numThreads = threads ?? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
  ort.env.wasm.simd = true;

  const get = (f) => fetch(new URL(f, base)).then((r) => {
    if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`);
    return r;
  });
  const t0 = now();
  const manifest = await (await get("manifest.json")).json();
  const pre = manifest.preproc;
  const fb = new Float32Array(await (await get("mel_fb.bin")).arrayBuffer());
  const win = new Float32Array(await (await get("window.bin")).arrayBuffer());
  const pieces = await (await get("tokens.json")).json();
  const bytes = new Uint8Array(await (await get(model)).arrayBuffer());
  const tFetch = now();
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: ["wasm"],
    graphOptimizationLevel: "all",
  });
  const tLoad = now();

  const featurize = makeFeaturizer(pre, fb, win);
  const [inFeat, inLen] = manifest.io.inputs.map((i) => i[0]);
  const frameSec = (pre.hop_length * pre.subsampling) / pre.sample_rate;   // 0.08 s per output frame

  async function transcribe(audio, offset = 0) {
    const a = now();
    const { data, frames } = featurize(audio);
    const b = now();
    const out = await session.run({
      [inFeat]: new ort.Tensor("float32", data, [1, pre.n_mels, frames]),
      [inLen]: new ort.Tensor("int64", BigInt64Array.from([BigInt(frames)]), [1]),
    });
    const c = now();
    const lp = out[session.outputNames[0]];
    const [, T, V] = lp.dims;
    const res = decode(lp.data, T, V, pieces, frameSec, offset);
    const d = now();
    res.ms = { features: b - a, model: c - b, decode: d - c };
    return res;
  }

  return {
    transcribe, featurize, manifest,
    threads: ort.env.wasm.numThreads,
    ms: { fetch: tFetch - t0, init: tLoad - tFetch },
    bytes: bytes.length,
  };
}

// 16-bit PCM WAV → Float32Array (only what tools/fetch_samples.py writes)
export function parseWav(buf) {
  const v = new DataView(buf);
  let p = 12;
  while (p < v.byteLength - 8) {
    const id = String.fromCharCode(v.getUint8(p), v.getUint8(p + 1), v.getUint8(p + 2), v.getUint8(p + 3));
    const size = v.getUint32(p + 4, true);
    if (id === "data") {
      const pcm = new Int16Array(buf, p + 8, size / 2);
      return Float32Array.from(pcm, (s) => s / 32768);
    }
    p += 8 + size;
  }
  throw new Error("no data chunk");
}
