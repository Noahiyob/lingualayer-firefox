(function (scope) {
  "use strict";

  const MAX_CAPTION_BYTES = 8_000_000;
  const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com"]);

  function byteLength(value) {
    const text = String(value || "");
    let bytes = 0;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      if (code < 0x80) {
        bytes += 1;
      } else if (code < 0x800) {
        bytes += 2;
      } else if (code >= 0xd800 && code <= 0xdbff &&
        index + 1 < text.length &&
        text.charCodeAt(index + 1) >= 0xdc00 &&
        text.charCodeAt(index + 1) <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }

  function classifyHttpStatus(status) {
    if (status === 403) {
      return "HTTP_403";
    }
    if (status === 429) {
      return "HTTP_429";
    }
    return "HTTP_OTHER";
  }

  function isAllowedYouTubeCaptionUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && YOUTUBE_HOSTS.has(url.hostname) &&
        url.pathname === "/api/timedtext";
    } catch {
      return false;
    }
  }

  function proofFromUrl(value) {
    if (!isAllowedYouTubeCaptionUrl(value)) {
      return "";
    }
    const url = new URL(value);
    return url.searchParams.get("pot") || "";
  }

  function buildYouTubeCaptionUrl(baseUrl, options = {}) {
    if (!isAllowedYouTubeCaptionUrl(baseUrl)) {
      const error = new Error("URL_REJECTED");
      error.code = "URL_REJECTED";
      throw error;
    }
    const url = new URL(baseUrl);
    url.searchParams.set("fmt", "json3");
    if (options.tlang) {
      url.searchParams.set("tlang", String(options.tlang));
    } else {
      url.searchParams.delete("tlang");
    }
    if (!url.searchParams.has("c")) {
      url.searchParams.set("c", "WEB");
    }
    if (options.proof && !url.searchParams.has("pot")) {
      url.searchParams.set("pot", String(options.proof));
    }
    return url.href;
  }

  function validateCaptionBody(text, declaredBytes = 0) {
    const headerBytes = Number(declaredBytes) || 0;
    if (headerBytes > MAX_CAPTION_BYTES) {
      return {
        ok: false,
        errorCode: "RESPONSE_TOO_LARGE",
        bodyBytes: headerBytes
      };
    }
    const bodyBytes = byteLength(text);
    if (bodyBytes > MAX_CAPTION_BYTES) {
      return { ok: false, errorCode: "RESPONSE_TOO_LARGE", bodyBytes };
    }
    if (bodyBytes === 0) {
      return { ok: false, errorCode: "EMPTY_BODY", bodyBytes: 0 };
    }
    return { ok: true, bodyBytes };
  }

  function errorCodeFromException(error) {
    if (error?.name === "AbortError") {
      return "ABORTED";
    }
    if (error?.message === "TIMEOUT") {
      return "TIMEOUT";
    }
    return "MAIN_WORLD_UNAVAILABLE";
  }

  scope.LLCaptionFetch = {
    MAX_CAPTION_BYTES,
    byteLength,
    classifyHttpStatus,
    isAllowedYouTubeCaptionUrl,
    proofFromUrl,
    buildYouTubeCaptionUrl,
    validateCaptionBody,
    errorCodeFromException
  };
})(typeof globalThis === "object" ? globalThis : window);
