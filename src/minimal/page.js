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
  let sourceCues = [];
  let targetCues = [];
  let sourceStatus = "idle";
  let targetStatus = "idle";
  let errorCode = "";
  let activeController = null;
  let activeJobKey = "";
  let completedJobKey = "";
  let sourceLoadedKey = "";
  let potVideoId = "";
  let potValue = "";
  let lastStateSignature = "";
  let disposed = false;
  let pageReady = false;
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
  let lastContextErrorCode = "PLAYER_NOT_READY";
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
      requestDurationMs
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

  function playerInAd(player) {
    if (typeof player?.getAdState === "function") {
      try {
        return player.getAdState() !== -1;
      } catch {
        return true;
      }
    }
    const moviePlayer = document.querySelector("#movie_player");
    return Boolean(moviePlayer?.classList?.contains("ad-showing") ||
      moviePlayer?.classList?.contains("ad-interrupting"));
  }

  function currentContext() {
    const currentUrlVideoId = watchVideoId();
    playerReady = false;
    responseVideoMatches = false;
    captionTrackCount = 0;
    if (!currentUrlVideoId) {
      lastContextErrorCode = "PLAYER_NOT_READY";
      return null;
    }
    const player = findPlayer();
    playerReady = Boolean(player);
    if (!player) {
      lastContextErrorCode = "PLAYER_NOT_READY";
      return null;
    }
    const response = playerResponse(player);
    const nextVideoId = String(response?.videoDetails?.videoId || "");
    responseVideoMatches = Boolean(
      nextVideoId && nextVideoId === currentUrlVideoId
    );
    const rawTracks = rawCaptionTracks(response);
    captionTrackCount = rawTracks.length;
    if (!nextVideoId || !responseVideoMatches) {
      lastContextErrorCode = nextVideoId ?
        "STALE_REQUEST" : "PLAYER_NOT_READY";
      return null;
    }
    if (playerInAd(player)) {
      lastContextErrorCode = "PLAYER_NOT_READY";
      return null;
    }
    if (!rawTracks.length || !captionModuleReady(player)) {
      lastContextErrorCode = "TRACKS_NOT_READY";
      return null;
    }
    const normalized = normalizeTracks(rawTracks);
    const activeId = activeTrackId(player, normalized);
    const requested = normalized.some((track) =>
      track.id === requestedSourceTrackId) ? requestedSourceTrackId : "";
    if (!requested && typeof player.getOption === "function" && !activeId) {
      lastContextErrorCode = "TRACKS_NOT_READY";
      return null;
    }
    const nextSelectedTrackId = requested || activeId || normalized[0]?.id || "";
    const selectedIndex = normalized.findIndex((track) =>
      track.id === nextSelectedTrackId);
    const selectedBaseUrl = rawTrackBaseUrl(rawTracks[selectedIndex]);
    if (selectedIndex < 0 || !selectedBaseUrl ||
      !allowedTimedTextUrl(selectedBaseUrl)) {
      lastContextErrorCode = "TRACKS_NOT_READY";
      return null;
    }
    capturePot(nextVideoId);
    potAvailable = Boolean(potValue && potVideoId === nextVideoId);
    const trackRevision = rawTracks.map((track, index) =>
      `${trackId(track, index)}:${fingerprint(rawTrackBaseUrl(track))}`
    ).join("|");
    const recoveryKey = [
      playerIdentity(player),
      fingerprint(trackRevision),
      fingerprint(selectedBaseUrl),
      potValue ? fingerprint(potValue) : "no-pot"
    ].join("|");
    lastContextErrorCode = "";
    return {
      player,
      response,
      videoId: nextVideoId,
      rawTracks,
      tracks: normalized,
      selectedTrackId: nextSelectedTrackId,
      recoveryKey
    };
  }

  function abortActiveRequest() {
    activeController?.abort();
    activeController = null;
    activeJobKey = "";
  }

  function resetForVideo(nextVideoId) {
    abortActiveRequest();
    videoId = nextVideoId;
    generation += 1;
    requestedSourceTrackId = "";
    selectedTrackId = "";
    sourceCues = [];
    targetCues = [];
    sourceStatus = "idle";
    targetStatus = "idle";
    errorCode = "";
    completedJobKey = "";
    sourceLoadedKey = "";
    potVideoId = nextVideoId;
    potValue = "";
    potAvailable = false;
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

  function currentTrackResource(expectedVideoId, expectedTrackId,
    role = "target") {
    const context = currentContext();
    if (!context) {
      throw codedError(role === "source" ?
        (lastContextErrorCode || "PLAYER_NOT_READY") : "STALE_REQUEST");
    }
    if (context.videoId !== expectedVideoId) {
      throw codedError("STALE_REQUEST");
    }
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
        throw codedError(response.status === 403 ? "HTTP_403" :
          response.status === 429 ? "HTTP_429" : "HTTP_OTHER");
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
    trackIdValue, tlang, signal, role = "target", usePotInitially = false) {
    let lastError = codedError("FETCH_FAILED");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (disposed || signal.aborted || videoId !== expectedVideoId ||
        generation !== expectedGeneration) {
        throw codedError("STALE_REQUEST");
      }
      if (role === "source" && [
        "EMPTY_BODY", "PLAYER_NOT_READY", "TRACKS_NOT_READY"
      ].includes(lastError.code)) {
        await waitForRetry(attempt === 1 ? 300 : 700, signal);
      }
      capturePot(expectedVideoId);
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
          expectedVideoId, trackIdValue, role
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
        if (disposed || signal.aborted || videoId !== expectedVideoId ||
          generation !== expectedGeneration) {
          throw codedError("STALE_REQUEST");
        }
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
        if (["ABORTED", "STALE_REQUEST", "TRACK_NOT_FOUND", "URL_REJECTED",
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

  function jobKeyFor(context, recoveryKey = context.recoveryKey) {
    return `${context.videoId}|${generation}|${context.selectedTrackId}|` +
      `${targetLanguage}|${recoveryKey}`;
  }

  function currentJobStillOwns(controller, expectedVideoId,
    expectedGeneration) {
    return !disposed && activeController === controller &&
      !controller.signal.aborted &&
      videoId === expectedVideoId && generation === expectedGeneration;
  }

  async function loadJob(context, controller, jobKey) {
    const expectedVideoId = context.videoId;
    const expectedGeneration = generation;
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
          sourceTrack.id,
          "",
          controller.signal,
          "source",
          useRecoveryPot
        );
        if (!currentJobStillOwns(
          controller, expectedVideoId, expectedGeneration)) {
          return;
        }
        sourceCues = cues;
        sourceLoadedKey = sourceKey;
        sourceStatus = "ready";
        sourceErrorCode = "";
        postState(true);
      } catch (error) {
        if (!currentJobStillOwns(
          controller, expectedVideoId, expectedGeneration)) {
          return;
        }
        sourceStatus = "error";
        targetStatus = "idle";
        errorCode = String(error?.code || "FETCH_FAILED");
        sourceErrorCode = errorCode;
        postState(true);
        completedJobKey = jobKeyFor(
          context, String(error?.recoveryKey || context.recoveryKey)
        );
        return;
      }
    } else {
      sourceStatus = "ready";
      postState(true);
    }

    targetStatus = "loading";
    errorCode = "";
    postState(true);
    const humanTarget = context.tracks.find((track) =>
      track.id !== sourceTrack.id && !track.isAsr &&
      sameLanguage(track.language, targetLanguage));
    let targetError = null;
    if (humanTarget) {
      try {
        targetCues = await fetchTrack(
          expectedVideoId,
          expectedGeneration,
          humanTarget.id,
          "",
          controller.signal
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
          sourceTrack.id,
          targetLanguage,
          controller.signal
        );
        targetError = null;
      } catch (error) {
        targetError = error;
      }
    }
    if (!currentJobStillOwns(
      controller, expectedVideoId, expectedGeneration)) {
      return;
    }
    if (targetCues.length) {
      targetStatus = "ready";
      errorCode = "";
    } else {
      targetStatus = "error";
      errorCode = String(targetError?.code || "TARGET_UNAVAILABLE");
    }
    const finalContext = currentContext();
    completedJobKey = finalContext &&
      finalContext.videoId === expectedVideoId &&
      finalContext.selectedTrackId === context.selectedTrackId ?
      jobKeyFor(finalContext) : jobKey;
    postState(true);
  }

  function startJob(context) {
    if (disposed || !pageReady) {
      return;
    }
    const jobKey = jobKeyFor(context);
    if (activeController && activeJobKey === jobKey) {
      return;
    }
    if (completedJobKey === jobKey) {
      return;
    }
    abortActiveRequest();
    const controller = new AbortController();
    activeController = controller;
    activeJobKey = jobKey;
    loadJob(context, controller, jobKey).finally(() => {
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
    const context = currentContext();
    if (!context) {
      postState();
      return;
    }
    if (context.videoId !== videoId) {
      resetForVideo(context.videoId);
    }
    tracks = context.tracks;
    selectedTrackId = context.selectedTrackId;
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
      requestedSourceTrackId = String(message.sourceTrackId);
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
      abortActiveRequest();
      postState(true);
    }
    if (/^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$/.test(
      String(message.targetLanguage || "")) &&
      message.targetLanguage !== targetLanguage) {
      targetLanguage = String(message.targetLanguage);
      targetCues = [];
      targetStatus = "idle";
      errorCode = "";
      completedJobKey = "";
      abortActiveRequest();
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
    abortActiveRequest();
    window.removeEventListener("message", onMessage);
    window.removeEventListener("pagehide", onPageHide);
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
  pageReady = true;
  postReady();
  interval = window.setInterval(poll, 500);
})();
