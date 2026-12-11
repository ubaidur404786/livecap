"""LiveCap caption server: ws://127.0.0.1:8765, Int16 PCM 16 kHz mono in, JSON out."""
import argparse
import asyncio
import json

import websockets

import filejob
import translate
from engine import Engine
from saver import Saver
from streamer import STEP_S, Streamer

engine = None
translator = None           # French → English (dual captions); None if the model isn't built
gpu_lock = asyncio.Lock()   # one transcription at a time on the GPU


async def handle(ws):
    streamer = Streamer(engine)
    saver = Saver()
    await ws.send(json.dumps({"type": "status", "state": "ready", "msg": ""}))

    def add_en(msg):
        if msg and streamer.dual and translator and msg.get("lang") == "fr":
            if msg["type"] == "partial":
                msg["en"] = translator([msg["text"]])[0]
            else:
                for s, en in zip(msg["segs"], translator([s["text"] for s in msg["segs"]])):
                    s["en"] = en
                msg["en"] = " ".join(s["en"] for s in msg["segs"])
        return msg

    def step(flush):
        return add_en(streamer.step(flush))

    async def run_step(flush=False):
        async with gpu_lock:
            msg = await asyncio.to_thread(step, flush)
        if msg:
            if msg["type"] == "final":
                saver.add(msg)
            try:
                await ws.send(json.dumps(msg))
            except websockets.ConnectionClosed:
                pass

    closed = False
    flushed = False
    file_mode = False
    file_dur = 0.0
    feed = dec = None
    loop = asyncio.get_running_loop()
    wake = asyncio.Event()

    async def send(msg):
        try:
            await ws.send(json.dumps(msg))
        except websockets.ConnectionClosed:
            pass

    def drop_file():
        nonlocal feed, dec
        if feed:
            feed.end(aborted=True)
        feed = dec = None

    async def run_file(d, total):
        """Caption windows as soon as their audio is decoded: 5 s, 10 s, then 20 s at a time."""
        t_start = loop.time()
        pos, k = 0, 0
        while not closed and dec is d:
            target = filejob.WINDOWS_S[k] if k < len(filejob.WINDOWS_S) else filejob.WIN_S
            need = pos + int(target * filejob.SR)
            wake.clear()
            if d.n < need and not d.done:
                await wake.wait()
                continue
            end = min(d.n, need)
            if end - pos < int(0.3 * filejob.SR):
                break                                      # decoder finished: nothing left
            last = d.done and end >= d.n
            seg = d.audio(pos, end)

            def work():
                cut = filejob.cut_point(seg, last)
                segs, lang = filejob.transcribe(engine, seg[:cut], pos / filejob.SR, streamer.lang)
                msg = add_en({"type": "final", "lang": lang, "segs": segs,
                              "text": " ".join(x["text"] for x in segs)}) if segs else None
                return cut, msg

            async with gpu_lock:
                cut, msg = await asyncio.to_thread(work)
            if dec is not d:
                return
            pos += cut
            k += 1
            done_s = pos / filejob.SR
            print(f"[file] {done_s:6.1f}s / {total:.1f}s captioned after {loop.time() - t_start:.1f}s"
                  f" ({len(msg['segs']) if msg else 0} sentences)")
            await send({**(msg or {"type": "progress"}), "done": round(done_s, 2), "total": round(total, 2)})
            if msg:
                saver.add(msg)
        if dec is d:
            print(f"[file] done in {loop.time() - t_start:.1f}s" + (f" ({d.error})" if d.error else ""))
            await send({"type": "status", "state": "done", "msg": ""})

    def start_file(size):
        """A candidate file starts streaming in. The decoder thread accepts or rejects it."""
        nonlocal feed, dec
        drop_file()
        f = filejob.Feed(size)

        def check(has_audio, dur):   # decoder thread, once the header is read
            # A feed preloads its neighbours' files too: the right one has the video's length.
            ok = has_audio and not (file_dur and dur and abs(dur - file_dur) > max(2.0, 0.05 * file_dur))
            why = f"{dur:.1f}s" + ("" if has_audio else ", no audio")
            print(f"[file] candidate ({len(f.buf) / 1e3:.0f} kB read): {why} -> {'accepted' if ok else 'rejected'}")
            asyncio.run_coroutine_threadsafe(
                send({"type": "status", "state": "accepted" if ok else "reject", "msg": why}), loop)
            if ok:
                loop.call_soon_threadsafe(lambda: asyncio.ensure_future(run_file(d, dur or file_dur)))
            else:
                f.end(aborted=True)
            return ok

        feed = f
        d = filejob.Decoder(f, check, lambda: loop.call_soon_threadsafe(wake.set))
        dec = d

    async def ticker():
        # Fixed cadence: next pass starts STEP_S after the last one started (min 0.1 s gap),
        # so the caption lag is about one pass, not pass + STEP_S.
        loop = asyncio.get_running_loop()
        while not closed and not flushed:
            t = loop.time()
            await run_step()
            await asyncio.sleep(max(0.1, STEP_S - (loop.time() - t)))

    tick = asyncio.create_task(ticker())
    try:
        async for data in ws:
            if isinstance(data, bytes):
                if file_mode:
                    if feed:
                        feed.feed(data)
                elif not flushed:
                    streamer.feed(data)
            else:
                cfg = json.loads(data)
                if cfg.get("type") == "config":
                    streamer.configure(cfg.get("lang", "auto"), cfg.get("task", "transcribe"), bool(cfg.get("sync")))
                    file_mode = cfg.get("mode") == "file"
                    file_dur = float(cfg.get("dur") or 0)
                    if file_mode:
                        print(f"[file] new video, {file_dur:.1f}s")
                    if saver.n == 0:
                        saver = Saver(cfg.get("site"), float(cfg.get("rate", 1)), float(cfg.get("t_start", 0)))
                elif cfg.get("type") == "file":      # file mode: a candidate starts (bytes follow)
                    print(f"[file] candidate {cfg.get('size') or '?'} bytes: {cfg.get('url', '')[:70]}")
                    start_file(int(cfg.get("size") or 0))
                elif cfg.get("type") == "skip":      # file mode: a candidate the browser couldn't use
                    print(f"[file] skipped ({cfg.get('why')}): {cfg.get('url', '')[:70]}")
                elif cfg.get("type") == "eof":
                    if feed:
                        feed.end()
                elif cfg.get("type") == "flush":     # synced mode: pre-load finished
                    flushed = True
                    await run_step(flush=True)
                    await ws.send(json.dumps({"type": "status", "state": "flushed", "msg": ""}))
    except websockets.ConnectionClosed:
        pass
    finally:
        closed = True
        await tick                   # let an in-flight step finish (cancelling would drop its caption)
        drop_file()
        if not file_mode:
            await run_step(flush=True)   # save the last phrase


async def main(args):
    global engine, translator
    print(f"Loading {args.model} on {args.device} ({args.compute}) ...")
    engine = Engine(args.model, args.device, args.compute)
    translator = translate.load()
    async with websockets.serve(handle, "127.0.0.1", 8765, max_size=2**27):
        print("Ready on ws://127.0.0.1:8765")
        await asyncio.Future()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--model", default="large-v3-turbo")
    p.add_argument("--device", default="cuda")
    p.add_argument("--compute", default="int8_float16")
    asyncio.run(main(p.parse_args()))
