# LiveCap: Build Plan

Scope: Chrome extension → live captions for Facebook / Instagram / TikTok videos → saved.
One phase per Claude session. Start each with: "Read CLAUDE.md and do Phase N of docs/PLAN.md".
Run `/compact` (or start a new chat) after each phase so tokens don't pile up.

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
