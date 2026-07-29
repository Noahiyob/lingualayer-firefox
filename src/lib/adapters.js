(function (scope) {
  "use strict";

  const platform = scope.LLPlatform;

  function textTrackKind(track) {
    const label = `${track?.label || ""} ${track?.kind || ""}`.toLocaleLowerCase();
    if (label.includes("forced")) {
      return "forced";
    }
    if (label.includes("cc") || track?.kind === "captions") {
      return "cc";
    }
    return "manual";
  }

  function cueFromTextTrack(cue, index, trackId) {
    return platform.createCue({
      id: `${trackId}:${index}:${Math.round(Number(cue.startTime || 0) * 1000)}`,
      sourceTrackId: trackId,
      subtitleIndex: index,
      startMs: Math.round(Number(cue.startTime || 0) * 1000),
      endMs: Math.round(Number(cue.endTime || 0) * 1000),
      originalText: cue.text || ""
    }, index);
  }

  class YouTubeAdapter extends platform.PlatformAdapter {
    constructor() {
      super("youtube");
    }

    supports(locationValue) {
      try {
        const url = new URL(String(locationValue));
        return url.hostname.endsWith("youtube.com") && url.pathname === "/watch" &&
          Boolean(url.searchParams.get("v"));
      } catch {
        return false;
      }
    }
  }

  class NetflixAdapter extends platform.PlatformAdapter {
    constructor() {
      super("netflix");
    }

    supports(locationValue) {
      try {
        const url = new URL(String(locationValue));
        return url.hostname.endsWith("netflix.com") && /^\/watch\/[^/]+/.test(url.pathname);
      } catch {
        return false;
      }
    }

    tracks(video, mediaRef = "") {
      return Array.from(video?.textTracks || []).map((track, index) =>
        platform.createTrack({
          id: `netflix-text:${index}:${track.language || "und"}`,
          platform: "netflix",
          language: track.language || "",
          label: track.label || track.language || `Track ${index + 1}`,
          role: "source",
          kind: textTrackKind(track),
          translatable: false,
          mediaRef,
          index,
          source: "textTracks"
        }));
    }

    audioTracks(video) {
      return Array.from(video?.audioTracks || []).map((track, index) => ({
        index,
        language: String(track.language || ""),
        label: String(track.label || ""),
        enabled: Boolean(track.enabled)
      }));
    }
  }

  class GenericHtml5VideoAdapter extends platform.PlatformAdapter {
    constructor() {
      super("generic-html5");
    }

    supports(documentRef) {
      return Boolean(this.primaryVideo(documentRef));
    }

    primaryVideo(documentRef) {
      const candidates = Array.from(documentRef?.querySelectorAll?.("video") || [])
        .filter((video) => video.isConnected !== false);
      let best = null;
      let bestScore = -1;
      for (const video of candidates) {
        const rect = video.getBoundingClientRect?.() || {
          width: Number(video.videoWidth || 0),
          height: Number(video.videoHeight || 0)
        };
        const visible = rect.width > 160 && rect.height > 90;
        const score = (visible ? 1_000_000_000 : 0) +
          Math.max(0, rect.width) * Math.max(0, rect.height) +
          Number(video.readyState || 0) * 1000;
        if (score > bestScore) {
          best = video;
          bestScore = score;
        }
      }
      return best;
    }

    tracks(video, mediaRef = "") {
      return Array.from(video?.textTracks || []).map((track, index) =>
        platform.createTrack({
          id: `html5-text:${index}:${track.language || "und"}`,
          platform: "generic-html5",
          language: track.language || "",
          label: track.label || track.language || `Track ${index + 1}`,
          role: "source",
          kind: textTrackKind(track),
          translatable: false,
          mediaRef,
          index,
          source: "textTracks"
        }));
    }

    capture(video, index) {
      const track = video?.textTracks?.[index];
      if (!track?.cues) {
        return [];
      }
      const trackId = `html5-text:${index}:${track.language || "und"}`;
      return Array.from(track.cues).map((cue, cueIndex) =>
        cueFromTextTrack(cue, cueIndex, trackId));
    }
  }

  class LocalMediaAdapter extends platform.PlatformAdapter {
    constructor(parsers) {
      super("local-media");
      this.parsers = parsers;
    }

    media(file) {
      const name = String(file?.name || "");
      const videoType = String(file?.type || "").startsWith("video/");
      const videoExtension = /\.(?:mp4|m4v|webm|ogv|ogg|mov|mkv)$/i.test(name);
      if (!file || (!videoType && !videoExtension)) {
        const error = new Error("LOCAL_VIDEO_INVALID");
        error.code = "LOCAL_VIDEO_INVALID";
        throw error;
      }
      return {
        id: `local:${name}:${file.size}:${file.lastModified}`,
        name,
        size: file.size,
        type: file.type
      };
    }

    subtitles(text, filename = "") {
      const lower = String(filename).toLocaleLowerCase();
      if (lower.endsWith(".ttml") || lower.endsWith(".xml")) {
        return this.parsers.parseTtml(text);
      }
      return this.parsers.parseVtt(text);
    }
  }

  class TextWebsiteReaderAdapter extends platform.PlatformAdapter {
    constructor() {
      super("text-reader");
    }

    importSelection(selection) {
      return String(selection?.toString?.() || "").replace(/\s+/g, " ").trim();
    }

    tokens(text) {
      return String(text || "").split(/(\p{L}[\p{L}\p{M}'’-]*)/u)
        .filter(Boolean)
        .map((value) => ({
          value,
          word: /^\p{L}/u.test(value)
        }));
    }
  }

  scope.LLAdapters = {
    YouTubeAdapter,
    NetflixAdapter,
    GenericHtml5VideoAdapter,
    LocalMediaAdapter,
    TextWebsiteReaderAdapter,
    textTrackKind,
    cueFromTextTrack
  };
})(typeof globalThis === "object" ? globalThis : window);
