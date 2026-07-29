"use strict";

const databasePromise = LinguaLayerRepository.open();
const translationCache = new Map();
const requestBudget = new Map();

browser.runtime.onInstalled.addListener(async () => {
  const stored = await browser.storage.local.get("settings");
  if (!stored.settings) {
    await browser.storage.local.set({ settings: { ...LinguaLayerDefaults } });
  }
});

async function readSettings() {
  const stored = await browser.storage.local.get("settings");
  return { ...LinguaLayerDefaults, ...(stored.settings || {}) };
}

function rateAllowed(key, limit = 60, windowMs = 60_000) {
  const now = Date.now();
  const entries = (requestBudget.get(key) || []).filter((stamp) => now - stamp < windowMs);
  if (entries.length >= limit) return false;
  entries.push(now);
  requestBudget.set(key, entries);
  return true;
}

async function translateWithMyMemory(text, sourceLang, targetLang, email = "") {
  const source = sourceLang && sourceLang !== "auto" ? sourceLang : "auto";
  const target = targetLang || "en";
  const cacheKey = `${source}\u0000${target}\u0000${text}`;
  if (translationCache.has(cacheKey)) return translationCache.get(cacheKey);
  if (!rateAllowed("mymemory")) throw new Error("rate-limit");

  const url = new URL("https://api.mymemory.translated.net/get");
  url.searchParams.set("q", text.slice(0, 500));
  url.searchParams.set("langpair", `${source}|${target}`);
  if (email) url.searchParams.set("de", email.slice(0, 200));

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, {
      credentials: "omit",
      cache: "no-store",
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`http-${response.status}`);
    const payload = await response.json();
    const translation = String(payload?.responseData?.translatedText || "").trim();
    if (!translation) throw new Error("empty-translation");
    translationCache.set(cacheKey, translation);
    if (translationCache.size > 500) {
      translationCache.delete(translationCache.keys().next().value);
    }
    return translation;
  } finally {
    clearTimeout(timeout);
  }
}

async function saveItem(raw) {
  const item = LinguaLayerProduct.createSavedItem(raw);
  if (!item) throw new Error("invalid-item");
  const db = await databasePromise;
  await LinguaLayerRepository.put(db, item);
  return item;
}

async function exportLibrary() {
  const db = await databasePromise;
  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    items: await LinguaLayerRepository.list(db)
  };
}

async function addToAnki(item, deckName) {
  const permission = await browser.permissions.contains({
    origins: ["http://127.0.0.1:8765/*"]
  });
  if (!permission) throw new Error("anki-permission-required");

  const response = await fetch("http://127.0.0.1:8765", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "addNote",
      version: 6,
      params: {
        note: {
          deckName: deckName || "LinguaLayer",
          modelName: "Basic",
          fields: {
            Front: item.type === "word" ? item.content : item.context || item.content,
            Back: [item.translation, item.context].filter(Boolean).join("<br>")
          },
          options: { allowDuplicate: false },
          tags: ["lingualayer"]
        }
      }
    })
  });
  const payload = await response.json();
  if (payload.error) throw new Error(String(payload.error));
  return payload.result;
}

browser.runtime.onMessage.addListener((message) => {
  if (!message || typeof message.type !== "string") return undefined;

  if (message.type === "getSettings") return readSettings();

  if (message.type === "saveSettings") {
    return (async () => {
      const next = { ...LinguaLayerDefaults, ...(message.settings || {}) };
      await browser.storage.local.set({ settings: next });
      return next;
    })();
  }

  if (message.type === "translate") {
    return (async () => {
      const settings = await readSettings();
      if (settings.translationProvider !== "mymemory") {
        return { ok: false, error: "provider-disabled" };
      }
      try {
        const translation = await translateWithMyMemory(
          String(message.text || ""),
          String(message.sourceLang || "auto"),
          String(message.targetLang || settings.targetLanguage),
          settings.myMemoryEmail
        );
        return { ok: true, translation };
      } catch (error) {
        return { ok: false, error: error.message || "translation-failed" };
      }
    })();
  }

  if (message.type === "saveItem") {
    return saveItem(message.item)
      .then((item) => ({ ok: true, item }))
      .catch((error) => ({ ok: false, error: error.message }));
  }

  if (message.type === "listItems") {
    return databasePromise
      .then((db) => LinguaLayerRepository.list(db))
      .then((items) => ({ ok: true, items }))
      .catch((error) => ({ ok: false, error: error.message }));
  }

  if (message.type === "deleteItem") {
    return databasePromise
      .then((db) => LinguaLayerRepository.remove(db, String(message.id || "")))
      .then(() => ({ ok: true }))
      .catch((error) => ({ ok: false, error: error.message }));
  }

  if (message.type === "reviewItem") {
    return (async () => {
      const db = await databasePromise;
      const items = await LinguaLayerRepository.list(db);
      const item = items.find((candidate) => candidate.id === message.id);
      if (!item) return { ok: false, error: "not-found" };
      const updated = {
        ...item,
        review: LinguaLayerProduct.scheduleReview(item.review, message.grade),
        updatedAt: Date.now()
      };
      await LinguaLayerRepository.put(db, updated);
      return { ok: true, item: updated };
    })();
  }

  if (message.type === "exportLibrary") {
    return exportLibrary()
      .then((backup) => ({ ok: true, backup }))
      .catch((error) => ({ ok: false, error: error.message }));
  }

  if (message.type === "importLibrary") {
    return (async () => {
      const backup = message.backup;
      if (!backup || backup.schemaVersion !== 1 || !Array.isArray(backup.items)) {
        return { ok: false, error: "invalid-backup" };
      }
      const normalized = backup.items
        .map((item) => LinguaLayerProduct.createSavedItem(item))
        .filter(Boolean);
      if (normalized.length !== backup.items.length) {
        return { ok: false, error: "invalid-item" };
      }
      const db = await databasePromise;
      await LinguaLayerRepository.replaceAll(db, normalized);
      return { ok: true, count: normalized.length };
    })();
  }

  if (message.type === "ankiAdd") {
    return addToAnki(message.item, message.deckName)
      .then((result) => ({ ok: true, result }))
      .catch((error) => ({ ok: false, error: error.message }));
  }

  if (message.type === "openLibrary") {
    return browser.tabs.create({ url: browser.runtime.getURL("library/index.html") });
  }

  return undefined;
});
