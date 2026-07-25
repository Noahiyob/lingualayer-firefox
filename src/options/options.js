const settingIds = Object.keys(LINGUALAYER_DEFAULTS).filter((id) => !["maxVocabulary", "maxTranscriptHistory", "speakLanguage"].includes(id));
let settings = { ...LINGUALAYER_DEFAULTS };
let saveTimer = 0;

init().catch(console.error);

async function init() {
  const saved = await browser.storage.local.get(["settings", "vocabulary", "phrases", "sessions"]);
  settings = { ...LINGUALAYER_DEFAULTS, ...(saved.settings || {}) };
  fillLanguageSelects();
  loadForm();
  wireTabs();
  document.querySelectorAll("input, select").forEach((element) => {
    if (["translationTestText", "aiTestText", "importBackup"].includes(element.id)) return;
    element.addEventListener("change", scheduleSave);
    element.addEventListener("input", scheduleSave);
  });
  document.getElementById("testTranslation").addEventListener("click", testTranslation);
  document.getElementById("testAi").addEventListener("click", testAi);
  document.getElementById("testAnki").addEventListener("click", testAnki);
  document.getElementById("openStudio").addEventListener("click", () => browser.tabs.create({ url: browser.runtime.getURL("studio/index.html") }));
  document.getElementById("exportBackup").addEventListener("click", exportBackup);
  document.getElementById("importBackup").addEventListener("change", importBackup);
  document.getElementById("clearLearningData").addEventListener("click", clearLearningData);
  document.getElementById("resetSettings").addEventListener("click", resetSettings);
  renderDataStats(saved);
}

function fillLanguageSelects() {
  for (const id of ["targetLanguage", "nativeLanguage", "sourceTrackLanguage"]) {
    const select = document.getElementById(id);
    for (const [code, name] of LINGUALAYER_LANGUAGES) {
      if (id === "nativeLanguage" && code === "auto") continue;
      const option = document.createElement("option");
      option.value = code; option.textContent = name; select.append(option);
    }
  }
}

function loadForm() {
  for (const id of settingIds) {
    const element = document.getElementById(id);
    if (!element) continue;
    if (element.type === "checkbox") element.checked = Boolean(settings[id]);
    else element.value = settings[id] ?? "";
  }
}

function readForm() {
  const next = { ...settings };
  for (const id of settingIds) {
    const element = document.getElementById(id);
    if (!element) continue;
    if (element.type === "checkbox") next[id] = element.checked;
    else if (element.type === "number" || element.type === "range") next[id] = Number(element.value);
    else next[id] = element.value;
  }
  return next;
}

function scheduleSave() {
  clearTimeout(saveTimer);
  document.getElementById("saveStatus").textContent = "Speichert …";
  saveTimer = setTimeout(saveSettings, 250);
}

async function saveSettings() {
  settings = readForm();
  await browser.storage.local.set({ settings });
  document.getElementById("saveStatus").textContent = `Gespeichert · ${new Date().toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}`;
}

function wireTabs() {
  document.querySelectorAll("#tabs button").forEach((button) => button.addEventListener("click", () => {
    document.querySelectorAll("#tabs button").forEach((item) => item.classList.toggle("active", item === button));
    document.querySelectorAll("[data-panel]").forEach((panel) => panel.classList.toggle("active", panel.dataset.panel === button.dataset.tab));
  }));
}

async function testTranslation() {
  await saveSettings();
  const output = document.getElementById("translationResult"); output.textContent = "Teste …";
  const result = await browser.runtime.sendMessage({ type: "translate", text: document.getElementById("translationTestText").value, sourceLang: "auto", targetLang: settings.nativeLanguage, provider: settings.translationProvider });
  output.textContent = result?.ok ? `${result.translation}${result.transliteration ? ` · ${result.transliteration}` : ""}` : result?.error || "Fehler";
}

async function testAi() {
  await saveSettings();
  const output = document.getElementById("aiResult"); output.textContent = "Teste …";
  const result = await browser.runtime.sendMessage({ type: "aiExplain", text: document.getElementById("aiTestText").value, targetLang: settings.nativeLanguage, sourceLang: settings.targetLanguage });
  output.textContent = result?.ok ? result.explanation : result?.error || "Fehler";
}

async function testAnki() {
  await saveSettings();
  const output = document.getElementById("ankiResult"); output.textContent = "Teste …";
  const result = await browser.runtime.sendMessage({ type: "ankiPing" }).catch((error) => ({ error: error.message }));
  output.textContent = typeof result === "number" ? `AnkiConnect erreichbar (API ${result}).` : `Nicht erreichbar: ${result?.error || "Anki läuft nicht oder AnkiConnect fehlt."}`;
}

async function exportBackup() {
  const data = await browser.storage.local.get(null);
  await browser.runtime.sendMessage({ type: "downloadText", filename: `lingualayer-backup-${new Date().toISOString().slice(0,10)}.json`, text: JSON.stringify(data, null, 2), mime: "application/json;charset=utf-8" });
}

async function importBackup(event) {
  const file = event.target.files?.[0]; if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    await browser.storage.local.set(data);
    location.reload();
  } catch (error) { alert(`Backup ungültig: ${error.message}`); }
}

async function clearLearningData() {
  if (!confirm("Wirklich alle Wörter, Sätze und Lernstatistiken löschen?")) return;
  await browser.storage.local.set({ vocabulary: [], phrases: [], sessions: [] });
  renderDataStats({ vocabulary: [], phrases: [], sessions: [] });
}

async function resetSettings() {
  if (!confirm("Alle Einstellungen zurücksetzen? Lernwörter bleiben erhalten.")) return;
  settings = { ...LINGUALAYER_DEFAULTS };
  await browser.storage.local.set({ settings });
  loadForm();
}

function renderDataStats(data) {
  document.getElementById("dataStats").textContent = `${(data.vocabulary || []).length} Wörter · ${(data.phrases || []).length} Sätze · ${(data.sessions || []).length} Sitzungen`;
}
