(function () {
  "use strict";

  const ext = globalThis.browser || globalThis.chrome;
  const captionFetch = globalThis.LLCaptionFetch;
  const MAX_TEXT_CHARS = 2_000;
  const MAX_PROVIDER_BYTES = 1_000_000;
  const translationCache = new Map();
  let pendingReaderText = "";
  let savedItemsQueue = Promise.resolve();

  function response(ok, extra = {}) {
    return { ok, ...extra };
  }

  async function boundedFetch(url, options = {}, timeoutMs = 8000) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      return {
        result: await fetch(url, { ...options, signal: controller.signal }),
        timedOut: false
      };
    } catch (error) {
      error.lingualayerTimedOut = timedOut;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchCaption(urlValue) {
    if (!captionFetch.isAllowedYouTubeCaptionUrl(urlValue)) {
      return response(false, {
        fallbackStatus: "rejected",
        httpStatus: 0,
        bodyBytes: 0,
        errorCode: "URL_REJECTED"
      });
    }
    try {
      const { result } = await boundedFetch(urlValue, {
        credentials: "include",
        cache: "no-store"
      });
      if (!result.ok) {
        return response(false, {
          fallbackStatus: "failed",
          httpStatus: result.status,
          bodyBytes: 0,
          errorCode: captionFetch.classifyHttpStatus(result.status)
        });
      }
      const declaredBytes = Number(result.headers.get("content-length") || 0);
      if (declaredBytes > captionFetch.MAX_CAPTION_BYTES) {
        return response(false, {
          fallbackStatus: "failed",
          httpStatus: result.status,
          bodyBytes: declaredBytes,
          errorCode: "RESPONSE_TOO_LARGE"
        });
      }
      const text = await result.text();
      const validation = captionFetch.validateCaptionBody(text, declaredBytes);
      if (!validation.ok) {
        return response(false, {
          fallbackStatus: "failed",
          httpStatus: result.status,
          bodyBytes: validation.bodyBytes,
          errorCode: validation.errorCode
        });
      }
      return response(true, {
        text,
        fallbackStatus: "success",
        httpStatus: result.status,
        bodyBytes: validation.bodyBytes,
        errorCode: ""
      });
    } catch (error) {
      return response(false, {
        fallbackStatus: error.lingualayerTimedOut ? "timeout" : "failed",
        httpStatus: 0,
        bodyBytes: 0,
        errorCode: error.lingualayerTimedOut ? "TIMEOUT" :
          (error.name === "AbortError" ? "ABORTED" : "MAIN_WORLD_UNAVAILABLE")
      });
    }
  }

  function validLanguage(value, fallback) {
    const language = String(value || "");
    return /^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$/.test(language) ? language : fallback;
  }

  function providerCacheKey(source, target, text) {
    return `${source}|${target}|${text.replace(/\s+/g, " ").trim().toLocaleLowerCase()}`;
  }

  async function googleProvider({ text, source, target }) {
    const url = new URL("https://translate.googleapis.com/translate_a/single");
    url.searchParams.set("client", "gtx");
    url.searchParams.set("sl", source);
    url.searchParams.set("tl", target);
    url.searchParams.set("dt", "t");
    url.searchParams.set("q", text);
    const { result } = await boundedFetch(url.href, {}, 8000);
    if (!result.ok) {
      return response(false, {
        errorCode: result.status === 403 ? "PROVIDER_HTTP_403" :
          result.status === 429 ? "PROVIDER_HTTP_429" : "PROVIDER_HTTP_OTHER",
        httpStatus: result.status
      });
    }
    const declaredBytes = Number(result.headers.get("content-length") || 0);
    if (declaredBytes > MAX_PROVIDER_BYTES) {
      return response(false, { errorCode: "PROVIDER_INVALID_RESPONSE" });
    }
    const raw = await result.text();
    if (!raw || captionFetch.byteLength(raw) > MAX_PROVIDER_BYTES) {
      return response(false, { errorCode: "PROVIDER_INVALID_RESPONSE" });
    }
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return response(false, { errorCode: "PROVIDER_INVALID_RESPONSE" });
    }
    const translation = Array.isArray(data?.[0]) ?
      data[0].map((part) => part?.[0] || "").join("").trim() : "";
    return response(Boolean(translation), {
      translation,
      errorCode: translation ? "" : "PROVIDER_INVALID_RESPONSE"
    });
  }

  const providers = new Map([
    ["google", googleProvider]
  ]);

  async function translate(message) {
    const text = String(message.text || "").slice(0, MAX_TEXT_CHARS).trim();
    const target = validLanguage(message.target, "de");
    const source = validLanguage(message.source, "auto");
    const providerName = String(message.provider || "google");
    if (!text) {
      return response(false, { errorCode: "EMPTY_TEXT" });
    }
    const provider = providers.get(providerName);
    if (!provider) {
      return response(false, { errorCode: "PROVIDER_UNAVAILABLE" });
    }
    const cacheKey = providerCacheKey(source, target, text);
    if (translationCache.has(cacheKey)) {
      return response(true, {
        translation: translationCache.get(cacheKey),
        cached: true,
        errorCode: ""
      });
    }
    try {
      const result = await provider({ text, source, target });
      if (result.ok && result.translation) {
        translationCache.set(cacheKey, result.translation);
        if (translationCache.size > 5000) {
          translationCache.delete(translationCache.keys().next().value);
        }
      }
      return result;
    } catch (error) {
      return response(false, {
        errorCode: error.lingualayerTimedOut ? "TIMEOUT" :
          (error.name === "AbortError" ? "ABORTED" : "PROVIDER_UNAVAILABLE")
      });
    }
  }

  async function download(message) {
    const content = String(message.content || "");
    if (captionFetch.byteLength(content) > captionFetch.MAX_CAPTION_BYTES) {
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
      const { result } = await boundedFetch("http://127.0.0.1:8765", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: message.action,
          version: 6,
          params: message.params || {}
        })
      }, 5000);
      const data = await result.json();
      if (data.error) {
        return response(false, { errorCode: "ANKI_ERROR" });
      }
      return response(true, { result: data.result });
    } catch {
      return response(false, { errorCode: "ANKI_UNAVAILABLE" });
    }
  }

  function sanitizeSavedItem(value) {
    if (!value || typeof value !== "object") {
      return null;
    }
    const id = String(value.id || "").slice(0, 300);
    const term = String(value.term || value.phrase || "").trim().slice(0, 10_000);
    if (!id || !term) {
      return null;
    }
    return {
      id,
      kind: value.kind === "phrase" ? "phrase" : "word",
      term,
      translation: String(value.translation || "").slice(0, 20_000),
      transliteration: String(value.transliteration || "").slice(0, 20_000),
      context: String(value.context || "").slice(0, 50_000),
      sourceLanguage: String(value.sourceLanguage || "").slice(0, 24),
      targetLanguage: String(value.targetLanguage || "").slice(0, 24),
      tags: Array.isArray(value.tags) ?
        value.tags.map(String).map((tag) => tag.trim())
          .filter(Boolean).slice(0, 50) : [],
      learningStatus: ["new", "learning", "known", "suspended"]
        .includes(value.learningStatus) ? value.learningStatus : "new",
      createdAt: Number(value.createdAt || Date.now()),
      updatedAt: Number(value.updatedAt || Date.now()),
      dueAt: Number(value.dueAt || Date.now()),
      repetitions: Math.max(0, Number(value.repetitions || 0)),
      intervalDays: Math.max(0, Number(value.intervalDays || 0)),
      easeFactor: Math.max(1.3, Number(value.easeFactor || 2.5))
    };
  }

  async function savedItemsAll() {
    const values = await ext.storage.local.get({ savedItemsV2: [] });
    return response(true, {
      items: Array.isArray(values.savedItemsV2) ?
        values.savedItemsV2.slice(0, 50_000) : []
    });
  }

  function queueSavedItems(action) {
    const operation = savedItemsQueue.then(action, action);
    savedItemsQueue = operation.catch(() => {});
    return operation;
  }

  function putSavedItem(message) {
    const item = sanitizeSavedItem(message.item);
    if (!item) {
      return Promise.resolve(response(false, { errorCode: "STORAGE_INVALID" }));
    }
    return queueSavedItems(async () => {
      const current = await savedItemsAll();
      const items = current.items.filter((value) => value.id !== item.id);
      items.push(item);
      if (items.length > 50_000) {
        return response(false, { errorCode: "STORAGE_LIMIT" });
      }
      await ext.storage.local.set({ savedItemsV2: items });
      return response(true);
    }).catch(() => response(false, { errorCode: "STORAGE_FAILED" }));
  }

  function removeSavedItem(message) {
    const id = String(message.id || "");
    if (!id) {
      return Promise.resolve(response(false, { errorCode: "STORAGE_INVALID" }));
    }
    return queueSavedItems(async () => {
      const current = await savedItemsAll();
      await ext.storage.local.set({
        savedItemsV2: current.items.filter((item) => item.id !== id)
      });
      return response(true);
    }).catch(() => response(false, { errorCode: "STORAGE_FAILED" }));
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
    if (message.type === "reader-set") {
      pendingReaderText = String(message.text || "").slice(0, 500_000);
      return Promise.resolve(response(Boolean(pendingReaderText), {
        errorCode: pendingReaderText ? "" : "EMPTY_TEXT"
      }));
    }
    if (message.type === "reader-take") {
      const text = pendingReaderText;
      pendingReaderText = "";
      return Promise.resolve(response(Boolean(text), { text }));
    }
    if (message.type === "saved-items-all") {
      return savedItemsAll()
        .catch(() => response(false, { errorCode: "STORAGE_FAILED", items: [] }));
    }
    if (message.type === "saved-items-put") {
      return putSavedItem(message);
    }
    if (message.type === "saved-items-remove") {
      return removeSavedItem(message);
    }
    return undefined;
  });
})();
