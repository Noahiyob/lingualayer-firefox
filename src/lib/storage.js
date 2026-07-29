(function (scope) {
  "use strict";

  const DB_NAME = "lingualayer";
  const DB_VERSION = 1;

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

  scope.LLStorage = { openDb, sm2, words };
})(typeof globalThis === "object" ? globalThis : window);
