"""Download French test clips (FLEURS fr_fr validation, public, with reference text) for the lab.

In:  nothing (uses the Hugging Face dataset viewer API)
Out: extension/lab/clips/NN.wav (16 kHz mono 16-bit), long.wav (all clips joined, for speed tests)
     extension/lab/clips/clips.json  [{file, dur, ref}, ...]

Run with the server venv (needs numpy + av):  server\\.venv\\Scripts\\python tools\\fetch_samples.py
"""
import io
import json
import urllib.request
import wave
from pathlib import Path

import av
import numpy as np

N = 20
SR = 16000
OUT = Path(__file__).resolve().parent.parent / "extension" / "lab" / "clips"
API = ("https://datasets-server.huggingface.co/rows?dataset=google/fleurs"
       "&config=fr_fr&split=validation&offset=0&length={n}")


def decode(data: bytes) -> np.ndarray:
    """Any audio file bytes → 16 kHz mono float32."""
    c = av.open(io.BytesIO(data))
    rs = av.AudioResampler(format="flt", layout="mono", rate=SR)
    out = [f.to_ndarray().ravel() for fr in c.decode(audio=0) for f in rs.resample(fr)]
    out += [f.to_ndarray().ravel() for f in rs.resample(None)]
    return np.concatenate(out)


def save(path: Path, x: np.ndarray):
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    rows = json.load(urllib.request.urlopen(API.format(n=N)))["rows"]
    clips, joined = [], []
    gap = np.zeros(int(0.6 * SR), dtype=np.float32)
    for i, r in enumerate(rows):
        row = r["row"]
        x = decode(urllib.request.urlopen(row["audio"][0]["src"]).read())
        name = f"{i:02}.wav"
        save(OUT / name, x)
        clips.append({"file": name, "dur": round(len(x) / SR, 2), "ref": row["raw_transcription"]})
        joined += [x, gap]
        print(f"{name}  {len(x) / SR:5.1f}s  {row['raw_transcription'][:60]}")
    long = np.concatenate(joined)
    save(OUT / "long.wav", long)
    clips.append({"file": "long.wav", "dur": round(len(long) / SR, 2),
                  "ref": " ".join(c["ref"] for c in clips)})
    (OUT / "clips.json").write_text(json.dumps(clips, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"long.wav  {len(long) / SR:.1f}s  -> {OUT}")


if __name__ == "__main__":
    main()
