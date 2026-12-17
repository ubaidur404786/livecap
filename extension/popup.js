const $ = (id) => document.getElementById(id);
const DEFAULTS = { show: "both", sync: true, scale: 100 };

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function init() {
  const s = await chrome.storage.local.get(DEFAULTS);
  $("show").value = s.show;
  $("sync").value = s.sync ? "1" : "0";
  $("size").value = s.scale;
  $("sizeVal").textContent = s.scale;
  const { capturingTabId } = await chrome.storage.session.get("capturingTabId");
  setRunning(capturingTabId != null);
}

function setRunning(on) {
  $("toggle").textContent = on ? "Stop" : "Start";
  $("toggle").classList.toggle("on", on);
}

$("show").onchange = () => chrome.storage.local.set({ show: $("show").value });
$("sync").onchange = () => chrome.storage.local.set({ sync: $("sync").value === "1" });
$("size").oninput = () => {
  $("sizeVal").textContent = $("size").value;
  chrome.storage.local.set({ scale: Number($("size").value) });
};

$("toggle").onclick = async () => {
  const { capturingTabId } = await chrome.storage.session.get("capturingTabId");
  if (capturingTabId != null) {
    await chrome.runtime.sendMessage({ target: "background", type: "stop" });
    setRunning(false);
    $("status").textContent = "Stopped.";
    return;
  }
  setupTranslator();   // needs this click the first time
  const tab = await activeTab();
  const res = await chrome.runtime.sendMessage({
    target: "background", type: "start", tabId: tab.id, url: tab.url,
    show: $("show").value, sync: $("sync").value === "1",
  });
  if (res?.ok) {
    setRunning(true);
    $("status").textContent = res.sync ? "Loading captions…" : "Listening…";
  }
  else $("status").textContent = "Error: " + (res?.error || "unknown");
};

$("download").onclick = async () => {
  const tab = await activeTab();
  let res;
  try { res = await chrome.tabs.sendMessage(tab.id, { type: "getSrt" }); } catch { res = null; }
  if (!res?.srt) { $("status").textContent = "No captions yet on this tab."; return; }
  const site = (new URL(tab.url).hostname.split(".").slice(-2, -1)[0]) || "video";
  const stamp = new Date().toISOString().slice(0, 16).replace("T", "_").replace(":", "");
  await chrome.downloads.download({
    url: "data:text/plain;charset=utf-8," + encodeURIComponent(res.srt),
    filename: `livecap/${site}_${stamp}.srt`,
  });
  $("status").textContent = "Saved.";
};

// English captions use Chrome's own on-device translator. Chrome downloads its French→English
// pack once, and only after a click, so the Start click triggers it. Until then: French only.
async function setupTranslator() {
  if (!("Translator" in self)) return;
  const opts = { sourceLanguage: "fr", targetLanguage: "en" };
  if ((await Translator.availability(opts)) === "available") return;
  Translator.create({ ...opts, monitor(m) {
    m.addEventListener("downloadprogress", (e) =>
      ($("status").textContent = `Getting English translation: ${Math.round(e.loaded * 100)}%`));
  } }).catch(() => {});
}

init();
