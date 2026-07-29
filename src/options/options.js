(async () => {
  "use strict";
  const settings = {
    ...LinguaLayerDefaults,
    ...(await browser.runtime.sendMessage({ type: "getSettings" }))
  };
  const ids = [
    "uiLanguage", "sourceLanguage", "targetLanguage", "fontScale",
    "showTranslation", "hideNativeCaptions", "panelOpen",
    "translationProvider", "myMemoryEmail", "ankiDeck"
  ];
  const elements = Object.fromEntries(ids.map((id) => [id, document.getElementById(id)]));

  for (const [key, element] of Object.entries(elements)) {
    if (element.type === "checkbox") element.checked = Boolean(settings[key]);
    else element.value = String(settings[key] ?? "");
  }

  function updateScale() {
    document.getElementById("fontScaleOutput").textContent =
      `${Math.round(Number(elements.fontScale.value) * 100)}%`;
  }
  updateScale();
  elements.fontScale.addEventListener("input", updateScale);

  document.getElementById("save").addEventListener("click", async () => {
    const next = { ...settings };
    for (const [key, element] of Object.entries(elements)) {
      next[key] = element.type === "checkbox"
        ? element.checked
        : key === "fontScale"
          ? Number(element.value)
          : element.value.trim();
    }
    await browser.runtime.sendMessage({ type: "saveSettings", settings: next });
    const status = document.getElementById("status");
    status.textContent = "Gespeichert";
    setTimeout(() => { status.textContent = ""; }, 1600);
  });

  document.getElementById("library").addEventListener("click", () => {
    browser.runtime.sendMessage({ type: "openLibrary" });
  });
})();
