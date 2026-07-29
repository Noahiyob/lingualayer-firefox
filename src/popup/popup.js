(async () => {
  "use strict";
  const settings = {
    ...LinguaLayerDefaults,
    ...(await browser.runtime.sendMessage({ type: "getSettings" }))
  };
  const enabled = document.getElementById("enabled");
  const targetLanguage = document.getElementById("targetLanguage");
  const showTranslation = document.getElementById("showTranslation");
  const hideNativeCaptions = document.getElementById("hideNativeCaptions");
  const status = document.getElementById("status");

  enabled.checked = settings.enabled;
  targetLanguage.value = settings.targetLanguage;
  showTranslation.checked = settings.showTranslation;
  hideNativeCaptions.checked = settings.hideNativeCaptions;

  async function save() {
    const next = {
      ...settings,
      enabled: enabled.checked,
      targetLanguage: targetLanguage.value,
      showTranslation: showTranslation.checked,
      hideNativeCaptions: hideNativeCaptions.checked
    };
    await browser.runtime.sendMessage({ type: "saveSettings", settings: next });
    status.textContent = "Gespeichert";
    setTimeout(() => { status.textContent = ""; }, 1200);
  }

  for (const control of [enabled, targetLanguage, showTranslation, hideNativeCaptions]) {
    control.addEventListener("change", save);
  }

  document.getElementById("library").addEventListener("click", () => {
    browser.runtime.sendMessage({ type: "openLibrary" });
    window.close();
  });
  document.getElementById("options").addEventListener("click", () => {
    browser.runtime.openOptionsPage();
    window.close();
  });
})();
