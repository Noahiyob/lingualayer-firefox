import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers";
import vm from "node:vm";

const pageSource = await readFile("src/minimal/page.js", "utf8");
const contentSource = await readFile("src/minimal/content.js", "utf8");
const manifest = JSON.parse(await readFile("src/manifest.json", "utf8"));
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

function responseWithStatus(status, retryAfter = null) {
  return {
    ok: false,
    status,
    headers: {
      get(name) {
        return name.toLocaleLowerCase() === "retry-after" ? retryAfter : null;
      }
    },
    async text() {
      return "";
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
  let mainVideo = makeMainVideo();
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
      classList: {
        contains(name) {
          return inAd && ["ad-showing", "ad-interrupting"].includes(name);
        }
      },
      closest() { return null; },
      contains(node) { return node === mainVideo; },
      querySelector(selector) {
        return selector.includes("video") ? mainVideo : null;
      },
      querySelectorAll() { return []; },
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

  function makeMainVideo() {
    return {
      closest() { return null; }
    };
  }

  const documentRef = {
    currentScript: null,
    addEventListener: addListener,
    removeEventListener: removeListener,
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
        return [{ index: 0, startMs: 0, endMs: 1000, text: body }];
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
    if (options.fetchHandler) {
      const response = options.fetchHandler({
        url,
        init,
        parsed,
        responseWithBody,
        responseWithStatus
      });
      if (response !== undefined) {
        return response;
      }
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

  async function poll(times = 3) {
    for (let count = 0; count < times; count += 1) {
      for (const value of [...intervals.values()]) {
        value.callback();
      }
      await settle();
    }
  }

  async function dispatchEvent(type) {
    for (const callback of [...(listeners.get(type) || [])]) {
      callback({ type });
    }
    await settle();
  }

  async function runTimer(delay) {
    const entry = [...timers.entries()].find(([, value]) =>
      delay === undefined || value.delay === delay);
    if (!entry) {
      return false;
    }
    const [id, value] = entry;
    timers.delete(id);
    value.callback();
    await settle();
    return true;
  }

  function replacePlayer(videoId, baseUrl) {
    currentVideoId = videoId;
    currentBaseUrl = baseUrl;
    baseUrls = null;
    responseReadCount = 0;
    mainVideo = makeMainVideo();
    player = makePlayer();
    windowRef.location.href = `https://www.youtube.com/watch?v=${videoId}`;
  }

  function setPot(value) {
    performanceEntries = value ? [{
      name: `https://www.youtube.com/api/timedtext?v=${currentVideoId}` +
        `&pot=${encodeURIComponent(value)}`
    }] : [];
  }

  function setRoute(pathname, href) {
    windowRef.location.pathname = pathname;
    windowRef.location.href = href;
  }

  function setBaseUrl(value) {
    currentBaseUrl = value;
    baseUrls = null;
  }

  return {
    dispatchEvent,
    dispatchMessage,
    fetchCalls,
    get pendingSignal() {
      return pendingSignal;
    },
    inject,
    intervals,
    poll,
    pollOnce() { return poll(1); },
    posted,
    replacePlayer,
    runTimer,
    setActiveTrackReady(value) {
      activeTrackReady = value;
    },
    setBaseUrl,
    setCaptionModuleReady(value) {
      captionModuleReady = value;
    },
    setInAd(value) {
      inAd = value;
    },
    setPot,
    setRoute,
    setResponseReady(value) {
      responseReady = value;
    },
    settle,
    timers,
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

test("a pre-roll blocks jobs until three stable ad-free polls", async () => {
  const harness = pageHarness({ inAd: true });
  harness.inject("aa".repeat(16));
  await harness.pollOnce();
  await harness.pollOnce();
  assert.equal(harness.fetchCalls.length, 0);
  const blocked = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state").at(-1);
  assert.equal(blocked.playbackState, "ad-blocked");
  assert.equal(blocked.adBlocked, true);

  harness.setInAd(false);
  await harness.pollOnce();
  assert.equal(harness.fetchCalls.length, 0);
  assert.equal(harness.posted.at(-1).stablePollCount, 1);
  await harness.pollOnce();
  assert.equal(harness.fetchCalls.length, 0);
  await harness.pollOnce();
  assert.ok(harness.fetchCalls.length > 0);
  assert.equal(harness.posted.at(-1).playbackState, "main-ready");
});

test("two ads separated by a short gap remain one blocked ad pod", async () => {
  const harness = pageHarness({ inAd: true });
  harness.inject("ab".repeat(16));
  await harness.pollOnce();
  const firstEpoch = harness.posted.at(-1).adEpoch;

  harness.setInAd(false);
  await harness.pollOnce();
  assert.equal(harness.posted.at(-1).playbackState, "main-stabilizing");
  assert.equal(harness.posted.at(-1).adBlocked, true);
  harness.setInAd(true);
  await harness.pollOnce();
  assert.equal(harness.posted.at(-1).playbackState, "ad-blocked");
  assert.equal(harness.posted.at(-1).adEpoch, firstEpoch + 1);
  assert.equal(harness.fetchCalls.length, 0);

  harness.setInAd(false);
  await harness.pollOnce();
  await harness.pollOnce();
  assert.equal(harness.fetchCalls.length, 0);
  await harness.pollOnce();
  assert.ok(harness.fetchCalls.length > 0);
});

test("an ad signal resets an in-progress main stabilization", async () => {
  const harness = pageHarness();
  harness.inject("ac".repeat(16));
  await harness.pollOnce();
  assert.equal(harness.posted.at(-1).stablePollCount, 1);

  harness.setInAd(true);
  await harness.pollOnce();
  harness.setInAd(false);
  await harness.pollOnce();
  await harness.pollOnce();
  assert.equal(harness.fetchCalls.length, 0);
  assert.equal(harness.posted.at(-1).stablePollCount, 2);
  await harness.pollOnce();
  assert.ok(harness.fetchCalls.length > 0);
});

test("ad start aborts a source request without exposing EMPTY_BODY", async () => {
  let resolveSource;
  let sourceSignal;
  const harness = pageHarness({
    fetchHandler({ parsed, init, responseWithBody: bodyResponse }) {
      if (parsed.searchParams.has("tlang")) {
        return bodyResponse("target-ok");
      }
      sourceSignal = init.signal;
      return new Promise((resolve) => {
        resolveSource = () => resolve(bodyResponse(""));
      });
    }
  });
  harness.inject("ad".repeat(16));
  await harness.poll();
  assert.equal(sourceSignal.aborted, false);

  harness.setInAd(true);
  await harness.pollOnce();
  assert.equal(sourceSignal.aborted, true);
  resolveSource();
  await harness.settle();
  const blocked = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state").at(-1);
  assert.equal(blocked.playbackState, "ad-blocked");
  assert.equal(blocked.sourceStatus, "idle");
  assert.notEqual(blocked.sourceErrorCode, "EMPTY_BODY");
});

test("ad start aborts target while retaining ready source cues", async () => {
  let targetSignal;
  const harness = pageHarness({
    fetchHandler({ parsed, init, responseWithBody: bodyResponse }) {
      if (!parsed.searchParams.has("tlang")) {
        return bodyResponse("source-ready");
      }
      targetSignal = init.signal;
      return new Promise((resolve, reject) => {
        init.signal.addEventListener("abort", () =>
          reject(new Error("aborted")), { once: true });
      });
    }
  });
  harness.inject("ae".repeat(16));
  await harness.poll();
  assert.equal(targetSignal.aborted, false);

  harness.setInAd(true);
  await harness.pollOnce();
  await harness.settle();
  const blocked = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state").at(-1);
  assert.equal(targetSignal.aborted, true);
  assert.equal(blocked.sourceStatus, "ready");
  assert.equal(blocked.sourceCues[0].text, "source-ready");
  assert.equal(blocked.targetStatus, "idle");
});

test("each EMPTY_BODY source attempt reads a fresh baseUrl", async () => {
  const baseUrls = Array.from({ length: 40 }, (_, index) =>
    `https://www.youtube.com/api/timedtext?v=video-1&sig=revision-${index}`);
  const harness = pageHarness({ baseUrls, sourceBodies: ["", "", ""] });
  harness.inject("5".repeat(32));
  await harness.poll();

  const sourceUrls = harness.fetchCalls.map(({ url }) => new URL(url))
    .filter((url) => !url.searchParams.has("tlang"));
  const sourceSignatures = sourceUrls.map((url) =>
    url.searchParams.get("sig"));
  assert.equal(sourceSignatures.length, 3);
  assert.equal(new Set(sourceSignatures).size, 3);
  const terminal = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state").at(-1);
  assert.equal(terminal.sourceStatus, "error");
  assert.equal(terminal.sourceErrorCode, "EMPTY_BODY");
  assert.equal(terminal.sourceAttempt, 3);
  assert.equal(terminal.sourceContextRefreshCount, 3);

  harness.setBaseUrl(
    `https://www.youtube.com/api/timedtext?v=video-1&sig=${sourceSignatures.at(-1)}`
  );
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

test("a new video without caption tracks clears the previous cues immediately",
  async () => {
    const harness = pageHarness();
    harness.inject("b".repeat(32));
    await harness.poll();
    const previous = harness.posted.filter((message) =>
      message.type === "lingualayer-minimal-state" &&
      message.sourceStatus === "ready").at(-1);
    assert.equal(previous.videoId, "video-1");
    assert.ok(previous.sourceCues.length > 0);

    harness.setResponseReady(false);
    harness.replacePlayer(
      "video-2",
      "https://www.youtube.com/api/timedtext?v=video-2&sig=no-captions"
    );
    await harness.poll();

    const cleared = harness.posted.filter((message) =>
      message.type === "lingualayer-minimal-state").at(-1);
    assert.equal(cleared.videoId, "video-2");
    assert.equal(cleared.generation, previous.generation + 1);
    assert.equal(cleared.sourceCues.length, 0);
    assert.equal(cleared.targetCues.length, 0);
    assert.equal(cleared.sourceStatus, "idle");
  });

test("a video switch with pre-roll waits for the complete ad pod", async () => {
  const harness = pageHarness();
  harness.inject("af".repeat(16));
  await harness.poll();
  const previousFetchCount = harness.fetchCalls.length;

  harness.setInAd(true);
  harness.replacePlayer(
    "video-2",
    "https://www.youtube.com/api/timedtext?v=video-2&sig=fresh"
  );
  await harness.pollOnce();
  const blocked = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state").at(-1);
  assert.equal(blocked.videoId, "video-2");
  assert.equal(blocked.playbackState, "ad-blocked");
  assert.equal(blocked.sourceCues.length, 0);
  assert.equal(harness.fetchCalls.length, previousFetchCount);

  harness.setInAd(false);
  await harness.pollOnce();
  await harness.pollOnce();
  assert.equal(harness.fetchCalls.length, previousFetchCount);
  await harness.pollOnce();
  assert.ok(harness.fetchCalls.length > previousFetchCount);
});

test("a stable video without caption tracks reports NO_CAPTIONS", async () => {
  const harness = pageHarness({ responseReady: false });
  harness.inject("b0".repeat(16));
  await harness.poll(6);

  const terminal = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state").at(-1);
  assert.equal(harness.fetchCalls.length, 0);
  assert.equal(terminal.sourceStatus, "error");
  assert.equal(terminal.sourceErrorCode, "NO_CAPTIONS");
  assert.equal(terminal.errorCode, "NO_CAPTIONS");
});

test("leaving Watch resets Page cues before the coordinator disposes it",
  async () => {
    const harness = pageHarness();
    harness.inject("1a".repeat(16));
    await harness.poll();
    const ready = harness.posted.filter((message) =>
      message.type === "lingualayer-minimal-state" &&
      message.sourceStatus === "ready").at(-1);

    harness.setRoute(
      "/results",
      "https://www.youtube.com/results?search_query=test"
    );
    await harness.dispatchEvent("yt-navigate-start");
    const cleared = harness.posted.filter((message) =>
      message.type === "lingualayer-minimal-state").at(-1);
    assert.equal(cleared.videoId, "");
    assert.equal(cleared.generation, ready.generation + 1);
    assert.equal(cleared.sourceCues.length, 0);
    assert.equal(cleared.targetCues.length, 0);
  });

test("ads preserve completed cues and ad end does not refetch", async () => {
  const harness = pageHarness();
  harness.inject("c".repeat(32));
  await harness.poll();
  const settledFetchCount = harness.fetchCalls.length;

  harness.setInAd(true);
  await harness.poll();
  const adState = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state").at(-1);
  assert.equal(adState.isAd, true);
  assert.ok(adState.sourceCues.length > 0);

  harness.setInAd(false);
  await harness.poll();
  const resumed = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state").at(-1);
  assert.equal(resumed.isAd, false);
  assert.ok(resumed.sourceCues.length > 0);
  assert.equal(harness.fetchCalls.length, settledFetchCount);
});

test("a late old-language response cannot overwrite the new target", async () => {
  let resolveEnglish;
  const targetLanguages = [];
  const harness = pageHarness({
    fetchHandler({ parsed, responseWithBody: bodyResponse }) {
      const language = parsed.searchParams.get("tlang");
      if (!language) {
        return bodyResponse("source-de");
      }
      targetLanguages.push(language);
      if (language === "en") {
        return new Promise((resolve) => {
          resolveEnglish = () => resolve(bodyResponse("late-English"));
        });
      }
      return bodyResponse(`target-${language}`);
    }
  });
  const instanceId = "d".repeat(32);
  harness.inject(instanceId);
  await harness.poll();
  assert.deepEqual(targetLanguages, ["en"]);

  harness.dispatchMessage({
    nonce,
    instanceId,
    type: "lingualayer-minimal-command",
    targetLanguage: "fr"
  });
  await harness.settle();
  resolveEnglish();
  await harness.settle();

  const finalState = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state" &&
    message.targetStatus === "ready").at(-1);
  assert.deepEqual(targetLanguages, ["en", "fr"]);
  assert.equal(finalState.targetCues[0].text, "target-fr");
  assert.equal(finalState.sourceCues[0].text, "source-de");
});

test("HTTP 429 target retries honor backoff without parallel jobs", async () => {
  let targetAttempt = 0;
  const harness = pageHarness({
    fetchHandler({ parsed, responseWithBody: bodyResponse,
      responseWithStatus: statusResponse }) {
      if (!parsed.searchParams.has("tlang")) {
        return bodyResponse("source-ok");
      }
      targetAttempt += 1;
      if (targetAttempt === 1) {
        return statusResponse(429, "2");
      }
      if (targetAttempt === 2) {
        return statusResponse(429);
      }
      return bodyResponse("target-ok");
    }
  });
  harness.inject("e".repeat(32));
  await harness.poll();
  assert.equal(targetAttempt, 1);
  assert.ok([...harness.timers.values()].some(({ delay }) => delay === 2000));

  await harness.poll();
  assert.equal(targetAttempt, 1);
  assert.equal(await harness.runTimer(2000), true);
  assert.equal(targetAttempt, 2);
  assert.ok([...harness.timers.values()].some(({ delay }) => delay === 3000));

  await harness.poll();
  assert.equal(targetAttempt, 2);
  assert.equal(await harness.runTimer(3000), true);
  assert.equal(targetAttempt, 3);
  const ready = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state" &&
    message.targetStatus === "ready").at(-1);
  assert.ok(ready);
});

test("target Retry-After values longer than 60 seconds are honored", async () => {
  let targetAttempt = 0;
  const harness = pageHarness({
    fetchHandler({ parsed, responseWithBody: bodyResponse,
      responseWithStatus: statusResponse }) {
      if (!parsed.searchParams.has("tlang")) {
        return bodyResponse("source-ok");
      }
      targetAttempt += 1;
      return targetAttempt === 1 ? statusResponse(429, "90") :
        bodyResponse("target-after-wait");
    }
  });
  harness.inject("e1".repeat(16));
  await harness.poll();

  assert.equal(targetAttempt, 1);
  assert.ok([...harness.timers.values()].some(({ delay }) => delay === 90_000));
  await harness.poll();
  assert.equal(targetAttempt, 1);

  assert.equal(await harness.runTimer(90_000), true);
  assert.equal(targetAttempt, 2);
  const ready = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state" &&
    message.targetStatus === "ready").at(-1);
  assert.equal(ready.targetCues[0].text, "target-after-wait");
});

test("exhausted target 429 attempts recover once without a reload", async () => {
  let targetAttempt = 0;
  const harness = pageHarness({
    fetchHandler({ parsed, responseWithBody: bodyResponse,
      responseWithStatus: statusResponse }) {
      if (!parsed.searchParams.has("tlang")) {
        return bodyResponse("source-stays-ready");
      }
      targetAttempt += 1;
      return targetAttempt <= 3 ? statusResponse(429) :
        bodyResponse("target-recovered");
    }
  });
  harness.inject("e2".repeat(16));
  await harness.poll();
  assert.equal(await harness.runTimer(1000), true);
  assert.equal(await harness.runTimer(3000), true);

  const pending = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state").at(-1);
  assert.equal(targetAttempt, 3);
  assert.equal(pending.sourceStatus, "ready");
  assert.equal(pending.sourceCues[0].text, "source-stays-ready");
  assert.equal(pending.targetStatus, "loading");
  assert.equal(pending.errorCode, "TARGET_RETRY_PENDING");
  assert.ok([...harness.timers.values()].some(({ delay }) => delay === 45_000));
  assert.equal(harness.posted.some((message) =>
    message.targetStatus === "error" && message.errorCode === "HTTP_429"), false);

  await harness.poll(4);
  assert.equal(targetAttempt, 3);
  assert.equal([...harness.timers.values()].filter(({ delay }) =>
    delay === 45_000).length, 1);

  assert.equal(await harness.runTimer(45_000), true);
  assert.equal(targetAttempt, 4);
  const ready = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state" &&
    message.targetStatus === "ready").at(-1);
  assert.equal(ready.sourceCues[0].text, "source-stays-ready");
  assert.equal(ready.targetCues[0].text, "target-recovered");
  assert.equal(ready.errorCode, "");
});

test("target language changes cancel the previous recovery timer", async () => {
  const targetLanguages = [];
  const harness = pageHarness({
    fetchHandler({ parsed, responseWithBody: bodyResponse,
      responseWithStatus: statusResponse }) {
      const language = parsed.searchParams.get("tlang");
      if (!language) {
        return bodyResponse("source-ok");
      }
      targetLanguages.push(language);
      return language === "en" ? statusResponse(429) :
        bodyResponse(`target-${language}`);
    }
  });
  const instanceId = "e3".repeat(16);
  harness.inject(instanceId);
  await harness.poll();
  assert.equal(await harness.runTimer(1000), true);
  assert.equal(await harness.runTimer(3000), true);
  const oldTimer = [...harness.timers.entries()].find(([, value]) =>
    value.delay === 45_000);
  assert.ok(oldTimer);

  harness.dispatchMessage({
    nonce,
    instanceId,
    type: "lingualayer-minimal-command",
    targetLanguage: "fr"
  });
  await harness.settle();
  assert.equal(harness.timers.has(oldTimer[0]), false);
  oldTimer[1].callback();
  await harness.settle();

  assert.deepEqual(targetLanguages, ["en", "en", "en", "fr"]);
  const ready = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state" &&
    message.targetStatus === "ready").at(-1);
  assert.equal(ready.targetCues[0].text, "target-fr");
});

test("a failed delayed target recovery is not scheduled twice", async () => {
  let targetAttempt = 0;
  const harness = pageHarness({
    fetchHandler({ parsed, responseWithBody: bodyResponse,
      responseWithStatus: statusResponse }) {
      if (!parsed.searchParams.has("tlang")) {
        return bodyResponse("source-ok");
      }
      targetAttempt += 1;
      return statusResponse(429);
    }
  });
  harness.inject("e4".repeat(16));
  await harness.poll();
  assert.equal(await harness.runTimer(1000), true);
  assert.equal(await harness.runTimer(3000), true);
  assert.equal(await harness.runTimer(45_000), true);
  assert.equal(await harness.runTimer(1000), true);
  assert.equal(await harness.runTimer(3000), true);

  assert.equal(targetAttempt, 6);
  assert.equal([...harness.timers.values()].some(({ delay }) =>
    delay === 45_000), false);
  const terminal = harness.posted.filter((message) =>
    message.type === "lingualayer-minimal-state").at(-1);
  assert.equal(terminal.sourceStatus, "ready");
  assert.equal(terminal.targetStatus, "error");
  assert.equal(terminal.errorCode, "HTTP_429");
  await harness.poll(4);
  assert.equal(targetAttempt, 6);
});

test("a new pot after a successful job does not refetch", async () => {
  const harness = pageHarness();
  harness.inject("f".repeat(32));
  await harness.poll();
  const settledFetchCount = harness.fetchCalls.length;

  harness.setPot("later-proof");
  await harness.poll();
  assert.equal(harness.fetchCalls.length, settledFetchCount);
});

function contentHarness(options = {}) {
  const listeners = new Map();
  const posted = [];
  const scripts = [];
  let statusUpdates = 0;
  let randomSeed = 1;
  let toggleCount = 0;
  let mountCount = 0;
  let destroyCount = 0;
  let activeIndex = -1;
  let frameCallback = null;
  let nextTimerId = 1;
  const clipboardWrites = [];
  const captionRenders = [];
  const transcriptRenders = [];
  const cueTimeLookups = [];
  let video = options.video || null;
  const locationRef = {
    pathname: options.pathname || "/watch",
    href: options.href || "https://www.youtube.com/watch?v=video-1"
  };
  const timeouts = new Map();
  const moviePlayer = {
    classList: { contains() { return false; } },
    closest() { return null; },
    contains(node) { return node === video; },
    querySelector(selector) {
      return selector.includes("video") ? video : null;
    }
  };

  function addListener(type, callback) {
    const values = listeners.get(type) || new Set();
    values.add(callback);
    listeners.set(type, values);
  }

  function removeListener(type, callback) {
    listeners.get(type)?.delete(callback);
  }

  const ui = {
    destroy() { destroyCount += 1; },
    ensureOverlay() { return false; },
    mount() { mountCount += 1; },
    renderCaption(cue, visible) {
      captionRenders.push({ cue, visible });
      return Boolean(cue && visible);
    },
    renderTranscript(cues) { transcriptRenders.push(cues); },
    setActive(index) { activeIndex = index; },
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
    location: locationRef,
    addEventListener: addListener,
    removeEventListener: removeListener,
    postMessage(message) {
      posted.push(message);
    },
    requestAnimationFrame(callback) {
      frameCallback = callback;
      return 1;
    },
    cancelAnimationFrame() { frameCallback = null; },
    setTimeout(callback, delay) {
      const id = nextTimerId;
      nextTimerId += 1;
      timeouts.set(id, { callback, delay });
      if (delay === 0) {
        Promise.resolve().then(() => {
          if (timeouts.delete(id)) {
            callback();
          }
        });
      }
      return id;
    },
    clearTimeout(id) { timeouts.delete(id); }
  };
  windowRef.top = windowRef;
  const documentRef = {
    title: "Video - YouTube",
    addEventListener: addListener,
    removeEventListener: removeListener,
    documentElement: {
      classList: { toggle() {} },
      append(script) { scripts.push(script); }
    },
    querySelector(selector) {
      if (selector === "#movie_player") {
        return moviePlayer;
      }
      if (selector === ".ytp-subtitles-button") {
        return {
          getAttribute(name) {
            return name === "aria-pressed" && options.ccEnabled !== false ?
              "true" : "false";
          }
        };
      }
      return null;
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
    location: locationRef,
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
      cueIndexAtTime(cues, timeMs) {
        cueTimeLookups.push(timeMs);
        return cues.findIndex((cue) =>
          timeMs >= cue.startMs && timeMs < cue.endMs);
      },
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
    for (let count = 0; count < 3; count += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  async function navigate(pathname, href) {
    locationRef.pathname = pathname;
    locationRef.href = href;
    for (const callback of [...(listeners.get("yt-navigate-start") || [])]) {
      callback({ type: "yt-navigate-start" });
    }
    for (const callback of [...(listeners.get("yt-navigate-finish") || [])]) {
      callback({ type: "yt-navigate-finish" });
    }
    await settle();
  }

  function runFrame() {
    const callback = frameCallback;
    frameCallback = null;
    callback?.();
  }

  return {
    dispatch,
    dispatchKey,
    instanceId: windowRef.__LINGUALAYER_MINIMAL_CONTENT_RUNTIME__.instanceId,
    navigate,
    posted,
    runFrame,
    settle,
    scripts,
    clipboardWrites,
    captionRenders,
    cueTimeLookups,
    transcriptRenders,
    get activeIndex() { return activeIndex; },
    get destroyCount() { return destroyCount; },
    get mountCount() { return mountCount; },
    get nonce() { return scripts.at(-1)?.dataset.llNonce || ""; },
    get toggleCount() { return toggleCount; },
    get statusUpdates() { return statusUpdates; }
  };
}

test("manifest loads the inactive coordinator on all YouTube SPA routes", () => {
  assert.deepEqual(manifest.content_scripts[0].matches, [
    "https://www.youtube.com/*",
    "https://m.youtube.com/*"
  ]);
});

test("YouTube home SPA navigation starts one Watch runtime", async () => {
  const harness = contentHarness({
    pathname: "/",
    href: "https://www.youtube.com/"
  });
  assert.equal(harness.mountCount, 0);
  assert.equal(harness.scripts.length, 0);

  await harness.navigate(
    "/watch",
    "https://www.youtube.com/watch?v=video-1"
  );
  assert.equal(harness.mountCount, 1);
  assert.equal(harness.scripts.length, 1);

  await harness.navigate(
    "/watch",
    "https://www.youtube.com/watch?v=video-1"
  );
  assert.equal(harness.mountCount, 1);
});

test("leaving Watch through SPA destroys UI and its Page runtime", async () => {
  const harness = contentHarness();
  assert.equal(harness.mountCount, 1);

  await harness.navigate(
    "/results",
    "https://www.youtube.com/results?search_query=test"
  );
  assert.equal(harness.destroyCount, 1);
  assert.ok(harness.posted.some((message) =>
    message.type === "lingualayer-minimal-command" &&
    message.dispose === true));

  await harness.navigate(
    "/watch",
    "https://www.youtube.com/watch?v=video-2"
  );
  assert.equal(harness.mountCount, 2);
});

test("ad currentTime never selects or operates on main-video cues", async () => {
  const video = {
    currentTime: 0.5,
    pause() {},
    play() { return Promise.resolve(); }
  };
  const harness = contentHarness({ video });
  const state = {
    nonce: harness.nonce,
    instanceId: harness.instanceId,
    type: "lingualayer-minimal-state",
    videoId: "video-1",
    generation: 1,
    tracks: [{ id: "a.de", language: "de", label: "Deutsch" }],
    selectedTrackId: "a.de",
    sourceCues: [{ startMs: 0, endMs: 1200, text: "Hauptvideo" }],
    targetCues: [],
    sourceStatus: "ready",
    targetStatus: "idle",
    errorCode: ""
  };
  harness.dispatch({
    nonce: harness.nonce,
    instanceId: harness.instanceId,
    type: "lingualayer-minimal-ready"
  });
  harness.dispatch({
    ...state,
    isAd: false,
    adBlocked: false,
    playbackState: "main-ready"
  });
  harness.runFrame();
  assert.equal(harness.activeIndex, 0);

  harness.dispatch({
    ...state,
    isAd: true,
    adBlocked: true,
    playbackState: "ad-blocked"
  });
  const lookupsBeforeAdFrame = harness.cueTimeLookups.length;
  video.currentTime = 45;
  harness.runFrame();
  assert.equal(harness.cueTimeLookups.length, lookupsBeforeAdFrame);
  assert.equal(harness.activeIndex, -1);
  for (const key of ["a", "s", "d", "r"]) {
    assert.equal(harness.dispatchKey(key), false);
  }
  assert.equal(harness.toggleCount, 0);

  harness.dispatch({
    ...state,
    isAd: false,
    adBlocked: true,
    playbackState: "main-stabilizing"
  });
  const lookupsDuringGap = harness.cueTimeLookups.length;
  video.currentTime = 0;
  harness.runFrame();
  assert.equal(harness.cueTimeLookups.length, lookupsDuringGap);
  assert.equal(harness.activeIndex, -1);

  video.currentTime = 0.4;
  harness.dispatch({
    ...state,
    isAd: false,
    adBlocked: false,
    playbackState: "main-ready"
  });
  harness.runFrame();
  assert.equal(harness.activeIndex, 0);
  assert.equal(harness.transcriptRenders.at(-1).length, 1);
});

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
