"""Writes final captions to transcripts/<site>_<YYYY-MM-DD_HHMM>.srt (+ .txt)."""
import re
from datetime import datetime
from pathlib import Path

OUT_DIR = Path(__file__).parent / "transcripts"


def _ts(t):
    ms = int(round(t * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02}:{m:02}:{s:02},{ms:03}"


class Saver:
    def __init__(self, site="unknown", rate=1.0, t_start=0.0):
        # Synced mode captures at `rate`x speed from video time `t_start`: map times back to the video.
        self.rate, self.t_start = rate, t_start
        site = re.sub(r"[^a-z0-9_-]", "", (site or "unknown").lower()) or "unknown"
        stamp = datetime.now().strftime("%Y-%m-%d_%H%M")
        self.base = OUT_DIR / f"{site}_{stamp}"
        self.n = 0

    def add(self, msg):
        if self.n == 0:
            OUT_DIR.mkdir(exist_ok=True)
        v = lambda t: self.t_start + t * self.rate
        with open(self.base.with_suffix(".srt"), "a", encoding="utf-8") as f:
            for s in msg.get("segs") or [msg]:
                self.n += 1
                en = f"\n{s['en']}" if s.get("en") else ""
                f.write(f"{self.n}\n{_ts(v(s['t0']))} --> {_ts(v(s['t1']))}\n{s['text']}{en}\n\n")
        with open(self.base.with_suffix(".txt"), "a", encoding="utf-8") as f:
            f.write(msg["text"] + (f"\n  → {msg['en']}" if msg.get("en") else "") + "\n")
