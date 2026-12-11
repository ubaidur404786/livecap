// Service worker: gets the tab stream, owns the offscreen doc, relays captions to the tab.
const BUILD = 12;   // must match content.js (Chrome keeps running an old worker until reloaded)

// The server always transcribes; "dual" also adds English. "orig" needs no translation.
const taskFor = (show) => (show === "orig" ? "transcribe" : "dual");

function siteName(url) {
  try {
    const parts = new URL(url).hostname.split(".");
    return parts.length > 1 ? parts[parts.length - 2] : parts[0];
  } catch { return "unknown"; }
}

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["USER_MEDIA"],
    justification: "Capture tab audio and stream it to the local caption server",
  });
}

let last = null;

// Caption one video's media file (job 0 = the first; a new Reel scrolled in = the next number).
async function fileJob(tabId, url, video, job) {
  const s = await chrome.storage.local.get({ lang: "fr", show: "both" });
  await chrome.storage.session.set({ capturingTabId: tabId });
  // Video CDNs (TikTok) refuse downloads that don't come from their own site: give the
  // extension's own requests the page's Referer and Origin, as the page's player sends.
  const site = new URL(url).origin;
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [1],
    addRules: [{
      id: 1, priority: 1,
      action: { type: "modifyHeaders", requestHeaders: [
        { header: "referer", operation: "set", value: site + "/" },
        { header: "origin", operation: "set", value: site },
      ] },
      condition: { tabIds: [chrome.tabs.TAB_ID_NONE], initiatorDomains: [chrome.runtime.id] },
    }],
  });
  await ensureOffscreen();
  await chrome.runtime.sendMessage({
    target: "offscreen", type: "start",
    file: { urls: video.urls, dur: video.dur, lang: s.lang, task: taskFor(s.show), site: siteName(url), job },
  });
}

async function closeOffscreen() {
  if (await chrome.offscreen.hasDocument()) {
    await chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }).catch(() => {});
    await chrome.offscreen.closeDocument().catch(() => {});
  }
}   // the last start's settings, to fall back from file mode to tab capture

async function start({ tabId, url, lang, show, sync, noFile }) {
  last = { tabId, url, lang, show, sync };
  const task = taskFor(show);
  let why = "";
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  // Synced mode: the page's main video is pre-played fast and silent; it answers with where it starts.
  let video = null;
  if (sync) {
    video = await chrome.tabs.sendMessage(tabId, { type: "probe" }).catch(() => null);
    if (!video?.ok) { sync = false; why = "(no video with a fixed length on this page)"; }
  }
  // File mode: the page told us which media files it loaded; caption them ahead of playback.
  if (sync && !noFile && video.urls?.length) {
    await chrome.tabs.sendMessage(tabId, { type: "session", state: "start", mode: "file", build: BUILD }).catch(() => {});
    await fileJob(tabId, url, video, 0);
    chrome.action.setBadgeText({ text: "ON" });
    chrome.action.setBadgeBackgroundColor({ color: "#c62828" });
    return sync;
  }
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  // Tell the page first: the server's "ready" (which starts the pre-load) must not arrive before this.
  await chrome.tabs.sendMessage(tabId, { type: "session", state: "start", sync, why, build: BUILD }).catch(() => {});
  await chrome.storage.session.set({ capturingTabId: tabId });   // before any caption can arrive
  await ensureOffscreen();
  await chrome.runtime.sendMessage({
    target: "offscreen", type: "start", streamId, lang, task, site: siteName(url),
    sync, rate: video?.rate, t_start: video?.start,
  });
  chrome.action.setBadgeText({ text: "ON" });
  chrome.action.setBadgeBackgroundColor({ color: "#c62828" });
  return sync;
}

// keepOverlay: synced pre-load is done; release the tab audio but keep showing captions.
async function stop(keepOverlay = false) {
  const { capturingTabId } = await chrome.storage.session.get("capturingTabId");
  if (await chrome.offscreen.hasDocument()) {
    await chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }).catch(() => {});
    await chrome.offscreen.closeDocument().catch(() => {});
  }
  await chrome.storage.session.remove("capturingTabId");
  chrome.action.setBadgeText({ text: "" });
  if (capturingTabId != null && !keepOverlay)
    chrome.tabs.sendMessage(capturingTabId, { type: "session", state: "stop" }).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== "background") return;
  if (msg.type === "next" && sender.tab)   // content: CC clicked on a video
    fileJob(sender.tab.id, sender.tab.url, msg, msg.job).catch(() => {});
  if (msg.type === "stopFile") closeOffscreen();   // content: CC off, or scrolled away
  if (msg.type === "start") {
    start(msg).then((sync) => sendResponse({ ok: true, sync }))
      .catch((e) => { stop(); sendResponse({ ok: false, error: e.message }); });
    return true;
  }
  if (msg.type === "stop") {
    stop().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === "caption") {
    chrome.storage.session.get("capturingTabId").then(async ({ capturingTabId }) => {
      if (capturingTabId == null) return;
      await chrome.tabs.sendMessage(capturingTabId, { type: "caption", data: msg.data }).catch(() => {});
      if (msg.data.type === "status" && msg.data.state === "flushed") stop(true);
      // File mode stays on (badge, shortcut toggles off) so the next Reel can start its own job.
      if (msg.data.type === "status" && msg.data.state === "done") closeOffscreen();
      // No downloadable audio (new player format?): fall back to capturing the tab at 2x.
      // Only for the first video: capturing needs your key press, which a scroll isn't.
      if (msg.data.type === "status" && msg.data.state === "nofile" && last && !msg.data.job) {
        await stop(true);
        start({ ...last, noFile: true }).catch(() => stop());
      }
    });
  }
  if (msg.type === "loaded")   // content: pre-load reached the end → ask the server for the last phrase
    chrome.runtime.sendMessage({ target: "offscreen", type: "flush" }).catch(() => {});
});

// Keyboard shortcut (Alt+Shift+L): same as the popup's Start/Stop, with the saved settings.
// Chrome only lets an extension capture a tab after a click or key press on it, so this is
// as automatic as it gets.
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "toggle-captions" || !tab) return;
  const { capturingTabId } = await chrome.storage.session.get("capturingTabId");
  if (capturingTabId != null) return stop();
  const s = await chrome.storage.local.get({ lang: "fr", show: "both", sync: true });
  start({ tabId: tab.id, url: tab.url, ...s }).catch(() => stop());
});

// Stop if the captured tab closes.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { capturingTabId } = await chrome.storage.session.get("capturingTabId");
  if (tabId === capturingTabId) stop();
});
