(function () {
  "use strict";

  const core = window.LLNetflixCore;
  if (!core) {
    return;
  }

  const runtimeVersion = "1.0.0";
  const protocol = "lingualayer-netflix-v1";
  const priorRuntime = window.__LINGUALAYER_NETFLIX_PAGE_RUNTIME__;
  priorRuntime?.dispose?.();

  const channelId = typeof crypto.randomUUID === "function" ?
    crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
  const originalParse = JSON.parse;
  const originalStringify = JSON.stringify;
  const pageFetch = window.fetch.bind(window);
  const manifests = new Map();
  const manifestSignatures = new Map();
  const cueCache = new Map();
  const listeners = new Set();
  const MAX_VTT_BYTES = 25 * 1024 * 1024;
  const MAX_MANIFESTS = 24;
  const MAX_CUE_CACHE_ENTRIES = 48;
  const STABLE_MAIN_POLLS = 3;
  const TARGET_LOCALE_KEY = "lingualayerNetflixPreferredTextLocale";
  const HYDRATION_PREFIX = "lingualayerNetflixHydration|";

  let disposed = false;
  let connected = false;
  let manifestRevision = 0;
  let generation = 0;
  let sequence = 0;
  let activeContextKey = "";
  let loadController = null;
  let reloadTimer = 0;
  let targetLanguage = "en";
  let targetTrackId = "";
  let targetMode = "human";
  let preferredTextLocale = readSession(TARGET_LOCALE_KEY);
  let lastMetadataSignature = "";
  let currentSnapshot = null;
  let currentState = emptyState();
  let adBlocked = false;
  let adEpoch = 0;
  let stableMainPolls = 0;
  let stabilizingContextKey = "";
  let resumeLoadAfterAd = false;
  let resumedFromAd = false;

  function isWatchPage() {
    return /^\/watch\/[^/?#]+\/?$/.test(location.pathname);
  }

  function readSession(key) {
    try {
      return window.sessionStorage.getItem(key) || "";
    } catch {
      return "";
    }
  }

  function writeSession(key, value) {
    try {
      if (value === "") {
        window.sessionStorage.removeItem(key);
      } else {
        window.sessionStorage.setItem(key, String(value));
      }
    } catch {
      // Netflix remains usable when session storage is unavailable.
    }
  }

  function nativeJson(value) {
    try {
      return originalStringify.call(JSON, value);
    } catch {
      return "";
    }
  }

  function manifestSignature(manifest) {
    return nativeJson({
      movieId: manifest.movieId,
      packageId: manifest.packageId,
      text: manifest.textTracks.map((track) => ({
        id: track.id,
        language: track.language,
        kind: track.kind,
        downloadableId: track.downloadableId,
        hydrated: track.hydrated
      })).sort((left, right) => left.id.localeCompare(right.id)),
      audio: manifest.audioTracks.map((track) => ({
        id: track.id,
        language: track.language,
        kind: track.kind,
        downloadableId: track.downloadableId,
        bitrates: track.streams.map((stream) => stream.bitrate)
          .sort((a, b) => a - b)
      })).sort((left, right) => left.id.localeCompare(right.id))
    });
  }

  function resourceSignature(manifest) {
    return nativeJson({
      text: manifest.textTracks.map((track) => [track.id, track.urls]),
      audio: manifest.audioTracks.map((track) => [track.id, track.streams])
    });
  }

  function storeManifest(manifest, signature) {
    manifests.delete(manifest.movieId);
    manifests.set(manifest.movieId, manifest);
    manifestSignatures.set(manifest.movieId, signature);
    while (manifests.size > MAX_MANIFESTS) {
      const oldest = [...manifests.keys()].find((movieId) =>
        movieId !== currentSnapshot?.movieId) || manifests.keys().next().value;
      manifests.delete(oldest);
      manifestSignatures.delete(oldest);
    }
  }

  function captureManifests(value) {
    let found = [];
    try {
      found = core.extractManifests(value);
    } catch {
      return;
    }
    for (const manifest of found) {
      const previous = manifests.get(manifest.movieId);
      const merged = previous ? core.mergeManifest(previous, manifest) : manifest;
      const signature = manifestSignature(merged);
      const identityChanged = !previous ||
        manifestSignatures.get(manifest.movieId) !== signature;
      const resourcesChanged = Boolean(previous &&
        resourceSignature(previous) !== resourceSignature(merged));
      storeManifest(merged, signature);
      if (identityChanged) {
        manifestRevision += 1;
      } else if (resourcesChanged && currentSnapshot?.movieId === merged.movieId &&
        (currentState.sourceStatus === "error" ||
          currentState.targetStatus === "error")) {
        activeContextKey = "";
      }
    }
  }

  function patchedParse(text, reviver) {
    const value = originalParse.call(JSON, text, reviver);
    const candidate = typeof text !== "string" ||
      text.includes("\"timedtexttracks\"") || text.includes("\"textTracks\"") ||
      text.includes("\"audio_tracks\"") || text.includes("\"audioTracks\"");
    if (candidate) {
      captureManifests(value);
    }
    return value;
  }

  function patchedStringify(value, replacer, space) {
    const serialized = originalStringify.call(JSON, value, replacer, space);
    if (!isWatchPage() || typeof serialized !== "string") {
      return serialized;
    }
    try {
      const request = originalParse.call(JSON, serialized);
      if (core.augmentManifestRequest(request, preferredTextLocale)) {
        return originalStringify.call(JSON, request, null, space);
      }
    } catch {
      // Non-manifest values pass through unchanged.
    }
    return serialized;
  }

  JSON.parse = patchedParse;
  JSON.stringify = patchedStringify;

  function emptyState() {
    return {
      videoId: "",
      generation,
      playerReady: false,
      playbackState: "main-waiting",
      sourceStatus: "idle",
      targetStatus: "idle",
      errorCode: "",
      tracks: [],
      audioTracks: [],
      selectedTrackId: "",
      selectedAudioTrackId: "",
      sourceTrack: null,
      targetTrack: null,
      targetMode,
      audioTrack: null,
      sourceCues: [],
      targetCues: [],
      metadata: {},
      durationMs: 0,
      currentTimeMs: 0,
      paused: true,
      playing: false,
      playbackRate: 1,
      ccEnabled: false
    };
  }

  function arrayValue(value) {
    if (Array.isArray(value)) {
      return value;
    }
    if (Array.isArray(value?.tracks)) {
      return value.tracks;
    }
    if (value && typeof value[Symbol.iterator] === "function") {
      try {
        return [...value];
      } catch {
        return [];
      }
    }
    return [];
  }

  function call(target, method, ...args) {
    try {
      return typeof target?.[method] === "function" ?
        target[method](...args) : undefined;
    } catch {
      return undefined;
    }
  }

  function playerContext() {
    if (!isWatchPage()) {
      return null;
    }
    const playerApp = window.netflix?.appContext?.state?.playerApp;
    const api = call(playerApp, "getAPI");
    const manager = api?.videoPlayer;
    const sessionIds = arrayValue(call(manager, "getAllPlayerSessionIds"));
    const sessionId = sessionIds.find((id) =>
      String(id).startsWith("watch"));
    const player = sessionId === undefined ? null :
      call(manager, "getVideoPlayerBySessionId", sessionId);
    return player ? { manager, player, sessionId: String(sessionId) } : null;
  }

  function playerMovieId(player) {
    const direct = String(call(player, "getMovieId") || "");
    if (direct) {
      return direct;
    }
    const element = call(player, "getElement");
    return String(element?.id || element?.dataset?.videoId || "");
  }

  function playerTrack(raw, type, index = 0) {
    return type === "audio" ? core.normalizeAudioTrack(raw, index) :
      core.normalizeTextTrack(raw, index);
  }

  function mergePlayerTracks(manifestTracks, rawTracks, type) {
    const result = [...(manifestTracks || [])];
    rawTracks.forEach((raw, index) => {
      const normalized = playerTrack(raw, type, index);
      if (!core.matchTrack(normalized, result)) {
        result.push(normalized);
      }
    });
    return result;
  }

  function manifestForMovie(movieId) {
    const manifest = manifests.get(movieId) || null;
    if (manifest) {
      manifests.delete(movieId);
      manifests.set(movieId, manifest);
    }
    return manifest;
  }

  function titleParts() {
    const root = document.querySelector("[data-uia=\"video-title\"]");
    if (!root) {
      return [];
    }
    const elements = [...root.querySelectorAll("span, h1, h2, h3, h4")];
    const leaves = elements.filter((element) => ![...element.children]
      .some((child) => child.matches?.("span, h1, h2, h3, h4")));
    const candidates = (leaves.length ? leaves : elements)
      .map((element) => core.cleanText(element.textContent))
      .filter(Boolean);
    const values = [];
    for (const candidate of candidates) {
      if (!values.includes(candidate) &&
        !values.some((value) => value.includes(candidate))) {
        values.push(candidate);
      }
    }
    if (!values.length) {
      const text = core.cleanText(root.textContent);
      if (text) {
        values.push(text);
      }
    }
    return values.slice(0, 12);
  }

  function titleMetadata(manifest, movieId) {
    const parts = titleParts();
    const documentTitle = core.cleanText(document.title
      .replace(/\s+-\s+Netflix\s*$/i, ""));
    const viewableType = String(manifest?.viewableType || "");
    const episodeText = parts.find((part) =>
      /(?:S\s*\d+\s*[:.-]?\s*E\s*\d+|Staffel\s*\d+.*Folge\s*\d+)/i
        .test(part)) || "";
    const numberMatch = episodeText.match(/S\s*(\d+)\s*[:.-]?\s*E\s*(\d+)/i) ||
      episodeText.match(/Staffel\s*(\d+).*Folge\s*(\d+)/i);
    const episodic = /show|episode|series/i.test(viewableType) ||
      Boolean(numberMatch) || parts.length > 1;
    const nonNumberParts = parts.filter((part) => part !== episodeText);
    const seriesTitle = episodic ? nonNumberParts[0] || documentTitle : "";
    const episodeTitle = episodic && nonNumberParts.length > 1 ?
      nonNumberParts.at(-1) : "";
    const videoTitle = parts.join(" · ") || manifest?.title || documentTitle ||
      `Netflix ${movieId}`;
    return {
      movieId,
      packageId: String(manifest?.packageId || ""),
      videoTitle,
      titleParts: parts,
      seriesTitle,
      episodeTitle,
      seasonNumber: numberMatch ? Number(numberMatch[1]) : null,
      episodeNumber: numberMatch ? Number(numberMatch[2]) : null,
      viewableType,
      watchUrl: `https://www.netflix.com/watch/${encodeURIComponent(movieId)}`
    };
  }

  function visibleElement(element) {
    if (!element || element.hidden ||
      element.getAttribute?.("aria-hidden") === "true") {
      return false;
    }
    try {
      if (element.getClientRects?.().length) {
        return true;
      }
      const rect = element.getBoundingClientRect?.();
      return rect ? rect.width > 0 && rect.height > 0 : true;
    } catch {
      return true;
    }
  }

  function playerAdvertisementVisible(player) {
    for (const method of [
      "isAdPlaying", "getIsAdPlaying", "isPlayingAd", "getIsAdvertisement"
    ]) {
      if (call(player, method) === true) {
        return true;
      }
    }
    const adState = call(player, "getAdState");
    if (adState === true || /^(?:ad|advertisement|commercial)$/i.test(
      String(adState || "")
    )) {
      return true;
    }
    for (const method of ["getPlaybackType", "getVideoType", "getContentType"]) {
      const value = String(call(player, method) || "").toLocaleLowerCase();
      if (/^(?:ad|ads|advertisement|commercial)$/.test(value) ||
        /(?:^|[-_])ad(?:[-_]|$)|advert/.test(value)) {
        return true;
      }
    }
    return false;
  }

  function advertisementVisible(player = null) {
    if (playerAdvertisementVisible(player)) {
      return true;
    }
    const elements = document.querySelectorAll?.([
      "[data-uia=\"player-advertisement\"]",
      "[data-uia=\"player-ad-break\"]",
      "[data-uia=\"skip-ad\"]",
      "[data-uia*=\"advertisement\" i]",
      "[data-uia*=\"ad-break\" i]"
    ].join(", ")) || [];
    if (Array.from(elements).some(visibleElement)) {
      return true;
    }
    const fallback = document.querySelector?.(
      "[data-uia*=\"advertisement\" i], [data-uia*=\"ad-break\" i]"
    );
    return visibleElement(fallback);
  }

  function readSnapshot() {
    const context = playerContext();
    if (!context) {
      return null;
    }
    const { player } = context;
    const isAd = advertisementVisible(player);
    const movieId = playerMovieId(player);
    if (!movieId) {
      return null;
    }
    const rawTextTracks = arrayValue(call(player, "getTimedTextTrackList"));
    const rawAudioTracks = arrayValue(call(player, "getAudioTrackList"));
    const rawText = call(player, "getTimedTextTrack");
    const rawAudio = call(player, "getAudioTrack");
    const activeText = rawText ? playerTrack(rawText, "text") : null;
    const activeAudio = rawAudio ? playerTrack(rawAudio, "audio") : null;
    const manifest = manifestForMovie(movieId);
    const textTracks = mergePlayerTracks(
      manifest?.textTracks || [], rawTextTracks, "text"
    );
    const audioTracks = mergePlayerTracks(
      manifest?.audioTracks || [], rawAudioTracks, "audio"
    );
    const sourceTrack = core.matchTrack(activeText, textTracks) || activeText;
    const audioTrack = core.matchTrack(activeAudio, audioTracks) || activeAudio;
    const exactTarget = targetMode === "human" && targetTrackId ?
      textTracks.find((track) => track.id === targetTrackId && !track.isNone) :
      null;
    const targetTrack = targetMode === "human" ? exactTarget ||
      core.selectHumanTarget(textTracks, targetLanguage, sourceTrack) : null;
    const currentTimeMs = Math.max(0, Number(call(player, "getCurrentTime")) || 0);
    const durationMs = Math.max(0, Number(call(player, "getDuration")) ||
      Number(manifest?.durationMs) || 0);
    const pausedValue = call(player, "getPaused");
    const playingValue = call(player, "getPlaying");
    const paused = typeof pausedValue === "boolean" ? pausedValue :
      !Boolean(playingValue);
    const playing = typeof playingValue === "boolean" ? playingValue : !paused;
    const playbackRate = Math.max(0.1,
      Number(call(player, "getPlaybackRate")) || 1);
    return {
      ...context,
      movieId,
      manifest,
      textTracks,
      audioTracks,
      rawTextTracks,
      rawAudioTracks,
      playerTextTrackId: activeText?.id || "",
      playerAudioTrackId: activeAudio?.id || "",
      sourceTrack,
      targetTrack,
      targetMode,
      audioTrack,
      metadata: titleMetadata(manifest, movieId),
      currentTimeMs,
      durationMs,
      paused,
      playing,
      playbackRate,
      isAd
    };
  }

  function publicTracks(snapshot) {
    return snapshot.textTracks.map(core.publicTextTrack).filter(Boolean);
  }

  function publicAudioTracks(snapshot) {
    return snapshot.audioTracks.map(core.publicAudioTrack).filter(Boolean);
  }

  function contextKey(snapshot) {
    const manifestKey = snapshot.manifest ?
      manifestSignatures.get(snapshot.manifest.movieId) ||
        manifestSignature(snapshot.manifest) : `pending:${manifestRevision}`;
    return [
      snapshot.movieId,
      snapshot.playerTextTrackId || "none",
      snapshot.playerAudioTrackId || "none",
      targetLanguage,
      targetTrackId || "auto",
      targetMode,
      manifestKey
    ].join("|");
  }

  function ownsLoad(snapshot, expectedGeneration, signal) {
    if (disposed || signal.aborted || generation !== expectedGeneration) {
      return false;
    }
    const context = playerContext();
    const activeText = context ? call(context.player, "getTimedTextTrack") : null;
    const activeAudio = context ? call(context.player, "getAudioTrack") : null;
    const textId = activeText ? playerTrack(activeText, "text").id : "";
    const audioId = activeAudio ? playerTrack(activeAudio, "audio").id : "";
    const sameContent = Boolean(context &&
      playerMovieId(context.player) === snapshot.movieId &&
      textId === snapshot.playerTextTrackId &&
      audioId === snapshot.playerAudioTrackId);
    if (!sameContent) {
      activeContextKey = "";
      window.setTimeout(poll, 0);
      return false;
    }
    if (adBlocked || advertisementVisible(context.player)) {
      window.setTimeout(poll, 0);
      return false;
    }
    return true;
  }

  function codedError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
  }

  async function fetchWebVtt(track, movieId, signal) {
    if (!track?.urls?.length) {
      throw codedError("TRACK_NOT_HYDRATED");
    }
    const cacheKey = `${movieId}|${track.downloadableId || track.id}`;
    if (cueCache.has(cacheKey)) {
      const cached = cueCache.get(cacheKey);
      cueCache.delete(cacheKey);
      cueCache.set(cacheKey, cached);
      return cached;
    }
    let finalError = codedError("SUBTITLE_FETCH_FAILED");
    for (const url of track.urls.slice(0, 3)) {
      if (signal.aborted) {
        throw codedError("STALE_REQUEST");
      }
      try {
        const response = await pageFetch(url, {
          cache: "no-store",
          credentials: "omit",
          signal
        });
        if (!response.ok) {
          finalError = codedError(`SUBTITLE_HTTP_${response.status}`);
          continue;
        }
        const declaredLength = Number(response.headers.get("content-length"));
        if (Number.isFinite(declaredLength) && declaredLength > MAX_VTT_BYTES) {
          throw codedError("SUBTITLE_TOO_LARGE");
        }
        const body = await response.text();
        if (body.length > MAX_VTT_BYTES) {
          throw codedError("SUBTITLE_TOO_LARGE");
        }
        const cues = core.parseWebVtt(body);
        if (!cues.length) {
          finalError = codedError("SUBTITLE_EMPTY");
          continue;
        }
        cueCache.delete(cacheKey);
        cueCache.set(cacheKey, cues);
        while (cueCache.size > MAX_CUE_CACHE_ENTRIES) {
          cueCache.delete(cueCache.keys().next().value);
        }
        return cues;
      } catch (error) {
        if (signal.aborted) {
          throw codedError("STALE_REQUEST");
        }
        finalError = error?.code ? error : codedError("SUBTITLE_FETCH_FAILED");
      }
    }
    throw finalError;
  }

  function hydrationKey(movieId, language, role) {
    return `${HYDRATION_PREFIX}${movieId}|${language}|${role}`;
  }

  function scheduleHydration(snapshot, track, role) {
    const key = hydrationKey(snapshot.movieId, track.language, role);
    const attempts = Math.max(0, Number(readSession(key)) || 0);
    if (attempts >= 2 || reloadTimer || !connected) {
      return false;
    }
    preferredTextLocale = track.language;
    writeSession(TARGET_LOCALE_KEY, track.language);
    writeSession(key, attempts + 1);
    reloadTimer = window.setTimeout(() => {
      reloadTimer = 0;
      if (!disposed && location.pathname.startsWith("/watch/")) {
        location.reload();
      }
    }, 1200);
    return true;
  }

  function clearHydrationMarker(snapshot, track, role) {
    writeSession(hydrationKey(snapshot.movieId, track.language, role), "");
  }

  function stateFromSnapshot(snapshot) {
    return {
      ...emptyState(),
      videoId: snapshot.movieId,
      generation,
      playerReady: true,
      playbackState: "main-ready",
      tracks: publicTracks(snapshot),
      audioTracks: publicAudioTracks(snapshot),
      selectedTrackId: snapshot.sourceTrack?.id || "",
      selectedAudioTrackId: snapshot.audioTrack?.id || "",
      sourceTrack: core.publicTextTrack(snapshot.sourceTrack),
      targetTrack: core.publicTextTrack(snapshot.targetTrack),
      targetMode: snapshot.targetMode,
      audioTrack: core.publicAudioTrack(snapshot.audioTrack),
      metadata: snapshot.metadata,
      durationMs: snapshot.durationMs,
      currentTimeMs: snapshot.currentTimeMs,
      paused: snapshot.paused,
      playing: snapshot.playing,
      playbackRate: snapshot.playbackRate,
      ccEnabled: Boolean(snapshot.sourceTrack && !snapshot.sourceTrack.isNone)
    };
  }

  function postReady() {
    if (disposed) {
      return;
    }
    window.postMessage({
      type: "lingualayer-netflix-ready",
      protocol,
      channelId,
      version: runtimeVersion
    }, "*");
  }

  function postState() {
    if (!connected || disposed) {
      return;
    }
    sequence += 1;
    window.postMessage({
      type: "lingualayer-netflix-state",
      protocol,
      channelId,
      sequence,
      ...currentState
    }, "*");
  }

  function postClock(snapshot) {
    if (!connected || disposed) {
      return;
    }
    window.postMessage({
      type: "lingualayer-netflix-clock",
      protocol,
      channelId,
      videoId: snapshot.movieId,
      generation,
      currentTimeMs: snapshot.currentTimeMs,
      durationMs: snapshot.durationMs,
      paused: snapshot.paused,
      playing: snapshot.playing,
      playbackRate: snapshot.playbackRate,
      playerReady: true,
      playbackState: "main-ready"
    }, "*");
  }

  async function loadContext(snapshot, expectedGeneration, signal) {
    const source = snapshot.sourceTrack;
    if (!source || source.isNone) {
      currentState.sourceStatus = "idle";
      currentState.targetStatus = "idle";
      postState();
      return;
    }
    if (!snapshot.manifest) {
      currentState.sourceStatus = "loading";
      currentState.targetStatus = "idle";
      currentState.errorCode = "NETFLIX_MANIFEST_PENDING";
      postState();
      return;
    }
    if (!source.hydrated) {
      currentState.sourceStatus = "loading";
      currentState.targetStatus = "idle";
      currentState.errorCode = scheduleHydration(snapshot, source, "source") ?
        "SOURCE_HYDRATION_PENDING" : "SOURCE_NOT_HYDRATED";
      postState();
      return;
    }
    try {
      const retainedSource = currentState.sourceTrack?.id === source.id &&
        currentState.sourceStatus === "ready" && currentState.sourceCues.length ?
        currentState.sourceCues : null;
      const sourceCues = retainedSource ||
        await fetchWebVtt(source, snapshot.movieId, signal);
      if (!ownsLoad(snapshot, expectedGeneration, signal)) {
        return;
      }
      clearHydrationMarker(snapshot, source, "source");
      currentState.sourceCues = sourceCues;
      currentState.sourceStatus = "ready";
      currentState.errorCode = "";
      postState();
    } catch (error) {
      if (!ownsLoad(snapshot, expectedGeneration, signal)) {
        return;
      }
      currentState.sourceStatus = "error";
      currentState.targetStatus = "idle";
      currentState.errorCode = String(error?.code || "SOURCE_FETCH_FAILED");
      postState();
      return;
    }

    const target = snapshot.targetTrack;
    if (!target) {
      currentState.targetCues = [];
      currentState.targetStatus = snapshot.targetMode === "machine" ?
        "idle" : "error";
      currentState.errorCode = snapshot.targetMode === "machine" ?
        "" : "TARGET_NOT_AVAILABLE";
      postState();
      return;
    }
    currentState.targetTrack = core.publicTextTrack(target);
    if (core.trackMatches(source, target)) {
      currentState.targetCues = currentState.sourceCues;
      currentState.targetStatus = "ready";
      currentState.errorCode = "";
      postState();
      return;
    }
    if (!target.hydrated) {
      currentState.targetStatus = "loading";
      currentState.errorCode = scheduleHydration(snapshot, target, "target") ?
        "TARGET_HYDRATION_PENDING" : "TARGET_NOT_HYDRATED";
      postState();
      return;
    }
    currentState.targetStatus = "loading";
    currentState.errorCode = "";
    postState();
    try {
      const targetCues = await fetchWebVtt(target, snapshot.movieId, signal);
      if (!ownsLoad(snapshot, expectedGeneration, signal)) {
        return;
      }
      clearHydrationMarker(snapshot, target, "target");
      currentState.targetCues = targetCues;
      currentState.targetStatus = "ready";
      currentState.errorCode = "";
      postState();
    } catch (error) {
      if (!ownsLoad(snapshot, expectedGeneration, signal)) {
        return;
      }
      currentState.targetStatus = "error";
      currentState.errorCode = String(error?.code || "TARGET_FETCH_FAILED");
      postState();
    }
  }

  function beginContext(snapshot, key) {
    loadController?.abort();
    if (reloadTimer) {
      window.clearTimeout(reloadTimer);
      reloadTimer = 0;
    }
    loadController = new AbortController();
    activeContextKey = key;
    generation += 1;
    const preserveSource = currentState.videoId === snapshot.movieId &&
      currentState.sourceTrack?.id === snapshot.sourceTrack?.id &&
      currentState.audioTrack?.id === snapshot.audioTrack?.id &&
      currentState.sourceStatus === "ready" && currentState.sourceCues.length;
    const retainedSourceCues = preserveSource ? currentState.sourceCues : [];
    currentState = stateFromSnapshot(snapshot);
    currentState.generation = generation;
    currentState.sourceStatus = snapshot.sourceTrack?.isNone ? "idle" :
      preserveSource ? "ready" : "loading";
    currentState.targetStatus = snapshot.sourceTrack?.isNone ||
      snapshot.targetMode === "machine" ? "idle" : "loading";
    currentState.errorCode = snapshot.manifest ? "" :
      "NETFLIX_MANIFEST_PENDING";
    currentState.sourceCues = retainedSourceCues;
    currentState.targetCues = [];
    postState();
    loadContext(snapshot, generation, loadController.signal).catch(() => {});
  }

  function resetPlaybackContext(notify) {
    const hadContext = Boolean(loadController || activeContextKey ||
      currentSnapshot || currentState.playerReady);
    if (!hadContext) {
      return;
    }
    loadController?.abort();
    loadController = null;
    if (reloadTimer) {
      window.clearTimeout(reloadTimer);
      reloadTimer = 0;
    }
    activeContextKey = "";
    currentSnapshot = null;
    adBlocked = false;
    stableMainPolls = 0;
    stabilizingContextKey = "";
    resumeLoadAfterAd = false;
    resumedFromAd = false;
    generation += 1;
    currentState = emptyState();
    currentState.generation = generation;
    if (notify) {
      postState();
    }
  }

  function updateLiveState(snapshot) {
    currentState.currentTimeMs = snapshot.currentTimeMs;
    currentState.durationMs = snapshot.durationMs;
    currentState.paused = snapshot.paused;
    currentState.playing = snapshot.playing;
    currentState.playbackRate = snapshot.playbackRate;
    currentState.playbackState = "main-ready";
    const signature = nativeJson(snapshot.metadata);
    if (signature !== lastMetadataSignature) {
      lastMetadataSignature = signature;
      currentState.metadata = snapshot.metadata;
      postState();
    }
  }

  function neutralizeInterruptedLoad() {
    const interrupted = currentState.sourceStatus === "loading" ||
      currentState.targetStatus === "loading";
    if (currentState.sourceStatus === "loading") {
      currentState.sourceStatus = currentState.sourceCues.length ?
        "ready" : "idle";
    }
    if (currentState.targetStatus === "loading") {
      currentState.targetStatus = currentState.targetCues.length ?
        "ready" : "idle";
    }
    if (interrupted) {
      currentState.errorCode = "";
    }
    return interrupted;
  }

  function enterAdBlocked(snapshot = null) {
    if (!adBlocked) {
      adBlocked = true;
      adEpoch += 1;
      stableMainPolls = 0;
      stabilizingContextKey = "";
      resumeLoadAfterAd = neutralizeInterruptedLoad();
      loadController?.abort();
      loadController = null;
      if (reloadTimer) {
        window.clearTimeout(reloadTimer);
        reloadTimer = 0;
      }
    } else {
      stableMainPolls = 0;
      stabilizingContextKey = "";
    }
    currentState.playerReady = Boolean(snapshot?.player || currentState.playerReady);
    currentState.playbackState = "ad-blocked";
    currentState.paused = true;
    currentState.playing = false;
    postState();
  }

  function stableMainContext(snapshot) {
    if (snapshot.isAd) {
      enterAdBlocked(snapshot);
      return false;
    }
    if (!adBlocked) {
      return true;
    }
    const key = contextKey(snapshot);
    if (stabilizingContextKey === key) {
      stableMainPolls += 1;
    } else {
      stabilizingContextKey = key;
      stableMainPolls = 1;
    }
    currentState.playerReady = true;
    currentState.playbackState = "main-stabilizing";
    currentState.paused = true;
    currentState.playing = false;
    if (stableMainPolls < STABLE_MAIN_POLLS) {
      postState();
      return false;
    }
    adBlocked = false;
    stableMainPolls = 0;
    stabilizingContextKey = "";
    currentState.playbackState = "main-ready";
    resumedFromAd = true;
    return true;
  }

  function resumeContextLoad(snapshot) {
    loadController?.abort();
    loadController = new AbortController();
    if (currentState.sourceStatus !== "ready") {
      currentState.sourceStatus = snapshot.sourceTrack?.isNone ? "idle" : "loading";
    }
    if (currentState.targetStatus !== "ready") {
      currentState.targetStatus = snapshot.sourceTrack?.isNone ||
        snapshot.targetMode === "machine" ? "idle" : "loading";
    }
    currentState.errorCode = "";
    postState();
    loadContext(snapshot, generation, loadController.signal).catch(() => {});
  }

  function poll() {
    if (disposed) {
      return;
    }
    if (!connected || !isWatchPage()) {
      resetPlaybackContext(connected);
      return;
    }
    const snapshot = readSnapshot();
    if (!snapshot) {
      if (advertisementVisible() || adBlocked) {
        enterAdBlocked();
        return;
      }
      resetPlaybackContext(true);
      return;
    }
    if (!stableMainContext(snapshot)) {
      return;
    }
    currentSnapshot = snapshot;
    const key = contextKey(snapshot);
    if (key !== activeContextKey) {
      beginContext(snapshot, key);
      resumeLoadAfterAd = false;
    } else if (resumeLoadAfterAd) {
      resumeLoadAfterAd = false;
      updateLiveState(snapshot);
      resumeContextLoad(snapshot);
    } else {
      updateLiveState(snapshot);
    }
    if (resumedFromAd) {
      resumedFromAd = false;
      postState();
    }
    postClock(snapshot);
  }

  function rawTrackFor(desired, rawTracks, type) {
    if (!desired) {
      return null;
    }
    return rawTracks.find((raw, index) =>
      core.trackMatches(desired, playerTrack(raw, type, index))) || null;
  }

  function setTextTrack(id) {
    const snapshot = readSnapshot();
    const desired = snapshot?.textTracks.find((track) => track.id === id);
    const raw = rawTrackFor(desired, snapshot?.rawTextTracks || [], "text");
    if (snapshot?.player && raw) {
      resetPlaybackContext(true);
      call(snapshot.player, "setTimedTextTrack", raw);
      window.setTimeout(poll, 0);
    }
  }

  function setAudioTrack(id) {
    const snapshot = readSnapshot();
    const desired = snapshot?.audioTracks.find((track) => track.id === id);
    const raw = rawTrackFor(desired, snapshot?.rawAudioTracks || [], "audio");
    if (snapshot?.player && raw) {
      resetPlaybackContext(true);
      call(snapshot.player, "setAudioTrack", raw);
      window.setTimeout(poll, 0);
    }
  }

  function setPlaybackRate(value) {
    const rate = Math.min(2, Math.max(0.5, Number(value) || 1));
    const context = playerContext();
    if (context?.player) {
      call(context.player, "setPlaybackRate", rate);
    }
  }

  function invalidateTargetSelection() {
    loadController?.abort();
    loadController = null;
    if (reloadTimer) {
      window.clearTimeout(reloadTimer);
      reloadTimer = 0;
    }
    activeContextKey = "";
    currentState.targetCues = [];
    currentState.targetTrack = null;
    currentState.targetMode = targetMode;
    currentState.targetStatus = targetMode === "machine" ? "idle" : "loading";
    currentState.errorCode = "";
    postState();
    poll();
  }

  function playbackCommand(message) {
    const context = playerContext();
    const player = context?.player;
    if (!player) {
      return;
    }
    if (message.action === "seek") {
      call(player, "seek", Math.max(0, Number(message.timeMs) || 0));
    } else if (message.action === "play") {
      call(player, "play");
    } else if (message.action === "pause") {
      call(player, "pause");
    } else if (message.action === "toggle") {
      if (call(player, "getPaused")) {
        call(player, "play");
      } else {
        call(player, "pause");
      }
    }
  }

  function onMessage(event) {
    const message = event.data;
    if (event.source !== window || !message ||
      message.type !== "lingualayer-netflix-command" ||
      message.protocol !== protocol || message.channelId !== channelId) {
      return;
    }
    if (message.action === "connect") {
      if (!isWatchPage()) {
        return;
      }
      const wasConnected = connected;
      connected = true;
      if (!wasConnected) {
        targetTrackId = "";
      }
      targetMode = message.targetMode === "machine" ? "machine" : "human";
      const requestedTrackId = String(message.targetTrackId || "").trim();
      if (targetMode === "human" && requestedTrackId) {
        targetTrackId = requestedTrackId;
      }
      const requestedLanguage = String(message.targetLanguage || "").trim();
      if (requestedLanguage) {
        targetLanguage = requestedLanguage;
        if (targetMode === "human") {
          preferredTextLocale = requestedLanguage;
          writeSession(TARGET_LOCALE_KEY, requestedLanguage);
        }
      }
      if (Number.isFinite(Number(message.playbackRate))) {
        setPlaybackRate(message.playbackRate);
      }
      activeContextKey = "";
      postReady();
      poll();
      return;
    }
    if (message.action === "disconnect") {
      connected = false;
      resetPlaybackContext(false);
      return;
    }
    if (!connected) {
      return;
    }
    if (message.action === "setSourceTrack") {
      setTextTrack(String(message.trackId || ""));
    } else if (message.action === "setAudioTrack") {
      setAudioTrack(String(message.trackId || ""));
    } else if (message.action === "setTargetLanguage") {
      const requested = String(message.language || "").trim();
      if (requested && (requested !== targetLanguage || targetTrackId ||
        targetMode !== "human")) {
        targetLanguage = requested;
        targetTrackId = "";
        targetMode = "human";
        preferredTextLocale = requested;
        writeSession(TARGET_LOCALE_KEY, requested);
        invalidateTargetSelection();
      }
    } else if (message.action === "setTargetTrack") {
      const requestedId = String(message.trackId || "").trim();
      const requestedLanguage = String(message.language || "").trim();
      if (requestedId && (requestedId !== targetTrackId ||
        (requestedLanguage && requestedLanguage !== targetLanguage) ||
        targetMode !== "human")) {
        targetTrackId = requestedId;
        targetMode = "human";
        if (requestedLanguage) {
          targetLanguage = requestedLanguage;
          preferredTextLocale = requestedLanguage;
          writeSession(TARGET_LOCALE_KEY, requestedLanguage);
        }
        invalidateTargetSelection();
      }
    } else if (message.action === "setMachineTarget") {
      const requestedLanguage = String(message.language || "").trim();
      if (requestedLanguage && (targetMode !== "machine" ||
        requestedLanguage !== targetLanguage)) {
        targetMode = "machine";
        targetTrackId = "";
        targetLanguage = requestedLanguage;
        invalidateTargetSelection();
      }
    } else if (message.action === "setPlaybackRate") {
      setPlaybackRate(message.value);
    } else if (["seek", "play", "pause", "toggle"].includes(message.action)) {
      playbackCommand(message);
    } else if (message.action === "snapshot") {
      postState();
    }
  }

  window.addEventListener("message", onMessage);
  listeners.add(["message", onMessage]);
  const pollTimer = window.setInterval(poll, 250);
  const readyTimer = window.setInterval(() => {
    if (!connected) {
      postReady();
    }
  }, 1000);

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    loadController?.abort();
    window.clearInterval(pollTimer);
    window.clearInterval(readyTimer);
    if (reloadTimer) {
      window.clearTimeout(reloadTimer);
      reloadTimer = 0;
    }
    for (const [type, listener] of listeners) {
      window.removeEventListener(type, listener);
    }
    listeners.clear();
    if (JSON.parse === patchedParse) {
      JSON.parse = originalParse;
    }
    if (JSON.stringify === patchedStringify) {
      JSON.stringify = originalStringify;
    }
    if (window.__LINGUALAYER_NETFLIX_PAGE_RUNTIME__?.channelId === channelId) {
      delete window.__LINGUALAYER_NETFLIX_PAGE_RUNTIME__;
    }
  }

  window.__LINGUALAYER_NETFLIX_PAGE_RUNTIME__ = Object.freeze({
    version: runtimeVersion,
    protocol,
    channelId,
    dispose,
    diagnostics() {
      return Object.freeze({
        connected,
        generation,
        manifestCount: manifests.size,
        manifestSignatureCount: manifestSignatures.size,
        cueCacheCount: cueCache.size,
        currentMovieId: currentSnapshot?.movieId || "",
        adBlocked,
        adEpoch,
        stableMainPolls,
        sourceCueCount: currentState.sourceCues.length,
        targetCueCount: currentState.targetCues.length
      });
    }
  });

  window.addEventListener("pagehide", dispose, { once: true });
  listeners.add(["pagehide", dispose]);
  postReady();
  poll();
})();
