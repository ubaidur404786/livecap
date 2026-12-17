// The caption engine. Runs in the offscreen document (a hidden extension page), entirely on this PC.
//
//   video's media file ─► decode to 16 kHz ─► windows cut at pauses ─► speech worker (French text)
//   or the tab's audio ─┘                                                └► Chrome Translator (English)
//
// Two ways in, same output messages as before (content.js reads them):
//   File mode: fetch the video's own media file, caption it window by window, far ahead of playback.
//   Capture mode (fallback when no file can be read): listen to the tab's audio as it plays.
const SR = 16000;
const toBackground = (data) => chrome.runtime.sendMessage({ target: "background", type: "caption", data });

// ---------- speech worker (the model stays loaded while this document lives) ----------
let worker = null, nextId = 0;
const waiting = new Map();
function speech(type, msg = {}, transfer = []) {
  if (!worker) {
    worker = new Worker("engine/worker.js", { type: "module" });
    worker.onmessage = ({ data }) => {
      const p = waiting.get(data.id);
      waiting.delete(data.id);
      data.ok ? p.resolve(data) : p.reject(new Error(data.error));
    };
  }
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, type, ...msg }, transfer);
  });
}
const transcribe = (audio, offset) => speech("transcribe", { audio, offset }, [audio.buffer]);

// ---------- English: Chrome's built-in on-device translator ----------
// Its language pack is downloaded once, after a click (welcome page or popup). Until then: French only.
let translator = null, askedAt = -Infinity;
async function getTranslator() {
  if (translator || !("Translator" in self) || Date.now() - askedAt < 60000) return translator;
  askedAt = Date.now();   // ask Chrome at most once a minute until the pack is there
  try {
    const opts = { sourceLanguage: "fr", targetLanguage: "en" };
    // Some Chrome builds never answer: give up after 3 s (French only for now, retried next time)
    const late = new Promise((r) => setTimeout(() => r("timeout"), 3000));
    if ((await Promise.race([Translator.availability(opts), late])) === "available") translator = await Translator.create(opts);
  } catch { /* stay French only */ }
  return translator;
}

// Model sentences → caption messages: times rounded, words with a leading space, English added.
async function toSegs(sentences, withEn) {
  const tr = withEn ? await getTranslator() : null;
  const r = (t) => Math.round(t * 100) / 100;
  const segs = [];
  for (const s of sentences) {
    let en;
    if (tr) try { en = await tr.translate(s.text); } catch { /* keep French */ }
    segs.push({
      t0: r(s.t0), t1: r(s.t1), text: s.text, en,
      words: s.words.map((w) => ({ t0: r(w.t0), t1: r(w.t1), w: " " + w.w })),
    });
  }
  return segs;
}

// Where to end a window: in its quietest 0.2 s after the halfway point, so no word is cut in half.
function cutAt(x) {
  const F = 320, W = 10, n = Math.floor(x.length / F);   // 20 ms frames, 0.2 s search window
  if (n < 4 * W) return x.length;
  const e = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let j = i * F; j < (i + 1) * F; j++) s += x[j] * x[j]; e[i] = s; }
  let best = n >> 1, bestE = Infinity, sum = 0;
  for (let i = 0; i < n; i++) {
    sum += e[i] - (i >= W ? e[i - W] : 0);
    if (i >= W - 1 && i - W + 1 >= n >> 1 && sum < bestE) { bestE = sum; best = i - W + 1; }
  }
  return (best + W / 2) * F;
}

let run = 0;   // every start/stop bumps it; older work sees it changed and quits

// ---------- file mode ----------
const WINDOWS_S = [5, 10];   // short first windows so the video starts fast, then 20 s each
const WIN_S = 20;

// Fetch one candidate file and decode its audio at 16 kHz mono. null if it isn't this video's audio.
async function fetchAudio(url, dur) {
  const r = await fetch(url, { credentials: "include", signal: AbortSignal.timeout(60000) });
  if (!r.ok) return null;
  const buf = await r.arrayBuffer();
  if (buf.byteLength < 20000) return null;                      // a tracking pixel, not a video
  const ab = await new OfflineAudioContext(1, 1, SR).decodeAudioData(buf);   // resamples to 16 kHz
  if (dur && Math.abs(ab.duration - dur) > Math.max(2, dur * 0.1)) return null;   // another video
  const x = new Float32Array(ab.length);
  for (let c = 0; c < ab.numberOfChannels; c++) {
    const ch = ab.getChannelData(c);
    for (let i = 0; i < x.length; i++) x[i] += ch[i] / ab.numberOfChannels;
  }
  return x;
}

async function startFile({ urls, dur, task, job }) {
  const me = ++run, live = () => me === run;
  const send = (d) => live() && toBackground({ ...d, job });
  let audio = null;
  for (const url of urls) {
    try { audio = await fetchAudio(url, dur); } catch { audio = null; }   // no audio track, blocked…
    if (!live()) return;
    if (audio) { send({ type: "status", state: "accepted", msg: url.split("?")[0].slice(0, 90) }); break; }
  }
  if (!audio) return send({ type: "status", state: "nofile", msg: "" });

  const total = audio.length / SR;
  for (let pos = 0, k = 0; pos < audio.length;) {
    const win = Math.round((WINDOWS_S[k++] ?? WIN_S) * SR);
    const end = pos + win >= audio.length ? audio.length : pos + cutAt(audio.subarray(pos, pos + win));
    const r = await transcribe(audio.slice(pos, end), pos / SR);
    if (!live()) return;
    pos = end;
    send({ type: "final", segs: await toSegs(r.sentences, task === "dual"), done: pos / SR, total });
  }
  send({ type: "status", state: "done", msg: "" });
}

// ---------- capture mode (tab audio) ----------
const MIN_S = 4, MAX_S = 10;   // transcribe once 4 s are in, cut at a pause within 10 s
let ctx = null, stream = null, node = null, flushing = false;

async function startCapture({ streamId, task, sync }) {
  const me = ++run, live = () => me === run;
  stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } },
  });
  ctx = new AudioContext();
  const source = ctx.createMediaStreamSource(stream);
  if (!sync) source.connect(ctx.destination);   // keep the tab audible (the synced pre-load stays silent)
  await ctx.audioWorklet.addModule("pcm-worklet.js");
  node = new AudioWorkletNode(ctx, "pcm-worklet");

  let buf = new Float32Array(0), base = 0, epoch0 = null, busy = false;
  flushing = false;
  // Stream seconds → wall-clock ms, so the page can map each sentence to its video time.
  const stamp = (x) => ({ ...x, e0: epoch0 + x.t0 * 1000, e1: epoch0 + x.t1 * 1000 });

  async function pump() {
    if (busy) return;
    busy = true;
    try {
      while (live() && (buf.length >= MIN_S * SR || (flushing && buf.length))) {
        const win = buf.subarray(0, Math.min(buf.length, MAX_S * SR));
        const end = flushing && buf.length <= MAX_S * SR ? buf.length : cutAt(win);
        const chunk = buf.slice(0, end);
        buf = buf.slice(end);
        const offset = base / SR;
        base += end;
        const r = await transcribe(chunk, offset);
        if (!live()) return;
        for (const s of await toSegs(r.sentences, task === "dual")) {
          toBackground({ type: "final", ...s, segs: [{ ...stamp(s), words: s.words.map(stamp) }] });
        }
      }
      if (flushing && live() && !buf.length) {
        flushing = false;
        toBackground({ type: "status", state: "flushed", msg: "" });
      }
    } catch (e) {
      toBackground({ type: "status", state: "error", msg: e.message });
    } finally { busy = false; }
  }

  node.port.onmessage = (e) => {
    if (!live()) return;
    if (epoch0 === null) epoch0 = Date.now() - 100;   // this frame's first sample was 100 ms ago
    const pcm = new Int16Array(e.data), grown = new Float32Array(buf.length + pcm.length);
    grown.set(buf);
    for (let i = 0; i < pcm.length; i++) grown[buf.length + i] = pcm[i] / 32768;
    buf = grown;
    pump();
  };
  self.flushCapture = () => { flushing = true; pump(); };
  source.connect(node);
  await speech("load");          // model ready before the page starts its pre-load
  if (live()) toBackground({ type: "status", state: "ready", msg: "" });
}

function stop() {
  run++;
  node?.disconnect();
  stream?.getTracks().forEach((t) => t.stop());
  ctx?.close();
  node = stream = ctx = null;
}

chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
  if (msg.target !== "offscreen") return;
  const fail = (e) => toBackground({ type: "status", state: "error", msg: e.message });
  if (msg.type === "start") {
    stop();
    (msg.file ? startFile(msg.file) : startCapture(msg)).catch(fail);
  }
  if (msg.type === "stop") stop();
  if (msg.type === "flush") self.flushCapture?.();
  if (msg.type === "probe") {   // benchmark lab: what this document can do
    (async () => {
      let tr = "not here";
      try { if ("Translator" in self) tr = await Translator.availability({ sourceLanguage: "fr", targetLanguage: "en" }); }
      catch (e) { tr = "error: " + e.message; }
      sendResponse({ crossOriginIsolated: self.crossOriginIsolated, sharedArrayBuffer: typeof SharedArrayBuffer !== "undefined", translator: tr });
    })();
    return true;
  }
});

speech("load").catch(() => {});   // start loading the model as soon as the document opens
