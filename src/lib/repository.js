((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.LinguaLayerRepository = Object.freeze(api);
})(typeof globalThis === "object" ? globalThis : undefined, () => {
  "use strict";

  const DB_NAME = "lingualayer";
  const DB_VERSION = 1;
  const ITEM_STORE = "items";

  function open(factory = globalThis.indexedDB) {
    if (!factory?.open) return Promise.reject(new Error("IndexedDB unavailable"));
    return new Promise((resolve, reject) => {
      const request = factory.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(ITEM_STORE)) {
          const store = db.createObjectStore(ITEM_STORE, { keyPath: "id" });
          store.createIndex("type", "type", { unique: false });
          store.createIndex("dueAt", "review.dueAt", { unique: false });
        }
      };
      request.onerror = () => reject(request.error || new Error("IndexedDB open failed"));
      request.onsuccess = () => resolve(request.result);
    });
  }

  function transactionPromise(transaction, value) {
    return new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve(value);
      transaction.onerror = () => reject(transaction.error || new Error("IndexedDB transaction failed"));
      transaction.onabort = transaction.onerror;
    });
  }

  function put(db, value) {
    const transaction = db.transaction(ITEM_STORE, "readwrite");
    transaction.objectStore(ITEM_STORE).put(value);
    return transactionPromise(transaction, value);
  }

  function remove(db, id) {
    const transaction = db.transaction(ITEM_STORE, "readwrite");
    transaction.objectStore(ITEM_STORE).delete(id);
    return transactionPromise(transaction, true);
  }

  function clear(db) {
    const transaction = db.transaction(ITEM_STORE, "readwrite");
    transaction.objectStore(ITEM_STORE).clear();
    return transactionPromise(transaction, true);
  }

  function list(db) {
    return new Promise((resolve, reject) => {
      const request = db.transaction(ITEM_STORE, "readonly").objectStore(ITEM_STORE).getAll();
      request.onsuccess = () => resolve(request.result.slice(0, 10_000));
      request.onerror = () => reject(request.error || new Error("IndexedDB list failed"));
    });
  }

  async function replaceAll(db, values) {
    if (!Array.isArray(values) || values.length > 10_000) throw new Error("Invalid import");
    const transaction = db.transaction(ITEM_STORE, "readwrite");
    const store = transaction.objectStore(ITEM_STORE);
    store.clear();
    for (const value of values) store.put(value);
    return transactionPromise(transaction, values.length);
  }

  return {
    DB_NAME,
    DB_VERSION,
    ITEM_STORE,
    open,
    put,
    remove,
    clear,
    list,
    replaceAll
  };
});
