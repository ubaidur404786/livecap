"""Chunking policy v1 (DESIGN §5)."""
import numpy as np

from engine import SR, speech_spans

STEP_S = 0.5        # how often to re-transcribe (a pass takes ~1 s on the 3050)
MAX_S = 6.0         # buffer length that forces a final (live mode)
SYNC_MAX_S = 25.0   # synced mode: no one waits on partials, so use most of Whisper's 30 s window
SILENCE_S = 0.5     # trailing silence that ends a phrase
OVERLAP_S = 0.5     # audio kept after a final


def sentences(words):
    """Split a word-timed segment into sentences (one short caption each)."""
    out, cur = [], []
    for w in words:
        cur.append(w)
        if w["w"].strip().rstrip("»\"' ").endswith((".", "?", "!", "…")):
            out.append(cur)
            cur = []
    if cur:
        out.append(cur)
    return [{"t0": c[0]["t0"], "t1": c[-1]["t1"], "words": c,
             "text": "".join(w["w"] for w in c).strip()} for c in out]


class Streamer:
    def __init__(self, engine):
        self.engine = engine
        self.lang = None
        self.task = "transcribe"
        self.buf = np.zeros(0, dtype=np.float32)
        self.offset = 0.0      # stream time (s) of buf[0]
        self.new_audio = False
        self.max_s = MAX_S
        self.partials = True
        self.dual = False
        self.last_t1 = 0.0     # end (stream s) of the last sentence sent, to skip overlap repeats

    def configure(self, lang="auto", task="transcribe", sync=False):
        self.max_s, self.partials = (SYNC_MAX_S, False) if sync else (MAX_S, True)
        self.lang = None if lang in (None, "", "auto") else lang
        # "dual": Whisper transcribes, a text model adds English (turbo can't translate well).
        self.dual = task == "dual"
        self.task = task if task in ("transcribe", "translate") else "transcribe"

    def feed(self, pcm: bytes):
        x = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
        self.buf = np.concatenate([self.buf, x])
        self.new_audio = True

    def _cut(self, keep_s=OVERLAP_S):
        keep = int(keep_s * SR)
        drop = max(len(self.buf) - keep, 0)
        self.buf = self.buf[drop:]
        self.offset += drop / SR

    def step(self, flush=False):
        """Blocking. Returns a message dict or None."""
        if not (self.new_audio or flush) or len(self.buf) < SR * 0.3:
            return None
        self.new_audio = False
        n = len(self.buf)
        spans = speech_spans(self.buf)

        if not spans:
            if n > SR:                       # only silence/music: discard
                self._cut()
            return None

        tail_silence = (n - spans[-1][1]) / SR
        is_final = flush or tail_silence >= SILENCE_S or n >= self.max_s * SR
        if not (is_final or self.partials):
            return None
        # Word times only help synced transcribe (translated words don't line up with the audio).
        words = not self.partials and self.task == "transcribe"
        text, lang, segs = self.engine.transcribe(self.buf, self.lang, self.task, words)

        if not is_final:
            return {"type": "partial", "text": text, "lang": lang} if text else None

        t0 = round(self.offset + spans[0][0] / SR, 2)
        t1 = round(self.offset + spans[-1][1] / SR, 2)
        # Per-sentence times in stream seconds; drop sentences that sit in the kept overlap.
        out = []
        end = n / SR                         # Whisper can overshoot the end of the audio
        at = lambda t: round(self.offset + min(t, end), 2)
        for s0, s1, s, ws in segs:
            s0, s1 = at(s0), at(s1)
            if (s0 + s1) / 2 > self.last_t1:
                if ws:   # synced: Whisper may group several sentences; caption each on its own
                    out += sentences([{"t0": at(a), "t1": at(b), "w": w} for a, b, w in ws])
                else:
                    out.append({"t0": s0, "t1": s1, "text": s})
        self._cut(0 if flush else OVERLAP_S)
        if not out:
            return None
        self.last_t1 = out[-1]["t1"]
        text = " ".join(s["text"] for s in out)
        return {"type": "final", "text": text, "lang": lang, "t0": t0, "t1": t1, "segs": out}
