(function () {
  "use strict";

  const ext = globalThis.browser || globalThis.chrome;
  const i18n = globalThis.LLI18n;
  const status = document.querySelector("#status");
  ext.storage.local.get({ locale: "de" }).then((values) => {
    document.documentElement.lang = i18n.localize(document, values.locale);
  }).catch(() => {});

  function openWorkspace() {
    return ext.tabs.create({ url: ext.runtime.getURL("workspace.html") });
  }

  document.querySelector("#workspace").addEventListener("click", openWorkspace);
  document.querySelector("#options").addEventListener("click", () =>
    ext.runtime.openOptionsPage());
  document.querySelector("#reader").addEventListener("click", async () => {
    try {
      const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) {
        throw new Error("NO_ACTIVE_TAB");
      }
      const selection = await ext.tabs.sendMessage(tab.id, {
        type: "get-reader-selection"
      });
      if (!selection?.text?.trim()) {
        throw new Error("EMPTY_SELECTION");
      }
      await ext.runtime.sendMessage({
        type: "reader-set",
        text: selection.text
      });
      await openWorkspace();
    } catch (error) {
      status.textContent = error.message === "EMPTY_SELECTION" ?
        "Keine Textauswahl." : "Reader-Import nicht verfügbar.";
    }
  });
})();
