# LiveCap

Live captions **plus English translation** for Facebook, Instagram and TikTok videos, right on top of the video.
Speech recognition and translation run **100% on your own PC**: no cloud, no account, no API keys.

![LiveCap on a TikTok video: French caption with the English translation below](docs/screenshots/demo-tiktok.png)

- French caption on top, English translation below, word-by-word highlight
- Click the **CC** button on any video: first captions in about 2 seconds, the rest loads in the background
- Long videos work too: it only waits for the next few seconds, never the whole file
- Captions can be saved as `.srt`
- Shortcut: **Alt+Shift+L**

## How it works

```
Chrome extension  ──(video audio)──►  local Python server  ──►  Whisper (speech → French text)
      ▲                                                      └──►  Opus-MT (French → English)
      └────────────────────(captions, JSON)───────────────────────┘
                      ws://127.0.0.1:8765  (never leaves your PC)
```

## Requirements (Windows)

| | |
|---|---|
| OS | Windows 10 / 11 |
| Browser | Google Chrome (or Edge / Brave) |
| Python | 3.11 ([python.org](https://www.python.org/downloads/release/python-3119/), tick **"Add to PATH"**) |
| GPU | NVIDIA, 6 GB VRAM recommended, recent driver. No GPU? See [Run on CPU](#run-on-cpu) |
| Disk | ~5 GB for the models |

## Install (one time, ~10 minutes)

Open **PowerShell** and run these one by one.

**1. Download the project**
```powershell
git clone https://github.com/ubaidur404786/livecap.git
cd livecap\server
```
(No git? Click **Code → Download ZIP** on GitHub, unzip, and `cd` into the `server` folder.)

**2. Create the Python environment and install packages**
```powershell
py -3.11 -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
```

**3. Build the translation model (once)**
```powershell
pip install -r requirements-convert.txt
ct2-transformers-converter --model Helsinki-NLP/opus-mt-fr-en --output_dir models/opus-mt-fr-en --quantization int8
```
The speech model (Whisper `large-v3-turbo`, ~1.6 GB) downloads by itself the first time the server starts.

**4. Add the extension to Chrome**
1. Open `chrome://extensions`
2. Turn on **Developer mode** (top right)
3. Click **Load unpacked** and pick the `extension` folder
4. Pin **LiveCap** to the toolbar (puzzle icon → pin)

## Use it (every time)

**1. Start the server** and leave the window open:
```powershell
cd livecap\server
.venv\Scripts\activate
python server.py
```
Wait until it prints `Ready on ws://127.0.0.1:8765`.

**2. Open a video** on Facebook, Instagram or TikTok.

**3. Click the red `CC` button** in the top-right corner of the video (or press **Alt+Shift+L**).
The video pauses for a moment while the first captions are made, then plays with captions.
Click **CC** again to turn them off.

## Run on CPU

No NVIDIA GPU? Use a smaller model (slower, a bit less accurate):
```powershell
python server.py --device cpu --compute int8 --model small
```

## Troubleshooting

| Problem | Fix |
|---|---|
| No CC button | Reload the video page after installing the extension |
| "Caption server offline" | Start `python server.py` and keep the window open |
| `cublas` / `cudnn` DLL error | `pip install -r requirements.txt` again inside the `.venv`; update your NVIDIA driver |
| Captions very slow | Close other GPU apps, or use `--model small` |
| Changed the extension code | Click ⟳ on LiveCap in `chrome://extensions`, then reload the video page |

## Privacy

Audio and text never leave your computer. No telemetry, no accounts, no paid APIs.

## Project layout

```
extension/   Chrome MV3 extension (plain JS)
server/      Python caption server (faster-whisper + Opus-MT)
docs/        Design and build plan
```
