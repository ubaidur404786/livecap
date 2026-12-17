# LiveCap

**French captions with the English translation, on top of any Facebook, Instagram or TikTok video.**
It runs entirely inside Chrome, on your computer's CPU: no graphics card, no server, no Python,
no account. Audio and text never leave your PC.

![LiveCap on an Instagram Reel: French caption with the English translation below](docs/screenshots/demo.png)

## The problem → one click → solved

**The problem.** Millions of short French videos on Facebook, Instagram and TikTok have no subtitles.
If you don't speak French, you scroll past. Existing fixes need a cloud service (your audio is
uploaded), a paid subscription, a powerful graphics card, or a technical setup.

**One click.** Open the video, click the red **CC** button on it.

**Solved.** About a second later the video plays with the French words *and* their English
translation, word by word in sync with the speaker, made entirely on your own laptop.

| Before | After one CC click |
|---|---|
| A French Reel with no subtitles | French caption + English translation, synced word by word |
| Cloud tools upload your audio | Nothing leaves your PC |
| Needs a GPU or a Python server | Any laptop CPU, nothing to install but the extension |
| 5 GB of models | 174 MB, shipped inside the extension |

## Features

- French on top, English below, each word lights up as it is spoken
- Click **CC** on a video: the first caption is ready in about a second, the rest are made ahead of playback
- Works on a normal laptop: speech recognition runs **11× faster than real time on 4 CPU threads**
- Save captions as `.srt` · shortcut **Alt+Shift+L**

## Install (one click, about 1 minute)

1. Download **`LiveCap-1.0.0.zip`** from the [Releases page](../../releases) and unzip it.
2. Open `chrome://extensions`, turn on **Developer mode** (top right), click **Load unpacked**
   and pick the unzipped **`LiveCap`** folder.
3. A welcome page opens. Click **Set up**: it checks the speech model and lets Chrome download its
   French→English pack (once, about a minute).

That's it. Nothing else to install, and it works offline afterwards.

## Use

1. Open a French video on Facebook, Instagram or TikTok.
2. Click the red **CC** button on the video (or press **Alt+Shift+L**).
3. The video waits a moment for the first captions, then plays with French + English captions.

The toolbar icon (pin it via the puzzle icon) has the settings: French + English, French only or
English only; synced or live timing; caption size; **Download .srt**.

## Requirements

| | |
|---|---|
| Browser | Google Chrome 138 or newer (for the built-in English translator; older Chrome shows French only) |
| Computer | Any laptop or desktop from the last ~8 years. No graphics card needed |
| Disk | 190 MB |

## How it works

```
video file / tab audio → 16 kHz → windows cut at pauses → NVIDIA FastConformer (French, int8, ONNX,
WebAssembly on 4 CPU threads) → words with timestamps → Chrome's on-device translator → captions
```

| | Measured |
|---|---|
| Accuracy (word error rate, French test clips) | 10.0% (NVIDIA's full model: 9.3%) |
| Model size | 174 MB (from 458 MB, int8, no accuracy loss) |
| Speed on CPU, 4 threads | 11× real time; 5 s of speech captioned in ~0.6 s |
| Translation | ~0.13 s per sentence |

Details: [docs/DESIGN.md](docs/DESIGN.md) · numbers: [docs/BENCH.md](docs/BENCH.md).

## Troubleshooting

| Problem | Fix |
|---|---|
| No CC button | Reload the video page after installing |
| Only French, no English | Open the LiveCap popup and click **Start** once (Chrome needs a click to download its translation pack), or update Chrome |
| "no captions for this video" | The video's file couldn't be read: press **Alt+Shift+L** to caption it from the tab's audio instead |
| Changed the code | Click ⟳ on LiveCap in `chrome://extensions`, then reload the video page |

## For developers

The code is plain JavaScript (no build step). Start with [docs/DESIGN.md](docs/DESIGN.md): it walks
through the pipeline file by file.

The model is not in git (174 MB, above GitHub's file limit). To rebuild it from NVIDIA's original:
```powershell
wsl -d Ubuntu -u root -- bash tools/setup_export_env.sh
wsl -d Ubuntu -u root -- bash -lc ". ~/.venvs/livecap-export/bin/activate && python tools/export_model.py"
```
This writes `extension/model/` and a WER report. Then load `extension/` unpacked, or build the
release zip with `python tools/package.py`.

Benchmark page: `python tools/fetch_samples.py`, then `python tools/serve_lab.py` and open
`http://127.0.0.1:8770/lab/lab.html`.

```
extension/   the Chrome extension (engine, UI, model)
tools/       model export, packaging, benchmark helpers
docs/        design, benchmarks, plan
```

## Credits

Speech model converted from NVIDIA's [stt_fr_fastconformer_hybrid_large_pc](https://huggingface.co/nvidia/stt_fr_fastconformer_hybrid_large_pc) (CC-BY-4.0).
Runs on [ONNX Runtime Web](https://onnxruntime.ai) (MIT). English by Chrome's built-in Translator.
