(() => {
  "use strict";

  const script = document.currentScript;
  const channel = String(script?.dataset?.lingualayerChannel || "");
  if (!/^[a-f0-9-]{16,128}$/i.test(channel)) return;

  const registry = globalThis.__LINGUALAYER_BRIDGES__ ||= new Set();
  if (registry.has(channel)) return;
  registry.add(channel);

  const PAGE_SOURCE = "lingualayer-page";
  const CONTENT_SOURCE = "lingualayer-content";
  const MAX_BODY_BYTES = 6 * 1024 * 1024;

  function post(type, payload = {}) {
    window.postMessage({ source: PAGE_SOURCE, channel, type, payload }, location.origin);
  }

  function displayName(value, fallback) {
    return String(
      value?.simpleText ||
      value?.runs?.map((run) => run?.text || "").join("") ||
      value ||
      fallback
    ).slice(0, 256);
  }

  function youtubeTrackId(track) {
    const vssId = String(track?.vssId ?? track?.vss_id ?? "").trim();
    const language = String(track?.languageCode || "").trim();
    const kind = track?.kind === "asr" ? "asr" : "manual";
    return vssId || `${kind}:${language}`;
  }

  function findYouTubePlayer() {
    const primary = document.querySelector("#movie_player");
    if (primary &&
        typeof primary.getPlayerResponse === "function" &&
        typeof primary.getOption === "function") {
      return primary;
    }
    for (const candidate of document.querySelectorAll(".html5-video-player")) {
      if (typeof candidate.getPlayerResponse === "function" &&
          typeof candidate.getOption === "function") return candidate;
    }
    return null;
  }

  function readPlayerResponse(player) {
    try {
      const value = player?.getPlayerResponse?.();
      return typeof value === "string" ? JSON.parse(value) : value;
    } catch {
      return null;
    }
  }

  function readActiveTrack(player) {
    try {
      const track = player?.getOption?.("captions", "track");
      return track && typeof track === "object" && (
        track.vssId || track.vss_id || track.languageCode
      ) ? track : null;
    } catch {
      return null;
    }
  }

  function youtubeAdActive(player) {
    return Boolean(
      player?.classList?.contains("ad-showing") ||
      player?.classList?.contains("ad-interrupting")
    );
  }

  function youtubeContextActive(player) {
    if (window.top !== window || location.pathname !== "/watch") return false;
    if (!player || youtubeAdActive(player)) return false;
    return !player.closest(
      "ytd-miniplayer, ytd-reel-video-renderer, ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer"
    );
  }

  const youtube = {
    videoId: "",
    generation: 0,
    tracks: new Map(),
    controller: null,
    proofByVideo: new Map(),
    lastKey: ""
  };

  function rememberProof(urlValue) {
    try {
      const url = new URL(urlValue);
      if (!url.pathname.endsWith("/timedtext")) return;
      const videoId = url.searchParams.get("v") || "";
      const proof = url.searchParams.get("pot") || "";
      if (!videoId || !proof || proof.length > 4096) return;
      youtube.proofByVideo.set(videoId, proof);
      while (youtube.proofByVideo.size > 4) {
        youtube.proofByVideo.delete(youtube.proofByVideo.keys().next().value);
      }
    } catch {}
  }

  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) rememberProof(entry.name);
    });
    observer.observe({ type: "resource", buffered: true });
  } catch {}

  function pollYouTube() {
    const player = findYouTubePlayer();
    const urlVideoId = new URL(location.href).searchParams.get("v") || "";
    const response = readPlayerResponse(player);
    const responseVideoId = String(response?.videoDetails?.videoId || "");
    const rawTracks = response?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    const contextActive = youtubeContextActive(player);
    const validTracks = contextActive &&
      responseVideoId &&
      responseVideoId === urlVideoId &&
      Array.isArray(rawTracks)
      ? rawTracks.slice(0, 256)
      : [];

    if (urlVideoId !== youtube.videoId) {
      youtube.videoId = urlVideoId;
      youtube.generation += 1;
      youtube.controller?.abort();
      youtube.tracks.clear();
    }

    const descriptors = validTracks.map((track, index) => {
      const trackId = youtubeTrackId(track);
      youtube.tracks.set(trackId, track);
      return {
        videoId: responseVideoId,
        trackId,
        vssId: String(track?.vssId || track?.vss_id || "").slice(0, 512),
        languageCode: String(track?.languageCode || "und").slice(0, 64),
        name: displayName(track?.name, `Track ${index + 1}`),
        kind: track?.kind === "asr" ? "asr" : "manual",
        isTranslatable: track?.isTranslatable === true
      };
    });

    const activeTrackId = youtubeTrackId(readActiveTrack(player) || {});
    let adapterState = "NO_PLAYER";
    if (player) adapterState = response ? "WAITING_CAPTIONS" : "WAITING_RESPONSE";
    if (descriptors.length) adapterState = "READY";
    if (!contextActive) adapterState = "NO_PLAYER";

    const key = JSON.stringify([
      adapterState,
      urlVideoId,
      responseVideoId,
      activeTrackId,
      descriptors.map((track) => [track.trackId, track.languageCode, track.kind]),
      youtubeAdActive(player)
    ]);
    if (key === youtube.lastKey) return;
    youtube.lastKey = key;

    post("youtube-metadata", {
      generation: youtube.generation,
      adapterState,
      playerFound: Boolean(player),
      urlVideoId,
      videoId: responseVideoId,
      activeTrackId,
      trackCount: descriptors.length,
      tracks: descriptors,
      isAd: youtubeAdActive(player),
      title: String(
        response?.videoDetails?.title ||
        document.title.replace(/\s*-\s*YouTube\s*$/, "")
      ).slice(0, 1000)
    });
  }

  async function fetchYouTubeTrack(request) {
    const raw = youtube.tracks.get(request.trackId);
    if (!raw ||
        request.videoId !== youtube.videoId ||
        request.generation !== youtube.generation) {
      post("track-error", { ...request, errorCode: "stale-track" });
      return;
    }

    youtube.controller?.abort();
    const controller = new AbortController();
    youtube.controller = controller;

    try {
      const url = new URL(raw.baseUrl);
      if (url.protocol !== "https:" ||
          !(url.hostname === "youtube.com" || url.hostname.endsWith(".youtube.com")) ||
          !url.pathname.endsWith("/timedtext")) {
        throw new Error("invalid-url");
      }
      url.searchParams.set("fmt", "json3");
      if (request.targetLanguage) {
        if (!raw.isTranslatable) throw new Error("not-translatable");
        url.searchParams.set("tlang", request.targetLanguage);
      } else {
        url.searchParams.delete("tlang");
      }

      const proof = youtube.proofByVideo.get(request.videoId);
      if (proof && !url.searchParams.has("pot")) url.searchParams.set("pot", proof);

      post("track-status", {
        ...request,
        fetchStatus: "fetching",
        potAvailable: Boolean(proof)
      });

      let errorCode = "network";
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const response = await fetch(url, {
          credentials: "include",
          cache: "no-store",
          signal: controller.signal
        });
        if (!response.ok) {
          errorCode = `http-${response.status}`;
          continue;
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (!bytes.length) {
          errorCode = "empty-body";
          continue;
        }
        if (bytes.byteLength > MAX_BODY_BYTES) throw new Error("response-too-large");
        if (request.videoId !== youtube.videoId ||
            request.generation !== youtube.generation) return;

        post("track-body", {
          ...request,
          bodyBytes: bytes.byteLength,
          body: new TextDecoder().decode(bytes),
          potAvailable: Boolean(proof)
        });
        return;
      }
      throw new Error(errorCode);
    } catch (error) {
      if (controller.signal.aborted) return;
      post("track-error", {
        ...request,
        errorCode: error.message || "fetch-failed"
      });
    }
  }

  const netflix = {
    generation: 0,
    mediaId: "",
    tracks: new Map(),
    lastKey: "",
    controller: null
  };

  function isNetflixUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && (
        url.hostname.endsWith("netflix.com") ||
        url.hostname.endsWith("nflxvideo.net") ||
        url.hostname.endsWith("nflxso.net")
      );
    } catch {
      return false;
    }
  }

  function findDownloadUrl(value) {
    const urls = value?.downloadUrls || value?.urls || value?.download_urls;
    const entries = Array.isArray(urls)
      ? urls
      : urls && typeof urls === "object"
        ? Object.values(urls)
        : [];
    for (const entry of entries) {
      const candidate = typeof entry === "string" ? entry : entry?.url;
      if (typeof candidate === "string" &&
          candidate.length <= 16_384 &&
          isNetflixUrl(candidate)) return candidate;
    }
    return "";
  }

  function ingestNetflixManifest(value) {
    const result = value?.result || value;
    const mediaId = String(result?.movieId || result?.movie_id || result?.videoId || "");
    const rawTracks = result?.textTracks || result?.timedtexttracks;
    if (!mediaId || !Array.isArray(rawTracks) || rawTracks.length > 512) return;

    const descriptors = [];
    for (const [index, raw] of rawTracks.entries()) {
      const downloads = raw?.downloadables || raw?.ttDownloadables || {};
      const downloadable = downloads["webvtt-lssdh-ios8"] ||
        Object.values(downloads).find((item) =>
          item?.profile === "webvtt-lssdh-ios8" ||
          item?.contentProfile === "webvtt-lssdh-ios8"
        );
      const url = findDownloadUrl(downloadable);
      if (!url) continue;

      const trackId = String(
        raw?.id || raw?.new_track_id || raw?.trackId || `track-${index}`
      ).slice(0, 512);
      const rawType = String(
        raw?.rawTrackType || raw?.trackType || raw?.type || ""
      ).toLowerCase();
      const descriptor = {
        mediaId,
        trackId,
        languageCode: String(
          raw?.language || raw?.languageCode || raw?.bcp47 || "und"
        ).slice(0, 64),
        name: String(
          raw?.displayName ||
          raw?.languageDescription ||
          raw?.language ||
          `Track ${index + 1}`
        ).slice(0, 256),
        kind: rawType.includes("forced")
          ? "forced"
          : rawType.includes("closed")
            ? "cc"
            : "manual"
      };
      descriptors.push(descriptor);
      netflix.tracks.set(trackId, { descriptor, url });
    }
    if (!descriptors.length) return;

    if (mediaId !== netflix.mediaId) {
      netflix.mediaId = mediaId;
      netflix.generation += 1;
      netflix.controller?.abort();
    }

    const key = JSON.stringify([
      mediaId,
      descriptors.map((track) => [track.trackId, track.languageCode])
    ]);
    if (key === netflix.lastKey) return;
    netflix.lastKey = key;

    post("netflix-metadata", {
      generation: netflix.generation,
      adapterState: "READY",
      playerFound: true,
      mediaId,
      trackCount: descriptors.length,
      tracks: descriptors,
      title: document.title.slice(0, 1000)
    });
  }

  function visit(value, callback, depth = 0, seen = new Set()) {
    if (!value || typeof value !== "object" || depth > 7 || seen.has(value)) return;
    seen.add(value);
    callback(value);
    const values = Array.isArray(value) ? value : Object.values(value);
    for (const child of values.slice(0, 1500)) {
      visit(child, callback, depth + 1, seen);
    }
  }

  function installNetflixHooks() {
    if (globalThis.__LINGUALAYER_NETFLIX_HOOKS__) return;
    globalThis.__LINGUALAYER_NETFLIX_HOOKS__ = true;

    const originalStringify = JSON.stringify;
    const originalParse = JSON.parse;

    JSON.stringify = function(value, ...rest) {
      try {
        visit(value, (candidate) => {
          if (!Array.isArray(candidate.profiles) || candidate.profiles.length > 256) return;
          const playbackLike = candidate.profiles.some((profile) =>
            /(?:dash|h264|hevc|vp9|av1|dfxp|webvtt)/i.test(String(profile))
          );
          if (!playbackLike) return;
          if (!candidate.profiles.includes("webvtt-lssdh-ios8")) {
            candidate.profiles.push("webvtt-lssdh-ios8");
          }
          candidate.showAllSubDubTracks = true;
          candidate.supportsPartialHydration = true;
        });
      } catch {}
      return originalStringify.call(this, value, ...rest);
    };

    JSON.parse = function(...args) {
      const value = originalParse.apply(this, args);
      try {
        visit(value, ingestNetflixManifest);
      } catch {}
      return value;
    };
  }

  async function fetchNetflixTrack(request) {
    const entry = netflix.tracks.get(request.trackId);
    if (!entry ||
        request.mediaId !== netflix.mediaId ||
        request.generation !== netflix.generation) {
      post("track-error", { ...request, errorCode: "stale-track" });
      return;
    }

    netflix.controller?.abort();
    const controller = new AbortController();
    netflix.controller = controller;

    try {
      post("track-status", { ...request, fetchStatus: "fetching" });
      const response = await fetch(entry.url, {
        credentials: "include",
        cache: "no-store",
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`http-${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length) throw new Error("empty-body");
      if (bytes.byteLength > MAX_BODY_BYTES) throw new Error("response-too-large");

      post("track-body", {
        ...request,
        bodyBytes: bytes.byteLength,
        body: new TextDecoder().decode(bytes)
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      post("track-error", {
        ...request,
        errorCode: error.message || "fetch-failed"
      });
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window ||
        event.origin !== location.origin ||
        event.data?.source !== CONTENT_SOURCE ||
        event.data?.channel !== channel) return;

    const { type, payload = {} } = event.data;
    if (type === "fetch-youtube-track") fetchYouTubeTrack(payload);
    if (type === "fetch-netflix-track") fetchNetflixTrack(payload);
    if (type === "cancel-track") {
      youtube.controller?.abort();
      netflix.controller?.abort();
    }
  });

  if (location.hostname.includes("youtube.com")) {
    pollYouTube();
    setInterval(pollYouTube, 500);
    document.addEventListener("yt-navigate-finish", pollYouTube);
  } else if (location.hostname.includes("netflix.com")) {
    installNetflixHooks();
    post("netflix-metadata", {
      generation: netflix.generation,
      adapterState: "WAITING_MANIFEST",
      playerFound: Boolean(document.querySelector("video")),
      mediaId: "",
      trackCount: 0,
      tracks: [],
      title: document.title.slice(0, 1000)
    });
  }

  post("bridge-ready", {
    platform: location.hostname.includes("youtube.com") ? "youtube" : "netflix"
  });
})();
