import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers";
import vm from "node:vm";

const coreSource = await readFile("src/netflix/core.js", "utf8");
const pageSource = await readFile("src/netflix/page.js", "utf8");

function pageHarness(options = {}) {
  const listeners = new Map();
  const intervals = new Map();
  const timers = new Map();
  const posted = [];
  const playerCalls = [];
  const fetchCalls = [];
  const pendingFetches = [];
  const sessionValues = new Map();
  let nextTimerId = 1;
  let movieId = "100";
  let activeTextId = "text-de";
  let activeAudioId = "audio-de";
  let currentTimeMs = 1100;
  let paused = false;
  let playbackRate = 1;
  let reloadCount = 0;
  let isAd = Boolean(options.isAd);
  let playerAd = Boolean(options.playerAd);
  let sessionIds = [...(options.sessionIds || ["watch-main"])];

  const textTracks = [
    {
      id: "text-de",
      bcp47: "de-DE",
      languageDescription: "Deutsch",
      rawTrackType: "subtitles"
    },
    {
      id: "text-en",
      bcp47: "en",
      languageDescription: "English",
      rawTrackType: "subtitles"
    },
    {
      id: "text-off",
      language: "und",
      languageDescription: "Off",
      rawTrackType: "none",
      isNoneTrack: true
    }
  ];
  const audioTracks = [
    {
      id: "audio-de",
      bcp47: "de-DE",
      languageDescription: "Deutsch",
      rawTrackType: "primary"
    },
    {
      id: "audio-en",
      bcp47: "en",
      languageDescription: "English",
      rawTrackType: "primary"
    }
  ];

  function addEventListener(type, listener) {
    const values = listeners.get(type) || new Set();
    values.add(listener);
    listeners.set(type, values);
  }

  function removeEventListener(type, listener) {
    listeners.get(type)?.delete(listener);
  }

  const player = {
    getMovieId() {
      return movieId;
    },
    isAdPlaying() {
      return playerAd;
    },
    getTimedTextTrackList() {
      return textTracks;
    },
    getTimedTextTrack() {
      return textTracks.find((track) => track.id === activeTextId);
    },
    setTimedTextTrack(track) {
      activeTextId = track.id;
      playerCalls.push(["setTimedTextTrack", track.id]);
    },
    getAudioTrackList() {
      return audioTracks;
    },
    getAudioTrack() {
      return audioTracks.find((track) => track.id === activeAudioId);
    },
    setAudioTrack(track) {
      activeAudioId = track.id;
      playerCalls.push(["setAudioTrack", track.id]);
    },
    getCurrentTime() {
      return currentTimeMs;
    },
    getDuration() {
      return 60_000;
    },
    getPaused() {
      return paused;
    },
    getPlaying() {
      return !paused;
    },
    getPlaybackRate() {
      return playbackRate;
    },
    setPlaybackRate(value) {
      playbackRate = value;
      playerCalls.push(["setPlaybackRate", value]);
    },
    seek(value) {
      currentTimeMs = value;
      playerCalls.push(["seek", value]);
    },
    play() {
      paused = false;
      playerCalls.push(["play"]);
    },
    pause() {
      paused = true;
      playerCalls.push(["pause"]);
    }
  };

  const sandbox = {
    AbortController,
    crypto: { randomUUID: () => "page-channel" },
    document: {
      title: "Harness - Netflix",
      querySelector(selector) {
        if (isAd && (selector.includes("advertisement") ||
          selector.includes("ad-break"))) {
          return {};
        }
        return null;
      }
    },
    location: {
      pathname: options.pathname || "/watch/100",
      reload() {
        reloadCount += 1;
      }
    },
    netflix: {
      appContext: {
        state: {
          playerApp: {
            getAPI() {
              return {
                videoPlayer: {
                  getAllPlayerSessionIds() {
                    return sessionIds;
                  },
                  getVideoPlayerBySessionId() {
                    return player;
                  }
                }
              };
            }
          }
        }
      }
    },
    sessionStorage: {
      getItem(key) {
        return sessionValues.get(key) || null;
      },
      setItem(key, value) {
        sessionValues.set(key, String(value));
      },
      removeItem(key) {
        sessionValues.delete(key);
      }
    },
    addEventListener,
    removeEventListener,
    postMessage(message) {
      posted.push(JSON.parse(JSON.stringify(message)));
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
      if (delay === 0) {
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
    async fetch(url, init) {
      fetchCalls.push({ url, signal: init.signal });
      const response = (body = "") => {
        const target = url.includes("/en.vtt");
        const text = body || (target ? "Target line" : "Source line");
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          async text() {
            return `WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n${text}\n`;
          }
        };
      };
      if (!options.deferFetch) {
        return response();
      }
      return new Promise((resolve, reject) => {
        let pending;
        function removePending() {
          const index = pendingFetches.indexOf(pending);
          if (index >= 0) {
            pendingFetches.splice(index, 1);
          }
          init.signal.removeEventListener("abort", onAbort);
        }
        function onAbort() {
          removePending();
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        }
        pending = {
          signal: init.signal,
          url,
          resolve(body) {
            removePending();
            resolve(response(body));
          }
        };
        pendingFetches.push(pending);
        if (init.signal.aborted) {
          onAbort();
        } else {
          init.signal.addEventListener("abort", onAbort, { once: true });
        }
      });
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(coreSource, context);
  vm.runInContext(pageSource, context);
  const windowProxy = vm.runInContext("window", context);

  function dispatch(data) {
    for (const listener of listeners.get("message") || []) {
      listener({ source: windowProxy, data });
    }
  }

  function command(action, detail = {}) {
    dispatch({
      type: "lingualayer-netflix-command",
      protocol: "lingualayer-netflix-v1",
      channelId: "page-channel",
      action,
      ...detail
    });
  }

  function captureManifest(id = movieId, options = {}) {
    const value = {
      result: {
        movieId: id,
        packageId: `package-${id}`,
        viewableType: "episode",
        textTracks: (options.reverseTracks ? [...textTracks].reverse() :
          textTracks).map((track) => ({
          ...track,
          downloadables: track.isNoneTrack ||
            (options.unhydratedTarget && track.id === "text-en") ? {} : {
            "webvtt-lssdh-ios8": {
              downloadableId: `download-${id}-${track.id}`,
              downloadUrls: {
                primary: `https://cdn.example/${
                  track.id === "text-en" ? "en" : "de"}.vtt?movie=${id}${
                    options.urlToken ? `&token=${options.urlToken}` : ""}`
              }
            }
          }
        })),
        audioTracks
      }
    };
    context.manifestText = JSON.stringify(value);
    vm.runInContext("JSON.parse(manifestText)", context);
  }

  async function settle() {
    for (let index = 0; index < 16; index += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  async function poll() {
    for (const timer of intervals.values()) {
      if (timer.delay === 250) {
        timer.callback();
      }
    }
    await settle();
  }

  function runTimers(delay) {
    for (const [id, timer] of [...timers]) {
      if (timer.delay === delay) {
        timers.delete(id);
        timer.callback();
      }
    }
  }

  return {
    captureManifest,
    command,
    context,
    diagnostics() {
      return windowProxy.__LINGUALAYER_NETFLIX_PAGE_RUNTIME__.diagnostics();
    },
    fetchCalls,
    get activeAudioId() { return activeAudioId; },
    get activeTextId() { return activeTextId; },
    get currentTimeMs() { return currentTimeMs; },
    set currentTimeMs(value) { currentTimeMs = Number(value); },
    get isAd() { return isAd; },
    set isAd(value) { isAd = Boolean(value); },
    get playerAd() { return playerAd; },
    set playerAd(value) { playerAd = Boolean(value); },
    get movieId() { return movieId; },
    set movieId(value) {
      movieId = String(value);
      sandbox.location.pathname = `/watch/${movieId}`;
    },
    get pathname() { return sandbox.location.pathname; },
    set pathname(value) { sandbox.location.pathname = String(value); },
    pendingFetches,
    playerCalls,
    poll,
    posted,
    get reloadCount() { return reloadCount; },
    resolveNextFetch(body = "") {
      pendingFetches[0]?.resolve(body);
    },
    runTimers,
    get sessionIds() { return [...sessionIds]; },
    set sessionIds(value) { sessionIds = [...value]; },
    sessionValues,
    settle
  };
}

test("Netflix page runtime captures manifests and loads source plus human target", async () => {
  const harness = pageHarness();
  harness.context.request = {
    languages: ["de-DE", "en"],
    params: { supportsPartialHydration: false, profiles: ["video-profile"] }
  };
  const serialized = vm.runInContext("JSON.stringify(request)", harness.context);
  const augmented = JSON.parse(serialized);
  assert.equal(augmented.params.showAllSubDubTracks, true);
  assert.equal(augmented.params.profiles.includes(
    "webvtt-lssdh-ios8"
  ), true);
  assert.equal(harness.context.request.params.supportsPartialHydration, false);
  assert.equal(harness.context.request.params.showAllSubDubTracks, undefined);
  harness.context.unrelated = {
    telemetry: { profiles: ["metrics"] },
    params: { profiles: ["user-profile"] }
  };
  const unrelated = JSON.parse(vm.runInContext(
    "JSON.stringify(unrelated)", harness.context
  ));
  assert.deepEqual(unrelated, {
    telemetry: { profiles: ["metrics"] },
    params: { profiles: ["user-profile"] }
  });

  harness.captureManifest();
  harness.command("connect", { targetLanguage: "en", playbackRate: 1.25 });
  await harness.poll();

  const readyStates = harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.sourceStatus === "ready" && message.targetStatus === "ready");
  const state = readyStates.at(-1);
  assert.ok(state, JSON.stringify(harness.posted, null, 2));
  assert.equal(state.videoId, "100");
  assert.equal(state.sourceCues[0].text, "Source line");
  assert.equal(state.targetCues[0].text, "Target line");
  assert.equal(state.tracks.length, 3);
  assert.equal(state.audioTracks.length, 2);
  assert.equal(Object.hasOwn(state.tracks[0], "urls"), false);
  assert.equal(harness.fetchCalls.length, 2);
  assert.deepEqual(harness.playerCalls[0], ["setPlaybackRate", 1.25]);
});

test("Netflix runtime requires an exact watch route and watch player session", async () => {
  const harness = pageHarness({
    pathname: "/browse",
    sessionIds: ["preview-main"]
  });
  harness.captureManifest();
  harness.context.request = {
    languages: ["de-DE"],
    params: { supportsPartialHydration: false, profiles: ["video-profile"] }
  };
  const browseRequest = JSON.parse(vm.runInContext(
    "JSON.stringify(request)", harness.context
  ));
  harness.command("connect", { targetLanguage: "en", playbackRate: 1 });
  await harness.poll();

  assert.equal(browseRequest.params.supportsPartialHydration, false);
  assert.equal(browseRequest.params.showAllSubDubTracks, undefined);
  assert.equal(harness.fetchCalls.length, 0);

  harness.pathname = "/watch/100";
  harness.command("connect", { targetLanguage: "en", playbackRate: 1 });
  await harness.poll();
  assert.equal(harness.fetchCalls.length, 0);

  harness.sessionIds = ["preview-main", "watch-main"];
  await harness.poll();
  const ready = harness.posted.find((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.videoId === "100" && message.sourceStatus === "ready");
  assert.ok(ready);
  assert.equal(harness.fetchCalls.length, 2);
});

test("subtitles load when an initial Netflix ad ends", async () => {
  const harness = pageHarness({ isAd: true });
  harness.captureManifest();
  harness.command("connect", { targetLanguage: "en", playbackRate: 1 });
  await harness.poll();

  assert.equal(harness.fetchCalls.length, 0);
  assert.equal(harness.posted.some((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.playbackState === "ad-blocked"), true);

  harness.isAd = false;
  await harness.poll();
  await harness.poll();
  assert.equal(harness.fetchCalls.length, 0);
  await harness.poll();
  const ready = harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.playbackState === "main-ready" &&
    message.sourceStatus === "ready" && message.targetStatus === "ready").at(-1);
  assert.ok(ready);
  assert.equal(harness.fetchCalls.length, 2);
});

test("Netflix player ad state blocks even without an advertisement DOM node", async () => {
  const harness = pageHarness({ playerAd: true });
  harness.captureManifest();
  harness.command("connect", { targetLanguage: "en", playbackRate: 1 });
  await harness.poll();
  assert.equal(harness.fetchCalls.length, 0);
  assert.equal(harness.diagnostics().adBlocked, true);

  harness.playerAd = false;
  await harness.poll();
  await harness.poll();
  assert.equal(harness.fetchCalls.length, 0);
  await harness.poll();
  assert.equal(harness.fetchCalls.length, 2);
});

test("consecutive Netflix ads remain one blocked pod until three clean polls", async () => {
  const harness = pageHarness({ isAd: true });
  harness.captureManifest();
  harness.command("connect", { targetLanguage: "en", playbackRate: 1 });
  await harness.poll();

  harness.isAd = false;
  await harness.poll();
  await harness.poll();
  harness.isAd = true;
  await harness.poll();
  assert.equal(harness.fetchCalls.length, 0);
  assert.equal(harness.diagnostics().adEpoch, 1);

  harness.isAd = false;
  await harness.poll();
  await harness.poll();
  assert.equal(harness.fetchCalls.length, 0);
  await harness.poll();
  assert.equal(harness.fetchCalls.length, 2);
  assert.equal(harness.diagnostics().adBlocked, false);
});

test("a Netflix mid-roll keeps cues and never publishes ad time", async () => {
  const harness = pageHarness();
  harness.captureManifest();
  harness.command("connect", { targetLanguage: "en", playbackRate: 1 });
  await harness.poll();
  const fetchCount = harness.fetchCalls.length;
  const lastFilmClock = harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-clock").at(-1);
  assert.equal(lastFilmClock.currentTimeMs, 1100);

  harness.currentTimeMs = 250;
  harness.isAd = true;
  await harness.poll();
  const blocked = harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.playbackState === "ad-blocked").at(-1);
  assert.equal(blocked.sourceCues[0].text, "Source line");
  assert.equal(blocked.targetCues[0].text, "Target line");
  assert.equal(blocked.currentTimeMs, 1100);
  assert.equal(harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-clock").at(-1).currentTimeMs, 1100);

  harness.currentTimeMs = 4300;
  harness.isAd = false;
  await harness.poll();
  await harness.poll();
  assert.equal(harness.fetchCalls.length, fetchCount);
  await harness.poll();
  assert.equal(harness.fetchCalls.length, fetchCount);
  assert.equal(harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-clock").at(-1).currentTimeMs, 4300);
});

test("an ad aborts in-flight Netflix subtitle requests without visible errors", async () => {
  const harness = pageHarness({ deferFetch: true });
  harness.captureManifest();
  harness.command("connect", { targetLanguage: "en", playbackRate: 1 });
  await harness.poll();
  assert.equal(harness.pendingFetches.length, 1);

  harness.isAd = true;
  await harness.poll();
  assert.equal(harness.pendingFetches.length, 0);
  const blockedStates = harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.playbackState === "ad-blocked");
  assert.equal(blockedStates.length > 0, true);
  assert.equal(blockedStates.some((message) =>
    message.sourceStatus === "error" || message.targetStatus === "error"), false);
  assert.equal(blockedStates.at(-1).errorCode, "");
});

test("a mid-roll resumes only an interrupted Netflix target load", async () => {
  const harness = pageHarness({ deferFetch: true });
  harness.captureManifest();
  harness.command("connect", { targetLanguage: "en", playbackRate: 1 });
  harness.resolveNextFetch("Source before ad");
  await harness.settle();
  assert.equal(harness.pendingFetches.length, 1);
  assert.match(harness.pendingFetches[0].url, /\/en\.vtt/);
  const interruptedTarget = harness.pendingFetches[0].signal;

  harness.isAd = true;
  await harness.poll();
  assert.equal(interruptedTarget.aborted, true);
  const blocked = harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.playbackState === "ad-blocked").at(-1);
  assert.equal(blocked.sourceStatus, "ready");
  assert.equal(blocked.sourceCues[0].text, "Source before ad");

  harness.isAd = false;
  await harness.poll();
  await harness.poll();
  assert.equal(harness.pendingFetches.length, 0);
  await harness.poll();
  assert.equal(harness.pendingFetches.length, 1);
  assert.match(harness.pendingFetches[0].url, /\/en\.vtt/);
  assert.equal(harness.fetchCalls.length, 3,
    "the completed source must not be requested again");
  harness.resolveNextFetch("Target after ad");
  await harness.settle();
  const ready = harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.sourceStatus === "ready" && message.targetStatus === "ready").at(-1);
  assert.equal(ready.sourceCues[0].text, "Source before ad");
  assert.equal(ready.targetCues[0].text, "Target after ad");
});

test("Netflix page runtime delegates every player control to videoPlayer", async () => {
  const harness = pageHarness();
  harness.captureManifest();
  harness.command("connect", { targetLanguage: "en", playbackRate: 1 });
  await harness.poll();

  harness.command("seek", { timeMs: 2500 });
  harness.command("pause");
  harness.command("play");
  harness.command("setPlaybackRate", { value: 1.5 });
  harness.command("setSourceTrack", { trackId: "text-en" });
  harness.command("setAudioTrack", { trackId: "audio-en" });
  harness.command("setTargetTrack", { trackId: "text-de", language: "de" });
  await harness.settle();

  assert.equal(harness.activeTextId, "text-en");
  assert.equal(harness.activeAudioId, "audio-en");
  assert.equal(harness.playerCalls.some(([name, value]) =>
    name === "seek" && value === 2500), true);
  assert.equal(harness.playerCalls.some(([name]) => name === "pause"), true);
  assert.equal(harness.playerCalls.some(([name]) => name === "play"), true);
  assert.equal(harness.playerCalls.some(([name, value]) =>
    name === "setPlaybackRate" && value === 1.5), true);
  const restoredTarget = harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.targetTrack?.id === "text-de" &&
    message.targetStatus === "ready").at(-1);
  assert.ok(restoredTarget);
});

test("a seamless Netflix movie ID change starts a fresh generation", async () => {
  const harness = pageHarness();
  harness.captureManifest();
  harness.command("connect", { targetLanguage: "en", playbackRate: 1 });
  await harness.poll();
  const firstGeneration = harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-state" && message.videoId === "100"
  ).at(-1).generation;

  harness.movieId = "200";
  harness.captureManifest("200");
  await harness.poll();
  const nextState = harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.videoId === "200" && message.sourceStatus === "ready"
  ).at(-1);

  assert.ok(nextState);
  assert.ok(nextState.generation > firstGeneration);
  assert.equal(nextState.metadata.packageId, "package-200");
  assert.equal(harness.reloadCount, 0);
});

test("a movie switch waits for its exact manifest", async () => {
  const harness = pageHarness();
  harness.captureManifest("100");
  harness.command("connect", { targetLanguage: "en", playbackRate: 1 });
  await harness.poll();
  const previousFetchCount = harness.fetchCalls.length;

  harness.movieId = "200";
  await harness.poll();
  const pending = harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.videoId === "200").at(-1);

  assert.ok(pending);
  assert.equal(pending.sourceStatus, "loading");
  assert.equal(pending.errorCode, "NETFLIX_MANIFEST_PENDING");
  assert.equal(pending.metadata.packageId, "");
  assert.equal(harness.fetchCalls.length, previousFetchCount);
  assert.equal(harness.posted.some((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.videoId === "200" && message.sourceStatus === "ready"), false);

  harness.captureManifest("200");
  await harness.poll();
  const ready = harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.videoId === "200" && message.sourceStatus === "ready").at(-1);
  assert.ok(ready);
  assert.equal(ready.metadata.packageId, "package-200");
  assert.equal(harness.fetchCalls.slice(previousFetchCount).every((call) =>
    call.url.includes("movie=200")), true);
});

test("renewed signed URLs do not create a new Netflix context identity", async () => {
  const harness = pageHarness();
  harness.captureManifest("100", { urlToken: "first" });
  harness.command("connect", { targetLanguage: "en", playbackRate: 1 });
  await harness.poll();
  const generation = harness.diagnostics().generation;
  const fetchCount = harness.fetchCalls.length;

  harness.captureManifest("100", {
    urlToken: "renewed",
    reverseTracks: true
  });
  await harness.poll();

  assert.equal(harness.diagnostics().generation, generation);
  assert.equal(harness.fetchCalls.length, fetchCount);
});

test("Netflix manifest, signature and cue caches stay bounded", async () => {
  const harness = pageHarness();
  harness.movieId = "1000";
  harness.captureManifest("1000");
  harness.command("connect", { targetLanguage: "en", playbackRate: 1 });
  await harness.poll();

  for (let index = 1; index <= 30; index += 1) {
    const movieId = String(1000 + index);
    harness.movieId = movieId;
    harness.captureManifest(movieId);
    await harness.poll();
  }

  const diagnostics = harness.diagnostics();
  assert.ok(diagnostics.manifestCount <= 24);
  assert.equal(diagnostics.manifestSignatureCount,
    diagnostics.manifestCount);
  assert.ok(diagnostics.cueCacheCount <= 48);
});

test("track switches abort in-flight Netflix subtitle requests immediately", async () => {
  const harness = pageHarness({ deferFetch: true });
  harness.captureManifest();
  harness.command("connect", { targetLanguage: "en", playbackRate: 1 });
  const initialSignal = harness.fetchCalls[0].signal;

  harness.command("setSourceTrack", { trackId: "text-en" });
  assert.equal(initialSignal.aborted, true);
  await harness.settle();

  const sourceSwitchSignal = harness.fetchCalls.at(-1).signal;
  assert.equal(sourceSwitchSignal.aborted, false);
  harness.command("setAudioTrack", { trackId: "audio-en" });
  assert.equal(sourceSwitchSignal.aborted, true);
  await harness.settle();

  const audioSwitchSignal = harness.fetchCalls.at(-1).signal;
  harness.command("setTargetTrack", { trackId: "text-de", language: "de" });
  assert.equal(audioSwitchSignal.aborted, true);
  await harness.settle();

  const humanTargetSignal = harness.fetchCalls.at(-1).signal;
  harness.command("setMachineTarget", { language: "es" });
  assert.equal(humanTargetSignal.aborted, true);
  await harness.settle();

  const machineTargetSignal = harness.fetchCalls.at(-1).signal;
  harness.command("disconnect");
  assert.equal(machineTargetSignal.aborted, true);
});

test("machine target mode keeps Netflix human target requests disabled", async () => {
  const harness = pageHarness();
  harness.captureManifest();
  harness.command("connect", {
    targetLanguage: "es",
    targetMode: "machine",
    playbackRate: 1
  });
  await harness.poll();
  assert.equal(harness.fetchCalls.length, 1);
  assert.equal(harness.sessionValues.get(
    "lingualayerNetflixPreferredTextLocale"
  ), undefined);
  let state = harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.targetMode === "machine" && message.sourceStatus === "ready").at(-1);
  assert.ok(state);
  assert.equal(state.targetTrack, null);
  assert.equal(state.targetStatus, "idle");
  assert.deepEqual(state.targetCues, []);

  harness.command("setTargetTrack", { trackId: "text-en", language: "en" });
  await harness.settle();
  assert.equal(harness.fetchCalls.length, 2);

  harness.command("setMachineTarget", { language: "es" });
  await harness.settle();
  state = harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.targetMode === "machine" && message.sourceStatus === "ready").at(-1);
  assert.ok(state);
  assert.equal(state.targetTrack, null);
  assert.equal(state.targetStatus, "idle");
  assert.deepEqual(state.targetCues, []);
  assert.equal(harness.fetchCalls.length, 2,
    "the cached source is reused and no human target is fetched");
});

test("a late response is discarded as soon as the Netflix movie changes", async () => {
  const harness = pageHarness({ deferFetch: true });
  harness.captureManifest("100");
  harness.command("connect", { targetLanguage: "en", playbackRate: 1 });
  const oldSignal = harness.fetchCalls[0].signal;

  harness.movieId = "200";
  harness.resolveNextFetch("Old episode");
  await harness.settle();
  assert.equal(harness.posted.some((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.videoId === "100" && message.sourceStatus === "ready"), false);

  await harness.poll();
  assert.equal(oldSignal.aborted, true);
  const pending = harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.videoId === "200").at(-1);
  assert.ok(pending);
  assert.equal(pending.errorCode, "NETFLIX_MANIFEST_PENDING");
});

test("an unhydrated human target requests one preferred-locale reload", async () => {
  const harness = pageHarness();
  harness.captureManifest("100", { unhydratedTarget: true });
  harness.command("connect", { targetLanguage: "en", playbackRate: 1 });
  await harness.poll();
  const pending = harness.posted.filter((message) =>
    message.type === "lingualayer-netflix-state" &&
    message.sourceStatus === "ready" &&
    message.errorCode === "TARGET_HYDRATION_PENDING"
  ).at(-1);

  assert.ok(pending);
  assert.equal(harness.sessionValues.get(
    "lingualayerNetflixPreferredTextLocale"
  ), "en");
  harness.runTimers(1200);
  assert.equal(harness.reloadCount, 1);
});
