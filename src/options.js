(function () {
  "use strict";
  const ext = globalThis.browser || globalThis.chrome;
  const locale = document.querySelector("#locale");
  const provider = document.querySelector("#provider");
  const status = document.querySelector("#status");
  ext.storage.local.get({ locale: "de", onlineTranslation: true }).then((values) => {
    locale.value = values.locale;
    provider.checked = values.onlineTranslation;
  });
  document.querySelector("#save").addEventListener("click", async () => {
    await ext.storage.local.set({
      locale: locale.value,
      onlineTranslation: provider.checked
    });
    status.textContent = locale.value === "de" ? "Gespeichert." : "Saved.";
  });
})();
