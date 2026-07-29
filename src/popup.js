(function () {
  "use strict";
  const ext = globalThis.browser || globalThis.chrome;
  document.querySelector("#options").addEventListener("click", () =>
    ext.runtime.openOptionsPage());
})();
