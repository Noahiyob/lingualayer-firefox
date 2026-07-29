import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const captionSource = await readFile("src/lib/caption-fetch.js", "utf8");
const backgroundSource = await readFile("src/background.js", "utf8");

function loadBackground(fetchImpl) {
  let listener = null;
  const stored = {};
  const browser = {
    runtime: {
      onMessage: {
        addListener(value) {
          listener = value;
        }
      }
    },
    downloads: {
      download: async () => 1
    },
    storage: {
      local: {
        async get(defaults) {
          return { ...defaults, ...stored };
        },
        async set(values) {
          Object.assign(stored, values);
        }
      }
    }
  };
  const context = vm.createContext({
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    encodeURIComponent,
    fetch: fetchImpl,
    browser,
    globalThis: {}
  });
  context.globalThis = context;
  context.browser = browser;
  vm.runInContext(captionSource, context);
  vm.runInContext(backgroundSource, context);
  listener.stored = stored;
  return listener;
}

const captionUrl = "https://www.youtube.com/api/timedtext?v=video&lang=de&fmt=json3";

test("background caption fallback preserves exact HTTP error categories", async () => {
  for (const [status, code] of [[403, "HTTP_403"], [429, "HTTP_429"], [500, "HTTP_OTHER"]]) {
    const listener = loadBackground(async () => ({
      ok: false,
      status,
      headers: { get: () => null }
    }));
    const result = await listener({ type: "fetch-caption", url: captionUrl });
    assert.equal(result.ok, false);
    assert.equal(result.httpStatus, status);
    assert.equal(result.errorCode, code);
    assert.equal(result.fallbackStatus, "failed");
  }
});

test("background caption fallback distinguishes empty, oversized and successful bodies", async () => {
  const empty = loadBackground(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "0" },
    text: async () => ""
  }));
  assert.equal((await empty({
    type: "fetch-caption",
    url: captionUrl
  })).errorCode, "EMPTY_BODY");

  const oversized = loadBackground(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "9000000" },
    text: async () => {
      throw new Error("body must not be read");
    }
  }));
  assert.equal((await oversized({
    type: "fetch-caption",
    url: captionUrl
  })).errorCode, "RESPONSE_TOO_LARGE");

  const success = loadBackground(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => "{\"events\":[]}"
  }));
  const result = await success({ type: "fetch-caption", url: captionUrl });
  assert.equal(result.ok, true);
  assert.equal(result.fallbackStatus, "success");
  assert.equal(result.text, "{\"events\":[]}");
  assert.ok(result.bodyBytes > 0);
});

test("background refuses arbitrary fallback URLs before network access", async () => {
  let called = false;
  const listener = loadBackground(async () => {
    called = true;
    throw new Error("must not run");
  });
  const result = await listener({
    type: "fetch-caption",
    url: "https://example.com/api/timedtext"
  });
  assert.equal(result.errorCode, "URL_REJECTED");
  assert.equal(called, false);
});

test("background fetches the exact fully built URL without reconstructing it", async () => {
  let received = "";
  const exact = `${captionUrl}&tlang=en&c=WEB&pot=opaque`;
  const listener = loadBackground(async (url) => {
    received = url;
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => "{\"events\":[{\"tStartMs\":0,\"dDurationMs\":1000,\"segs\":[{\"utf8\":\"Hi\"}]}]}"
    };
  });
  const result = await listener({ type: "fetch-caption", url: exact });
  assert.equal(result.ok, true);
  assert.equal(received, exact);
});

test("provider response and rate limits remain differentiated", async () => {
  const success = loadBackground(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => JSON.stringify([[["Hello", "Hallo"]]])
  }));
  const translated = await success({
    type: "translate",
    provider: "google",
    text: "Hallo",
    source: "de",
    target: "en"
  });
  assert.equal(translated.ok, true);
  assert.equal(translated.translation, "Hello");

  const limited = loadBackground(async () => ({
    ok: false,
    status: 429,
    headers: { get: () => null }
  }));
  const rejected = await limited({
    type: "translate",
    provider: "google",
    text: "Hallo",
    source: "de",
    target: "en"
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.errorCode, "PROVIDER_HTTP_429");
});

test("saved items are shared through serialized background storage operations", async () => {
  const listener = loadBackground(async () => {
    throw new Error("network must not run");
  });
  const item = {
    id: "word:de:hallo",
    kind: "word",
    term: "Hallo",
    translation: "Hello",
    context: "Hallo Welt",
    sourceLanguage: "de",
    targetLanguage: "en",
    tags: ["greeting"],
    learningStatus: "learning"
  };
  assert.equal((await listener({
    type: "saved-items-put",
    item
  })).ok, true);
  const all = await listener({ type: "saved-items-all" });
  assert.equal(all.items.length, 1);
  assert.equal(all.items[0].term, "Hallo");
  assert.deepEqual(JSON.parse(JSON.stringify(all.items[0].tags)), ["greeting"]);
  assert.equal((await listener({
    type: "saved-items-remove",
    id: item.id
  })).ok, true);
  assert.equal((await listener({ type: "saved-items-all" })).items.length, 0);
});
