import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers";
import vm from "node:vm";

const pageSource = await readFile("src/minimal/page.js", "utf8");
const contentSource = await readFile("src/minimal/content.js", "utf8");
const nonce = "a".repeat(32);

function responseWithBody(body) {
  return {
    ok: true,
    status: 200,
    headers: {
      get(name) {
        return name === "content-length" ? String(body.length) : null;
      }
    },
    async text() {
      return body;
    }
  };
}

function pageHarness(options = {}) {
  const listeners = new Map();
  const intervals = new Map();
  const timers = new Map();
  const posted = [];
  const fetchCalls = [];
  const sourceBodies = [...(options.sourceBodies || ["ok"] )];
  let nextTimerId = 1;
  let currentVideoId = "video-1";
  let currentBaseUrl = "https://www.youtube.com/api/timedtext?v=video-1&sig=base";
  let baseUrls = options.baseUrls ? [...options.baseUrls] : null;
  let responseReadCount = 0;
  let responseReady = options.responseReady !== false;
  let captionModuleReady = options.captionModuleReady !== false;
  let activeTrackReady = options.activeTrackReady !== false;
  let inAd = Boolean(options.inAd);
  let performanceEntries = [];
  let player = makePlayer();
  let pendingSignal = null;

  function addListener(type, callback) {
    const values = listeners.get(type) || new Set();
    values.add(callback);
    listeners.set(type, values);
  }

  function removeListener(type, callback) {
    listeners.get(type)?.delete(callback);
  }

  function baseUrlForResponse() {
    if (!baseUrls?.length) {
      return currentBaseUrl;
    }
    const index = Math.min(responseReadCount, baseUrls.length - 1);
    responseReadCount += 1;
    return baseUrls[index];
  }

  function makePlayer() {
    return {
      getPlayerResponse() {
        const response = {
          videoDetails: { videoId: currentVideoId },
        };
        if (responseReady) {
          response.captions = {
            playerCaptionsTracklistRenderer: {
              captionTracks: [{
                vssId: "a.de",
                languageCode: "de",
                kind: "asr",
                name: { simpleText: "Deutsch" },
                baseUrl: baseUrlForResponse()
              }]
            }
          };
        }
        return response;
      },
      getOption(moduleName, optionName) {
        if (moduleName !== "captions" || !captionModuleReady) {
          return undefined;
        }
        if (optionName === "tracklist") {
          return [{ vss_id: "a.de", languageCode: "de" }];
        }
        if (optionName === "track" && activeTrackReady) {
          return { vss_id: "a.de", languageCode: "de" };
        }
        return undefined;
      },
      getAdState() {
        return inAd ? 0 : -1;
      }
    };
  }

  const documentRef = {
    currentScript: null,
    querySelector(selector) {
      return selector === "#movie_player" ? player : null;
    }
  };
  const windowRef = {
    location: {
      pathname: "/watch",
      href: "https://www.youtube.com/watch?v=video-1"
    },
    performance: {
      getEntriesByType() {
        return performanceEntries;
      }
    },
    addEventListener: addListener,
    removeEventListener: removeListener,
    postMessage(message) {
      posted.push(message);
    },
    setInterval(callback, delay) {
      const id = nextTimerId;
      nextTimerId += 1;
      intervals.set(id, { callback, delay });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    setTimeout(callback, delay) {
      const id = nextTimerId;
      nextTimerId += 1;
      timers.set(id, { callback, delay });
      if (delay < 1000) {
        Promise.resolve().then(() => {
          if (timers.delete(id)) {
            callback();
          }
        });
      }
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    LLMinimalYouTubeParser: {
      parseJson3(body) {
        if (body === "invalid") {
          throw new Error("invalid");
        }
        return [{ index: 0, startMs: 0, endMs: 1000, text: "cue" }];
      }
    }
  };

  async function fetchStub(url, init) {
    const parsed = new URL(url);
    fetchCalls.push({ url, signal: init.signal });
    if (options.pendingFirstSource &&
      !parsed.searchParams.has("tlang") && fetchCalls.length === 1) {
      pendingSignal = init.signal;
      return new Promise((resolve, reject) => {
        init.signal.addEventListener("abort", () =>
          reject(new Error("aborted")), { once: true });
      });
    }
    const body = parsed.searchParams.has("tlang") ? "target-ok" :
      (sourceBodies.length ? sourceBodies.shift() : "ok");
    return responseWithBody(body);
  }

  const context = vm.createContext({
    window: windowRef,
    document: documentRef,
    fetch: fetchStub,
    URL,
    AbortController,
    TextEncoder
  });

  function inject(instanceId) {
    documentRef.currentScript = {
      dataset: { llNonce: nonce, llInstanceId: instanceId }
    };
    vm.runInContext(pageSource, context);
  }

  function dispatchMessage(data) {
    for (const callback of listeners.get("message") || []) {
      callback({ source: windowRef, data });
    }
  }

  async function settle() {
    for (let count = 0; count < 12; count += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  async function poll() {
    for (const value of [...intervals.values()]) {
      value.callback();
    }
    await settle();
  }

  function replacePlayer(videoId, baseUrl) {
    currentVideoId = videoId;
    currentBaseUrl = baseUrl;
    baseUrls = null;
    responseReadCount = 0;
    player = makePlayer();
    windowRef.location.href = `https://www.youtube.com/watch?v=${videoId}`;
  }

  function setPot(value) {
    performanceEntries = value ? [{
      name: `https://www.youtube.com/api/timedtext?v=${currentVideoId}` +
        `&pot=${encodeURIComponent(value)}`
    }] : [];
  }

  return {
    dispatchMessage,
    fetchCalls,
    get pendingSignal() {
      return pendingSignal;
    },
    inject,
    intervals,
    poll,
    posted,
    replacePlayer,
    setActiveTrackReady(value) {
      activeTrackReady = value;
    },
    setCaptionModuleReady(value) {
      captionModuleReady = value;
    },
    setInAd(value) {
      inAd = value;
    },
    setPot,
    setResponseReady(value) {
      responseReady = value;
    },
    settle,
    windowRef
  };
}

test("a second Page injection disposes the first singleton", () => {
  const harness = pageHarness();
  harness.inject("1".repeat(32));
  const firstRuntime = harness.windowRef.__LINGUALAYER_MINIMAL_RUNTIME__;
  assert.deepEqual(Object.keys(firstRuntime).sort(), [
    "dispose", "instanceId", "version"
  ]);
  assert.equal(harness.intervals.size, 1);

  harness.inject("2".repeat(32));
  assert.notEqual(harness.windowRef.__LINGUALAYER_MINIMAL_RUNTIME__, firstRuntime);
  assert.equal(harness.intervals.size, 1);
  const ready = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-ready").at(-1);
  assert.equal(ready.instanceId, "2".repeat(32));
  assert.equal(ready.oldInstanceDisposed, true);
});

test("dispose clears the poller and aborts an active fetch", async () => {
  const harness = pageHarness({ pendingFirstSource: true });
  harness.inject("3".repeat(32));
  await harness.poll();
  assert.equal(harness.fetchCalls.length, 1);
  assert.equal(harness.pendingSignal.aborted, false);

  harness.windowRef.__LINGUALAYER_MINIMAL_RUNTIME__.dispose();
  await harness.settle();
  assert.equal(harness.intervals.size, 0);
  assert.equal(harness.pendingSignal.aborted, true);
});

test("READY is posted before polling or caption fetch", async () => {
  const harness = pageHarness();
  harness.inject("4".repeat(32));
  assert.equal(harness.fetchCalls.length, 0);
  assert.equal(harness.posted[0].type, "lingualayer-minimal-ready");
  assert.equal(harness.posted[0].pageReady, true);

  await harness.poll();
  assert.ok(harness.fetchCalls.length > 0);
});

test("an incomplete first snapshot waits for caption readiness", async () => {
  const harness = pageHarness({ captionModuleReady: false });
  harness.inject("8".repeat(32));
  await harness.poll();

  assert.equal(harness.fetchCalls.length, 0);
  const waiting = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state").at(-1);
  assert.equal(waiting.playerReady, true);
  assert.equal(waiting.responseVideoMatches, true);
  assert.equal(waiting.captionTrackCount, 1);

  harness.setCaptionModuleReady(true);
  await harness.poll();
  const ready = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state" &&
    message.sourceStatus === "ready").at(-1);
  assert.ok(ready);
  assert.ok(harness.fetchCalls.length > 0);
});

test("each EMPTY_BODY source attempt reads a fresh baseUrl", async () => {
  const baseUrls = ["poll", "one", "two", "three"].map((value) =>
    `https://www.youtube.com/api/timedtext?v=video-1&sig=${value}`);
  const harness = pageHarness({ baseUrls, sourceBodies: ["", "", ""] });
  harness.inject("5".repeat(32));
  await harness.poll();

  const sourceUrls = harness.fetchCalls.map(({ url }) => new URL(url))
    .filter((url) => !url.searchParams.has("tlang"));
  assert.deepEqual(sourceUrls.map((url) => url.searchParams.get("sig")), [
    "one", "two", "three"
  ]);
  const terminal = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state").at(-1);
  assert.equal(terminal.sourceStatus, "error");
  assert.equal(terminal.sourceErrorCode, "EMPTY_BODY");
  assert.equal(terminal.sourceAttempt, 3);
  assert.equal(terminal.sourceContextRefreshCount, 3);

  await harness.poll();
  assert.equal(harness.fetchCalls.length, 3);

  harness.replacePlayer(
    "video-1",
    "https://www.youtube.com/api/timedtext?v=video-1&sig=recovered"
  );
  await harness.poll();
  const recovered = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state" &&
    message.sourceStatus === "ready").at(-1);
  assert.ok(recovered);
  assert.ok(harness.fetchCalls.slice(3).every(({ url }) =>
    new URL(url).searchParams.get("sig") === "recovered"));
  const recoveredFetchCount = harness.fetchCalls.length;

  await harness.poll();
  assert.equal(harness.fetchCalls.length, recoveredFetchCount);
});

test("an empty first body can recover on the second fresh attempt", async () => {
  const baseUrls = ["poll", "first", "second"].map((value) =>
    `https://www.youtube.com/api/timedtext?v=video-1&sig=${value}`);
  const harness = pageHarness({ baseUrls, sourceBodies: ["", "source-ok"] });
  harness.inject("6".repeat(32));
  await harness.poll();

  const ready = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state" &&
    message.sourceStatus === "ready").at(-1);
  assert.ok(ready);
  assert.equal(ready.sourceAttempt, 2);
  assert.equal(ready.sourceContextRefreshCount, 2);
  assert.equal(ready.sourceErrorCode, "");
  assert.ok(ready.sourceBodyBytes > 0);
  assert.equal(ready.httpStatus, 200);
  assert.equal(ready.requestTransport, "fetch");
  assert.ok(harness.fetchCalls.some(({ url }) =>
    new URL(url).searchParams.get("tlang") === "en"));
  const dualReady = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state" &&
    message.targetStatus === "ready").at(-1);
  assert.ok(dualReady);
});

test("a delayed video-specific pot starts one bounded recovery cycle", async () => {
  const harness = pageHarness({
    sourceBodies: ["", "", "", "source-ok"]
  });
  harness.inject("9".repeat(32));
  await harness.poll();

  const terminal = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state").at(-1);
  assert.equal(terminal.sourceStatus, "error");
  assert.equal(terminal.sourceErrorCode, "EMPTY_BODY");
  assert.equal(harness.fetchCalls.filter(({ url }) =>
    !new URL(url).searchParams.has("tlang")).length, 3);

  harness.setPot("video-proof");
  await harness.poll();
  const sourceUrls = harness.fetchCalls.map(({ url }) => new URL(url))
    .filter((url) => !url.searchParams.has("tlang"));
  assert.equal(sourceUrls.length, 4);
  assert.equal(sourceUrls.at(-1).searchParams.get("pot"), "video-proof");
  const recovered = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state" &&
    message.sourceStatus === "ready").at(-1);
  assert.ok(recovered);
  assert.equal(recovered.potAvailable, true);

  const settledFetchCount = harness.fetchCalls.length;
  await harness.poll();
  assert.equal(harness.fetchCalls.length, settledFetchCount);
});

test("video and player replacement never reuse the old baseUrl", async () => {
  const harness = pageHarness({ pendingFirstSource: true });
  harness.inject("7".repeat(32));
  await harness.poll();
  const switchIndex = harness.fetchCalls.length;

  harness.replacePlayer(
    "video-2",
    "https://www.youtube.com/api/timedtext?v=video-2&sig=new-player"
  );
  await harness.poll();

  assert.equal(harness.fetchCalls[0].signal.aborted, true);
  const afterSwitch = harness.fetchCalls.slice(switchIndex)
    .map(({ url }) => new URL(url));
  assert.ok(afterSwitch.length >= 1);
  assert.ok(afterSwitch.every((url) =>
    url.searchParams.get("v") === "video-2" &&
    url.searchParams.get("sig") === "new-player"));
  const finalState = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state").at(-1);
  assert.equal(finalState.videoId, "video-2");
  assert.equal(finalState.sourceStatus, "ready");
  assert.equal(finalState.sourceErrorCode, "");
});

function contentHarness(options = {}) {
  const listeners = new Map();
  const posted = [];
  const scripts = [];
  let statusUpdates = 0;
  let randomSeed = 1;
  let toggleCount = 0;
  const clipboardWrites = [];
  const video = options.video || null;

  const ui = {
    destroy() {},
    ensureOverlay() { return false; },
    mount() {},
    renderCaption() { return false; },
    renderTranscript() {},
    setActive() {},
    setAutoPause() {},
    setPreferences() {},
    setSavedItems() {},
    setStatus() { statusUpdates += 1; },
    setTracks() {},
    setWordStatuses() {},
    showToast() {}
  };
  const windowRef = {
    top: null,
    addEventListener(type, callback) {
      const values = listeners.get(type) || new Set();
      values.add(callback);
      listeners.set(type, values);
    },
    removeEventListener(type, callback) {
      listeners.get(type)?.delete(callback);
    },
    postMessage(message) {
      posted.push(message);
    },
    requestAnimationFrame() { return 1; },
    cancelAnimationFrame() {},
    setTimeout,
    clearTimeout
  };
  windowRef.top = windowRef;
  const documentRef = {
    title: "Video - YouTube",
    documentElement: {
      classList: { toggle() {} },
      append(script) { scripts.push(script); }
    },
    querySelector(selector) {
      return selector.includes("video") ? video : null;
    },
    createElement() {
      const eventListeners = new Map();
      return {
        dataset: {},
        addEventListener(type, callback) {
          eventListeners.set(type, callback);
        },
        remove() {}
      };
    }
  };
  const settings = {
    targetLanguage: "en",
    subtitleSize: 24,
    targetSubtitleSize: 18,
    autoPause: false,
    panelWidth: 380,
    showSource: true,
    showTarget: true,
    nativeCaptionMode: "overlay",
    subtitleBackgroundOpacity: 86,
    highlightVocabulary: true
  };
  const context = vm.createContext({
    window: windowRef,
    location: { pathname: "/watch" },
    document: documentRef,
    crypto: {
      getRandomValues(values) {
        values.fill(randomSeed);
        randomSeed += 1;
        return values;
      }
    },
    browser: { runtime: { getURL: (value) => value } },
    LLMinimalYouTubeParser: {
      acceptsSnapshot: () => true,
      createDisplayCues: (cues) => cues.map((cue, index) => ({
        index,
        startMs: cue.startMs,
        endMs: cue.endMs,
        text: cue.text
      })),
      cueIndexAtTime: (cues, timeMs) => cues.findIndex((cue) =>
        timeMs >= cue.startMs && timeMs < cue.endMs),
      cueIndexAtOrBefore: (cues, timeMs) => {
        let index = -1;
        cues.forEach((cue, cueIndex) => {
          if (cue.startMs <= timeMs) {
            index = cueIndex;
          }
        });
        return index;
      },
      cueIndexForTimeAction: (cues, timeMs) => {
        let index = 0;
        cues.forEach((cue, cueIndex) => {
          if (cue.startMs <= timeMs) {
            index = cueIndex;
          }
        });
        return index;
      }
    },
    LLMinimalStorage: {
      normalizeSettings: (value) => ({ ...settings, ...value }),
      loadSettings: async () => settings,
      loadPhrases: async () => [],
      loadWordStatuses: async () => [],
      phraseId: () => "phrase",
      saveSettings: async () => settings,
      async togglePhrase() {
        toggleCount += 1;
        return { saved: true, items: [] };
      }
    },
    LLMinimalUI: {
      create: () => ui,
      pairDisplayCues: (cues) => cues.map((cue, index) => ({
        index,
        startMs: cue.startMs,
        endMs: cue.endMs,
        sourceText: cue.text,
        targetText: ""
      })),
      stepCaptionSize: (value) => value,
      syncNativeCaptionVisibility() {}
    },
    navigator: {
      clipboard: {
        async writeText(value) {
          clipboardWrites.push(value);
        }
      }
    },
    Blob,
    URL
  });
  vm.runInContext(contentSource, context);

  function dispatch(data) {
    for (const callback of listeners.get("message") || []) {
      callback({ source: windowRef, data });
    }
  }

  function dispatchKey(key, modifiers = {}) {
    let prevented = false;
    for (const callback of listeners.get("keydown") || []) {
      callback({
        key,
        defaultPrevented: false,
        repeat: false,
        ctrlKey: Boolean(modifiers.ctrlKey),
        metaKey: Boolean(modifiers.metaKey),
        altKey: false,
        shiftKey: false,
        composedPath: () => [],
        preventDefault() { prevented = true; },
        stopPropagation() {}
      });
    }
    return prevented;
  }

  async function settle() {
    await new Promise((resolve) => setImmediate(resolve));
  }

  return {
    dispatch,
    dispatchKey,
    instanceId: windowRef.__LINGUALAYER_MINIMAL_CONTENT_RUNTIME__.instanceId,
    nonce: scripts[0].dataset.llNonce,
    posted,
    settle,
    clipboardWrites,
    get toggleCount() { return toggleCount; },
    get statusUpdates() { return statusUpdates; }
  };
}

test("content ignores old instance responses and state before READY", () => {
  const harness = contentHarness();
  const state = {
    nonce: harness.nonce,
    type: "lingualayer-minimal-state",
    videoId: "video-1",
    generation: 1,
    tracks: [],
    sourceCues: [],
    targetCues: [],
    sourceStatus: "idle",
    targetStatus: "idle"
  };

  harness.dispatch({ ...state, instanceId: "f".repeat(32) });
  harness.dispatch({ ...state, instanceId: harness.instanceId });
  assert.equal(harness.statusUpdates, 0);
  assert.equal(harness.posted.length, 0);

  harness.dispatch({
    nonce: harness.nonce,
    instanceId: harness.instanceId,
    type: "lingualayer-minimal-ready"
  });
  assert.equal(harness.posted.length, 1);
  harness.dispatch({ ...state, instanceId: harness.instanceId });
  assert.equal(harness.statusUpdates, 1);
});

test("content shortcuts save and copy the live cue while leaving Space native",
  async () => {
    const video = { currentTime: 0.6 };
    const harness = contentHarness({ video });
    harness.dispatch({
      nonce: harness.nonce,
      instanceId: harness.instanceId,
      type: "lingualayer-minimal-ready"
    });
    harness.dispatch({
      nonce: harness.nonce,
      instanceId: harness.instanceId,
      type: "lingualayer-minimal-state",
      videoId: "video-1",
      generation: 1,
      tracks: [{ id: "a.de", language: "de", label: "Deutsch" }],
      selectedTrackId: "a.de",
      sourceCues: [{ startMs: 0, endMs: 1200, text: "Aktueller Satz" }],
      targetCues: [],
      sourceStatus: "ready",
      targetStatus: "idle",
      errorCode: ""
    });

    assert.equal(harness.dispatchKey("r"), true);
    await harness.settle();
    assert.equal(harness.toggleCount, 1);

    assert.equal(harness.dispatchKey("c", { ctrlKey: true }), true);
    await harness.settle();
    assert.deepEqual(harness.clipboardWrites, ["Aktueller Satz"]);
    assert.equal(harness.dispatchKey(" "), false);
  });
