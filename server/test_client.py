"""Streams an audio file to the server in real time and prints captions.

Usage: python test_client.py clip.wav [--task dual|transcribe] [--lang auto] [--flush]
"""
import argparse
import asyncio
import json
import time

import numpy as np
import websockets
from faster_whisper import decode_audio

CHUNK_S = 0.1


async def main(args):
    audio = decode_audio(args.file, sampling_rate=16000)   # any format → float32 16k mono
    pcm = (np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes()
    step = int(16000 * CHUNK_S) * 2

    async with websockets.connect("ws://127.0.0.1:8765") as ws:
        await ws.send(json.dumps({"type": "config", "lang": args.lang,
                                  "task": args.task, "site": "test", "sync": args.flush}))
        start = time.perf_counter()

        async def receive():
            async for raw in ws:
                m = json.loads(raw)
                t = time.perf_counter() - start
                if m["type"] == "partial":
                    print(f"[{t:6.1f}s] ... {m['text']}" + (f"  || {m['en']}" if m.get("en") else ""))
                elif m["type"] == "final":
                    print(f"[{t:6.1f}s] FINAL {m['t0']:.1f}-{m['t1']:.1f} ({m['lang']}): {m['text']}")
                    for s in m.get("segs", []):
                        print(f"           {s['t0']:5.2f}-{s['t1']:5.2f}  {s['text']}")
                        if s.get("en"):
                            print(f"                        → {s['en']}")
                else:
                    print(f"[{t:6.1f}s] {m}")

        rx = asyncio.create_task(receive())
        for i in range(0, len(pcm), step):
            await ws.send(pcm[i:i + step])
            # keep real-time pace
            await asyncio.sleep(max(0, start + (i // step + 1) * CHUNK_S - time.perf_counter()))
        if args.flush:           # synced mode: ask for the last phrase now
            await ws.send(json.dumps({"type": "flush"}))
        await asyncio.sleep(3)   # let the last captions arrive
        await ws.close()
        rx.cancel()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("file")
    p.add_argument("--task", default="transcribe")
    p.add_argument("--lang", default="auto")
    p.add_argument("--flush", action="store_true")
    asyncio.run(main(p.parse_args()))
