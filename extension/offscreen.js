// Holds the tab MediaStream, keeps audio playing, streams 16 kHz Int16 PCM to the server.
const SERVER = "ws://127.0.0.1:8765";
let ctx, stream, ws, node;
let epoch0 = null;   // wall-clock ms of the first captured sample (stream time 0)

const toBackground = (data) =>
  chrome.runtime.sendMessage({ target: "background", type: "caption", data });

// File mode: stream the video's own media file to the server while it downloads; the server
// decodes it as the bytes arrive and captions it ahead of playback. Candidates are tried in turn:
// the server rejects one without audio or with the wrong length as soon as it reads its header.
// job: which video this is (each CC click is a new job); every reply carries it.
function startFile({ urls, dur, lang, task, site, job }) {
  ws?.close();
  const sock = new WebSocket(SERVER);
  ws = sock;
  sock.binaryType = "arraybuffer";
  const send = (d) => toBackground({ ...d, job });
  const live = () => ws === sock;
  let i = 0, ctrl = null, settle = null;

  async function tryUrl(url) {
    ctrl = new AbortController();
    const verdict = new Promise((r) => (settle = r));
    const short = url.split("?")[0].slice(0, 90);
    const skip = (why) => { if (live()) sock.send(JSON.stringify({ type: "skip", url: short, why })); return false; };
    let r;
    try { r = await fetch(url, { credentials: "include", signal: ctrl.signal }); }
    catch (e) { return skip(`fetch failed: ${e.message}`); }
    if (!live()) return false;
    if (!r.ok) return skip(`HTTP ${r.status}`);
    const len = +r.headers.get("content-length") || 0;
    if (len && len < 20000) { ctrl.abort(); return skip(`${len} bytes, not a video`); }
    sock.send(JSON.stringify({ type: "file", size: len, url: short }));
    // A file the server can't judge within a few seconds (stalled download, odd format) is skipped.
    const timer = setTimeout(() => { settle?.("reject"); ctrl.abort(); }, 8000);
    verdict.then(() => clearTimeout(timer));
    const reader = r.body.getReader();
    let pend = [], n = 0;
    const flush = async () => { if (n) sock.send(await new Blob(pend).arrayBuffer()); pend = []; n = 0; };
    for (;;) {
      const { done, value } = await reader.read();   // throws once a "reject" aborts the fetch
      if (done || !live()) break;
      pend.push(value);
      n += value.length;
      if (n >= 64 * 1024) await flush();
    }
    if (!live()) return true;
    await flush();
    sock.send(JSON.stringify({ type: "eof" }));
    return (await verdict) === "accepted";
  }

  async function next() {
    while (i < urls.length && live()) {
      try { if (await tryUrl(urls[i++])) return; } catch { /* rejected or failed: next one */ }
    }
    if (live()) send({ type: "status", state: "nofile", msg: "" });
  }

  sock.onopen = () => sock.send(JSON.stringify({ type: "config", mode: "file", dur, lang, task, site }));
  sock.onmessage = (e) => {
    const d = JSON.parse(e.data);
    if (d.type === "status" && d.state === "ready") return void next();
    if (d.type === "status" && d.state === "reject") { settle?.("reject"); ctrl?.abort(); return; }
    if (d.type === "status" && d.state === "accepted") settle?.("accepted");
    send(d);
  };
  sock.onerror = () => send({ type: "status", state: "error", msg: "Caption server offline" });
}

async function start({ streamId, lang, task, site, sync, rate, t_start, file }) {
  if (file) return startFile(file);
  stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } },
  });
  ctx = new AudioContext();
  const source = ctx.createMediaStreamSource(stream);
  if (!sync) source.connect(ctx.destination);    // keep the tab audible (synced pre-load stays silent)

  ws = new WebSocket(SERVER);
  ws.binaryType = "arraybuffer";
  ws.onopen = () => ws.send(JSON.stringify({ type: "config", lang, task, site, sync, rate, t_start }));
  ws.onmessage = (e) => {
    const d = JSON.parse(e.data);
    // Stream seconds → wall-clock ms, so the page can map each sentence to its video time.
    const ms = (x) => { x.e0 = epoch0 + x.t0 * 1000; x.e1 = epoch0 + x.t1 * 1000; };
    for (const s of d.segs || []) { ms(s); (s.words || []).forEach(ms); }
    toBackground(d);
  };
  ws.onerror = () => toBackground({ type: "status", state: "error", msg: "Caption server offline" });

  await ctx.audioWorklet.addModule("pcm-worklet.js");
  node = new AudioWorkletNode(ctx, "pcm-worklet");
  node.port.onmessage = (e) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (epoch0 === null) epoch0 = Date.now() - 100;   // this frame's first sample was 100 ms ago
    ws.send(e.data);
  };
  source.connect(node);
}

function stop() {
  node?.disconnect();
  stream?.getTracks().forEach((t) => t.stop());
  ctx?.close();
  ws?.close();
  ws = null;
  node = stream = ctx = ws = epoch0 = null;
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.target !== "offscreen") return;
  if (msg.type === "start") start(msg).catch((e) =>
    toBackground({ type: "status", state: "error", msg: e.message }));
  if (msg.type === "stop") stop();
  if (msg.type === "flush" && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "flush" }));
});
