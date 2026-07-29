(function (scope) {
  "use strict";

  const DB_NAME = "lingualayer";
  const DB_VERSION = 2;

  function openDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("words")) {
          db.createObjectStore("words", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("settings")) {
          db.createObjectStore("settings", { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains("savedItems")) {
          const saved = db.createObjectStore("savedItems", { keyPath: "id" });
          saved.createIndex("dueAt", "dueAt", { unique: false });
          saved.createIndex("kind", "kind", { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function transact(storeName, mode, action) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const result = action(store);
      tx.oncomplete = () => {
        db.close();
        resolve(result?.result);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  }

  function sm2(card, quality, now = Date.now()) {
    const next = { ...card };
    const q = Math.max(0, Math.min(5, Number(quality)));
    next.repetitions = q < 3 ? 0 : (next.repetitions || 0) + 1;
    if (q < 3) {
      next.intervalDays = 1;
    } else if (next.repetitions === 1) {
      next.intervalDays = 1;
    } else if (next.repetitions === 2) {
      next.intervalDays = 6;
    } else {
      next.intervalDays = Math.max(1, Math.round((next.intervalDays || 1) *
        (next.easeFactor || 2.5)));
    }
    next.easeFactor = Math.max(1.3, (next.easeFactor || 2.5) +
      (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)));
    next.dueAt = now + next.intervalDays * 86400000;
    next.updatedAt = now;
    return next;
  }

  const words = {
    async all() {
      return transact("words", "readonly", (store) => store.getAll());
    },
    async put(word) {
      return transact("words", "readwrite", (store) => store.put(word));
    },
    async remove(id) {
      return transact("words", "readwrite", (store) => store.delete(id));
    }
  };

  const savedItems = {
    async all() {
      const ext = scope.browser || scope.chrome;
      if (ext?.runtime?.sendMessage) {
        const result = await ext.runtime.sendMessage({ type: "saved-items-all" });
        return result?.items || [];
      }
      return transact("savedItems", "readonly", (store) => store.getAll());
    },
    async put(item) {
      const ext = scope.browser || scope.chrome;
      if (ext?.runtime?.sendMessage) {
        const result = await ext.runtime.sendMessage({
          type: "saved-items-put",
          item
        });
        if (!result?.ok) {
          throw new Error(result?.errorCode || "STORAGE_FAILED");
        }
        return item.id;
      }
      return transact("savedItems", "readwrite", (store) => store.put(item));
    },
    async remove(id) {
      const ext = scope.browser || scope.chrome;
      if (ext?.runtime?.sendMessage) {
        const result = await ext.runtime.sendMessage({
          type: "saved-items-remove",
          id
        });
        if (!result?.ok) {
          throw new Error(result?.errorCode || "STORAGE_FAILED");
        }
        return;
      }
      return transact("savedItems", "readwrite", (store) => store.delete(id));
    }
  };

  const settings = {
    async get(key) {
      return transact("settings", "readonly", (store) => store.get(key));
    },
    async put(key, value) {
      return transact("settings", "readwrite", (store) => store.put({ key, value }));
    }
  };

  function createSavedItem(input, now = Date.now()) {
    const term = String(input.term || input.phrase || "").trim();
    const kind = input.kind === "phrase" ? "phrase" : "word";
    return {
      id: String(input.id || `${kind}:${input.sourceLanguage || "und"}:` +
        `${term.toLocaleLowerCase()}`),
      kind,
      term,
      translation: String(input.translation || ""),
      transliteration: String(input.transliteration || ""),
      context: String(input.context || ""),
      sourceLanguage: String(input.sourceLanguage || ""),
      targetLanguage: String(input.targetLanguage || ""),
      tags: Array.isArray(input.tags) ?
        input.tags.map(String).map((tag) => tag.trim()).filter(Boolean).slice(0, 50) : [],
      learningStatus: String(input.learningStatus || "new"),
      createdAt: Number(input.createdAt || now),
      updatedAt: now,
      dueAt: Number(input.dueAt || now),
      repetitions: Number(input.repetitions || 0),
      intervalDays: Number(input.intervalDays || 0),
      easeFactor: Number(input.easeFactor || 2.5)
    };
  }

  scope.LLStorage = {
    openDb,
    sm2,
    createSavedItem,
    words,
    savedItems,
    settings
  };
})(typeof globalThis === "object" ? globalThis : window);
