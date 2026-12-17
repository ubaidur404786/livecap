// Phase 5 lab page. Works as an extension page (chrome-extension://…/lab/lab.html)
// and from tools/serve_lab.py (http://127.0.0.1:8770/lab/lab.html, no chrome.* APIs there).
const $ = (id) => document.getElementById(id);
const results = { when: new Date().toString(), env: {}, asr: {}, clips: [], translator: {}, decode: [], speech: {} };
const show = () => ($("results").textContent = JSON.stringify(results, null, 1));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const inExtension = !!globalThis.chrome?.runtime?.id;

// ---------- WER (same normalization as tools/export_model.py) ----------
const words = (s) => s.toLowerCase().replace(/’/g, "'").replace(/[^\p{L}\p{N}_'\- ]+/gu, " ").split(/\s+/).filter(Boolean);
function edits(ref, hyp) {
  const r = words(ref), h = words(hyp);
  let d = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const n = [i];
    for (let j = 1; j <= h.length; j++) n[j] = Math.min(d[j] + 1, n[j - 1] + 1, d[j - 1] + (r[i - 1] !== h[j - 1]));
    d = n;
  }
  return [d[h.length], r.length];
}

// ---------- 1. environment ----------
// Some browsers never answer these queries: give each 3 s, then report "timeout".
const within = (p, ms = 3000) => Promise.race([p, new Promise((r) => setTimeout(() => r("timeout"), ms))]);

async function env() {
  const e = results.env;
  e.userAgent = navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0] || navigator.userAgent;
  e.crossOriginIsolated = self.crossOriginIsolated;
  e.sharedArrayBuffer = typeof SharedArrayBuffer !== "undefined";
  e.cores = navigator.hardwareConcurrency;
  e.deviceMemoryGB = navigator.deviceMemory ?? "?";
  try {
    const a = await within(navigator.gpu?.requestAdapter());
    e.webgpu = a === "timeout" ? a : a ? `yes${a.features.has("shader-f16") ? " (f16)" : ""}` : "no";
  } catch { e.webgpu = "no"; }
  try {
    e.translator = "Translator" in self
      ? await within(Translator.availability({ sourceLanguage: "fr", targetLanguage: "en" })) : "not in this browser";
  } catch (x) { e.translator = "error: " + x.message; }
  e.languageDetector = "LanguageDetector" in self ? "yes" : "no";
  await srAvailability();
  const good = (v) => v === true || /^(yes|available)/.test(String(v));
  $("env").innerHTML = Object.entries(e).map(([k, v]) =>
    `<tr><th>${k}</th><td class="${good(v) ? "ok" : /^(no|false|unavailable|not)/.test(String(v)) ? "bad" : ""}">${esc(v)}</td></tr>`).join("");
  $("probeOff").hidden = !inExtension;
  show();
}

$("probeOff").onclick = async () => {
  const r = await chrome.runtime.sendMessage({ target: "background", type: "labProbe" });
  results.env.offscreen = r;
  $("probeOff").textContent = "Offscreen: " + JSON.stringify(r);
  show();
};

// ---------- 2. speech model ----------
const worker = new Worker(new URL("asr-worker.js", import.meta.url), { type: "module" });
let seq = 0;
const pending = new Map();
worker.onmessage = ({ data }) => { pending.get(data.id)?.(data); pending.delete(data.id); };
const ask = (msg) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, (d) => (d.ok ? res(d) : rej(new Error(d.error))));
  worker.postMessage({ ...msg, id });
});

const cores = navigator.hardwareConcurrency || 4;
$("threads").innerHTML = [...new Set([1, 2, 4, Math.max(1, cores - 1), cores])].sort((a, b) => a - b)
  .map((n) => `<option ${n === Math.min(4, cores - 1) ? "selected" : ""}>${n}</option>`).join("");

let clips = [];
fetch(new URL("clips/clips.json", import.meta.url)).then((r) => r.json()).then((c) => (clips = c))
  .catch(() => ($("asrOut").innerHTML = '<p class="bad">No clips: run tools/fetch_samples.py</p>'));

const busy = async (btn, fn) => {
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = "…";
  try { await fn(); } catch (e) { $("asrOut").innerHTML = `<p class="bad">${esc(e.message)}</p>`; }
  btn.disabled = false; btn.textContent = label;
};

$("load").onclick = () => busy($("load"), async () => {
  const r = await ask({ type: "load", model: $("model").value, threads: +$("threads").value });
  Object.assign(results.asr, { model: $("model").value, threads: r.threads, modelMB: r.mb, loadMs: r.ms, workerIsolated: r.isolated });
  $("asrOut").innerHTML = `<p>Loaded <b>${r.mb} MB</b> with <b>${r.threads}</b> threads · read ${r.ms.fetch.toFixed(0)} ms · `
    + `init ${r.ms.init.toFixed(0)} ms · worker isolated: <b class="${r.isolated ? "ok" : "bad"}">${r.isolated}</b></p>`;
  for (const b of ["featcheck", "first", "runAll", "runLong"]) $(b).disabled = false;
  show();
});

$("featcheck").onclick = () => busy($("featcheck"), async () => {
  const r = await ask({ type: "featcheck" });
  results.asr.featureCheck = r;
  const ok = r.maxDiff < 1e-2 && r.frames === r.refFrames;
  $("asrOut").innerHTML += `<p>Features vs NeMo: frames ${r.frames}/${r.refFrames}, max diff ${r.maxDiff.toExponential(2)}, `
    + `mean ${r.meanDiff.toExponential(2)} → <b class="${ok ? "ok" : "bad"}">${ok ? "match" : "MISMATCH"}</b></p>`;
  show();
});

$("first").onclick = () => busy($("first"), async () => {
  const runs = [];
  for (let i = 0; i < 3; i++) {                       // first run warms up; keep the best of the rest
    const r = await ask({ type: "run", file: "long.wav", seconds: 5 });
    runs.push(r.ms.features + r.ms.model + r.ms.decode);
  }
  results.asr.firstCaptionMs = { cold: Math.round(runs[0]), warm: Math.round(Math.min(...runs.slice(1))) };
  $("asrOut").innerHTML += `<p>First caption (5 s of audio): <span class="big">${results.asr.firstCaptionMs.warm} ms</span> warm, `
    + `${results.asr.firstCaptionMs.cold} ms on the very first run</p>`;
  show();
});

function row(r, ref) {
  const [e, n] = edits(ref, r.text);
  const total = r.ms.features + r.ms.model + r.ms.decode;
  return { e, n, total, html: `<tr><td>${r.file}</td><td>${r.dur.toFixed(1)} s</td><td>${r.ms.features.toFixed(0)}</td>`
    + `<td>${r.ms.model.toFixed(0)}</td><td>${(r.dur * 1000 / total).toFixed(1)}×</td><td>${(100 * e / n).toFixed(0)}%</td>`
    + `<td><div class="hyp">${esc(r.text)}</div><div class="ref">${esc(ref)}</div></td></tr>` };
}
const head = "<tr><th>clip</th><th>audio</th><th>features ms</th><th>model ms</th><th>speed</th><th>WER</th><th>ours / reference</th></tr>";

$("runAll").onclick = () => busy($("runAll"), async () => {
  let html = head, E = 0, N = 0, audio = 0, cpu = 0;
  results.clips = [];
  for (const c of clips.filter((c) => c.file !== "long.wav")) {
    const r = await ask({ type: "run", file: c.file });
    const x = row(r, c.ref);
    E += x.e; N += x.n; audio += r.dur; cpu += x.total / 1000;
    results.clips.push({ file: c.file, text: r.text, wer: +(x.e / x.n).toFixed(3), ms: r.ms, conf: +r.conf.toFixed(3) });
    html += x.html;
    $("clipTable").innerHTML = html;
  }
  results.asr.clipsWER = +(100 * E / N).toFixed(1);
  results.asr.clipsSpeed = +(audio / cpu).toFixed(1);
  $("asrOut").innerHTML += `<p>All clips (${audio.toFixed(0)} s audio): WER <span class="big">${results.asr.clipsWER}%</span>, `
    + `speed <span class="big">${results.asr.clipsSpeed}× real time</span></p>`;
  show();
});

$("runLong").onclick = () => busy($("runLong"), async () => {
  const c = clips.find((c) => c.file === "long.wav");
  const r = await ask({ type: "run", file: c.file });
  const x = row(r, c.ref);
  results.asr.long = { seconds: +r.dur.toFixed(1), ms: r.ms, speed: +(r.dur * 1000 / x.total).toFixed(1), wer: +(100 * x.e / x.n).toFixed(1) };
  $("asrOut").innerHTML += `<p>Long clip, ${r.dur.toFixed(0)} s in one pass: ${results.asr.long.speed}× real time, WER ${results.asr.long.wer}%</p>`;
  show();
});

// ---------- 3. translator ----------
$("tr").onclick = async () => {
  const out = $("trOut");
  if (!("Translator" in self)) { out.innerHTML = '<p class="bad">No Translator API in this browser.</p>'; return; }
  try {
    const t0 = performance.now();
    const tr = await Translator.create({
      sourceLanguage: "fr", targetLanguage: "en",
      monitor(m) { m.addEventListener("downloadprogress", (e) => (out.innerHTML = `<p>Downloading Chrome's model: ${Math.round(e.loaded * 100)}%</p>`)); },
    });
    const tCreate = performance.now() - t0;
    const texts = (results.clips.length ? results.clips.map((c) => c.text) : clips.map((c) => c.ref)).slice(0, 10);
    let html = "", ms = [];
    for (const s of texts) {
      const a = performance.now();
      const en = await tr.translate(s);
      ms.push(performance.now() - a);
      html += `<tr><td>${esc(s)}</td><td>${esc(en)}</td><td>${ms.at(-1).toFixed(0)} ms</td></tr>`;
    }
    ms.sort((a, b) => a - b);
    results.translator = { createMs: Math.round(tCreate), medianMs: Math.round(ms[ms.length >> 1]), maxMs: Math.round(ms.at(-1)), samples: ms.length };
    out.innerHTML = `<p>Ready in ${tCreate.toFixed(0)} ms · median <b>${results.translator.medianMs} ms</b> per sentence</p><table>${html}</table>`;
  } catch (e) { out.innerHTML = `<p class="bad">${esc(e.message)}</p>`; results.translator = { error: e.message }; }
  show();
};

// ---------- 4. decode ----------
async function decodeBytes(label, buf) {
  const t = performance.now();
  try {
    const ctx = new OfflineAudioContext(1, 1, 16000);
    const a = await ctx.decodeAudioData(buf);
    const r = { source: label, ok: true, seconds: +a.duration.toFixed(1), rate: a.sampleRate, channels: a.numberOfChannels, ms: Math.round(performance.now() - t) };
    results.decode.push(r);
    $("decOut").innerHTML += `<p class="ok">${esc(label)}: ${r.seconds} s decoded in ${r.ms} ms (${r.rate} Hz)</p>`;
  } catch (e) {
    results.decode.push({ source: label, ok: false, error: e.message });
    $("decOut").innerHTML += `<p class="bad">${esc(label)}: ${esc(e.message)}</p>`;
  }
  show();
}
$("decFile").onchange = async (e) => { const f = e.target.files[0]; if (f) decodeBytes(f.name, await f.arrayBuffer()); };
$("decGo").onclick = async () => {
  const u = $("decUrl").value.trim();
  if (!u) return;
  try { decodeBytes(new URL(u).hostname, await (await fetch(u)).arrayBuffer()); }
  catch (e) { $("decOut").innerHTML += `<p class="bad">fetch: ${esc(e.message)}</p>`; }
};

// ---------- 5. Chrome's on-device speech recognition ----------
const SR = self.SpeechRecognition || self.webkitSpeechRecognition;
const srOpts = { langs: ["fr-FR"], processLocally: true };
async function srAvailability() {
  try { results.env.onDeviceSpeech = SR?.available ? await within(SR.available(srOpts)) : "no API"; }
  catch (e) { results.env.onDeviceSpeech = "error: " + e.message; }
  return results.env.onDeviceSpeech;
}
$("srCheck").onclick = async () => { $("srOut").textContent = "fr-FR on-device: " + await srAvailability(); show(); };
$("srInstall").onclick = async () => {
  try { $("srOut").textContent = "install → " + await SR.install(srOpts); }
  catch (e) { $("srOut").textContent = "install error: " + e.message; }
};
$("srRun").onclick = async () => {
  const out = $("srOut");
  try {
    const audio = new Audio(new URL("clips/00.wav", import.meta.url).href);
    const stream = audio.captureStream();
    await audio.play();
    const track = stream.getAudioTracks()[0];
    const r = new SR();
    r.lang = "fr-FR"; r.continuous = true; r.interimResults = true;
    if ("processLocally" in r) r.processLocally = true; else r.mode = "ondevice-only";
    const t0 = performance.now();
    let first = null, text = "";
    r.onresult = (e) => {
      first ??= performance.now() - t0;
      text = [...e.results].map((x) => x[0].transcript).join(" ");
      out.textContent = `first words after ${first.toFixed(0)} ms: ${text}`;
    };
    r.onerror = (e) => (out.textContent = "error: " + e.error);
    r.onend = () => { results.speech = { firstWordsMs: first && Math.round(first), text, ok: !!text }; show(); };
    r.start(track);
    audio.onended = () => setTimeout(() => r.stop(), 1500);
  } catch (e) { out.textContent = "error: " + e.message; results.speech = { error: e.message }; show(); }
};

$("copy").onclick = () => navigator.clipboard.writeText(JSON.stringify(results, null, 1)).then(() => ($("copy").textContent = "Copied"));

env();
