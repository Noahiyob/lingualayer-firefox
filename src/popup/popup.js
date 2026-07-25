let settings = { ...LINGUALAYER_DEFAULTS };
let activeTabId = null;

init().catch(console.error);

async function init() {
  const saved = await browser.storage.local.get(["settings", "vocabulary", "phrases"]);
  settings = { ...LINGUALAYER_DEFAULTS, ...(saved.settings || {}) };
  fillLanguages();
  for (const id of ["enabled", "showOriginal", "showTranslation", "autoPause", "panelOpen"]) {
    const input = document.getElementById(id);
    input.checked = Boolean(settings[id]);
    input.addEventListener("change", saveUiSettings);
  }
  document.getElementById("nativeLanguage").value = settings.nativeLanguage;
  document.getElementById("nativeLanguage").addEventListener("change", saveUiSettings);
  document.querySelectorAll("[data-command]").forEach((button) => button.addEventListener("click", () => sendCommand(button.dataset.command)));
  document.getElementById("openStudio").addEventListener("click", () => browser.tabs.create({ url: browser.runtime.getURL("studio/index.html") }));
  document.getElementById("openOptions").addEventListener("click", () => browser.runtime.openOptionsPage());
  renderCounts(saved.vocabulary || [], saved.phrases || []);
  await readPageStatus();
}

function fillLanguages() {
  const select = document.getElementById("nativeLanguage");
  for (const [code, name] of LINGUALAYER_LANGUAGES.filter(([code]) => code !== "auto")) {
    const option = document.createElement("option");
    option.value = code;
    option.textContent = name;
    select.append(option);
  }
}

async function readPageStatus() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  activeTabId = tab.id;
  try {
    const status = await browser.tabs.sendMessage(tab.id, { type: "getPageStatus" });
    document.getElementById("pageStatus").textContent = platformLabel(status.platform);
    document.getElementById("videoTitle").textContent = status.title || "Video";
    const mode = status.status === "full-transcript"
      ? "Vollständiges Transkript"
      : status.status === "netflix-network"
        ? "Netflix-Netzwerktranskript"
        : status.status === "live-captions-only"
          ? "Live-Untertitelmodus"
          : "Wird vorbereitet";
    document.getElementById("transcriptStatus").textContent = `${mode} · ${status.lines || 0} Zeilen`;
  } catch {
    document.getElementById("pageStatus").textContent = "Nicht unterstützte Seite";
  }
}

async function saveUiSettings() {
  for (const id of ["enabled", "showOriginal", "showTranslation", "autoPause", "panelOpen"]) settings[id] = document.getElementById(id).checked;
  settings.nativeLanguage = document.getElementById("nativeLanguage").value;
  await browser.storage.local.set({ settings });
}

async function sendCommand(command) {
  if (!activeTabId) return;
  await browser.tabs.sendMessage(activeTabId, { type: "pageCommand", command }).catch(() => {});
}

function renderCounts(vocabulary, phrases) {
  document.getElementById("wordCount").textContent = String(vocabulary.length);
  document.getElementById("phraseCount").textContent = String(phrases.length);
  const now = Date.now();
  const due = [...vocabulary, ...phrases].filter((item) => new Date(item.review?.dueAt || item.savedAt || 0).getTime() <= now).length;
  document.getElementById("dueCount").textContent = String(due);
}

function platformLabel(platform) {
  return ({ youtube: "YouTube", netflix: "Netflix", disney: "Disney+", prime: "Prime Video" })[platform] || "Videoseite";
}
