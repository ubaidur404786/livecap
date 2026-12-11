"""French → English sentence translation: Opus-MT on CTranslate2 (runs fast on CPU).

Model built once with:
  ct2-transformers-converter --model Helsinki-NLP/opus-mt-fr-en --output_dir models/opus-mt-fr-en
      --quantization int8 --copy_files source.spm target.spm
"""
from pathlib import Path

import ctranslate2
import sentencepiece as spm

MODEL_DIR = Path(__file__).parent / "models" / "opus-mt-fr-en"


class Translator:
    def __init__(self, model_dir=MODEL_DIR, device="cpu"):
        self.tr = ctranslate2.Translator(str(model_dir), device=device, compute_type="int8")
        self.src = spm.SentencePieceProcessor(model_file=str(Path(model_dir, "source.spm")))
        self.tgt = spm.SentencePieceProcessor(model_file=str(Path(model_dir, "target.spm")))

    def __call__(self, texts):
        """Translate a list of French sentences; returns English strings in the same order."""
        if not texts:
            return []
        batch = [self.src.encode(t, out_type=str) + ["</s>"] for t in texts]
        res = self.tr.translate_batch(batch, beam_size=2, max_decoding_length=256)
        return [self.tgt.decode(r.hypotheses[0]).strip() for r in res]


def load():
    """The translator, or None (with a note) if the model hasn't been built yet."""
    if not MODEL_DIR.exists():
        print(f"No translation model at {MODEL_DIR}: dual captions show French only.")
        return None
    return Translator()
