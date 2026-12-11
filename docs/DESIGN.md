# LiveCap: System Design (v1)

## 1. Problem
Videos on Facebook, Instagram, TikTok and YouTube are often in a language I don't speak
and have no captions. I want live captions (with English translation) at the bottom
center of whatever I'm watching, instantly, free, running on my own laptop.

## 2. Scope (one thing only)
A **Chrome extension** for **social media videos: Facebook, Instagram, TikTok**
(YouTube works too, for free). It captures the audio of the tab playing the video,
shows live captions at the bottom center of the video, and **saves the captions**.
Nothing else: no desktop app, no system-wide audio, no other features until v1 works.

## 3. Architecture

```
 ┌──────────────── Chrome ─────────────────┐        ┌──────── Python server (GPU) ────────┐
 │ popup.html  ── click "Start" ──┐        │        │                                     │
 │                                ▼        │        │  ws_handler                          │
 │ background.js (service worker)          │        │    │ Int16 PCM 16 kHz                │
 │   tabCapture.getMediaStreamId ─┐        │        │    ▼                                 │
 │                                ▼        │  WS    │  RingBuffer ─► VAD (Silero, built-in)│
 │ offscreen.html/js                       │ binary │    │                                 │
 │   getUserMedia(tab) → AudioContext ─────┼───────►│    ▼                                 │
 │   AudioWorklet: downmix+resample 16k    │        │  faster-whisper large-v3-turbo int8  │
 │   (also plays audio back to speakers)   │◄───────┼─── JSON {partial|final, text, lang}  │
 │        │ chrome.runtime message         │  JSON  │                                     │
 │        ▼                                │        │  transcripts/<site>_<date>.srt       │
 │ background.js ─► content.js             │        │                                     │
 │   Shadow-DOM caption box, bottom center │        └─────────────────────────────────────┘
 └─────────────────────────────────────────┘
```

## 4. Components

### Extension (`extension/`)
| File | Job |
|---|---|
| `manifest.json` | MV3. Permissions: `tabCapture`, `offscreen`, `activeTab`, `scripting`, `storage`, `downloads`. Host: `<all_urls>` |
| `popup.html/js` | Start/Stop button, source language (auto/manual), mode: transcribe or translate→English |
| `background.js` | Gets the tab stream id, creates the offscreen doc, relays captions to the tab |
| `offscreen.html/js` | Holds the MediaStream (service workers can't). Connects `source → destination` so audio still plays. Opens the WebSocket |
| `pcm-worklet.js` | AudioWorkletProcessor: stereo→mono, 48k→16k, Float32→Int16, posts ~100 ms frames |
| `content.js` + `overlay.css` | Shadow-DOM caption box: 2 lines, bottom center, draggable, font size setting. On `fullscreenchange` re-attaches inside `document.fullscreenElement` |

### Server (`server/`)
| File | Job |
|---|---|
| `server.py` | `websockets` server on 127.0.0.1:8765, one session per connection |
| `engine.py` | Wraps faster-whisper; `transcribe(audio, lang, task)` |
| `streamer.py` | Chunking policy (below) |
| `saver.py` | Appends every `final` caption to `transcripts/<site>_<YYYY-MM-DD_HHMM>.srt` (+ `.txt`) |

### Saving captions
- Each Start→Stop session = one file, named from the tab's site (facebook, instagram, tiktok).
- The popup also has a **Download** button: content.js keeps the session's finals in
  memory and saves them as `.srt` via `chrome.downloads` (works without the server's copy).

## 5. Streaming policy (the core ML part)
v1 (simple, good enough):
1. Append incoming audio to a buffer.
2. Every **0.8 s**, transcribe the last up to **6 s** with `vad_filter=True` → send `partial`.
3. When VAD sees **≥ 500 ms silence** or the buffer reaches **6 s**, send `final`, keep 0.5 s overlap, reset.

v2 (better): **LocalAgreement-2** (from `ufal/whisper_streaming`): only commit words that
two consecutive passes agree on, which makes captions stable and less jumpy.

Whisper settings: `beam_size=1` (speed), `condition_on_previous_text=False` (stops
hallucination loops), `no_speech_threshold=0.6`, `language=None` (auto) or pinned,
`task="translate"` → English output from any language.

## 6. Protocol
Client → server:
- binary frames: Int16 little-endian PCM, 16 kHz, mono
- text: `{"type":"config","lang":"auto|ur|es|...","task":"transcribe|translate"}`

Server → client:
```json
{"type":"partial","text":"...","lang":"es"}
{"type":"final","text":"...","lang":"es","t0":12.4,"t1":15.9}
{"type":"status","state":"ready|loading|error","msg":"..."}
```

## 7. Model choice (6 GB VRAM, all free)
| Model | VRAM | Use |
|---|---|---|
| `large-v3-turbo` int8_float16 | ~2 GB | **default**: 99 languages, transcribe + translate to English |
| `small` int8 | ~0.6 GB | fallback / low latency test |

Target latency: ~1–1.5 s from speech to text.

## 8. Path to public launch (later)
Other users have no GPU or Python. Options, in order:
1. **In-browser model**: transformers.js + WebGPU Whisper (base/small) inside the
   offscreen doc → zero install, fully private. Weaker accuracy.
2. **Native helper**: a small installer for the Python server.
3. Hosted GPU server: costs money, privacy issue. Avoid.
Chrome Web Store: one-time $5 dev fee. `tabCapture` needs a clear privacy policy.

## 9. Risks
- Whisper hallucinates on music → VAD + thresholds; hide text if `avg_logprob < -1`.
- Short chunks flip the detected language → let the user pin the source language.
- Fullscreen video elements hide the overlay → re-attach to the fullscreen element.
- DRM sites (Netflix) return silent tab audio. Out of scope.
