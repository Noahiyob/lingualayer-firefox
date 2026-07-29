(function () {
  "use strict";

  if (window.__LINGUALAYER_MAIN_ADAPTER__) {
    return;
  }
  window.__LINGUALAYER_MAIN_ADAPTER__ = true;

  const captionFetch = globalThis.LLCaptionFetch;
  const playerController = globalThis.LLPlayerController;
  const adapters = globalThis.LLAdapters;
  const genericAdapter = new adapters.GenericHtml5VideoAdapter();
  const netflixAdapter = new adapters.NetflixAdapter();
  let bridge = null;
  let requestEvent = "";
  let responseEvent = "";
  let pollTimer = 0;
  let lastVideoId = "";
  let lastNetflixMediaId = "";
  let discoveryTimer = 0;
  let discoveryAttempts = 0;
  const trackResources = new Map();
  const proofByVideoId = new Map();
  const activeFetches = new Map();
  const collectedTextCues = new Map();

  function plainText(value) {
    if (typeof value === "string") {
      return value;
    }
    return value?.simpleText || value?.runs?.map((run) => run.text || "").join("") || "";
  }

  function emit(type, payload = {}) {
    if (!bridge?.isConnected) {
      return;
    }
    bridge.dispatchEvent(new CustomEvent(responseEvent, {
      detail: JSON.stringify({ type, payload })
    }));
  }

  function activeYouTubePlayer() {
    const candidates = Array.from(document.querySelectorAll("#movie_player"));
    return candidates.find((player) => {
      const video = player.querySelector("video");
      return video && player.isConnected && player.closest("ytd-watch-flexy") &&
        !player.closest("ytd-miniplayer") &&
        player.getPlayerState?.() !== -1;
    }) || null;
  }

  function responseTracks(response) {
    const values = response?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    return Array.isArray(values) ? values : [];
  }

  function optionTracks(player) {
    try {
      const value = player.getOption?.("captions", "tracklist", { includeAsr: true });
      if (Array.isArray(value)) {
        return value;
      }
      return value?.captionTracks || value?.tracks || [];
    } catch {
      return [];
    }
  }

  function currentTrack(player) {
    try {
      return player.getOption?.("captions", "track") || null;
    } catch {
      return null;
    }
  }

  function captionsEnabled(player, active) {
    let apiValue;
    try {
      apiValue = player.isSubtitlesOn?.();
    } catch {
      apiValue = undefined;
    }
    const button = player.querySelector?.(".ytp-subtitles-button");
    return globalThis.LLPlayerState.resolveCcState(
      apiValue, active, button?.getAttribute("aria-pressed"));
  }

  function stableTrackId(track) {
    const vssId = String(track?.vssId || track?.vss_id || "");
    const languageCode = String(track?.languageCode || track?.language_code || "");
    const kind = String(track?.kind || (vssId.startsWith("a.") ? "asr" : ""));
    return vssId || `${languageCode}:${kind || "manual"}`;
  }

  function normalizeYouTubeTrack(track, index, source, videoId) {
    const vssId = String(track?.vssId || track?.vss_id || "");
    const languageCode = String(track?.languageCode || track?.language_code || "");
    const kind = String(track?.kind || (vssId.startsWith("a.") ? "asr" : ""));
    const id = stableTrackId(track);
    const baseUrl = String(track?.baseUrl || track?.base_url || "");
    if (baseUrl && captionFetch.isAllowedYouTubeCaptionUrl(baseUrl)) {
      const proof = captionFetch.proofFromUrl(baseUrl);
      if (proof && videoId) {
        proofByVideoId.set(videoId, proof);
      }
      trackResources.set(id, { baseUrl, videoId });
    }
    return {
      id,
      index,
      platform: "youtube",
      languageCode,
      name: plainText(track?.name) || languageCode || `Track ${index + 1}`,
      kind: kind || "manual",
      isTranslatable: Boolean(track?.isTranslatable ?? track?.is_translatable),
      vssId,
      vss_id: String(track?.vss_id || vssId),
      source
    };
  }

  function snapshotYouTube() {
    const parsed = new URL(location.href);
    const urlVideoId = parsed.pathname === "/watch" ? parsed.searchParams.get("v") || "" : "";
    if (!urlVideoId) {
      emit("snapshot", {
        site: "youtube",
        state: "not-watch",
        playerFound: false,
        urlVideoId,
        responseVideoId: "",
        tracks: [],
        activeTrackId: "",
        isAd: false,
        potAvailable: false
      });
      return;
    }
    const player = activeYouTubePlayer();
    if (!player) {
      emit("snapshot", {
        site: "youtube",
        state: "waiting-player",
        playerFound: false,
        urlVideoId,
        responseVideoId: "",
        tracks: [],
        activeTrackId: "",
        isAd: false,
        potAvailable: proofByVideoId.has(urlVideoId)
      });
      return;
    }
    const isAd = player.classList.contains("ad-showing");
    if (isAd) {
      emit("snapshot", {
        site: "youtube",
        state: "advertising",
        playerFound: true,
        urlVideoId,
        responseVideoId: lastVideoId || urlVideoId,
        tracks: [],
        activeTrackId: "",
        ccEnabled: false,
        suppressed: true,
        isAd: true,
        potAvailable: proofByVideoId.has(lastVideoId || urlVideoId)
      });
      return;
    }
    let response = null;
    try {
      response = player.getPlayerResponse?.() || null;
      if (typeof response === "string") {
        response = JSON.parse(response);
      }
    } catch {
      response = null;
    }
    const responseVideoId = String(response?.videoDetails?.videoId || "");
    const mediaId = responseVideoId || urlVideoId;
    const responseProof = String(
      response?.serviceIntegrityDimensions?.poToken ||
      response?.serviceIntegrityDimensions?.po_token ||
      ""
    );
    if (responseProof && mediaId) {
      proofByVideoId.set(mediaId, responseProof);
    }
    if (lastVideoId && mediaId !== lastVideoId) {
      for (const key of proofByVideoId.keys()) {
        if (key !== mediaId) {
          proofByVideoId.delete(key);
        }
      }
    }
    lastVideoId = mediaId;
    const fromResponse = responseTracks(response);
    const fromOption = optionTracks(player);
    trackResources.clear();
    const seen = new Set();
    const tracks = [...fromResponse, ...fromOption].map((track, index) =>
      normalizeYouTubeTrack(
        track,
        index,
        index < fromResponse.length ? "response" : "option",
        mediaId
      )).filter((track) => {
        if (seen.has(track.id)) {
          return false;
        }
        seen.add(track.id);
        return true;
      });
    const active = currentTrack(player);
    const activeId = stableTrackId(active);
    const activeTrack = tracks.find((track) => track.id === activeId ||
      (track.languageCode === active?.languageCode &&
        track.kind === (active?.kind || "manual")));
    emit("snapshot", {
      site: "youtube",
      state: tracks.length ? "tracks-ready" : "no-tracks",
      playerFound: true,
      urlVideoId,
      responseVideoId,
      tracks,
      activeTrackId: activeTrack?.id || "",
      ccEnabled: captionsEnabled(player, active),
      suppressed: false,
      isAd: false,
      potAvailable: proofByVideoId.has(mediaId)
    });
  }

  async function fetchYouTubeTrack(message) {
    const requestId = String(message.requestId || "");
    const resource = trackResources.get(String(message.trackId || ""));
    if (!resource) {
      emit("fetch-result", {
        requestId,
        ok: false,
        mainWorldStatus: "failed",
        fallbackStatus: "not-started",
        httpStatus: 0,
        bodyBytes: 0,
        errorCode: "TRACK_GONE",
        potAvailable: false
      });
      return;
    }
    const requestedMediaId = String(message.mediaId || "");
    if (!requestedMediaId || requestedMediaId !== resource.videoId ||
      requestedMediaId !== lastVideoId) {
      emit("fetch-result", {
        requestId,
        ok: false,
        mainWorldStatus: "stale",
        fallbackStatus: "not-started",
        httpStatus: 0,
        bodyBytes: 0,
        errorCode: "STALE_REQUEST",
        potAvailable: proofByVideoId.has(resource.videoId)
      });
      return;
    }
    let requestUrl = "";
    try {
      requestUrl = captionFetch.buildYouTubeCaptionUrl(resource.baseUrl, {
        tlang: String(message.tlang || ""),
        proof: proofByVideoId.get(resource.videoId) || ""
      });
    } catch (error) {
      emit("fetch-result", {
        requestId,
        ok: false,
        mainWorldStatus: "rejected",
        fallbackStatus: "not-started",
        httpStatus: 0,
        bodyBytes: 0,
        errorCode: error.code || "URL_REJECTED",
        potAvailable: proofByVideoId.has(resource.videoId)
      });
      return;
    }
    const controller = new AbortController();
    activeFetches.set(requestId, controller);
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 8000);
    try {
      const response = await fetch(requestUrl, {
        credentials: "include",
        cache: "no-store",
        signal: controller.signal
      });
      if (!response.ok) {
        emit("fetch-result", {
          requestId,
          ok: false,
          mainWorldStatus: "failed",
          fallbackStatus: "not-started",
          httpStatus: response.status,
          bodyBytes: 0,
          errorCode: captionFetch.classifyHttpStatus(response.status),
          fallbackUrl: requestUrl,
          potAvailable: proofByVideoId.has(resource.videoId)
        });
        return;
      }
      const declaredBytes = Number(response.headers.get("content-length") || 0);
      if (declaredBytes > captionFetch.MAX_CAPTION_BYTES) {
        emit("fetch-result", {
          requestId,
          ok: false,
          mainWorldStatus: "failed",
          fallbackStatus: "not-started",
          httpStatus: response.status,
          bodyBytes: declaredBytes,
          errorCode: "RESPONSE_TOO_LARGE",
          fallbackUrl: requestUrl,
          potAvailable: proofByVideoId.has(resource.videoId)
        });
        return;
      }
      const text = await response.text();
      const validation = captionFetch.validateCaptionBody(text, declaredBytes);
      if (!validation.ok) {
        emit("fetch-result", {
          requestId,
          ok: false,
          mainWorldStatus: "failed",
          fallbackStatus: "not-started",
          httpStatus: response.status,
          bodyBytes: validation.bodyBytes,
          errorCode: validation.errorCode,
          fallbackUrl: requestUrl,
          potAvailable: proofByVideoId.has(resource.videoId)
        });
        return;
      }
      emit("fetch-result", {
        requestId,
        ok: true,
        text,
        mainWorldStatus: "success",
        fallbackStatus: "not-needed",
        httpStatus: response.status,
        bodyBytes: validation.bodyBytes,
        errorCode: "",
        potAvailable: proofByVideoId.has(resource.videoId)
      });
    } catch (error) {
      const fetchErrorCode = timedOut ? "TIMEOUT" :
        captionFetch.errorCodeFromException(error);
      emit("fetch-result", {
        requestId,
        ok: false,
        mainWorldStatus: timedOut ? "timeout" : "unavailable",
        fallbackStatus: "not-started",
        httpStatus: 0,
        bodyBytes: 0,
        errorCode: fetchErrorCode,
        fallbackUrl: fetchErrorCode === "ABORTED" ? undefined : requestUrl,
        potAvailable: proofByVideoId.has(resource.videoId)
      });
    } finally {
      window.clearTimeout(timer);
      activeFetches.delete(requestId);
    }
  }

  function primaryNetflixVideo() {
    return genericAdapter.primaryVideo(document);
  }

  function snapshotNetflix() {
    if (!/^\/watch\//.test(location.pathname)) {
      emit("snapshot", {
        site: "netflix",
        state: "not-watch",
        playerFound: false,
        mediaId: "",
        tracks: [],
        audioLanguage: "",
        episodeChanged: false
      });
      return;
    }
    const video = primaryNetflixVideo();
    if (!video) {
      emit("snapshot", {
        site: "netflix",
        state: "waiting-player",
        playerFound: false,
        mediaId: location.pathname,
        tracks: [],
        audioLanguage: "",
        episodeChanged: false
      });
      return;
    }
    const mediaId = location.pathname;
    const episodeChanged = Boolean(lastNetflixMediaId && lastNetflixMediaId !== mediaId);
    lastNetflixMediaId = mediaId;
    const tracks = netflixAdapter.tracks(video, mediaId);
    const textTracks = Array.from(video.textTracks || []);
    const activeIndex = textTracks.findIndex((track) => track.mode === "showing");
    const audio = netflixAdapter.audioTracks(video).find((track) => track.enabled);
    const isAd = Boolean(document.querySelector(
      "[data-uia='ad-badge'], [data-uia='player-advertisement']"
    ));
    emit("snapshot", {
      site: "netflix",
      state: isAd ? "advertising" :
        (tracks.length ? "tracks-ready" : "private-api-unavailable"),
      playerFound: true,
      mediaId,
      tracks,
      activeTrackId: activeIndex >= 0 ? tracks[activeIndex]?.id || "" : "",
      audioLanguage: audio?.language || "",
      episodeChanged,
      ccEnabled: activeIndex >= 0,
      suppressed: isAd,
      isAd
    });
  }

  function snapshotGeneric() {
    const video = genericAdapter.primaryVideo(document);
    if (!video) {
      emit("snapshot", {
        site: "generic-html5",
        state: "unsupported-page",
        playerFound: false,
        mediaId: "",
        tracks: []
      });
      return;
    }
    const mediaId = `${location.origin}${location.pathname}`;
    const tracks = genericAdapter.tracks(video, mediaId);
    const activeIndex = Array.from(video.textTracks || [])
      .findIndex((track) => track.mode === "showing");
    emit("snapshot", {
      site: "generic-html5",
      state: tracks.length ? "tracks-ready" : "text-track-unavailable",
      playerFound: true,
      mediaId,
      tracks,
      activeTrackId: activeIndex >= 0 ? tracks[activeIndex]?.id || "" : "",
      ccEnabled: true,
      suppressed: false,
      isAd: false
    });
  }

  async function captureTextTrack(index, requestId, site) {
    const video = site === "netflix" ? primaryNetflixVideo() :
      genericAdapter.primaryVideo(document);
    const track = video?.textTracks?.[index];
    if (!track) {
      emit("text-track-result", {
        requestId,
        ok: false,
        errorCode: site === "netflix" ?
          "PRIVATE_API_UNAVAILABLE" : "TEXT_TRACK_UNAVAILABLE"
      });
      return;
    }
    const previousMode = track.mode;
    try {
      if (track.mode === "disabled") {
        track.mode = "hidden";
      }
      const deadline = Date.now() + 5000;
      while ((!track.cues || track.cues.length === 0) && Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 200));
      }
      const collectionKey = `${site}:${location.pathname}:${index}`;
      const collection = collectedTextCues.get(collectionKey) || new Map();
      Array.from(track.cues || []).forEach((cue) => {
        const startMs = Math.round(cue.startTime * 1000);
        const endMs = Math.round(cue.endTime * 1000);
        const text = String(cue.text || "").replace(/\s+/g, " ").trim();
        if (text && endMs > startMs) {
          collection.set(`${startMs}|${endMs}|${text}`, {
            startMs,
            endMs,
            text
          });
        }
      });
      collectedTextCues.set(collectionKey, collection);
      const cues = [...collection.values()]
        .sort((left, right) => left.startMs - right.startMs)
        .map((cue, cueIndex) => ({ ...cue, id: `cue-${cueIndex}` }));
      emit("text-track-result", {
        requestId,
        ok: cues.length > 0,
        cues,
        parseFormat: "texttrack",
        segmentCount: 1,
        errorCode: cues.length ? "" :
          (site === "netflix" ? "PRIVATE_API_UNAVAILABLE" : "TEXT_TRACK_UNAVAILABLE")
      });
    } catch {
      emit("text-track-result", {
        requestId,
        ok: false,
        errorCode: site === "netflix" ?
          "PRIVATE_API_UNAVAILABLE" : "TEXT_TRACK_UNAVAILABLE"
      });
    } finally {
      if (previousMode === "disabled" && track.mode === "hidden") {
        track.mode = "disabled";
      }
    }
  }

  function performSeek(message) {
    const youtubePlayer = location.hostname.endsWith("youtube.com") ?
      activeYouTubePlayer() : null;
    const video = youtubePlayer?.querySelector("video") ||
      genericAdapter.primaryVideo(document);
    emit("seek-result",
      playerController.handleSeekRequest(message, youtubePlayer, video));
  }

  function poll() {
    if (location.hostname.endsWith("youtube.com")) {
      snapshotYouTube();
    } else if (location.hostname.endsWith("netflix.com")) {
      snapshotNetflix();
    } else {
      snapshotGeneric();
    }
  }

  function handleRequest(event) {
    let message = null;
    try {
      message = JSON.parse(event.detail);
    } catch {
      return;
    }
    if (!message || typeof message.type !== "string") {
      return;
    }
    if (message.type === "snapshot") {
      poll();
    } else if (message.type === "fetch-track") {
      fetchYouTubeTrack(message);
    } else if (message.type === "text-track") {
      captureTextTrack(
        Number(message.index),
        String(message.requestId || ""),
        String(message.site || "")
      );
    } else if (message.type === "seek") {
      performSeek(message);
    } else if (message.type === "cancel-request") {
      activeFetches.get(String(message.requestId || ""))?.abort();
    }
  }

  function attach(candidate) {
    const channel = candidate?.dataset?.llBridge;
    if (!channel || !/^[a-f0-9]{32}$/.test(channel) || bridge) {
      return;
    }
    bridge = candidate;
    window.clearTimeout(discoveryTimer);
    discoveryTimer = 0;
    requestEvent = `ll-request-${channel}`;
    responseEvent = `ll-response-${channel}`;
    bridge.addEventListener(requestEvent, handleRequest);
    emit("bridge-ready", { version: 2 });
    poll();
    pollTimer = window.setInterval(poll, 1500);
  }

  function discover() {
    document.querySelectorAll("[data-ll-bridge]").forEach(attach);
  }

  function startDiscovery() {
    if (bridge || discoveryTimer) {
      return;
    }
    discover();
    if (!bridge && discoveryAttempts < 80) {
      discoveryAttempts += 1;
      discoveryTimer = window.setTimeout(() => {
        discoveryTimer = 0;
        startDiscovery();
      }, 50);
    }
  }

  startDiscovery();
  document.addEventListener("lingualayer-bridge-ready", startDiscovery);
  document.addEventListener("readystatechange", startDiscovery);
  document.addEventListener("yt-navigate-finish", () => {
    activeFetches.forEach((controller) => controller.abort());
    activeFetches.clear();
    lastVideoId = "";
    trackResources.clear();
    proofByVideoId.clear();
    collectedTextCues.clear();
    window.setTimeout(poll, 0);
  });
  window.addEventListener("pagehide", () => {
    window.clearTimeout(discoveryTimer);
    window.clearInterval(pollTimer);
    activeFetches.forEach((controller) => controller.abort());
    activeFetches.clear();
    proofByVideoId.clear();
    trackResources.clear();
    collectedTextCues.clear();
  }, { once: true });
})();
