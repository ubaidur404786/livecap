# Phase 5 benchmarks

Machine: 12-thread laptop CPU, 8 GB, no GPU used. Chrome 156 (Claude browser pane), 2026-12-17.
Model: NVIDIA FastConformer French (CTC head), int8, 174 MB. Test set: 20 FLEURS fr clips (189 s, 442 words).

## Accuracy (word error rate, lower is better)

| Where | WER |
|---|---|
| NeMo (original, PyTorch) | 9.3% |
| ONNX fp32 (Python) | 10.2% |
| ONNX int8 (Python) | 10.0% |
| **ONNX int8 in the browser** | **10.2%** |
| Browser, one 201 s clip in a single pass | 13.1% |

int8 costs no accuracy. Very long single passes lose accuracy and speed, so the engine must cut audio into short windows (about 10–20 s at pauses).

## Speed (int8, CPU only)

| Setup | Speed |
|---|---|
| Python, 4 threads | 25× real time |
| Browser, 4 threads | 11× real time |
| Browser, 1 thread | 5× real time |
| Browser, 5 s of audio, 4 threads | 0.5–0.6 s |
| Browser, 5 s of audio, 1 thread | 1.0 s warm, 1.5 s first run |
| Browser, 201 s in one pass, 1 thread | 2.1× real time |

Load: 174 MB read in 0.8 s from cache, session ready in 3–4.6 s.

## Browser features

- Features in JS match NeMo: max difference 3.8e-5 (after fixing the frame count to `n / hop`).
- crossOriginIsolated and SharedArrayBuffer: yes. WebGPU: yes (f16). LanguageDetector: yes.
- On-device SpeechRecognition (fr-FR): unavailable in this browser.
- Translator: no answer in the Claude pane (timed out).

## Real Chrome 158 (same laptop)

- Offscreen document: crossOriginIsolated, SharedArrayBuffer and Translator all available.
- ASR worker with **4 threads loads fine** (fetch 1.0 s, init 3.0 s).
- Translator fr→en: first `create` 58 s (one-time download of Chrome's model), then **median 129 ms, max 300 ms per sentence** (10 sentences).
- On-device SpeechRecognition fr-FR: downloadable (not needed).
- WebGPU f16: available (optional speed-up later).

## Findings that change the design

1. **Threads inside a Web Worker work in real Chrome** (4 threads, init 3.0 s). Only the Claude browser pane hung there, so the worker design stays.
2. **Translation is fast enough and costs nothing to ship.** Chrome's own translator runs at about 0.13 s per sentence. Its one-time model download (about 1 minute) starts during setup, in the background.
3. **Chunk the audio.** 5 s windows give a caption in about 0.6 s on 4 threads, so captions can stay ahead of playback.

## Still open

decodeAudioData on a Reel/TikTok .mp4: not tested yet. It will be checked when the engine is built.
