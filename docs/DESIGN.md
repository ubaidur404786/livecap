# LiveCap design

French captions with English translation on Facebook, Instagram and TikTok videos.
Everything runs **inside the Chrome extension, on the CPU**: no server, no Python, no graphics card,
no account. Audio and text never leave the PC.

## 1. Pipeline

```
 CC click on a video (content.js)
        │  the video's media URLs + its length
        ▼
 background.js (service worker) ── opens ──► offscreen.html / offscreen.js  (hidden page: the engine)
                                                   │
          ┌────────────── file mode ───────────────┤──────────── capture mode (fallback) ─────────┐
          │ fetch the video's own media file        │ the tab's audio as it plays (tabCapture)     │
          │ decodeAudioData → 16 kHz mono           │ pcm-worklet.js → 16 kHz chunks               │
          └──────────────► windows cut at pauses (5 s, 10 s, then 20 s) ◄────────────────────────┘
                                                   │
                         engine/worker.js (Web Worker, ONNX Runtime WASM, SIMD + 4 threads)
                           features.js  audio → 80 log-mel bands (matches NVIDIA NeMo exactly)
                           asr.js       FastConformer French, int8 ONNX → per-frame token scores
                           ctc.js       greedy CTC → words with times → sentences
                                                   │
                         Chrome Translator (on-device) → English for each sentence
                                                   │
 content.js ◄── {type:"final", segs:[{t0,t1,text,en,words}], done, total} ◄─┘
   shows the sentence at video.currentTime, lights each word as it is spoken, saves .srt
```

**File mode** (default): captions are made from the video's file, far ahead of playback, so they are
perfectly synced. The video waits for the first window (~1 s), then plays.
**Capture mode**: when no media file can be read (blocked or unusual format), LiveCap listens to the tab.

## 2. Key decisions

| Decision | Why |
|---|---|
| Run in the extension (offscreen document + worker) | The only place that needs no install. A native helper needs an installer; a cloud server costs money and sends audio away |
| NVIDIA FastConformer French, CTC head, not Whisper | 115 M params, French only, punctuation + capitals, one pass per window (no token loop, no hallucination), word times for free. CC-BY-4.0 |
| int8 dynamic quantization | 458 MB → 174 MB with no accuracy loss (10.2% → 10.0% WER) |
| Model ships inside the extension | Zero download step, works offline from the first second |
| Chrome's built-in Translator for English | 0 MB to ship, ~0.13 s per sentence, on-device |
| Features computed in JS, matched to NeMo | The model only works on the exact features it was trained on (max diff 3.8e-5) |
| Short windows cut at pauses | Fast first caption, and long single passes lose accuracy (13% vs 10% WER) |
| Plain JS, no bundler; libraries vendored | MV3 forbids remote code; any developer can read it top to bottom |

Measured numbers: [BENCH.md](BENCH.md).

## 3. Files

```
extension/
  manifest.json      MV3; COOP/COEP keys unlock SharedArrayBuffer (WASM threads)
  background.js      starts/stops jobs, opens the offscreen engine, relays captions to the tab
  offscreen.js       the engine: get audio, cut windows, speech worker, translation
  engine/worker.js   keeps the model loaded, transcribes windows
  engine/asr.js      loads ONNX Runtime + model, runs it
  engine/features.js log-mel features (NeMo-exact)
  engine/ctc.js      CTC decoding → words, times, sentences
  pcm-worklet.js     tab audio → 16 kHz (capture mode)
  content.js         CC button, caption overlay, sync, .srt
  popup.*            settings, Start/Stop, Download .srt
  welcome.*          first-run page: one click checks the model and gets the English pack
  model/             the int8 model + tokens + filterbank (built by tools/export_model.py)
  vendor/ort/        ONNX Runtime Web (MIT)
  lab/               developer benchmark page (not in the release zip)
tools/
  setup_export_env.sh   WSL env with NeMo (developer only, once)
  export_model.py       NeMo → ONNX → int8 → extension/model/, with an accuracy report
  fetch_samples.py      French test clips for the lab
  serve_lab.py          serves extension/ with COOP/COEP for the lab
  package.py            dist/LiveCap-<version>.zip, the one-click download
```

## 4. Messages

| From → to | Message |
|---|---|
| content → background | `{type:"next", job, dur, urls}` caption this video · `{type:"stopFile"}` · `{type:"loaded"}` |
| background → offscreen | `{type:"start", file:{urls,dur,task,job}}` or `{type:"start", streamId, task, sync}` · `{type:"stop"}` · `{type:"flush"}` |
| offscreen → content (via background) | `{type:"status", state: accepted\|nofile\|done\|ready\|flushed\|error}` · `{type:"final", segs, done, total}` |

`task` is `dual` (French + English) or `transcribe` (French only).

## 5. Limits

- French audio only (the model is French). English is the only translation target.
- File mode reads the whole media file into memory: fine for Reels and normal videos, heavy for hour-long ones.
- A word that falls exactly on a window cut is sometimes lost.
- English needs a Chrome with the built-in Translator (Chrome 138+). Without it, captions are French only.
