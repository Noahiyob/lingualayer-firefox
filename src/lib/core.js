(function (scope) {
  "use strict";

  const ERROR_CODES = Object.freeze({
    NONE: "",
    NOT_WATCH: "NOT_WATCH",
    PLAYER_NOT_FOUND: "PLAYER_NOT_FOUND",
    NO_TRACKS: "NO_TRACKS",
    TRACK_GONE: "TRACK_GONE",
    TIMEOUT: "TIMEOUT",
    HTTP_403: "HTTP_403",
    HTTP_429: "HTTP_429",
    HTTP_OTHER: "HTTP_OTHER",
    EMPTY_BODY: "EMPTY_BODY",
    RESPONSE_TOO_LARGE: "RESPONSE_TOO_LARGE",
    INVALID_JSON: "INVALID_JSON",
    NO_CUES: "NO_CUES",
    STALE_REQUEST: "STALE_REQUEST",
    URL_REJECTED: "URL_REJECTED",
    ABORTED: "ABORTED",
    MAIN_WORLD_UNAVAILABLE: "MAIN_WORLD_UNAVAILABLE",
    PROVIDER_DISABLED: "PROVIDER_DISABLED",
    PROVIDER_HTTP_403: "PROVIDER_HTTP_403",
    PROVIDER_HTTP_429: "PROVIDER_HTTP_429",
    PROVIDER_HTTP_OTHER: "PROVIDER_HTTP_OTHER",
    PROVIDER_INVALID_RESPONSE: "PROVIDER_INVALID_RESPONSE",
    PROVIDER_UNAVAILABLE: "PROVIDER_UNAVAILABLE",
    ALL_TARGET_SOURCES_FAILED: "ALL_TARGET_SOURCES_FAILED",
    SEEK_PLAYER_UNAVAILABLE: "SEEK_PLAYER_UNAVAILABLE",
    SEEK_INVALID_TARGET: "SEEK_INVALID_TARGET",
    SEEK_FAILED: "SEEK_FAILED",
    PRIVATE_API_UNAVAILABLE: "PRIVATE_API_UNAVAILABLE",
    TEXT_TRACK_UNAVAILABLE: "TEXT_TRACK_UNAVAILABLE",
    UNSUPPORTED_PAGE: "UNSUPPORTED_PAGE"
  });

  const initialDebug = () => ({
    contentScriptLoaded: true,
    bridgeLoaded: false,
    playerFound: false,
    urlVideoId: "",
    responseVideoId: "",
    mediaId: "",
    generation: 0,
    adapterState: "booting",
    isAd: false,
    ccEnabled: false,
    trackCount: 0,
    activeTrackId: "",
    selectedTrackId: "",
    dualReady: false,

    windowInnerWidth: 0,
    dockMode: "closed",
    measuredWatchWidth: 0,
    measuredPlayerWidth: 0,
    measuredPlayerHeight: 0,
    panelWidth: 0,
    panelOpen: false,
    theaterMode: false,
    fullscreen: false,

    sourceTrackId: "",
    sourceLanguage: "",
    sourceFetchStatus: "idle",
    sourceHttpStatus: 0,
    sourceBodyBytes: 0,
    sourceParseStatus: "idle",
    sourceCueCount: 0,
    sourceErrorCode: "",

    targetMode: "none",
    targetTrackId: "",
    targetLanguage: "",
    targetFetchStatus: "idle",
    targetMainWorldStatus: "idle",
    targetFallbackStatus: "idle",
    targetHttpStatus: 0,
    targetBodyBytes: 0,
    targetParseStatus: "idle",
    targetCueCount: 0,
    targetErrorCode: "",
    potAvailable: false,

    lastSeekStatus: "idle",
    lastSeekRequestId: "",
    lastSeekTargetMs: 0,
    lastSeekErrorCode: "",

    netflixAdapterState: "idle",
    episodeChanged: false,
    audioLanguage: "",
    sourceTrackCount: 0,
    targetTrackCount: 0,
    parseFormat: "",
    segmentCount: 0,

    fetchStatus: "idle",
    cueCount: 0,
    errorCode: ""
  });

  function safeDebugPatch(current, patch) {
    const allowed = new Set(Object.keys(initialDebug()));
    const identifierFields = new Set([
      "mediaId",
      "activeTrackId",
      "selectedTrackId",
      "sourceTrackId",
      "targetTrackId"
    ]);
    const next = { ...current };
    for (const [key, value] of Object.entries(patch || {})) {
      if (!allowed.has(key)) {
        continue;
      }
      if (typeof value === "string") {
        next[key] = identifierFields.has(key) && value &&
          !/^id-[a-f0-9]{8}$/.test(value) ?
          redactIdentifier(value) : value.slice(0, 96);
      } else if (typeof value === "boolean") {
        next[key] = value;
      } else if (typeof value === "number" && Number.isFinite(value)) {
        next[key] = Math.max(0, Math.floor(value));
      }
    }
    next.dualReady = next.sourceCueCount > 0 && next.targetCueCount > 0;
    next.cueCount = next.sourceCueCount;
    next.fetchStatus = next.sourceFetchStatus;
    if (next.sourceErrorCode) {
      next.errorCode = next.sourceErrorCode;
    } else if (next.sourceCueCount === 0 && next.targetErrorCode) {
      next.errorCode = next.targetErrorCode;
    } else {
      next.errorCode = "";
    }
    return next;
  }

  function redactIdentifier(value) {
    const input = String(value || "");
    if (!input) {
      return "";
    }
    let hash = 0x811c9dc5;
    for (let index = 0; index < input.length; index += 1) {
      hash ^= input.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193);
    }
    return `id-${(hash >>> 0).toString(16).padStart(8, "0")}`;
  }

  function isYouTubeWatch(url) {
    try {
      const parsed = new URL(url);
      return (parsed.hostname === "www.youtube.com" || parsed.hostname === "m.youtube.com") &&
        parsed.pathname === "/watch" && Boolean(parsed.searchParams.get("v"));
    } catch {
      return false;
    }
  }

  function videoIdFromUrl(url) {
    if (!isYouTubeWatch(url)) {
      return "";
    }
    return new URL(url).searchParams.get("v") || "";
  }

  function isHumanTrack(track) {
    return Boolean(track) && !["asr", "translated"].includes(String(track.kind || ""));
  }

  function chooseTrack(tracks, selectedId, targetLanguage) {
    if (!Array.isArray(tracks) || tracks.length === 0) {
      return null;
    }
    const selected = tracks.find((track) => track.id === selectedId);
    if (selected) {
      return { track: selected, tlang: "" };
    }
    const humanTarget = tracks.find((track) =>
      track.languageCode === targetLanguage && isHumanTrack(track));
    if (humanTarget) {
      return { track: humanTarget, tlang: "" };
    }
    const source = tracks.find(isHumanTrack) || tracks[0];
    const tlang = targetLanguage && source.isTranslatable &&
      source.languageCode !== targetLanguage ? targetLanguage : "";
    return { track: source, tlang };
  }

  function chooseDualTracks(tracks, sourceId, targetLanguage) {
    if (!Array.isArray(tracks) || tracks.length === 0) {
      return { sourceTrack: null, targetTrack: null };
    }
    const sourceTrack = tracks.find((track) => track.id === sourceId) ||
      tracks.find(isHumanTrack) || tracks[0];
    if (sourceTrack.languageCode === targetLanguage) {
      return {
        sourceTrack,
        targetTrack: {
          ...sourceTrack,
          id: `${sourceTrack.id}:same-language:${targetLanguage}`,
          role: "target",
          translationMode: "same-language",
          sourceTrackId: sourceTrack.id,
          tlang: ""
        }
      };
    }
    const humanTarget = tracks.find((track) =>
      track.id !== sourceTrack.id && track.languageCode === targetLanguage &&
      isHumanTrack(track));
    if (humanTarget) {
      return {
        sourceTrack,
        targetTrack: {
          ...humanTarget,
          role: "target",
          translationMode: "track",
          tlang: ""
        }
      };
    }
    if (sourceTrack.isTranslatable && targetLanguage) {
      return {
        sourceTrack,
        targetTrack: {
          ...sourceTrack,
          id: `${sourceTrack.id}:tlang:${targetLanguage}`,
          languageCode: targetLanguage,
          role: "target",
          kind: "translated",
          translationMode: "tlang",
          tlang: targetLanguage,
          sourceTrackId: sourceTrack.id
        }
      };
    }
    return {
      sourceTrack,
      targetTrack: {
        id: `provider:${targetLanguage}`,
        languageCode: targetLanguage,
        role: "target",
        kind: "translated",
        translationMode: "provider",
        sourceTrackId: sourceTrack.id
      }
    };
  }

  function alignTranslations(sourceCues, targetCues) {
    return sourceCues.map((sourceCue) => {
      let best = null;
      let bestOverlap = -1;
      for (const targetCue of targetCues) {
        const overlap = Math.min(sourceCue.endMs, targetCue.endMs) -
          Math.max(sourceCue.startMs, targetCue.startMs);
        if (overlap > bestOverlap && overlap > 0) {
          best = targetCue;
          bestOverlap = overlap;
        }
      }
      if (!best && targetCues.length) {
        const midpoint = (sourceCue.startMs + sourceCue.endMs) / 2;
        const nearest = targetCues.reduce((candidate, cue) => {
          const distance = Math.abs(((cue.startMs + cue.endMs) / 2) - midpoint);
          return !candidate || distance < candidate.distance ? { cue, distance } : candidate;
        }, null);
        const tolerance = Math.max(1500, sourceCue.endMs - sourceCue.startMs);
        best = nearest?.distance <= tolerance ? nearest.cue : null;
      }
      return {
        sourceCueId: sourceCue.id,
        targetCueId: best?.id || "",
        text: best?.translatedText || best?.text || best?.originalText || "",
        startMs: sourceCue.startMs,
        endMs: sourceCue.endMs
      };
    });
  }

  function autoPauseTransition(state, event) {
    const next = { ...state };
    if (event.seeking) {
      next.armedCueId = "";
      next.pausedCueId = "";
      return { state: next, shouldPause: false };
    }
    const eligible = event.enabled && event.ccEnabled && !event.suppressed;
    const ended = event.previousCue && state.armedCueId === event.previousCue.id &&
      event.timeMs >= event.previousCue.endMs;
    const shouldPause = Boolean(eligible && ended &&
      next.pausedCueId !== event.previousCue.id);
    if (shouldPause) {
      next.pausedCueId = event.previousCue.id;
    }
    if (event.activeCue) {
      next.armedCueId = event.activeCue.id;
    }
    return { state: next, shouldPause };
  }

  function shortcutAction(key) {
    return ({
      a: "previous-cue",
      s: "repeat-cue",
      d: "next-cue",
      q: "toggle-auto-pause",
      r: "save-phrase"
    })[String(key || "").toLocaleLowerCase()] || "";
  }

  function cueText(cue) {
    return String(cue?.originalText ?? cue?.text ?? "");
  }

  function captionRoles(sourceCue, translation, targetMode) {
    const original = cueText(sourceCue);
    const target = String(translation?.text || translation?.translatedText ||
      (targetMode === "same-language" ? original : ""));
    return {
      original,
      target,
      targetAvailable: Boolean(target)
    };
  }

  function readiness(sourceCueCount, targetCueCount) {
    if (Number(sourceCueCount) <= 0) {
      return "not-ready";
    }
    return Number(targetCueCount) > 0 ? "dual-ready" : "source-ready";
  }

  function activeCueAt(cues, seconds) {
    const timeMs = Math.max(0, Number(seconds || 0) * 1000);
    return cues.find((cue) => timeMs >= cue.startMs && timeMs < cue.endMs) || null;
  }

  function transitionCaptions(state, event) {
    const next = { ...state };
    let shouldFetch = false;
    if (event.type === "CC_CHANGED") {
      next.ccEnabled = Boolean(event.enabled);
    } else if (event.type === "TRACK_CHANGED") {
      const trackChanged = Boolean(event.trackId) && event.trackId !== state.trackId;
      next.trackId = event.trackId || state.trackId;
      next.ccEnabled = Boolean(event.ccEnabled);
      shouldFetch = trackChanged;
    } else if (event.type === "FETCH_SUCCEEDED") {
      next.cueCount = Math.max(0, Number(event.cueCount) || 0);
      next.fetchFailed = false;
    } else if (event.type === "FETCH_FAILED") {
      next.cueCount = 0;
      next.fetchFailed = true;
    }
    next.overlayVisible = Boolean(next.enabled && next.ccEnabled && next.cueCount > 0);
    next.nativeHidden = next.overlayVisible && !next.fetchFailed;
    return { state: next, shouldFetch };
  }

  scope.LLCore = {
    ERROR_CODES,
    initialDebug,
    safeDebugPatch,
    redactIdentifier,
    isYouTubeWatch,
    videoIdFromUrl,
    isHumanTrack,
    chooseTrack,
    chooseDualTracks,
    alignTranslations,
    autoPauseTransition,
    shortcutAction,
    cueText,
    captionRoles,
    readiness,
    activeCueAt,
    transitionCaptions
  };
})(typeof globalThis === "object" ? globalThis : window);
