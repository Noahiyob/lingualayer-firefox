(function () {
  "use strict";

  const script = document.currentScript;
  const nonce = String(script?.dataset?.llNonce || "");
  const instanceId = String(script?.dataset?.llInstanceId || "");
  const parser = window.LLMinimalYouTubeParser;
  if (!/^[a-f0-9]{32}$/.test(nonce) ||
    !/^[a-f0-9]{32}$/.test(instanceId) || !parser) {
    return;
  }

  const runtimeVersion = "1.2.0";
  const STABLE_MAIN_POLLS = 3;
  const NO_CAPTION_POLLS = 6;
  const TARGET_RECOVERY_DELAY_MS = 45_000;
  const MAX_TIMER_DELAY_MS = 2_147_483_647;
  const previousRuntime = window.__LINGUALAYER_MINIMAL_RUNTIME__;
  let oldInstanceDisposed = false;
  if (previousRuntime && typeof previousRuntime.dispose === "function") {
    try {
      previousRuntime.dispose();
      oldInstanceDisposed = true;
    } catch {
      oldInstanceDisposed = false;
    }
  }

  let videoId = "";
  let generation = 0;
  let tracks = [];
  let selectedTrackId = "";
  let requestedSourceTrackId = "";
  let targetLanguage = "en";
  let targetGeneration = 0;
  let sourceCues = [];
  let targetCues = [];
  let sourceStatus = "idle";
  let targetStatus = "idle";
  let errorCode = "";
  let activeController = null;
  let activeJobKey = "";
  let completedJobKey = "";
  let targetRecoveryTimer = 0;
  let targetRecoveryKey = "";
  let targetRecoveryDue = false;
  let targetRecoveryUsedKey = "";
  let targetRecoveryRunningKey = "";
  let sourceLoadedKey = "";
  let potVideoId = "";
  let potValue = "";
  let lastStateSignature = "";
  let disposed = false;
  let pageReady = false;
  let isAd = false;
  let adBlocked = false;
  let adEpoch = 0;
  let playbackState = "main-waiting";
  let stablePollCount = 0;
  let stabilizingKey = "";
  let confirmedContextKey = "";
  let confirmedPlayerIdentity = 0;
  let noCaptionPollCount = 0;
  let noCaptionKey = "";
  let interval = 0;
  let pollCount = 0;
  let sourceAttempt = 0;
  let sourceContextRefreshCount = 0;
  let sourceBaseUrlRefreshed = false;
  let sourceBodyBytes = 0;
  let sourceErrorCode = "";
  let playerReady = false;
  let responseVideoMatches = false;
  let captionTrackCount = 0;
  let baseUrlFingerprintChanged = false;
  let potAvailable = false;
  let httpStatus = 0;
  let requestDurationMs = 0;
  let lastSourceBaseUrlFingerprint = "";
  let playerIds = new WeakMap();
  let nextPlayerId = 1;

  function diagnosticFields() {
    return {
      runtimeInstanceId: instanceId.slice(0, 8),
      runtimeVersion,
      oldInstanceDisposed,
      pageReady,
      pollCount,
      sourceAttempt,
      sourceContextRefreshCount,
      sourceBaseUrlRefreshed,
      sourceBodyBytes,
      sourceErrorCode,
      playerReady,
      responseVideoMatches,
      captionTrackCount,
      baseUrlFingerprintChanged,
      potAvailable,
      requestTransport: "fetch",
      httpStatus,
      bodyBytes: sourceBodyBytes,
      requestDurationMs,
      adBlocked,
      adEpoch,
      playbackState,
      stablePollCount
    };
  }

  function postReady() {
    if (disposed || !pageReady) {
      return;
    }
    window.postMessage({
      nonce,
      instanceId,
      type: "lingualayer-minimal-ready",
      ...diagnosticFields()
    }, "*");
  }

  function postState(force = false) {
    if (disposed || !pageReady) {
      return;
    }
    const signature = JSON.stringify({
      videoId,
      generation,
      tracks,
      selectedTrackId,
      sourceCount: sourceCues.length,
      targetCount: targetCues.length,
      sourceStatus,
      targetStatus,
      isAd,
      adBlocked,
      adEpoch,
      playbackState,
      stablePollCount,
      errorCode,
      sourceAttempt,
      sourceContextRefreshCount,
      sourceBaseUrlRefreshed,
      sourceBodyBytes,
      sourceErrorCode,
      playerReady,
      responseVideoMatches,
      captionTrackCount,
      baseUrlFingerprintChanged,
      potAvailable,
      httpStatus,
      requestDurationMs
    });
    if (!force && signature === lastStateSignature) {
      return;
    }
    lastStateSignature = signature;
    window.postMessage({
      nonce,
      instanceId,
      type: "lingualayer-minimal-state",
      videoId,
      generation,
      tracks,
      selectedTrackId,
      sourceCues,
      targetCues,
      sourceStatus,
      targetStatus,
      isAd,
      adBlocked,
      adEpoch,
      playbackState,
      errorCode,
      ...diagnosticFields()
    }, "*");
  }

  function plainText(value) {
    return String(value?.simpleText ||
      value?.runs?.map((part) => part?.text || "").join("") || "")
      .trim();
  }

  function trackId(track, index) {
    const vssId = String(track?.vssId || track?.vss_id || "");
    const language = String(track?.languageCode || track?.language_code || "und");
    const kind = String(track?.kind || (vssId.startsWith("a.") ? "asr" : "manual"));
    return (vssId || `${language}:${kind}:${index}`).slice(0, 160);
  }

  function normalizeTracks(rawTracks) {
    return rawTracks.map((track, index) => {
      const id = trackId(track, index);
      const language = String(
        track?.languageCode || track?.language_code || "und"
      ).slice(0, 24);
      const kind = String(track?.kind ||
        (id.startsWith("a.") ? "asr" : "manual")).slice(0, 24);
      return {
        id,
        language,
        label: (plainText(track?.name) || language).slice(0, 120),
        kind,
        isAsr: kind === "asr" || id.startsWith("a.")
      };
    });
  }

  function playerResponse(player) {
    try {
      const response = player?.getPlayerResponse?.();
      return typeof response === "string" ? JSON.parse(response) : response;
    } catch {
      return null;
    }
  }

  function playerCandidate(value) {
    return value && typeof value.getPlayerResponse === "function" ? value : null;
  }

  function scanPlayerObject(node) {
    if (!node) {
      return null;
    }
    const direct = playerCandidate(node);
    if (direct) {
      return direct;
    }
    let names = [];
    try {
      names = Object.getOwnPropertyNames(node).slice(0, 240);
    } catch {
      return null;
    }
    for (const name of names) {
      try {
        const candidate = playerCandidate(node[name]);
        if (candidate) {
          return candidate;
        }
      } catch {
        continue;
      }
    }
    return null;
  }

  function findPlayer() {
    const moviePlayer = document.querySelector("#movie_player");
    const direct = scanPlayerObject(moviePlayer);
    if (direct) {
      return direct;
    }
    const playerElement = document.querySelector("ytd-player");
    try {
      const api = playerCandidate(playerElement?.getPlayer?.());
      if (api) {
        return api;
      }
    } catch {
      // The 500 ms cycle retries when YouTube is still constructing the API.
    }
    return scanPlayerObject(playerElement);
  }

  function rawCaptionTracks(response) {
    const value = response?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    return Array.isArray(value) ? value : [];
  }

  function watchVideoId() {
    if (window.location.pathname !== "/watch") {
      return "";
    }
    try {
      return new URL(window.location.href).searchParams.get("v") || "";
    } catch {
      return "";
    }
  }

  function fingerprint(value) {
    const text = String(value || "");
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return `${text.length}:${(hash >>> 0).toString(36)}`;
  }

  function playerIdentity(player) {
    if (!player || (typeof player !== "object" && typeof player !== "function")) {
      return 0;
    }
    let identity = playerIds.get(player);
    if (!identity) {
      identity = nextPlayerId;
      nextPlayerId += 1;
      playerIds.set(player, identity);
    }
    return identity;
  }

  function rawTrackBaseUrl(track) {
    return String(track?.baseUrl || track?.base_url || "");
  }

  function activeTrackId(player, normalized) {
    let active = null;
    try {
      active = player?.getOption?.("captions", "track") || null;
    } catch {
      active = null;
    }
    if (!active) {
      return "";
    }
    const activeVss = String(active.vssId || active.vss_id || "");
    const activeLanguage = String(
      active.languageCode || active.language_code || ""
    );
    return normalized.find((track) =>
      (activeVss && track.id === activeVss) ||
      (!activeVss && track.language === activeLanguage))?.id || "";
  }

  function captionModuleReady(player) {
    if (typeof player?.getOption !== "function") {
      return true;
    }
    try {
      const tracklist = player.getOption(
        "captions", "tracklist", { includeAsr: true }
      );
      return Array.isArray(tracklist) && tracklist.length > 0;
    } catch {
      return false;
    }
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
      return Boolean(rect && rect.width > 0 && rect.height > 0);
    } catch {
      return false;
    }
  }

  function mainVideoFor(moviePlayer) {
    if (!moviePlayer || moviePlayer.closest?.("ytd-miniplayer") ||
      moviePlayer.classList?.contains("ytp-player-minimized")) {
      return null;
    }
    const video = moviePlayer.querySelector?.("video.html5-main-video") ||
      moviePlayer.querySelector?.("video") || null;
    if (!video || (typeof moviePlayer.contains === "function" &&
      !moviePlayer.contains(video)) || video.closest?.("ytd-miniplayer")) {
      return null;
    }
    return video;
  }

  function playerInAd(player, moviePlayer) {
    if (typeof player?.getAdState === "function") {
      try {
        const state = player.getAdState();
        if (state !== null && state !== undefined && Number(state) !== -1) {
          return true;
        }
      } catch {
        return true;
      }
    }
    if (moviePlayer?.classList?.contains("ad-showing") ||
      moviePlayer?.classList?.contains("ad-interrupting")) {
      return true;
    }
    try {
      const data = player?.getVideoData?.();
      if (data?.isAd === true || data?.is_ad === true) {
        return true;
      }
    } catch {
      return true;
    }
    const adNodes = moviePlayer?.querySelectorAll?.([
      ".ytp-ad-player-overlay",
      ".ytp-ad-player-overlay-layout",
      ".ytp-ad-text-overlay",
      ".ytp-ad-preview-container",
      ".ytp-ad-skip-button-container",
      ".ytp-ad-overlay-container",
      ".ytp-ad-action-interstitial",
      ".ytp-ad-simple-ad-badge"
    ].join(", ")) || [];
    return Array.from(adNodes).some(visibleElement);
  }

  function readPlayerSnapshot() {
    const currentUrlVideoId = watchVideoId();
    playerReady = false;
    responseVideoMatches = false;
    captionTrackCount = 0;
    if (!currentUrlVideoId) {
      return { urlVideoId: "", adSignal: false };
    }
    const moviePlayer = document.querySelector("#movie_player");
    const player = findPlayer();
    playerReady = Boolean(player);
    if (!player) {
      return {
        urlVideoId: currentUrlVideoId,
        moviePlayer,
        player: null,
        adSignal: playerInAd(null, moviePlayer)
      };
    }
    const response = playerResponse(player);
    const nextVideoId = String(response?.videoDetails?.videoId || "");
    responseVideoMatches = Boolean(
      nextVideoId && nextVideoId === currentUrlVideoId
    );
    const rawTracks = rawCaptionTracks(response);
    captionTrackCount = rawTracks.length;
    return {
      urlVideoId: currentUrlVideoId,
      moviePlayer,
      player,
      playerIdentity: playerIdentity(player),
      mainVideo: mainVideoFor(moviePlayer),
      response,
      responseVideoId: nextVideoId,
      responseMatches: responseVideoMatches,
      rawTracks,
      adSignal: playerInAd(player, moviePlayer)
    };
  }

  function contextFromSnapshot(snapshot) {
    if (!snapshot?.player || !snapshot.mainVideo ||
      !snapshot.responseVideoId || !snapshot.responseMatches) {
      return null;
    }
    if (snapshot.adSignal) {
      return null;
    }
    const rawTracks = snapshot.rawTracks;
    if (!rawTracks.length || !captionModuleReady(snapshot.player)) {
      return null;
    }
    const normalized = normalizeTracks(rawTracks);
    const activeId = activeTrackId(snapshot.player, normalized);
    const requested = normalized.some((track) =>
      track.id === requestedSourceTrackId) ? requestedSourceTrackId : "";
    if (!requested && typeof snapshot.player.getOption === "function" &&
      !activeId) {
      return null;
    }
    const nextSelectedTrackId = requested || activeId || normalized[0]?.id || "";
    const selectedIndex = normalized.findIndex((track) =>
      track.id === nextSelectedTrackId);
    const selectedBaseUrl = rawTrackBaseUrl(rawTracks[selectedIndex]);
    if (selectedIndex < 0 || !selectedBaseUrl ||
      !allowedTimedTextUrl(selectedBaseUrl)) {
      return null;
    }
    capturePot(snapshot.responseVideoId);
    potAvailable = Boolean(potValue && potVideoId === snapshot.responseVideoId);
    const trackRevision = rawTracks.map((track, index) =>
      `${trackId(track, index)}:${fingerprint(rawTrackBaseUrl(track))}`
    ).join("|");
    const recoveryKey = [
      snapshot.playerIdentity,
      fingerprint(trackRevision),
      fingerprint(selectedBaseUrl),
      potValue ? fingerprint(potValue) : "no-pot"
    ].join("|");
    const mainVideoIdentity = playerIdentity(snapshot.mainVideo);
    return {
      player: snapshot.player,
      mainVideo: snapshot.mainVideo,
      playerIdentity: snapshot.playerIdentity,
      mainVideoIdentity,
      response: snapshot.response,
      videoId: snapshot.responseVideoId,
      rawTracks,
      tracks: normalized,
      selectedTrackId: nextSelectedTrackId,
      recoveryKey,
      contextKey: `${snapshot.responseVideoId}|${snapshot.playerIdentity}|` +
        `${mainVideoIdentity}|${nextSelectedTrackId}`
    };
  }

  function abortActiveRequest() {
    activeController?.abort();
    activeController = null;
    activeJobKey = "";
  }

  function clearTargetRecovery() {
    if (targetRecoveryTimer) {
      window.clearTimeout(targetRecoveryTimer);
    }
    targetRecoveryTimer = 0;
    targetRecoveryKey = "";
    targetRecoveryDue = false;
    targetRecoveryUsedKey = "";
    targetRecoveryRunningKey = "";
  }

  function resetStability() {
    stablePollCount = 0;
    stabilizingKey = "";
    noCaptionPollCount = 0;
    noCaptionKey = "";
  }

  function neutralizeInterruptedJob() {
    const recoveryPending = Boolean(
      targetRecoveryTimer || targetRecoveryDue
    );
    const interrupted = sourceStatus === "loading" ||
      (targetStatus === "loading" && !recoveryPending);
    if (sourceStatus === "loading") {
      sourceStatus = sourceCues.length ? "ready" : "idle";
      sourceErrorCode = "";
    } else if (!sourceCues.length && sourceStatus === "error") {
      sourceStatus = "idle";
    }
    if (targetStatus === "loading" && !recoveryPending) {
      targetStatus = targetCues.length ? "ready" : "idle";
    } else if (!targetCues.length && targetStatus === "error") {
      targetStatus = "idle";
    }
    if (!recoveryPending) {
      errorCode = "";
    }
    if (interrupted) {
      completedJobKey = "";
    }
  }

  function enterAdBlocked() {
    if (adBlocked && playbackState === "ad-blocked") {
      isAd = true;
      postState();
      return;
    }
    const newAdSignal = playbackState !== "ad-blocked";
    isAd = true;
    adBlocked = true;
    playbackState = "ad-blocked";
    if (newAdSignal) {
      adEpoch += 1;
    }
    resetStability();
    abortActiveRequest();
    neutralizeInterruptedJob();
    postState(true);
  }

  function noteNoCaptions(snapshot) {
    const candidate = snapshot?.player && snapshot.mainVideo &&
      snapshot.responseMatches && snapshot.rawTracks?.length === 0;
    if (!candidate) {
      noCaptionPollCount = 0;
      noCaptionKey = "";
      return;
    }
    const key = `${snapshot.urlVideoId}|${snapshot.playerIdentity}|` +
      `${playerIdentity(snapshot.mainVideo)}`;
    if (key === noCaptionKey) {
      noCaptionPollCount += 1;
    } else {
      noCaptionKey = key;
      noCaptionPollCount = 1;
    }
    if (noCaptionPollCount >= NO_CAPTION_POLLS && !sourceCues.length) {
      sourceStatus = "error";
      targetStatus = "idle";
      sourceErrorCode = "NO_CAPTIONS";
      errorCode = "NO_CAPTIONS";
    }
  }

  function advanceMainState(snapshot) {
    isAd = Boolean(snapshot.adSignal);
    if (isAd) {
      enterAdBlocked();
      return null;
    }
    const context = contextFromSnapshot(snapshot);
    if (!context) {
      stablePollCount = 0;
      stabilizingKey = "";
      playbackState = adBlocked ? "main-stabilizing" : "main-waiting";
      noteNoCaptions(snapshot);
      postState();
      return null;
    }
    noCaptionPollCount = 0;
    noCaptionKey = "";
    tracks = context.tracks;
    selectedTrackId = context.selectedTrackId;
    if (sourceErrorCode === "NO_CAPTIONS") {
      sourceStatus = "idle";
      sourceErrorCode = "";
      errorCode = "";
      completedJobKey = "";
    }
    if (!adBlocked && playbackState === "main-ready" &&
      confirmedContextKey === context.contextKey) {
      return context;
    }
    if (stabilizingKey === context.contextKey) {
      stablePollCount += 1;
    } else {
      if (playbackState === "main-ready") {
        abortActiveRequest();
        neutralizeInterruptedJob();
      }
      stabilizingKey = context.contextKey;
      stablePollCount = 1;
    }
    playbackState = "main-stabilizing";
    if (stablePollCount < STABLE_MAIN_POLLS) {
      postState();
      return null;
    }
    adBlocked = false;
    playbackState = "main-ready";
    confirmedContextKey = context.contextKey;
    confirmedPlayerIdentity = context.playerIdentity;
    postState(true);
    return context;
  }

  function resetForVideo(nextVideoId) {
    clearTargetRecovery();
    abortActiveRequest();
    videoId = nextVideoId;
    generation += 1;
    requestedSourceTrackId = "";
    selectedTrackId = "";
    sourceCues = [];
    targetCues = [];
    targetGeneration += 1;
    sourceStatus = "idle";
    targetStatus = "idle";
    errorCode = "";
    completedJobKey = "";
    sourceLoadedKey = "";
    potVideoId = nextVideoId;
    potValue = "";
    potAvailable = false;
    isAd = false;
    adBlocked = false;
    playbackState = "main-waiting";
    confirmedContextKey = "";
    confirmedPlayerIdentity = 0;
    resetStability();
    sourceAttempt = 0;
    sourceContextRefreshCount = 0;
    sourceBaseUrlRefreshed = false;
    sourceBodyBytes = 0;
    sourceErrorCode = "";
    baseUrlFingerprintChanged = false;
    httpStatus = 0;
    requestDurationMs = 0;
    lastSourceBaseUrlFingerprint = "";
    postState(true);
  }

  function allowedTimedTextUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" &&
        ["youtube.com", "www.youtube.com", "m.youtube.com"]
          .includes(url.hostname) && url.pathname === "/api/timedtext";
    } catch {
      return false;
    }
  }

  function capturePot(currentVideoId) {
    if (!currentVideoId || potVideoId !== currentVideoId) {
      potVideoId = currentVideoId;
      potValue = "";
    }
    let entries = [];
    try {
      entries = window.performance?.getEntriesByType?.("resource") || [];
    } catch {
      return;
    }
    for (let index = entries.length - 1;
      index >= Math.max(0, entries.length - 200); index -= 1) {
      const name = String(entries[index]?.name || "");
      if (!allowedTimedTextUrl(name)) {
        continue;
      }
      const url = new URL(name);
      if (url.searchParams.get("v") === currentVideoId &&
        url.searchParams.get("pot")) {
        potValue = url.searchParams.get("pot");
        return;
      }
    }
  }

  function jobContext(expectedVideoId, expectedGeneration,
    expectedAdEpoch, expectedPlayerIdentity, signal) {
    if (disposed || signal?.aborted || videoId !== expectedVideoId ||
      generation !== expectedGeneration) {
      throw codedError(adBlocked || adEpoch !== expectedAdEpoch ?
        "STALE_AD_STATE" : "STALE_REQUEST");
    }
    const snapshot = readPlayerSnapshot();
    if (snapshot.adSignal) {
      enterAdBlocked();
      throw codedError("STALE_AD_STATE");
    }
    if (adBlocked || playbackState !== "main-ready" ||
      adEpoch !== expectedAdEpoch) {
      throw codedError("STALE_AD_STATE");
    }
    const context = contextFromSnapshot(snapshot);
    if (!context || context.videoId !== expectedVideoId ||
      context.playerIdentity !== expectedPlayerIdentity ||
      confirmedPlayerIdentity !== expectedPlayerIdentity) {
      throw codedError("STALE_REQUEST");
    }
    return context;
  }

  function currentTrackResource(expectedVideoId, expectedGeneration,
    expectedAdEpoch, expectedPlayerIdentity, expectedTrackId, signal,
    role = "target") {
    const context = jobContext(
      expectedVideoId,
      expectedGeneration,
      expectedAdEpoch,
      expectedPlayerIdentity,
      signal
    );
    const index = context.tracks.findIndex((track) =>
      track.id === expectedTrackId);
    const rawTrack = context.rawTracks[index];
    const baseUrl = rawTrackBaseUrl(rawTrack);
    if (index < 0 || !baseUrl) {
      throw codedError(role === "source" ?
        "TRACKS_NOT_READY" : "TRACK_NOT_FOUND");
    }
    if (!allowedTimedTextUrl(baseUrl)) {
      throw codedError("URL_REJECTED");
    }
    return {
      baseUrl,
      recoveryKey: context.recoveryKey
    };
  }

  function captionUrl(baseUrl, tlang, usePot) {
    const url = new URL(baseUrl);
    url.searchParams.set("fmt", "json3");
    if (tlang) {
      url.searchParams.set("tlang", tlang);
    } else {
      url.searchParams.delete("tlang");
    }
    if (!url.searchParams.has("c")) {
      url.searchParams.set("c", "WEB");
    }
    if (usePot && potValue && !url.searchParams.has("pot")) {
      url.searchParams.set("pot", potValue);
    }
    return url.href;
  }

  function codedError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
  }

  function waitForRetry(delayMs, signal) {
    if (!delayMs) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(codedError("ABORTED"));
        return;
      }
      const onAbort = () => {
        window.clearTimeout(timer);
        reject(codedError("ABORTED"));
      };
      const timer = window.setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, delayMs);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  function textByteLength(value) {
    return new TextEncoder().encode(String(value || "")).byteLength;
  }

  function monotonicNow() {
    try {
      if (typeof window.performance?.now === "function") {
        return window.performance.now();
      }
    } catch {
      // Date.now remains sufficient for safe duration diagnostics.
    }
    return Date.now();
  }

  function retryAfterMs(value) {
    const text = String(value || "").trim();
    if (!text) {
      return null;
    }
    const seconds = Number(text);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(MAX_TIMER_DELAY_MS, Math.round(seconds * 1000));
    }
    const timestamp = Date.parse(text);
    if (!Number.isFinite(timestamp)) {
      return null;
    }
    return Math.min(
      MAX_TIMER_DELAY_MS,
      Math.max(0, timestamp - Date.now())
    );
  }

  function retryDelay(error, attempt, role) {
    if (attempt <= 0) {
      return 0;
    }
    if (role === "source" && [
      "EMPTY_BODY", "PLAYER_NOT_READY", "TRACKS_NOT_READY"
    ].includes(error.code)) {
      return attempt === 1 ? 300 : 700;
    }
    if (["HTTP_403", "HTTP_429", "HTTP_OTHER", "FETCH_FAILED", "TIMEOUT"]
      .includes(error.code)) {
      if (Number.isFinite(error.retryAfterMs) && error.retryAfterMs >= 0) {
        return error.retryAfterMs;
      }
      return attempt === 1 ? 1000 : 3000;
    }
    return 0;
  }

  function scheduleTargetRecovery(jobKey, targetError, expected) {
    if (targetError?.code !== "HTTP_429" ||
      targetRecoveryUsedKey === jobKey || targetRecoveryTimer ||
      targetRecoveryDue) {
      return false;
    }
    const retryAfter = Number(targetError.retryAfterMs);
    const delay = Number.isFinite(retryAfter) && retryAfter >= 0 ?
      Math.max(TARGET_RECOVERY_DELAY_MS, retryAfter) :
      TARGET_RECOVERY_DELAY_MS;
    targetRecoveryKey = jobKey;
    targetRecoveryUsedKey = jobKey;
    targetRecoveryDue = false;
    targetStatus = "loading";
    errorCode = "TARGET_RETRY_PENDING";
    completedJobKey = jobKey;
    const timer = window.setTimeout(() => {
      if (targetRecoveryTimer !== timer) {
        return;
      }
      targetRecoveryTimer = 0;
      if (disposed || videoId !== expected.videoId ||
        generation !== expected.generation ||
        targetGeneration !== expected.targetGeneration ||
        targetLanguage !== expected.targetLanguage ||
        targetRecoveryKey !== jobKey) {
        clearTargetRecovery();
        return;
      }
      targetRecoveryDue = true;
      completedJobKey = "";
      postState(true);
      poll();
    }, delay);
    targetRecoveryTimer = timer;
    return true;
  }

  async function fetchText(url, parentSignal) {
    const controller = new AbortController();
    let timedOut = false;
    let status = 0;
    const startedAt = monotonicNow();
    const abort = () => controller.abort();
    parentSignal.addEventListener("abort", abort, { once: true });
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 8000);
    try {
      const response = await fetch(url, {
        credentials: "include",
        cache: "no-store",
        signal: controller.signal
      });
      status = Number(response.status || 0);
      if (!response.ok) {
        const error = codedError(response.status === 403 ? "HTTP_403" :
          response.status === 429 ? "HTTP_429" : "HTTP_OTHER");
        error.retryAfterMs = retryAfterMs(response.headers.get("retry-after"));
        throw error;
      }
      const declared = Number(response.headers.get("content-length") || 0);
      if (declared > 8_000_000) {
        throw codedError("RESPONSE_TOO_LARGE");
      }
      const text = await response.text();
      if (!text) {
        const error = codedError("EMPTY_BODY");
        error.bodyBytes = 0;
        throw error;
      }
      if (text.length > 8_000_000) {
        throw codedError("RESPONSE_TOO_LARGE");
      }
      return {
        text,
        bodyBytes: textByteLength(text),
        httpStatus: status,
        requestDurationMs: Math.max(0, Math.round(monotonicNow() - startedAt))
      };
    } catch (error) {
      const result = error?.code ? error : codedError("FETCH_FAILED");
      result.httpStatus = status;
      result.requestDurationMs = Math.max(
        0, Math.round(monotonicNow() - startedAt)
      );
      if (parentSignal.aborted) {
        const aborted = codedError("ABORTED");
        aborted.httpStatus = status;
        aborted.requestDurationMs = result.requestDurationMs;
        throw aborted;
      }
      if (timedOut) {
        const timeout = codedError("TIMEOUT");
        timeout.httpStatus = status;
        timeout.requestDurationMs = result.requestDurationMs;
        throw timeout;
      }
      throw result;
    } finally {
      window.clearTimeout(timer);
      parentSignal.removeEventListener("abort", abort);
    }
  }

  async function fetchTrack(expectedVideoId, expectedGeneration,
    expectedAdEpoch, expectedPlayerIdentity, trackIdValue, tlang, signal,
    role = "target", usePotInitially = false, maxAttempts = 3) {
    let lastError = codedError("FETCH_FAILED");
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      jobContext(expectedVideoId, expectedGeneration, expectedAdEpoch,
        expectedPlayerIdentity, signal);
      const delay = retryDelay(lastError, attempt, role);
      if (role === "target" && attempt > 0 &&
        lastError.code === "HTTP_429") {
        targetStatus = "loading";
        errorCode = "TARGET_RETRY_PENDING";
        postState(true);
      }
      await waitForRetry(delay, signal);
      jobContext(expectedVideoId, expectedGeneration, expectedAdEpoch,
        expectedPlayerIdentity, signal);
      if (role === "target" && errorCode === "TARGET_RETRY_PENDING") {
        errorCode = "";
        postState(true);
      }
      let resource = null;
      if (role === "source") {
        sourceAttempt = attempt + 1;
        sourceContextRefreshCount += 1;
        sourceBaseUrlRefreshed = attempt > 0;
        sourceBodyBytes = 0;
        sourceErrorCode = "";
        httpStatus = 0;
        requestDurationMs = 0;
        postState(true);
      }
      try {
        resource = currentTrackResource(
          expectedVideoId,
          expectedGeneration,
          expectedAdEpoch,
          expectedPlayerIdentity,
          trackIdValue,
          signal,
          role
        );
        if (role === "source") {
          const nextFingerprint = fingerprint(resource.baseUrl);
          baseUrlFingerprintChanged = Boolean(
            lastSourceBaseUrlFingerprint &&
            lastSourceBaseUrlFingerprint !== nextFingerprint
          );
          lastSourceBaseUrlFingerprint = nextFingerprint;
        }
        const result = await fetchText(
          captionUrl(
            resource.baseUrl,
            tlang,
            attempt > 0 || usePotInitially
          ),
          signal
        );
        if (role === "source") {
          sourceBodyBytes = result.bodyBytes;
          sourceErrorCode = "";
          httpStatus = result.httpStatus;
          requestDurationMs = result.requestDurationMs;
        }
        jobContext(expectedVideoId, expectedGeneration, expectedAdEpoch,
          expectedPlayerIdentity, signal);
        let cues;
        try {
          cues = parser.parseJson3(result.text);
        } catch {
          throw codedError("INVALID_JSON");
        }
        if (!cues.length) {
          throw codedError("NO_CUES");
        }
        return cues;
      } catch (error) {
        lastError = error?.code ? error : codedError("FETCH_FAILED");
        if (resource?.recoveryKey) {
          lastError.recoveryKey = resource.recoveryKey;
        }
        if (!["ABORTED", "STALE_AD_STATE", "STALE_REQUEST"]
          .includes(lastError.code)) {
          try {
            jobContext(expectedVideoId, expectedGeneration, expectedAdEpoch,
              expectedPlayerIdentity, signal);
          } catch (staleError) {
            lastError = staleError?.code ? staleError :
              codedError("STALE_REQUEST");
          }
        }
        if (["ABORTED", "STALE_AD_STATE", "STALE_REQUEST"]
          .includes(lastError.code)) {
          throw lastError;
        }
        if (role === "source") {
          if (Number.isFinite(Number(error?.bodyBytes))) {
            sourceBodyBytes = Math.max(0, Number(error.bodyBytes));
          }
          if (Number.isFinite(Number(error?.httpStatus))) {
            httpStatus = Math.max(0, Number(error.httpStatus));
          }
          if (Number.isFinite(Number(error?.requestDurationMs))) {
            requestDurationMs = Math.max(
              0, Number(error.requestDurationMs)
            );
          }
          sourceErrorCode = lastError.code;
          postState(true);
        }
        if (["TRACK_NOT_FOUND", "URL_REJECTED",
          "RESPONSE_TOO_LARGE", "INVALID_JSON", "NO_CUES"]
          .includes(lastError.code)) {
          throw lastError;
        }
        if (role !== "source" && [
          "PLAYER_NOT_READY", "TRACKS_NOT_READY"
        ].includes(lastError.code)) {
          throw lastError;
        }
      }
    }
    throw lastError;
  }

  function sameLanguage(left, right) {
    const a = String(left || "").toLocaleLowerCase();
    const b = String(right || "").toLocaleLowerCase();
    return a === b || a.split("-")[0] === b.split("-")[0];
  }

  function jobKeyFor(context) {
    return `${context.videoId}|${generation}|${context.selectedTrackId}|` +
      `${targetLanguage}|${targetGeneration}`;
  }

  function recoveryJobKeyFor(context, recoveryKey = context.recoveryKey) {
    return `${jobKeyFor(context)}|recovery:${recoveryKey}`;
  }

  function currentJobStillOwns(controller, expectedVideoId,
    expectedGeneration, expectedAdEpoch, expectedPlayerIdentity) {
    if (disposed || activeController !== controller ||
      controller.signal.aborted || videoId !== expectedVideoId ||
      generation !== expectedGeneration) {
      return false;
    }
    try {
      jobContext(expectedVideoId, expectedGeneration, expectedAdEpoch,
        expectedPlayerIdentity, controller.signal);
      return true;
    } catch {
      return false;
    }
  }

  async function loadJob(context, controller, jobKey,
    isTargetRecovery = false) {
    const expectedVideoId = context.videoId;
    const expectedGeneration = generation;
    const expectedAdEpoch = adEpoch;
    const expectedPlayerIdentity = context.playerIdentity;
    const expectedTargetGeneration = targetGeneration;
    const expectedTargetLanguage = targetLanguage;
    const sourceTrack = context.tracks.find((track) =>
      track.id === context.selectedTrackId);
    if (!sourceTrack) {
      return;
    }
    const sourceKey = `${expectedVideoId}|${expectedGeneration}|${sourceTrack.id}`;
    const useRecoveryPot = sourceStatus === "error" &&
      sourceErrorCode === "EMPTY_BODY" && potAvailable;
    errorCode = "";
    targetCues = [];
    targetStatus = "idle";
    if (sourceLoadedKey !== sourceKey || !sourceCues.length) {
      sourceCues = [];
      sourceStatus = "loading";
      sourceAttempt = 0;
      sourceContextRefreshCount = 0;
      sourceBaseUrlRefreshed = false;
      sourceBodyBytes = 0;
      sourceErrorCode = "";
      postState(true);
      try {
        const cues = await fetchTrack(
          expectedVideoId,
          expectedGeneration,
          expectedAdEpoch,
          expectedPlayerIdentity,
          sourceTrack.id,
          "",
          controller.signal,
          "source",
          useRecoveryPot
        );
        if (!currentJobStillOwns(
          controller, expectedVideoId, expectedGeneration,
          expectedAdEpoch, expectedPlayerIdentity)) {
          return;
        }
        sourceCues = cues;
        sourceLoadedKey = sourceKey;
        sourceStatus = "ready";
        sourceErrorCode = "";
        postState(true);
      } catch (error) {
        if (!currentJobStillOwns(
          controller, expectedVideoId, expectedGeneration,
          expectedAdEpoch, expectedPlayerIdentity)) {
          return;
        }
        sourceStatus = "error";
        targetStatus = "idle";
        errorCode = String(error?.code || "FETCH_FAILED");
        sourceErrorCode = errorCode;
        postState(true);
        completedJobKey = recoveryJobKeyFor(
          context, String(error?.recoveryKey || context.recoveryKey)
        );
        return;
      }
    } else {
      sourceStatus = "ready";
      postState(true);
    }

    if (targetGeneration !== expectedTargetGeneration) {
      targetCues = [];
      targetStatus = "idle";
      errorCode = "";
      completedJobKey = "";
      postState(true);
      return;
    }

    targetStatus = "loading";
    errorCode = "";
    postState(true);
    const humanTarget = context.tracks.find((track) =>
      track.id !== sourceTrack.id && !track.isAsr &&
      sameLanguage(track.language, expectedTargetLanguage));
    let targetError = null;
    if (humanTarget) {
      try {
        targetCues = await fetchTrack(
          expectedVideoId,
          expectedGeneration,
          expectedAdEpoch,
          expectedPlayerIdentity,
          humanTarget.id,
          "",
          controller.signal,
          "target",
          false,
          1
        );
      } catch (error) {
        targetError = error;
      }
    }
    if (!targetCues.length) {
      try {
        targetCues = await fetchTrack(
          expectedVideoId,
          expectedGeneration,
          expectedAdEpoch,
          expectedPlayerIdentity,
          sourceTrack.id,
          expectedTargetLanguage,
          controller.signal,
          "target",
          false,
          humanTarget ? 2 : 3
        );
        targetError = null;
      } catch (error) {
        targetError = error;
      }
    }
    if (!currentJobStillOwns(
      controller, expectedVideoId, expectedGeneration,
      expectedAdEpoch, expectedPlayerIdentity) ||
      targetGeneration !== expectedTargetGeneration) {
      return;
    }
    let finalContext = null;
    try {
      finalContext = jobContext(
        expectedVideoId,
        expectedGeneration,
        expectedAdEpoch,
        expectedPlayerIdentity,
        controller.signal
      );
    } catch {
      return;
    }
    const finalNormalJobKey = finalContext &&
      finalContext.videoId === expectedVideoId &&
      finalContext.selectedTrackId === context.selectedTrackId ?
      jobKeyFor(finalContext) : jobKey;
    if (targetCues.length) {
      targetStatus = "ready";
      errorCode = "";
      completedJobKey = finalNormalJobKey;
      clearTargetRecovery();
    } else if (scheduleTargetRecovery(
      finalNormalJobKey,
      targetError,
      {
        videoId: expectedVideoId,
        generation: expectedGeneration,
        targetGeneration: expectedTargetGeneration,
        targetLanguage: expectedTargetLanguage
      }
    )) {
      targetStatus = "loading";
      errorCode = "TARGET_RETRY_PENDING";
    } else {
      targetStatus = "error";
      errorCode = String(targetError?.code || "TARGET_UNAVAILABLE");
      completedJobKey = isTargetRecovery ? finalNormalJobKey :
        recoveryJobKeyFor(
          finalContext || context,
          String(targetError?.recoveryKey ||
            finalContext?.recoveryKey || context.recoveryKey)
        );
    }
    postState(true);
  }

  function startJob(context) {
    if (disposed || !pageReady || adBlocked ||
      playbackState !== "main-ready") {
      return;
    }
    const jobKey = jobKeyFor(context);
    if (targetRecoveryKey && targetRecoveryKey !== jobKey &&
      (targetRecoveryTimer || targetRecoveryDue ||
        targetRecoveryRunningKey)) {
      clearTargetRecovery();
    }
    const isTargetRecovery = targetRecoveryDue &&
      targetRecoveryKey === jobKey;
    if (activeController && activeJobKey === jobKey) {
      return;
    }
    if (activeController && sourceStatus === "loading") {
      return;
    }
    if (targetRecoveryTimer && targetRecoveryKey === jobKey) {
      return;
    }
    if (!isTargetRecovery && (completedJobKey === jobKey ||
      completedJobKey === recoveryJobKeyFor(context))) {
      return;
    }
    abortActiveRequest();
    const controller = new AbortController();
    activeController = controller;
    activeJobKey = jobKey;
    if (isTargetRecovery) {
      targetRecoveryDue = false;
      targetRecoveryRunningKey = jobKey;
    }
    loadJob(context, controller, jobKey, isTargetRecovery).finally(() => {
      if (isTargetRecovery && targetRecoveryRunningKey === jobKey) {
        if (controller.signal.aborted &&
          targetRecoveryUsedKey === jobKey &&
          targetRecoveryKey === jobKey) {
          targetRecoveryDue = true;
          targetStatus = "loading";
          errorCode = "TARGET_RETRY_PENDING";
          completedJobKey = jobKey;
          postState(true);
        }
        targetRecoveryRunningKey = "";
      }
      if (activeController === controller) {
        activeController = null;
        activeJobKey = "";
      }
    });
  }

  function poll() {
    if (disposed || !pageReady) {
      return;
    }
    pollCount += 1;
    const nextUrlVideoId = watchVideoId();
    if (nextUrlVideoId !== videoId) {
      resetForVideo(nextUrlVideoId);
    }
    if (!nextUrlVideoId) {
      postState();
      return;
    }
    const snapshot = readPlayerSnapshot();
    const context = advanceMainState(snapshot);
    if (!context) {
      return;
    }
    postState();
    if (selectedTrackId) {
      startJob(context);
    }
  }

  function onMessage(event) {
    const message = event.data;
    if (event.source !== window || !message || message.nonce !== nonce ||
      message.instanceId !== instanceId ||
      message.type !== "lingualayer-minimal-command") {
      return;
    }
    if (message.dispose === true) {
      dispose();
      return;
    }
    if (message.sourceTrackId && tracks.some((track) =>
      track.id === message.sourceTrackId)) {
      clearTargetRecovery();
      requestedSourceTrackId = String(message.sourceTrackId);
      targetGeneration += 1;
      selectedTrackId = requestedSourceTrackId;
      sourceCues = [];
      targetCues = [];
      sourceStatus = "idle";
      targetStatus = "idle";
      errorCode = "";
      sourceLoadedKey = "";
      completedJobKey = "";
      sourceAttempt = 0;
      sourceContextRefreshCount = 0;
      sourceBaseUrlRefreshed = false;
      sourceBodyBytes = 0;
      sourceErrorCode = "";
      baseUrlFingerprintChanged = false;
      httpStatus = 0;
      requestDurationMs = 0;
      lastSourceBaseUrlFingerprint = "";
      playbackState = "main-waiting";
      confirmedContextKey = "";
      confirmedPlayerIdentity = 0;
      resetStability();
      abortActiveRequest();
      postState(true);
    }
    if (/^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$/.test(
      String(message.targetLanguage || "")) &&
      message.targetLanguage !== targetLanguage) {
      clearTargetRecovery();
      targetLanguage = String(message.targetLanguage);
      targetGeneration += 1;
      targetCues = [];
      targetStatus = "idle";
      errorCode = "";
      completedJobKey = "";
      if (sourceStatus !== "loading") {
        abortActiveRequest();
      }
      postState(true);
    }
    poll();
  }

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    pageReady = false;
    if (interval) {
      window.clearInterval(interval);
      interval = 0;
    }
    clearTargetRecovery();
    abortActiveRequest();
    window.removeEventListener("message", onMessage);
    window.removeEventListener("pagehide", onPageHide);
    document.removeEventListener("yt-navigate-start", poll);
    document.removeEventListener("yt-navigate-finish", poll);
    potVideoId = "";
    potValue = "";
    tracks = [];
    sourceCues = [];
    targetCues = [];
    playerIds = new WeakMap();
    lastStateSignature = "";
    if (window.__LINGUALAYER_MINIMAL_RUNTIME__?.instanceId === instanceId) {
      delete window.__LINGUALAYER_MINIMAL_RUNTIME__;
    }
  }

  function onPageHide() {
    dispose();
  }

  window.__LINGUALAYER_MINIMAL_RUNTIME__ = Object.freeze({
    version: runtimeVersion,
    instanceId,
    dispose
  });
  window.addEventListener("message", onMessage);
  window.addEventListener("pagehide", onPageHide, { once: true });
  document.addEventListener("yt-navigate-start", poll);
  document.addEventListener("yt-navigate-finish", poll);
  pageReady = true;
  postReady();
  interval = window.setInterval(poll, 500);
})();
