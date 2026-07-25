(() => {
  if (window.__LINGUALAYER_PAGE_BRIDGE__) return;
  window.__LINGUALAYER_PAGE_BRIDGE__ = true;

  const MAX_CAPTURE_CHARS = 5_000_000;

  function post(type, payload = {}, extra = {}) {
    window.postMessage({ source: "lingualayer-page-bridge", type, payload, ...extra }, "*");
  }

  function sendYouTubePlayerData() {
    try {
      const player = document.querySelector("#movie_player");
      let response = player?.getPlayerResponse?.() || window.ytInitialPlayerResponse || null;
      if (typeof response === "string") response = JSON.parse(response);
      const tracks = response?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
      const videoDetails = response?.videoDetails || {};
      post("youtube-player-data", {
        videoId: videoDetails.videoId || new URL(location.href).searchParams.get("v") || "",
        title: videoDetails.title || document.title.replace(/\s*-\s*YouTube\s*$/, ""),
        lengthSeconds: Number(videoDetails.lengthSeconds || 0),
        tracks: tracks.map((track, index) => ({
          index,
          baseUrl: track.baseUrl,
          languageCode: track.languageCode || "",
          name: track.name?.simpleText || track.name?.runs?.map((run) => run.text).join("") || track.languageCode || `Track ${index + 1}`,
          kind: track.kind || "",
          isTranslatable: Boolean(track.isTranslatable),
          vssId: track.vssId || ""
        }))
      });
    } catch (error) {
      post("youtube-player-data-error", {}, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  function isNetflixHost(url) {
    try {
      const host = new URL(url, location.href).hostname;
      return host.endsWith("netflix.com") || host.endsWith("nflxvideo.net") || host.endsWith("nflxso.net");
    } catch (_) {
      return false;
    }
  }

  function looksLikeSubtitleUrl(url) {
    return /(?:subtitle|caption|timedtext|webvtt|ttml|dfxp|imsc|\.vtt(?:$|\?)|\.ttml(?:$|\?)|\.xml(?:$|\?))/i.test(String(url || ""));
  }

  function looksLikeSubtitleContentType(contentType) {
    return /(?:text\/vtt|ttml|application\/xml|text\/xml|application\/json|text\/plain)/i.test(String(contentType || ""));
  }

  function looksLikeTimedText(text, url = "") {
    const sample = String(text || "").trim().slice(0, 120000);
    if (!sample) return false;
    if (/^WEBVTT\b/i.test(sample)) return true;
    if (/<(?:\w+:)?tt\b/i.test(sample) && /<(?:\w+:)?p\b[^>]*(?:begin|end|dur)=/i.test(sample)) return true;
    if (/<(?:\w+:)?p\b[^>]*(?:begin|end|dur)=/i.test(sample) && /(?:ttml|imsc|timedtext)/i.test(`${sample.slice(0, 3000)} ${url}`)) return true;
    if (/"(?:tStartMs|startTimeMs|startMs|begin)"\s*:/.test(sample) && /"(?:dDurationMs|durationMs|endTimeMs|endMs|text|utf8)"\s*:/.test(sample)) return true;
    return false;
  }

  function emitNetflixTimedText(text, url, contentType, transport) {
    const value = String(text || "");
    if (!value || value.length > MAX_CAPTURE_CHARS || !looksLikeTimedText(value, url)) return;
    post("netflix-subtitle-payload", {
      url: String(url || ""),
      contentType: String(contentType || ""),
      capturedAt: Date.now(),
      transport,
      text: value
    });
  }

  function installNetflixFetchCapture() {
    if (typeof window.fetch !== "function" || window.fetch.__lingualayerWrapped) return;
    const originalFetch = window.fetch;
    const wrappedFetch = async function (...args) {
      const response = await originalFetch.apply(this, args);
      try {
        const url = response.url || String(args[0]?.url || args[0] || "");
        const contentType = response.headers?.get?.("content-type") || "";
        const length = Number(response.headers?.get?.("content-length") || 0);
        const candidate = isNetflixHost(url) && (looksLikeSubtitleUrl(url) || looksLikeSubtitleContentType(contentType));
        if (candidate && (!length || length <= MAX_CAPTURE_CHARS)) {
          response.clone().text().then((text) => emitNetflixTimedText(text, url, contentType, "fetch")).catch(() => {});
        }
      } catch (_) {}
      return response;
    };
    Object.defineProperty(wrappedFetch, "__lingualayerWrapped", { value: true });
    try { Object.defineProperty(wrappedFetch, "name", { value: originalFetch.name }); } catch (_) {}
    window.fetch = wrappedFetch;
  }

  function installNetflixXhrCapture() {
    const proto = window.XMLHttpRequest?.prototype;
    if (!proto || proto.open.__lingualayerWrapped) return;
    const originalOpen = proto.open;
    const wrappedOpen = function (method, url, ...rest) {
      this.__lingualayerUrl = String(url || "");
      if (!this.__lingualayerListenerInstalled) {
        this.__lingualayerListenerInstalled = true;
        this.addEventListener("load", () => {
          try {
            const finalUrl = this.responseURL || this.__lingualayerUrl || "";
            const contentType = this.getResponseHeader("content-type") || "";
            const length = Number(this.getResponseHeader("content-length") || 0);
            const candidate = isNetflixHost(finalUrl) && (looksLikeSubtitleUrl(finalUrl) || looksLikeSubtitleContentType(contentType));
            if (!candidate || (length && length > MAX_CAPTURE_CHARS)) return;

            if (!this.responseType || this.responseType === "text") {
              emitNetflixTimedText(this.responseText, finalUrl, contentType, "xhr-text");
            } else if (this.responseType === "json") {
              emitNetflixTimedText(JSON.stringify(this.response), finalUrl, contentType, "xhr-json");
            } else if (this.responseType === "arraybuffer" && this.response instanceof ArrayBuffer) {
              emitNetflixTimedText(new TextDecoder("utf-8").decode(this.response), finalUrl, contentType, "xhr-arraybuffer");
            } else if (this.responseType === "blob" && this.response instanceof Blob && this.response.size <= MAX_CAPTURE_CHARS) {
              this.response.text().then((text) => emitNetflixTimedText(text, finalUrl, contentType, "xhr-blob")).catch(() => {});
            }
          } catch (_) {}
        });
      }
      return originalOpen.call(this, method, url, ...rest);
    };
    Object.defineProperty(wrappedOpen, "__lingualayerWrapped", { value: true });
    proto.open = wrappedOpen;
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.source !== "lingualayer-content") return;
    if (event.data.type === "request-youtube-player-data") sendYouTubePlayerData();
  });

  if (location.hostname.includes("youtube.com")) {
    document.addEventListener("yt-navigate-finish", () => setTimeout(sendYouTubePlayerData, 600));
    setTimeout(sendYouTubePlayerData, 700);
  }

  if (location.hostname.includes("netflix.com")) {
    installNetflixFetchCapture();
    installNetflixXhrCapture();
  }
})();
