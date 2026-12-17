// Log-mel spectrogram that matches NVIDIA NeMo's preprocessor exactly (what the model was trained on).
// In:  16 kHz mono Float32Array + the settings/filterbank/window exported by tools/export_model.py
// Out: { data: Float32Array [nMels × frames] (row-major, like the model's [1, 80, T] input), frames }
//
// Steps (same order as NeMo's FilterbankFeatures):
//   pre-emphasis → STFT (centered, Hann window) → power spectrum → mel filterbank → log → per-bin normalize

export function makeFeaturizer(pre, fb, win) {
  const nFft = pre.n_fft, hop = pre.hop_length, nMels = pre.n_mels, nBins = nFft / 2 + 1;
  // torch.stft centers a shorter window inside the n_fft frame
  const window = new Float32Array(nFft);
  window.set(win, Math.floor((nFft - win.length) / 2));
  const fft = makeFft(nFft);
  const guard = pre.log_zero_guard_value;
  const reflect = /reflect/.test(pre.stft_pad_mode);

  return function features(x) {
    // 1. pre-emphasis: y[i] = x[i] − 0.97·x[i−1]
    const n = x.length;
    const y = new Float32Array(n);
    y[0] = x[0];
    for (let i = 1; i < n; i++) y[i] = x[i] - pre.preemph * x[i - 1];

    // 2. centered STFT: pad n_fft/2 on both sides (zeros, or mirror if the model used reflect)
    const pad = nFft / 2;
    const at = (i) => {
      if (i >= 0 && i < n) return y[i];
      if (!reflect) return 0;
      return i < 0 ? y[-i] : y[2 * (n - 1) - i];
    };
    // NeMo counts valid frames as (n + 2·(n_fft/2) − n_fft) / hop = n / hop: the centered STFT's
    // last frame is padding only, so NeMo masks it out (and leaves it out of the normalization).
    const frames = Math.floor(n / hop);
    const out = new Float32Array(nMels * frames);
    const re = new Float64Array(nFft), im = new Float64Array(nFft), pow = new Float64Array(nBins);

    for (let f = 0; f < frames; f++) {
      const s = f * hop - pad;
      for (let i = 0; i < nFft; i++) { re[i] = at(s + i) * window[i]; im[i] = 0; }
      fft(re, im);
      // 3. power spectrum |X|²
      for (let k = 0; k < nBins; k++) pow[k] = re[k] * re[k] + im[k] * im[k];
      // 4. mel filterbank, 5. log
      for (let m = 0; m < nMels; m++) {
        let acc = 0;
        const row = m * nBins;
        for (let k = 0; k < nBins; k++) acc += fb[row + k] * pow[k];
        out[m * frames + f] = Math.log(acc + guard);
      }
    }

    // 6. normalize each mel bin to mean 0, std 1 over this clip (unbiased std + 1e-5, as NeMo)
    if (pre.normalize === "per_feature") {
      for (let m = 0; m < nMels; m++) {
        const row = out.subarray(m * frames, (m + 1) * frames);
        let mean = 0;
        for (const v of row) mean += v;
        mean /= frames;
        let v2 = 0;
        for (const v of row) v2 += (v - mean) ** 2;
        const std = Math.sqrt(v2 / Math.max(1, frames - 1)) + 1e-5;
        for (let i = 0; i < frames; i++) row[i] = (row[i] - mean) / std;
      }
    }
    return { data: out, frames };
  };
}

// In-place radix-2 complex FFT of a fixed size (512 here). Twiddles computed once.
function makeFft(n) {
  const levels = Math.log2(n);
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); }

  return function fft(re, im) {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0; j < half; j++) {
          const k = j * step;
          const a = i + j, b = a + half;
          const tr = re[b] * cos[k] + im[b] * sin[k];
          const ti = -re[b] * sin[k] + im[b] * cos[k];
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
  };
}
