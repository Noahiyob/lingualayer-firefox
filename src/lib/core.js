(function (scope) {
  "use strict";

  const ERROR_CODES = Object.freeze({
    NONE: "",
    NOT_WATCH: "NOT_WATCH",
    PLAYER_NOT_FOUND: "PLAYER_NOT_FOUND",
    NO_TRACKS: "NO_TRACKS",
    FETCH_FAILED: "FETCH_FAILED",
    EMPTY_CAPTIONS: "EMPTY_CAPTIONS",
    PRIVATE_API_UNAVAILABLE: "PRIVATE_API_UNAVAILABLE",
    UNSUPPORTED_PAGE: "UNSUPPORTED_PAGE"
  });

  const initialDebug = () => ({
    contentScriptLoaded: true,
    bridgeLoaded: false,
    playerFound: false,
    urlVideoId: "",
    responseVideoId: "",
    adapterState: "booting",
    trackCount: 0,
    activeTrackId: "",
    selectedTrackId: "",
    fetchStatus: "idle",
    cueCount: 0,
    errorCode: ""
  });

  function safeDebugPatch(current, patch) {
    const allowed = new Set(Object.keys(initialDebug()));
    const next = { ...current };
    for (const [key, value] of Object.entries(patch || {})) {
      if (!allowed.has(key)) {
        continue;
      }
      if (typeof value === "string") {
        next[key] = value.slice(0, 96);
      } else if (typeof value === "boolean") {
        next[key] = value;
      } else if (typeof value === "number" && Number.isFinite(value)) {
        next[key] = Math.max(0, Math.floor(value));
      }
    }
    return next;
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

  function chooseTrack(tracks, selectedId, targetLanguage) {
    if (!Array.isArray(tracks) || tracks.length === 0) {
      return null;
    }
    const selected = tracks.find((track) => track.id === selectedId);
    if (selected) {
      return { track: selected, tlang: "" };
    }
    const humanTarget = tracks.find((track) =>
      track.languageCode === targetLanguage && track.kind !== "asr");
    if (humanTarget) {
      return { track: humanTarget, tlang: "" };
    }
    const human = tracks.find((track) => track.kind !== "asr");
    const source = human || tracks[0];
    const tlang = targetLanguage && source.isTranslatable &&
      source.languageCode !== targetLanguage ? targetLanguage : "";
    return { track: source, tlang };
  }

  function chooseDualTracks(tracks, sourceId, targetLanguage) {
    if (!Array.isArray(tracks) || tracks.length === 0) {
      return { sourceTrack: null, targetTrack: null };
    }
    const sourceTrack = tracks.find((track) => track.id === sourceId) ||
      tracks.find((track) => track.kind !== "asr") || tracks[0];
    const humanTarget = tracks.find((track) =>
      track.languageCode === targetLanguage && track.kind !== "asr");
    if (humanTarget) {
      return {
        sourceTrack,
        targetTrack: { ...humanTarget, translationMode: "track", tlang: "" }
      };
    }
    if (sourceTrack.isTranslatable && targetLanguage) {
      return {
        sourceTrack,
        targetTrack: {
          ...sourceTrack,
          id: `${sourceTrack.id}:tlang:${targetLanguage}`,
          languageCode: targetLanguage,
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
      if (!best) {
        const midpoint = (sourceCue.startMs + sourceCue.endMs) / 2;
        best = targetCues.reduce((nearest, cue) => {
          const distance = Math.abs(((cue.startMs + cue.endMs) / 2) - midpoint);
          return !nearest || distance < nearest.distance ? { cue, distance } : nearest;
        }, null)?.cue || null;
      }
      return {
        sourceCueId: sourceCue.id,
        targetCueId: best?.id || "",
        text: best?.text || "",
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
      q: "toggle-auto-pause"
    })[String(key || "").toLocaleLowerCase()] || "";
  }

  function activeCueAt(cues, seconds) {
    const timeMs = Math.max(0, seconds * 1000);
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
    isYouTubeWatch,
    videoIdFromUrl,
    chooseTrack,
    chooseDualTracks,
    alignTranslations,
    autoPauseTransition,
    shortcutAction,
    activeCueAt,
    transitionCaptions
  };
})(typeof globalThis === "object" ? globalThis : window);
