# LiveCap: Build Plan

Scope: Chrome extension → live captions for Facebook / Instagram / TikTok videos → saved.

## Phase 0: Setup (~20 min, you)
- [ ] Python 3.11, NVIDIA driver; check `nvidia-smi`
- [ ] `cd server; python -m venv .venv; .venv\Scripts\activate`
- [ ] `pip install faster-whisper websockets numpy`
  (cuBLAS/cuDNN: `pip install nvidia-cublas-cu12 nvidia-cudnn-cu12` if CUDA errors)
- [ ] Smoke test: transcribe a local mp3 with `large-v3-turbo` on `cuda`, `int8_float16`
- [ ] `git init` in `live-caption/`

**Done when:** an mp3 is transcribed on the GPU faster than real time.

## Phase 1: Caption server (~1 session)
- [x] `engine.py`, `streamer.py` (policy v1 from DESIGN §5), `server.py`, `saver.py`
- [x] `test_client.py`: streams a wav file over WS in real time and prints captions

**Done when:** test client prints partial + final captions with ~1 s delay, and an `.srt` appears in `transcripts/`.

## Phase 2: Extension MVP (~1 session)
- [x] manifest, popup (Start / Stop / Download), background, offscreen, pcm-worklet
- [x] Tab audio keeps playing while captured
- [x] content.js overlay bottom center
- [x] Download button saves the session's captions as `.srt`

**Done when:** a foreign-language FB, Insta and TikTok video each show English captions live,
and the captions are saved. **This is v1.** Use it for a few days; write problems in `docs/FEEDBACK.md`.

## Phase 3: Polish (~1 session, driven by FEEDBACK.md)
- [x] Settings: language pin, transcribe/translate, font size (chrome.storage)
- [ ] Fullscreen + Reels/TikTok vertical player layout, auto-reconnect, "server offline" badge
- [ ] Show original + English (two lines)

## Phase 4: Launch prep (only if v1 feels good)
- [ ] transformers.js WebGPU backend (no server needed) for users without a GPU
- [ ] Icons, privacy policy, Chrome Web Store listing, demo GIF

---

# v2: Zero-setup, CPU-first extension (see `DESIGN.md`)

Goal: install from the store → captions work on any laptop CPU. No Python, no GPU, no server.
One phase at a time; each ends with a manual test, then a commit.

## Phase 5: Spikes, measure before building (~1 session)
- [x] `tools/export_model.py`: FastConformer FR → ONNX (CTC only) → int8; note size (174 MB, WER 10.0%)
- [x] Offscreen doc + worker with onnxruntime-web WASM: `crossOriginIsolated` true? threads used? (yes, 4)
- [x] Transcribe a French wav on CPU (GPU off): load time, first caption, × real time (4 s, 0.6 s, 11×)
- [ ] (skipped: FastConformer already meets the target) Same clip with `whisper-base` q8 as the baseline
- [x] Chrome Translator API fr→en: offscreen doc or content script? ms per sentence (offscreen, 129 ms)
- [ ] (moved to the engine build) `decodeAudioData` on a Reel mp4 and a FB audio-only fMP4
- [ ] (bonus) Chrome on-device `SpeechRecognition` with the tab's audio track

**Done when:** `docs/BENCH.md` has measured numbers.

## Phase 6: Eval harness + final model choice (~1 session)
- [ ] `eval/`: 20–30 short French social clips (local only, gitignored), references from v1 server + hand fixes
- [ ] `eval/bench.html`: each candidate on CPU → WER, first caption, × real time, size
- [ ] Confirm int8 loses < 1 WER point vs fp32; pick the default model

**Done when:** one default model with measured WER and CPU speed.

## Phase 7: Model delivery (~1 session)
- [ ] Upload the model to our own Hugging Face repo; `engine/models.js` with pinned URL + sha256
- [ ] `engine/store.js` (chunked, resumable, verify, Cache API), `welcome.html` with progress

**Done when:** a fresh install downloads the model, survives a browser restart mid-download, and works offline after.

## Phase 8: In-browser engine, file mode (~1–2 sessions)
Status: built (offscreen.js + engine/worker.js, model shipped in the extension, release zip via tools/package.py). Waiting for the real-site test.
- [ ] `worker.js`, `audio-file.js`, `vad.js`, `scheduler.js`, `features.js`, `asr.js`, `ctc.js`
- [ ] Same messages as v1's server; `content.js` unchanged except transport
- [ ] Thread budget, stay-ahead-then-idle, pause when hidden, warm start / idle unload

**Done when:** CC on a French FB / IG / TikTok video shows synced French captions on a laptop with **no GPU and no server**.

## Phase 9: Dual captions + fallbacks (~1 session)
- [ ] `translate.js` (Chrome Translator), `mt.js` (Opus-MT fallback, downloaded only if needed)
- [ ] Live tab-capture fallback; WebGPU path for the same model; fallback ladder
- [ ] Auto mode + pre-caption the next Reel

**Done when:** French + English together on all three sites, also with the media file blocked.

## Phase 10: Store release + showcase (~1 session)
- [ ] Narrow permissions, error states, settings, "Copy debug info"
- [ ] Test on a clean Chrome profile on a laptop without NVIDIA
- [ ] Icons, privacy policy, listing, demo GIF; README "How it works" with BENCH numbers

## Phase 11: Domain fine-tune (only if Phase 6 shows a gap)
- [ ] Pseudo-label French social audio with v1 `large-v3-turbo`; fine-tune FastConformer; re-run eval
