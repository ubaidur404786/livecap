"""Thin wrapper around faster-whisper."""
import os
import sys
from pathlib import Path

# On Windows, pip's nvidia-cublas/cudnn DLLs are not on PATH: add them before ctranslate2 loads.
if sys.platform == "win32":
    for p in Path(sys.prefix, "Lib", "site-packages", "nvidia").glob("*/bin"):
        os.add_dll_directory(str(p))
        os.environ["PATH"] = str(p) + os.pathsep + os.environ["PATH"]

import numpy as np
from faster_whisper import WhisperModel
from faster_whisper.vad import VadOptions, get_speech_timestamps

SR = 16000


class Engine:
    def __init__(self, model="large-v3-turbo", device="cuda", compute_type="int8_float16"):
        self.model = WhisperModel(model, device=device, compute_type=compute_type)
        # Warm up CUDA so the first caption is fast (no VAD, or silence would skip the GPU).
        list(self.model.transcribe(np.random.randn(SR).astype(np.float32) * 0.01, beam_size=1)[0])

    def transcribe(self, audio: np.ndarray, lang=None, task="transcribe", words=False):
        """Return (text, lang, [(start_s, end_s, text, [(start_s, end_s, word), ...]), ...])."""
        segments, info = self.model.transcribe(
            audio,
            language=lang,
            task=task,
            beam_size=1,
            condition_on_previous_text=False,
            no_speech_threshold=0.6,
            vad_filter=True,
            word_timestamps=words,
        )
        # Drop likely hallucinations (DESIGN §9). Words keep their leading space (none after "c'").
        segs = [(s.start, s.end, s.text.strip(), [(w.start, w.end, w.word) for w in s.words or []])
                for s in segments
                if s.avg_logprob >= -1.0 and s.no_speech_prob < 0.6 and s.text.strip()]
        return " ".join(s[2] for s in segs), info.language, segs


def speech_spans(audio: np.ndarray):
    """Silero VAD speech spans as [(start_sample, end_sample), ...]."""
    ts = get_speech_timestamps(audio, VadOptions(min_silence_duration_ms=300))
    return [(t["start"], t["end"]) for t in ts]
