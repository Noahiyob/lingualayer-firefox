(function () {
  "use strict";

  if (window.__LINGUALAYER_MAIN_ADAPTER__) {
    return;
  }
  window.__LINGUALAYER_MAIN_ADAPTER__ = true;

  let bridge = null;
  let requestEvent = "";
  let responseEvent = "";
  let lastVideoId = "";
  let pollTimer = 0;
  const trackUrls = new Map();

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

  function activePlayer() {
    const candidates = Array.from(document.querySelectorAll("#movie_player"));
    return candidates.find((player) => {
      const video = player.querySelector("video");
      return video && player.isConnected && player.closest("ytd-watch-flexy") &&
        !player.closest("ytd-miniplayer") &&
        player.getPlayerState?.() !== -1;
    }) || null;
  }

  function normalizeTrack(track, index, source) {
    const vssId = String(track?.vssId || track?.vss_id || "");
    const languageCode = String(track?.languageCode || track?.language_code || "");
    const kind = String(track?.kind || (vssId.startsWith("a.") ? "asr" : ""));
    const id = `${vssId || `${languageCode}:${kind}`}:${index}`;
    const baseUrl = String(track?.baseUrl || track?.base_url || "");
    if (baseUrl) {
      trackUrls.set(id, baseUrl);
    }
    return {
      id,
      index,
      languageCode,
      name: plainText(track?.name) || languageCode || `Track ${index + 1}`,
      kind,
      isTranslatable: Boolean(track?.isTranslatable ?? track?.is_translatable),
      vssId,
      vss_id: String(track?.vss_id || vssId),
      source
    };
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
        activeTrackId: ""
      });
      return;
    }
    const player = activePlayer();
    if (!player) {
      emit("snapshot", {
        site: "youtube",
        state: "waiting-player",
        playerFound: false,
        urlVideoId,
        responseVideoId: "",
        tracks: [],
        activeTrackId: ""
      });
      return;
    }
    if (player.classList.contains("ad-showing")) {
      emit("snapshot", {
        site: "youtube",
        state: "advertising",
        playerFound: true,
        urlVideoId,
        responseVideoId: lastVideoId,
        tracks: [],
        activeTrackId: "",
        ccEnabled: false,
        suppressed: true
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
    const fromResponse = responseTracks(response);
    const fromOption = optionTracks(player);
    trackUrls.clear();
    const seen = new Set();
    const tracks = [...fromResponse, ...fromOption].map((track, index) =>
      normalizeTrack(track, index, index < fromResponse.length ? "response" : "option"))
      .filter((track) => {
        const key = `${track.vssId}|${track.languageCode}|${track.kind}`;
        if (seen.has(key)) {
          return false;
        }
        seen.add(key);
        return true;
      });
    const active = currentTrack(player);
    const activeVss = String(active?.vssId || active?.vss_id || "");
    const activeTrack = tracks.find((track) => track.vssId === activeVss ||
      (track.languageCode === active?.languageCode && track.kind === (active?.kind || "")));
    const ccEnabled = captionsEnabled(player, active);
    const responseVideoId = String(response?.videoDetails?.videoId || "");
    lastVideoId = responseVideoId || urlVideoId;
    emit("snapshot", {
      site: "youtube",
      state: tracks.length ? "ready" : "no-tracks",
      playerFound: true,
      urlVideoId,
      responseVideoId,
      tracks,
      activeTrackId: activeTrack?.id || "",
      ccEnabled,
      suppressed: false
    });
  }

  function json3Url(baseUrl, tlang) {
    const url = new URL(baseUrl);
    url.searchParams.set("fmt", "json3");
    if (tlang) {
      url.searchParams.set("tlang", tlang);
    } else {
      url.searchParams.delete("tlang");
    }
    return url.href;
  }

  async function fetchTrack(id, tlang, requestId) {
    const baseUrl = trackUrls.get(id);
    if (!baseUrl) {
      emit("fetch-result", { requestId, ok: false, errorCode: "TRACK_GONE" });
      return;
    }
    const requestUrl = json3Url(baseUrl, tlang);
    try {
      const response = await fetch(requestUrl, {
        credentials: "include",
        cache: "no-store"
      });
      if (!response.ok) {
        throw new Error("HTTP");
      }
      const text = await response.text();
      if (text.length > 8_000_000) {
        throw new Error("TOO_LARGE");
      }
      emit("fetch-result", { requestId, ok: true, text });
    } catch {
      emit("fetch-result", {
        requestId,
        ok: false,
        errorCode: "PAGE_FETCH_FAILED",
        fallbackUrl: requestUrl
      });
    }
  }

  function snapshotNetflix() {
    if (!/^\/watch\//.test(location.pathname)) {
      emit("snapshot", {
        site: "netflix", state: "not-watch", playerFound: false,
        mediaId: location.pathname, tracks: []
      });
      return;
    }
    const video = Array.from(document.querySelectorAll("video")).find((item) =>
      item.isConnected && item.readyState > 0);
    if (!video) {
      emit("snapshot", {
        site: "netflix", state: "waiting-player", playerFound: false, tracks: []
      });
      return;
    }
    const tracks = Array.from(video.textTracks || []).map((track, index) => ({
      id: `native:${index}:${track.language || ""}`,
      index,
      languageCode: track.language || "",
      name: track.label || track.language || `Track ${index + 1}`,
      kind: track.kind || "subtitles",
      isTranslatable: false,
      vssId: "",
      vss_id: "",
      source: "textTracks"
    }));
    const activeIndex = Array.from(video.textTracks || [])
      .findIndex((track) => track.mode === "showing");
    emit("snapshot", {
      site: "netflix",
      state: tracks.length ? "ready" : "private-api-unavailable",
      playerFound: true,
      mediaId: location.pathname,
      tracks,
      activeTrackId: activeIndex >= 0 ? tracks[activeIndex].id : ""
    });
  }

  async function captureNetflixTrack(index, requestId) {
    const video = Array.from(document.querySelectorAll("video")).find((item) => item.isConnected);
    const track = video?.textTracks?.[index];
    if (!track) {
      emit("netflix-cues", {
        requestId, ok: false, errorCode: "PRIVATE_API_UNAVAILABLE"
      });
      return;
    }
    try {
      track.mode = "hidden";
      const deadline = Date.now() + 5000;
      while ((!track.cues || track.cues.length === 0) && Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 200));
      }
      const cues = Array.from(track.cues || []).map((cue, cueIndex) => ({
        id: `cue-${cueIndex}`,
        startMs: Math.round(cue.startTime * 1000),
        endMs: Math.round(cue.endTime * 1000),
        text: cue.text || ""
      }));
      emit("netflix-cues", { requestId, ok: cues.length > 0, cues });
    } catch {
      emit("netflix-cues", {
        requestId, ok: false, errorCode: "PRIVATE_API_UNAVAILABLE"
      });
    }
  }

  function poll() {
    if (location.hostname.endsWith("youtube.com")) {
      snapshotYouTube();
    } else if (location.hostname.endsWith("netflix.com")) {
      snapshotNetflix();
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
      fetchTrack(String(message.trackId || ""), String(message.tlang || ""),
        String(message.requestId || ""));
    } else if (message.type === "netflix-track") {
      captureNetflixTrack(Number(message.index), String(message.requestId || ""));
    } else if (message.type === "seek") {
      const video = document.querySelector("#movie_player video, video");
      if (video && Number.isFinite(message.seconds)) {
        video.currentTime = Math.max(0, message.seconds);
      }
    }
  }

  function attach(candidate) {
    const channel = candidate?.dataset?.llBridge;
    if (!channel || !/^[a-f0-9]{32}$/.test(channel) || bridge) {
      return;
    }
    bridge = candidate;
    requestEvent = `ll-request-${channel}`;
    responseEvent = `ll-response-${channel}`;
    bridge.addEventListener(requestEvent, handleRequest);
    emit("bridge-ready", { version: 1 });
    poll();
    pollTimer = window.setInterval(poll, 1500);
  }

  function discover() {
    document.querySelectorAll("[data-ll-bridge]").forEach(attach);
  }

  let observer = null;
  function startDiscovery() {
    if (!document.documentElement || observer) {
      return;
    }
    observer = new MutationObserver(discover);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    discover();
  }
  startDiscovery();
  if (!observer) {
    document.addEventListener("readystatechange", startDiscovery);
  }
  document.addEventListener("yt-navigate-finish", () => {
    lastVideoId = "";
    window.setTimeout(poll, 0);
  });
  window.addEventListener("pagehide", () => {
    observer?.disconnect();
    window.clearInterval(pollTimer);
  }, { once: true });
})();
