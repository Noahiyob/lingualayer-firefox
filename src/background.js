(function () {
  "use strict";

  const ext = globalThis.browser || globalThis.chrome;
  const MAX_CAPTION_BYTES = 8_000_000;
  const MAX_TEXT_CHARS = 2_000;

  function response(ok, extra = {}) {
    return { ok, ...extra };
  }

  async function fetchCaption(urlValue) {
    try {
      const url = new URL(urlValue);
      if (!["www.youtube.com", "youtube.com"].includes(url.hostname) ||
        url.protocol !== "https:") {
        return response(false, { errorCode: "URL_REJECTED" });
      }
      const result = await fetch(url.href, {
        credentials: "include",
        cache: "no-store"
      });
      if (!result.ok) {
        return response(false, { errorCode: "HTTP_FAILED" });
      }
      const size = Number(result.headers.get("content-length") || 0);
      if (size > MAX_CAPTION_BYTES) {
        return response(false, { errorCode: "CAPTION_TOO_LARGE" });
      }
      const text = await result.text();
      if (text.length > MAX_CAPTION_BYTES) {
        return response(false, { errorCode: "CAPTION_TOO_LARGE" });
      }
      return response(true, { text });
    } catch {
      return response(false, { errorCode: "FETCH_FAILED" });
    }
  }

  async function translate(message) {
    const text = String(message.text || "").slice(0, MAX_TEXT_CHARS);
    const target = /^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(message.target) ?
      message.target : "de";
    const source = /^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(message.source) ?
      message.source : "auto";
    if (!text) {
      return response(false, { errorCode: "EMPTY_TEXT" });
    }
    try {
      const url = new URL("https://translate.googleapis.com/translate_a/single");
      url.searchParams.set("client", "gtx");
      url.searchParams.set("sl", source);
      url.searchParams.set("tl", target);
      url.searchParams.set("dt", "t");
      url.searchParams.set("q", text);
      const result = await fetch(url.href);
      if (!result.ok) {
        throw new Error("HTTP");
      }
      const data = await result.json();
      const translation = Array.isArray(data?.[0]) ?
        data[0].map((part) => part?.[0] || "").join("") : "";
      return response(Boolean(translation), { translation });
    } catch {
      return response(false, { errorCode: "TRANSLATION_FAILED" });
    }
  }

  async function download(message) {
    const content = String(message.content || "");
    if (content.length > MAX_CAPTION_BYTES) {
      return response(false, { errorCode: "EXPORT_TOO_LARGE" });
    }
    const mime = String(message.mime || "text/plain").replace(/[^\w/+.-]/g, "");
    const url = `data:${mime};charset=utf-8,${encodeURIComponent(content)}`;
    try {
      await ext.downloads.download({
        url,
        filename: String(message.filename || "lingualayer-export.txt")
          .replace(/[/\\:*?"<>|]/g, "_"),
        saveAs: true
      });
      return response(true);
    } catch {
      return response(false, { errorCode: "DOWNLOAD_FAILED" });
    }
  }

  async function ankiConnect(message) {
    const allowedActions = new Set(["version", "deckNames", "addNote"]);
    if (!allowedActions.has(message.action)) {
      return response(false, { errorCode: "ANKI_ACTION_REJECTED" });
    }
    try {
      const result = await fetch("http://127.0.0.1:8765", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: message.action,
          version: 6,
          params: message.params || {}
        })
      });
      const data = await result.json();
      if (data.error) {
        return response(false, { errorCode: "ANKI_ERROR" });
      }
      return response(true, { result: data.result });
    } catch {
      return response(false, { errorCode: "ANKI_UNAVAILABLE" });
    }
  }

  ext.runtime.onMessage.addListener((message) => {
    if (!message || typeof message.type !== "string") {
      return undefined;
    }
    if (message.type === "fetch-caption") {
      return fetchCaption(message.url);
    }
    if (message.type === "translate") {
      return translate(message);
    }
    if (message.type === "download") {
      return download(message);
    }
    if (message.type === "anki") {
      return ankiConnect(message);
    }
    return undefined;
  });
})();
