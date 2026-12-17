// Welcome page: one click checks the speech model and gets Chrome's French→English pack.
// (Chrome only downloads its translation pack after a click, so this can't happen by itself.)
const $ = (id) => document.getElementById(id);
const line = (id, cls, text) => { $(id).className = cls; $(id).textContent = text; };

async function checkSpeech() {
  line("speech", "", "Speech model: loading…");
  const w = new Worker("engine/worker.js", { type: "module" });
  const r = await new Promise((res) => { w.onmessage = (e) => res(e.data); w.postMessage({ id: 1, type: "load" }); });
  w.terminate();
  if (r.ok) line("speech", "ok", `✓ Speech model ready (${r.threads} CPU threads, ${((r.ms.fetch + r.ms.init) / 1000).toFixed(1)} s)`);
  else line("speech", "bad", "✗ Speech model failed: " + r.error);
}

async function getEnglish() {
  if (!("Translator" in self)) return line("english", "bad", "✗ This Chrome has no built-in translator yet: captions will be French only. Update Chrome to get English.");
  const opts = { sourceLanguage: "fr", targetLanguage: "en" };
  try {
    line("english", "", "English translation: preparing…");
    const tr = await Translator.create({ ...opts, monitor(m) {
      m.addEventListener("downloadprogress", (e) =>
        line("english", "", `English translation: downloading Chrome's language pack ${Math.round(e.loaded * 100)}%`));
    } });
    line("english", "ok", `✓ English translation ready ("Bonjour tout le monde" → "${await tr.translate("Bonjour tout le monde")}")`);
  } catch (e) { line("english", "bad", "✗ English translation unavailable: " + e.message + ". Captions will be French only."); }
}

$("go").onclick = async () => {
  $("go").disabled = true;
  $("msg").textContent = "";
  await Promise.all([checkSpeech(), getEnglish()]);   // the click must start create() right away
  $("msg").textContent = "Done. Open a French video and click CC.";
};
