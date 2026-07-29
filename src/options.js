(function () {
  "use strict";
  const ext = globalThis.browser || globalThis.chrome;
  const i18n = globalThis.LLI18n;
  const locale = document.querySelector("#locale");
  const provider = document.querySelector("#provider");
  const providerName = document.querySelector("#provider-name");
  const status = document.querySelector("#status");
  ext.storage.local.get({
    locale: "de",
    onlineTranslation: false,
    translationProvider: "google"
  }).then((values) => {
    locale.value = values.locale;
    provider.checked = values.onlineTranslation;
    providerName.value = values.translationProvider;
    document.documentElement.lang = i18n.localize(document, values.locale);
  });
  locale.addEventListener("change", () => {
    document.documentElement.lang = i18n.localize(document, locale.value);
  });
  document.querySelector("#save").addEventListener("click", async () => {
    await ext.storage.local.set({
      locale: locale.value,
      onlineTranslation: provider.checked,
      translationProvider: providerName.value
    });
    status.textContent = locale.value === "de" ? "Gespeichert." : "Saved.";
  });
})();
