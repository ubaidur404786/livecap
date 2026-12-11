"""File mode: caption a video's own media file while it downloads, far ahead of playback.

The extension streams the file's bytes in; a decoder thread turns them into 16 kHz audio as they
arrive (PyAV reads from a buffer that blocks until the bytes it needs are there), and windows are
transcribed as soon as their audio exists: 5 s first so playback starts fast, then 10 s, then 20 s.
Times are video seconds.
"""
import io
import threading

import av
import numpy as np

from faster_whisper.vad import VadOptions, get_speech_timestamps

from engine import SR
from streamer import sentences

WINDOWS_S = (5.0, 10.0)   # first windows: short, so the video can start within a second or two
WIN_S = 20.0              # after that
GAP = int(0.2 * SR)       # a pause this long is a clean place to cut
# Tight speech edges (the default pads 0.4 s each side, which hides short pauses between sentences).
CUT_VAD = VadOptions(min_silence_duration_ms=150, speech_pad_ms=60)


class Feed(io.RawIOBase):
    """A file that fills up while it's being read. Reads and seeks wait for the bytes to arrive."""

    def __init__(self, size=0):
        self.buf = bytearray()
        self.size = size          # Content-Length, so a seek to the end needn't wait for the download
        self.pos = 0
        self.eof = False
        self.aborted = False
        self.cv = threading.Condition()

    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.pos

    def feed(self, data):
        with self.cv:
            self.buf += data
            self.cv.notify_all()

    def end(self, aborted=False):
        with self.cv:
            self.eof = True
            self.aborted |= aborted
            self.cv.notify_all()

    def seek(self, off, whence=0):
        if whence == 2:
            with self.cv:
                while not self.size and not self.eof:
                    self.cv.wait()
            off += self.size or len(self.buf)
        elif whence == 1:
            off += self.pos
        self.pos = max(0, off)
        return self.pos

    def readinto(self, m):
        with self.cv:
            while self.pos >= len(self.buf) and not self.eof:
                self.cv.wait()
            if self.aborted:
                raise IOError("aborted")
            n = max(0, min(len(m), len(self.buf) - self.pos))
            m[:n] = self.buf[self.pos:self.pos + n]
            self.pos += n
            return n


class Decoder:
    """Decodes a Feed's audio in a thread. check(has_audio, duration) -> bool accepts the file."""

    def __init__(self, feed, check, wake):
        self.feed, self.check, self.wake = feed, check, wake
        self.parts, self.n = [], 0
        self.lock = threading.Lock()
        self.checked = False
        self.done = False
        self.error = None
        threading.Thread(target=self._run, daemon=True).start()

    def _run(self):
        try:
            c = av.open(self.feed, mode="r")
            a = next((s for s in c.streams if s.type == "audio"), None)
            dur = c.duration / 1e6 if c.duration else 0.0
            self.checked = True
            if not self.check(a is not None, dur):
                return
            res = av.AudioResampler(format="flt", layout="mono", rate=SR)
            for packet in c.demux(a):
                for frame in packet.decode():
                    for f in res.resample(frame):
                        self._add(f.to_ndarray().reshape(-1))
            for f in res.resample(None):
                self._add(f.to_ndarray().reshape(-1))
        except Exception as e:     # truncated or aborted: what was decoded still counts
            self.error = str(e)
            if not self.checked:   # not even a readable header: not a media file
                self.checked = True
                self.check(False, 0)
        finally:
            self.done = True
            self.wake()

    def _add(self, x):
        with self.lock:
            self.parts.append(x.astype(np.float32))
            self.n += len(x)
        self.wake()

    def audio(self, a, b):
        with self.lock:
            if len(self.parts) > 1:
                self.parts = [np.concatenate(self.parts)]
            return self.parts[0][a:b] if self.parts else np.zeros(0, np.float32)


def cut_point(seg, last):
    """Where to end this window: in a pause, so no word is cut in half."""
    if last:
        return len(seg)
    spans = [(t["start"], t["end"]) for t in get_speech_timestamps(seg, CUT_VAD)]
    if not spans:
        return len(seg)
    if len(seg) - spans[-1][1] >= GAP:                    # trailing pause
        return spans[-1][1] + GAP // 2
    for i in range(len(spans) - 1, 0, -1):                # else the last pause in the 2nd half
        b, c = spans[i - 1][1], spans[i][0]
        if c - b >= GAP and b > len(seg) * 0.4:
            return (b + c) // 2
    return len(seg)


def transcribe(engine, seg, offset, lang):
    """([{t0, t1, text, words}] in video seconds, one per sentence; detected language)."""
    _, lang_found, segs = engine.transcribe(seg, lang, "transcribe", True)
    end = len(seg) / SR
    at = lambda t: round(float(offset + min(t, end)), 2)
    out = []
    for s0, s1, text, ws in segs:
        if ws:
            out += sentences([{"t0": at(x), "t1": at(y), "w": w} for x, y, w in ws])
        else:
            out.append({"t0": at(s0), "t1": at(s1), "text": text})
    return out, lang_found
