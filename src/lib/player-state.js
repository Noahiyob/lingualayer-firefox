(function (scope) {
  "use strict";

  function resolveCcState(apiValue, activeTrack, ariaPressed) {
    if (typeof apiValue === "boolean") {
      return apiValue;
    }
    if (ariaPressed === "true") {
      return true;
    }
    if (ariaPressed === "false") {
      return false;
    }
    return Boolean(activeTrack?.vssId || activeTrack?.vss_id ||
      activeTrack?.languageCode);
  }

  scope.LLPlayerState = { resolveCcState };
})(typeof globalThis === "object" ? globalThis : window);
