// Shadow-DOM caption box, bottom center. Keeps this session's captions for .srt download.
// Live mode: shows partials/finals as they arrive (~1 s behind the voice).
// Synced mode: pre-plays the page's video fast and silent ("Loading captions… N%"), maps every
// sentence to its video time, then rewinds and shows each sentence exactly when it is spoken.
(() => {
  // A script left over from before an extension reload is dead (chrome.runtime.id is gone):
  // replace it instead of stepping aside.
  if (window.__livecap?.alive()) return;
  window.__livecap?.host.remove();

  const RATE = 2;          // pre-load speed (Whisper stays accurate at 2x)
  const AUDIO_LAT = 0.1;   // s between the video rendering a sample and the capture receiving it
  const LEAD = 0.05;       // light a word this early (s)…
  const HOLD = 0.4;        // …and keep it this long after it ends
  const PREVIEW = 0.8;     // with word times: show the whole sentence (dim) this early
  const AHEAD_S = 3;       // file mode: play once captions are this far ahead of the video
  const LOW_S = 0.5;       // …and wait ("Buffering") if they fall this close behind
  const BUILD = 12;         // must match background.js; a mismatch means the extension needs a reload

  const host = document.createElement("div");
  window.__livecap = { host, alive: () => !!chrome.runtime?.id };
  const log = (...a) => { console.log("[LiveCap]", ...a); dbg(a.join(" ")); };
  // State readable from the page (document.documentElement.dataset.livecap), for testing.
  const dbg = (last) => {
    document.documentElement.dataset.livecap = JSON.stringify({
      build: BUILD, mode, job, held, done, frontier, t: video ? +video.currentTime.toFixed(2) : null,
      sentences: finals.length, last: last ?? JSON.parse(document.documentElement.dataset.livecap || "{}").last,
    });
  };
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `<link rel="stylesheet" href="${chrome.runtime.getURL("overlay.css")}">
    <div class="box hidden"><div class="status"></div><div class="line"><span></span></div><div class="en"></div>
    <div class="bar hidden"><i></i></div></div>
    <button class="cc hidden" title="LiveCap: French + English captions for this video">CC</button>`;
  const cc = root.querySelector(".cc");
  const box = root.querySelector(".box");
  const line = root.querySelector(".line span");
  const status = root.querySelector(".status");
  const enLine = root.querySelector(".en");
  const bar = root.querySelector(".bar");
  const fill = root.querySelector(".bar i");

  let mode = null;         // "live" | "load" (synced pre-load) | "sync" (synced playback) | "file"
  let frontier = 0, total = 0, done = false, held = false, gateTimer = null;
  let job = 0, jobStart = 0, watchTimer = null, curSrc = "";
  let finals = [];         // {t0, t1, text}: stream time in live mode, video time in synced mode
  let lastFinal = "";
  let hideTimer;
  let video = null, startAt = 0, savedRate = 1;
  let marks = [];          // [wall-clock ms, video time] samples taken during pre-load
  let loadTimer = null, raf = null;
  let opts = { show: "both", scale: 100 };   // popup settings: which lines, caption size (%)
  let dragged = false;
  let stale = false;       // background worker is an old version (extension not reloaded)

  function attach() {
    (document.fullscreenElement || document.documentElement).appendChild(host);
  }
  attach();
  document.addEventListener("fullscreenchange", attach);

  // Settings apply at once, even mid-video.
  function applyOpts() {
    box.dataset.show = opts.show;      // CSS hides the French or English line
    layout();
  }
  chrome.storage.local.get(opts).then((s) => { opts = s; applyOpts(); });
  chrome.storage.onChanged.addListener((c) => {
    for (const k in opts) if (c[k]) opts[k] = c[k].newValue;
    applyOpts();
  });

  // Size and place the captions from the video's on-screen box (a 360 px Reel and a
  // full-screen movie need very different sizes); without a video, from the window.
  function layout() {
    const v = video?.isConnected ? video : mainVideo();
    const scale = opts.scale / 100;
    let px, maxW, cx, bottom;
    if (v) {
      const r = v.getBoundingClientRect();
      px = Math.min(44, Math.max(13, r.height * 0.036));
      maxW = r.width * 0.94;
      cx = r.left + r.width / 2;
      bottom = innerHeight - r.bottom + r.height * 0.07;
    } else {
      px = Math.min(40, Math.max(14, innerHeight * 0.03));
      maxW = innerWidth * 0.8;
      cx = innerWidth / 2;
      bottom = innerHeight * 0.08;
    }
    box.style.fontSize = Math.round(px * scale) + "px";
    box.style.maxWidth = Math.round(maxW) + "px";
    if (!dragged) Object.assign(box.style, { left: cx + "px", bottom: Math.max(4, bottom) + "px" });
  }
  addEventListener("resize", layout);
  setInterval(() => { if (!box.classList.contains("hidden")) layout(); }, 250);

  function setStatus(text, busy = false) {
    status.textContent = text;
    status.classList.toggle("busy", busy);
  }

  function show(text, partial, autoHide = true, en = "") {
    if (box.classList.contains("hidden")) layout();
    box.classList.remove("hidden");
    line.textContent = text;
    enLine.textContent = en || "";
    line.classList.toggle("partial", partial);
    clearTimeout(hideTimer);
    if (autoHide) hideTimer = setTimeout(() => box.classList.add("hidden"), 6000);
  }

  function progress(p) {
    bar.classList.toggle("hidden", p == null);
    if (p != null) fill.style.width = Math.round(p * 100) + "%";
  }

  // Drag
  let drag = null;
  box.addEventListener("pointerdown", (e) => {
    const r = box.getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    box.setPointerCapture(e.pointerId);
  });
  box.addEventListener("pointermove", (e) => {
    if (!drag) return;
    dragged = true;
    Object.assign(box.style, {
      left: e.clientX - drag.dx + "px", top: e.clientY - drag.dy + "px",
      bottom: "auto", transform: "none",
    });
  });
  box.addEventListener("pointerup", () => (drag = null));

  // ---------- synced mode ----------

  // The video taking the most of the viewport (a Reels/TikTok feed has many <video>s).
  function mainVideo() {
    let best = null, area = 0;
    for (const v of document.querySelectorAll("video")) {
      const r = v.getBoundingClientRect();
      const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
      const h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
      const a = Math.max(0, w) * Math.max(0, h);
      if (a > area && isFinite(v.duration) && v.duration > 0) { best = v; area = a; }
    }
    return best;
  }

  // Media files this page loaded, newest first (the video's own src first). Byte-range params are
  // dropped so each URL fetches the whole file. The server picks the one with this video's length.
  // Media files the page loads. The page's resource list stops at 250 entries (feeds hit that
  // in a minute), so keep our own list from an observer, which sees every entry.
  const MEDIA = /\.(mp4|m4a|webm)(\?|$)|fbcdn\.net\/o1\/v\/|\/video\/tos\/|mime_type=(video|audio)/;
  const media = [];
  const keep = (list) => { for (const e of list) if (MEDIA.test(e.name)) { media.push(e.name); if (media.length > 300) media.shift(); } };
  keep(performance.getEntriesByType("resource"));
  new PerformanceObserver((l) => keep(l.getEntries())).observe({ type: "resource" });
  performance.setResourceTimingBufferSize(2000);

  // Facebook's player downloads inside a worker, out of the page's sight, but the page's data
  // lists each video's files: audio-only tracks (small, quick) first, then whole videos.
  function pageDataUrls() {
    if (!/facebook\.com$/.test(location.hostname)) return [];
    const t = [...document.scripts].map((s) => s.textContent).join("\n");
    const out = [];
    const grab = (re) => { for (const m of t.matchAll(re)) try { out.push(JSON.parse(`"${m[1]}"`)); } catch {} };
    grab(/"mime_type":"audio\\\/mp4"[^{}]*?"base_url":"([^"]+)"/g);
    grab(/"progressive_url":"([^"]+)"/g);
    return out;
  }

  function mediaUrls(v) {
    const seen = new Set(), out = [];
    const add = (u) => {
      if (!/^https?:/.test(u)) return;
      const x = new URL(u);
      x.searchParams.delete("bytestart");
      x.searchParams.delete("byteend");
      if (!seen.has(x.href)) { seen.add(x.href); out.push(x.href); }
    };
    add(v.currentSrc || "");
    for (const u of pageDataUrls()) add(u);
    for (const u of [...media].reverse()) add(u);
    return out.slice(0, 20);
  }

  // Wall-clock ms → video time, by interpolating the marks taken during pre-load.
  function videoTime(e) {
    if (!marks.length) return 0;
    let i = marks.findIndex((m) => m[0] > e);
    if (i === -1) i = marks.length;
    const a = marks[Math.max(0, i - 1)];
    const b = marks[Math.min(marks.length - 1, i)];
    const t = b[0] === a[0] ? a[1] + ((e - a[0]) / 1000) * RATE
      : a[1] + ((b[1] - a[1]) * (e - a[0])) / (b[0] - a[0]);
    return Math.max(0, t - AUDIO_LAT * RATE);
  }

  function beginPreload() {
    savedRate = video.playbackRate;
    video.playbackRate = RATE;
    video.muted = false;      // Reels start muted: a muted video captures as silence
    log("pre-load from", startAt.toFixed(2), "of", video.duration.toFixed(2), "s");
    // Chrome blocks sound autoplay on a page you haven't clicked yet: then wait for your ▶.
    let blocked = false;
    video.play().catch(() => { blocked = true; });
    setStatus("Loading captions", true);
    progress(0);
    marks = [];
    let last = video.currentTime;
    loadTimer = setInterval(() => {
      const t = video.currentTime;
      const looped = t < last - 0.5;              // Reels/TikTok restart at the end
      if (!looped) marks.push([Date.now(), t]);
      last = t;
      const span = video.duration - startAt;
      progress(span > 0 ? Math.min(1, (t - startAt) / span) : 0);
      if (!video.paused) blocked = false;
      if (blocked) { setStatus("Press ▶ on the video to load captions"); return; }
      if (video.paused && !video.ended && t < video.duration - 0.1) {
        setStatus("Loading paused: press ▶ to continue"); return;
      }
      setStatus(`Loading captions ${Math.round(Math.min(1, (t - startAt) / span) * 100)}%`, true);
      if (looped || video.ended || t >= video.duration - 0.1) endPreload();
    }, 100);
  }

  function endPreload() {
    log("pre-load done,", finals.length, "sentences so far");
    clearInterval(loadTimer);
    loadTimer = null;
    video.pause();
    progress(1);
    setStatus("Finishing", true);
    chrome.runtime.sendMessage({ target: "background", type: "loaded" });
  }

  function startSynced() {
    log("synced playback,", finals.length, "sentences");
    mode = "sync";
    progress(null);
    finals.sort((a, b) => a.t0 - b.t0);
    video.playbackRate = savedRate;
    video.currentTime = startAt;
    video.play().catch(() => {});
    if (!finals.length) { setStatus("LiveCap: no speech found"); show("", false); return; }
    setStatus("");
    box.classList.add("hidden");
    renderLoop();
  }

  // Shows the sentence being spoken at video.currentTime, lighting each word as it's said.
  function renderLoop() {
    cancelAnimationFrame(raf);
    let shown = null, lit = -1;
    const tick = () => {
      const t = video.currentTime;
      // Show the sentence a little early; with word times, upcoming words stay dim until spoken.
      const cue = finals.find((c) => t >= c.t0 - PREVIEW && t <= c.t1 + HOLD);
      if (cue !== shown) {
        shown = cue; lit = -1;
        if (!cue) box.classList.add("hidden");
        else if (!cue.words?.length) show(cue.text, false, false, cue.en);
        else {
          show("", false, false, cue.en);
          line.replaceChildren(...cue.words.map((w, i) => {
            const el = document.createElement("span");
            el.className = "w";
            el.textContent = i ? w.w : w.w.trimStart();   // Whisper words carry their own spaces
            return el;
          }));
        }
      }
      if (cue?.words?.length) {
        let n = 0;
        while (n < cue.words.length && cue.words[n].t0 <= t + LEAD) n++;
        if (n !== lit) {
          lit = n;
          [...line.children].forEach((el, i) => el.classList.toggle("said", i < n));
        }
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
  }

  // ---------- file mode ----------
  // Captions arrive window by window, far faster than real time. The video waits for the first
  // START_PCT, then plays; if it ever catches up with the captions it pauses ("Buffering").

  function startFile() {
    mode = "file";
    frontier = 0; done = false; held = true;
    finals = [];
    jobStart = Date.now();
    curSrc = video.currentSrc;
    clearInterval(gateTimer);
    if (!watchTimer) watchTimer = setInterval(watch, 400);
    total = video.duration;
    video.pause();
    video.currentTime = startAt;
    savedRate = video.playbackRate;
    setStatus("Preparing captions 0%", true);
    progress(0);
    show("", false, false);
    gateTimer = setInterval(gate, 150);
  }

  // A Reels/TikTok feed swaps the video as you scroll: each new one gets its own captions.
  // Scrolled to another video: its captions stop (press CC on the new one if you want them).
  function watch() {
    if (mode !== "file" || stale) return;
    const v = mainVideo();
    if (v && (v !== video || v.currentSrc !== curSrc)) stopFile();
  }

  // CC button: captions for this one video. Starts it from 0 so its file lines up.
  function startFor(v) {
    reset();
    stale = false;
    status.classList.remove("alert");
    video = v;
    startAt = 0;
    job++;
    log("CC on", v.duration.toFixed(1) + "s video, job", job);
    startFile();
    chrome.runtime.sendMessage({ target: "background", type: "next", job, dur: v.duration, urls: mediaUrls(v) });
  }

  function stopFile() {
    log("CC off, job", job);
    job++;                       // late replies for the old video are dropped
    reset();
    setStatus("");
    box.classList.add("hidden");
    chrome.runtime.sendMessage({ target: "background", type: "stopFile" }).catch(() => {});
  }

  // The CC button rides on the top-right corner of the main video.
  function placeCC() {
    const v = mainVideo();
    cc.classList.toggle("hidden", !v);
    if (!v) return;
    const r = v.getBoundingClientRect();
    // Step down past any site control under that corner (Facebook's Search sits there).
    const x = Math.round(r.right - 56), y0 = Math.max(0, r.top) + 12;
    let y = y0;
    const busy = (py) => document.elementsFromPoint(x + 20, py + 11).some((el) => {
      const b = el !== host && el.closest("button,a,[role=button],[role=link],input");
      return b && !b.contains(v);    // a control wrapping the whole video doesn't count
    });
    while (busy(y) && y < y0 + 240) y += 40;
    Object.assign(cc.style, { left: x + "px", top: Math.round(y) + "px" });
    const on = mode === "file" && v === video;
    cc.classList.toggle("on", on);
    cc.classList.toggle("loading", on && held && !done);
  }
  setInterval(placeCC, 300);
  for (const ev of ["pointerdown", "pointerup", "mousedown", "mouseup"])
    cc.addEventListener(ev, (e) => e.stopPropagation());   // the site's own click-to-pause must not fire
  cc.addEventListener("click", (e) => {
    e.stopPropagation();
    e.preventDefault();
    const v = mainVideo();
    if (!v) return;
    if (mode === "file" && v === video) stopFile();
    else startFor(v);
    placeCC();
  });

  // Seconds until playback can start, from how fast this job's captions are coming in.
  function eta(t) {
    const need = Math.min(total, t + AHEAD_S) - frontier;
    const secs = (Date.now() - jobStart) / 1000;
    const speed = frontier > 0 && secs > 0 ? frontier / secs : 8;   // video s captioned per s
    return Math.max(1, Math.ceil(need / speed - (frontier > 0 ? 0 : secs)));
  }

  function gate() {
    const t = video.currentTime;
    const pct = total ? Math.min(1, frontier / total) : 0;
    const ready = done || frontier - t >= Math.min(AHEAD_S, total - t);
    dbg();
    if (held) {
      if (!ready) { setStatus(`${t > 0.5 ? "Buffering captions" : "Preparing captions"} · ${eta(t)}s`, true); progress(pct); return; }
      held = false;
      setStatus("");
      box.classList.add("hidden");
      log("file mode: playing at", Math.round(pct * 100) + "%,", finals.length, "sentences");
      video.muted = false;   // Reels start muted
      video.play().catch(() => { setStatus("Press ▶ on the video"); show("", false, false); });
      renderLoop();
    } else if (!done && !video.paused && frontier - t < LOW_S) {
      held = true;
      video.pause();
    }
    progress(done ? null : pct);
    if (done && !held) { clearInterval(gateTimer); gateTimer = null; }
  }

  function reset() {
    clearInterval(loadTimer);
    clearInterval(gateTimer);
    clearInterval(watchTimer);
    gateTimer = watchTimer = null;
    cancelAnimationFrame(raf);
    loadTimer = raf = null;
    if (mode === "load" && video) { video.pause(); video.playbackRate = savedRate; }
    progress(null);
    mode = null;
  }

  // ---------- .srt ----------

  const ts = (t) => {
    const ms = Math.round(t * 1000);
    const p = (n, w = 2) => String(n).padStart(w, "0");
    return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
  };
  const toSrt = () =>
    finals.map((f, i) => `${i + 1}\n${ts(f.t0)} --> ${ts(f.t1)}\n${f.text}\n${f.en ? f.en + "\n" : ""}`).join("\n");

  // ---------- messages ----------

  chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
    if (msg.type === "getSrt") { sendResponse({ srt: finals.length ? toSrt() : "" }); return; }
    if (msg.type === "probe") {
      video = mainVideo();
      startAt = video ? video.currentTime : 0;
      // Short videos (Reels, TikToks) load from the start; long ones from where you are.
      if (video && (video.duration <= 180 || video.ended || startAt >= video.duration - 1))
        startAt = video.currentTime = 0;
      sendResponse(video ? { ok: true, start: startAt, rate: RATE, dur: video.duration, urls: startAt ? [] : mediaUrls(video) } : { ok: false });
      return;
    }
    if (msg.type === "session") {
      reset();
      if (msg.state === "start") {
        finals = [];
        mode = msg.mode === "file" ? "file" : msg.sync ? "load" : "live";
        log("session start:", mode, msg.why || "", "| background build", msg.build, "page build", BUILD);
        if (msg.build !== BUILD) {
          // An old background worker can't do synced or dual captions: say so loudly, capture nothing.
          stale = true;
          show("", false, false);
          setStatus("LiveCap is outdated: click ⟳ on it in chrome://extensions, then press F5 here");
          status.classList.add("alert");
          chrome.runtime.sendMessage({ target: "background", type: "stop" }).catch(() => {});
          return;
        }
        stale = false;
        status.classList.remove("alert");
        if (mode === "file") { job = 0; startFile(); return; }
        if (!msg.sync) video = mainVideo();          // live mode still sizes to the video
        setStatus(msg.sync ? "Loading captions" : "LiveCap: connecting", true);
        progress(msg.sync ? 0 : null);
        show("", false, false);
      } else { setStatus(""); box.classList.add("hidden"); }
      return;
    }
    if (msg.type !== "caption" || stale) return;
    const d = msg.data;
    if (mode === "file") {
      if (d.job !== job) return;                     // from a Reel you've scrolled past
      if (d.type === "final")
        for (const s of d.segs || []) finals.push({
          t0: s.t0, t1: s.t1, text: s.text, en: s.en,
          words: (s.words || []).map((w) => ({ t0: w.t0, w: w.w })),
        });
      if (d.done != null) frontier = d.done >= d.total - 0.05 ? total : d.done;
      if (d.type === "status") {
        if (d.state === "done") { done = true; frontier = total; log("file mode: all", finals.length, "sentences in"); }
        else if (d.state === "error") { setStatus(`LiveCap: ${d.msg}`); done = true; }
        else if (d.state === "accepted") log("file mode: media", d.msg);
        else if (d.state === "nofile" && job) {         // couldn't find this Reel's audio: just play it
          done = true; frontier = total;
          setStatus("LiveCap: no captions for this video");
        }
      }
      return;
    }
    if (d.type === "status") {
      if (d.state === "ready") {
        if (mode === "load") beginPreload();
        else setStatus("Listening", true);           // until the first words arrive
      } else if (d.state === "flushed") {
        if (mode === "load") startSynced();
      } else {
        setStatus(`LiveCap: ${d.msg || d.state}`);
        if (d.state === "error") { reset(); show(lastFinal, false); }
      }
    } else if (mode === "load") {
      if (d.type === "final")                         // pre-load: collect, don't show yet
        for (const s of d.segs || []) finals.push({
          t0: videoTime(s.e0), t1: videoTime(s.e1), text: s.text, en: s.en,
          words: (s.words || []).map((w) => ({ t0: videoTime(w.e0), w: w.w })),
        });
    } else if (d.type === "partial") {
      setStatus("");
      show(d.text, true, true, d.en);
    } else if (d.type === "final") {
      setStatus("");
      finals.push({ t0: d.t0, t1: d.t1, text: d.text, en: d.en });
      lastFinal = d.text;
      show(d.text, false, true, d.en);
    }
  });
})();
