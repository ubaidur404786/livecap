"""Export NVIDIA FastConformer French (CTC head only) to ONNX, shrink it to int8, and check it.

In:  nvidia/stt_fr_fastconformer_hybrid_large_pc (NeMo downloads it from Hugging Face)
     extension/lab/clips/*.wav + clips.json        (from tools/fetch_samples.py)
Out: extension/model/   (shipped with the extension)
     model.int8.onnx                    features [1,80,T] + length [1] → log-probs [1,T/8,1025]
     tokens.json                        the 1024 SentencePiece pieces (CTC blank = last id)
     preproc.json, mel_fb.bin, window.bin  what engine/features.js needs to match NeMo exactly
     ref_00.bin                         NeMo's own features for clip 00 (features.js self-check)
     manifest.json                      sizes, sha256, input/output names, preproc settings
     tools/out/model.fp32.onnx, report.txt   full-size model + NeMo vs fp32 vs int8 WER and CPU speed

Run in WSL (after tools/setup_export_env.sh):
  . ~/.venvs/livecap-export/bin/activate && python tools/export_model.py
"""
import hashlib
import json
import re
import time
import wave
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch
from onnxruntime.quantization import QuantType, quantize_dynamic

import nemo.collections.asr as nemo_asr

NAME = "nvidia/stt_fr_fastconformer_hybrid_large_pc"
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "extension" / "model"         # shipped inside the extension
WORK = ROOT / "tools" / "out"                # fp32 model + report: not shipped
CLIPS = ROOT / "extension" / "lab" / "clips"
THREADS = 4          # native CPU speed reference (the browser will use the same count)


def read_wav(p):
    with wave.open(str(p)) as w:
        return np.frombuffer(w.readframes(w.getnframes()), "<i2").astype(np.float32) / 32768


def sha256(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def words(s):
    """Lowercase words without punctuation, for WER."""
    s = s.lower().replace("’", "'")
    return re.sub(r"[^\w'\- ]+", " ", s).split()


def wer(ref, hyp):
    r, h = words(ref), words(hyp)
    d = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(h) + 1):
            cur = min(d[j] + 1, d[j - 1] + 1, prev + (r[i - 1] != h[j - 1]))
            prev, d[j] = d[j], cur
    return d[len(h)], len(r)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    WORK.mkdir(parents=True, exist_ok=True)
    print(f"Loading {NAME} ...")
    m = nemo_asr.models.ASRModel.from_pretrained(NAME, map_location="cpu").eval()
    m.change_decoding_strategy(decoder_type="ctc")       # hybrid model: use its CTC head
    m.set_export_config({"decoder_type": "ctc"})         # ...and export only that head

    # ---- preprocessor: settings + exact filterbank/window, so the browser can match it ----
    fe = m.preprocessor.featurizer
    fe.dither = 0.0
    fe.pad_to = 0
    pcfg = {k: (v if isinstance(v, (int, float, str, bool)) or v is None else str(v))
            for k, v in dict(m.cfg.preprocessor).items()}
    fb = fe.fb.squeeze(0).float().numpy()                # [n_mels, n_fft/2+1]
    win = fe.window.float().numpy()
    fb.astype("<f4").tofile(OUT / "mel_fb.bin")
    win.astype("<f4").tofile(OUT / "window.bin")
    pre = {
        "sample_rate": int(pcfg.get("sample_rate", 16000)),
        "n_fft": int(fe.n_fft), "win_length": int(fe.win_length), "hop_length": int(fe.hop_length),
        "n_mels": int(fb.shape[0]), "preemph": float(fe.preemph or 0.0),
        "mag_power": float(fe.mag_power), "log": bool(fe.log),
        "log_zero_guard_type": str(fe.log_zero_guard_type),
        "log_zero_guard_value": float(fe.log_zero_guard_value_fn(torch.zeros(1)))
        if hasattr(fe, "log_zero_guard_value_fn") else float(2 ** -24),
        "normalize": str(fe.normalize), "exact_pad": bool(getattr(fe, "exact_pad", False)),
        "stft_pad_mode": str(getattr(fe, "stft_pad_mode", getattr(fe, "pad_mode", "?"))),
        "subsampling": int(m.cfg.encoder.get("subsampling_factor", 8)),
        "nemo_config": pcfg,
    }
    (OUT / "preproc.json").write_text(json.dumps(pre, indent=1))
    print("preprocessor:", {k: v for k, v in pre.items() if k != "nemo_config"})

    def features(x):
        with torch.no_grad():
            f, n = m.preprocessor(input_signal=torch.from_numpy(x)[None], length=torch.tensor([len(x)]))
        return f.numpy(), n.numpy()

    # ---- tokens ----
    tok = m.tokenizer
    pieces = [tok.ids_to_tokens([i])[0] for i in range(tok.vocab_size)]
    (OUT / "tokens.json").write_text(json.dumps(pieces, ensure_ascii=False))

    # ---- export fp32, then int8 (weights of MatMuls → 8-bit; activations quantized on the fly) ----
    # Re-runs skip a step whose file is already complete. Each file is written under a .tmp name
    # and renamed at the end, so a crash never leaves a half-written file that looks finished.
    fp32, int8 = WORK / "model.fp32.onnx", OUT / "model.int8.onnx"
    if fp32.exists():
        print(f"fp32: already exported ({fp32.stat().st_size / 1e6:.0f} MB), skipping")
    else:
        tmp, t = WORK / "model.fp32.tmp.onnx", time.time()
        try:
            m.export(str(tmp))
        except Exception as e:                           # torch's default exporter differs by version:
            print(f"export failed ({type(e).__name__}: {e}); retrying with the other torch exporter")
            orig = torch.onnx.export                     # try the other one before giving up
            def other(*a, **k):
                k["dynamo"] = not k.get("dynamo", True)
                return orig(*a, **k)
            torch.onnx.export = other
            try:
                m.export(str(tmp))
            finally:
                torch.onnx.export = orig
        # NeMo may name the file itself (it dropped our ".tmp" once): accept either name
        if tmp.exists():
            tmp.replace(fp32)
        elif not fp32.exists():
            raise FileNotFoundError(f"NeMo reported success but wrote neither {tmp.name} nor {fp32.name}")
        print(f"exported fp32 in {time.time() - t:.0f}s: {fp32.stat().st_size / 1e6:.0f} MB")
    if int8.exists():
        print(f"int8: already quantized ({int8.stat().st_size / 1e6:.0f} MB), skipping")
    else:
        tmp = OUT / "model.int8.tmp.onnx"
        quantize_dynamic(str(fp32), str(tmp), weight_type=QuantType.QInt8, op_types_to_quantize=["MatMul"])
        tmp.replace(int8)
        print(f"int8: {int8.stat().st_size / 1e6:.0f} MB")

    # ---- check: NeMo vs ONNX fp32 vs ONNX int8 on the clips ----
    so = ort.SessionOptions()
    so.intra_op_num_threads = THREADS
    sess = {k: ort.InferenceSession(str(p), so, providers=["CPUExecutionProvider"]) for k, p in
            (("fp32", fp32), ("int8", int8))}
    s0 = sess["int8"]
    io = {"inputs": [(i.name, i.shape, i.type) for i in s0.get_inputs()],
          "outputs": [(o.name, o.shape, o.type) for o in s0.get_outputs()]}
    print("io:", io)
    in_feat, in_len = io["inputs"][0][0], io["inputs"][1][0]

    def run(k, f, n):
        out = sess[k].run(None, {in_feat: f.astype(np.float32), in_len: n.astype(np.int64)})
        return out[0][0]                                  # [T', V+1] log-probs

    def greedy(lp):
        blank = lp.shape[-1] - 1
        ids, prev = [], -1
        for i in lp.argmax(-1):
            if i != prev and i != blank:
                ids.append(int(i))
            prev = i
        return tok.ids_to_text(ids)

    clips = json.loads((CLIPS / "clips.json").read_text(encoding="utf-8"))
    lines, err, tot = [], {"nemo": 0, "fp32": 0, "int8": 0}, 0
    audio_s = cpu_s = 0.0
    for i, c in enumerate(c for c in clips if c["file"] != "long.wav"):
        x = read_wav(CLIPS / c["file"])
        f, n = features(x)
        if i == 0:
            f[0, :, : n[0]].astype("<f4").tofile(OUT / "ref_00.bin")
            pre["ref_00_shape"] = [int(f.shape[1]), int(n[0])]
        hyp = m.transcribe([str(CLIPS / c["file"])], batch_size=1, verbose=False)
        hyp = hyp[0] if isinstance(hyp, list) else hyp
        hyp = hyp[0] if isinstance(hyp, list) else hyp
        hyp = getattr(hyp, "text", hyp)
        outs = {"nemo": hyp, "fp32": greedy(run("fp32", f, n))}
        t = time.perf_counter()
        outs["int8"] = greedy(run("int8", f, n))
        cpu_s += time.perf_counter() - t
        audio_s += len(x) / 16000
        for k, v in outs.items():
            e, nw = wer(c["ref"], v)
            err[k] += e
        tot += len(words(c["ref"]))
        lines += [f"[{c['file']}] {c['dur']}s", f"  ref : {c['ref']}"] + [f"  {k:4}: {v}" for k, v in outs.items()]

    summary = [f"WER on {len(clips) - 1} FLEURS fr clips ({audio_s:.0f}s audio, {tot} words):"]
    summary += [f"  {k}: {100 * e / tot:.1f}%" for k, e in err.items()]
    summary += [f"int8 native CPU, {THREADS} threads: {audio_s / cpu_s:.0f}x real time (model only)"]
    print("\n".join(summary))
    (WORK / "report.txt").write_text("\n".join(summary + [""] + lines), encoding="utf-8")

    files = {p.name: {"bytes": p.stat().st_size, "sha256": sha256(p)}
             for p in sorted(OUT.iterdir()) if p.suffix in (".onnx", ".bin", ".json") and p.name != "manifest.json" and ".tmp." not in p.name}
    (OUT / "manifest.json").write_text(json.dumps(
        {"source": NAME, "license": "CC-BY-4.0", "io": io, "preproc": pre, "files": files}, indent=1))
    print("done →", OUT)


if __name__ == "__main__":
    main()
