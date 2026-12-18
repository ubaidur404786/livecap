// CTC greedy decoding: the model's per-frame scores → words with timestamps → sentences.
// In:  logp Float32Array [frames × vocab] (log-probabilities; the last id is the CTC "blank"),
//      pieces: SentencePiece tokens ("▁" marks the start of a word), frameSec: seconds per frame
// Out: { text, words: [{w, t0, t1}], sentences: [{text, t0, t1, words}], conf }
//
// CTC in one line: take the best token per frame, merge repeats, drop blanks.

export function decode(logp, frames, vocab, pieces, frameSec, offset = 0) {
  const blank = vocab - 1;
  const words = [];
  let prev = -1, cur = null, confSum = 0, confN = 0;

  for (let f = 0; f < frames; f++) {
    // best token for this frame
    let best = 0, bestV = -Infinity;
    const row = f * vocab;
    for (let v = 0; v < vocab; v++) if (logp[row + v] > bestV) { bestV = logp[row + v]; best = v; }

    if (best !== blank && best !== prev) {
      confSum += Math.exp(bestV); confN++;
      const p = pieces[best];
      const t = offset + f * frameSec;
      if (cur && /^▁[.,?!…;:]+$/.test(p)) {    // lone punctuation belongs to the word before it
        cur.w += p.slice(1);
        cur.t1 = t + frameSec;
      } else if (p.startsWith("▁") || !cur) {   // a new word starts here
        cur = { w: p.replace(/^▁/, ""), t0: t, t1: t + frameSec };
        words.push(cur);
      } else {                                   // continue the current word
        cur.w += p;
        cur.t1 = t + frameSec;
      }
    } else if (best === prev && cur && best !== blank) {
      cur.t1 = offset + (f + 1) * frameSec;      // the same token held over several frames
    }
    prev = best;
  }

  const clean = words.filter((w) => w.w);
  return {
    text: clean.map((w) => w.w).join(" "),
    words: clean,
    sentences: sentences(clean),
    conf: confN ? confSum / confN : 0,         // mean probability of emitted tokens (low ⇒ not French / noise)
  };
}

// One caption per sentence, split after . ? ! …
// Speech without punctuation can run on for 50+ words: cap a caption at MAX_WORDS, cut at the
// longest pause in its second half, so the French and English each stay a readable 2-3 lines.
const MAX_WORDS = 14;
export function sentences(words) {
  const out = [];
  let cur = [];
  for (const w of words) {
    cur.push(w);
    if (/[.?!…]["»']?$/.test(w.w)) { out.push(cur); cur = []; }
    else if (cur.length >= MAX_WORDS) {
      let cut = cur.length, gap = -1;
      for (let i = cur.length >> 1; i < cur.length; i++) {
        const g = cur[i].t0 - cur[i - 1].t1;
        if (g > gap) { gap = g; cut = i; }
      }
      out.push(cur.slice(0, cut));
      cur = cur.slice(cut);
    }
  }
  if (cur.length) out.push(cur);
  return out.map((ws) => ({ text: ws.map((w) => w.w).join(" "), t0: ws[0].t0, t1: ws[ws.length - 1].t1, words: ws }));
}
