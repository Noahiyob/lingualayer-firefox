(function (scope) {
  "use strict";

  const WEBVTT_PROFILE = "webvtt-lssdh-ios8";
  const MAX_TRACKS = 500;
  const MAX_CUES = 100_000;
  const MAX_ALIGNMENT_GAP_MS = 250;

  function stringValue(value) {
    if (typeof value === "string" || typeof value === "number") {
      return String(value);
    }
    if (typeof value?.simpleText === "string") {
      return value.simpleText;
    }
    if (typeof value?.text === "string") {
      return value.text;
    }
    if (Array.isArray(value?.runs)) {
      return value.runs.map((run) => run?.text || "").join("");
    }
    return "";
  }

  function cleanText(value) {
    return String(value || "")
      .replace(/\u200b/g, "")
      .replace(/[\u200e\u200f]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function decodeEntities(value) {
    const named = {
      amp: "&",
      apos: "'",
      gt: ">",
      lt: "<",
      quot: "\"",
      lrm: "",
      rlm: "",
      nbsp: " "
    };
    return String(value || "").replace(
      /&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi,
      (match, decimal, hexadecimal, name) => {
        if (name) {
          return Object.hasOwn(named, name.toLocaleLowerCase()) ?
            named[name.toLocaleLowerCase()] : match;
        }
        const codePoint = Number.parseInt(decimal || hexadecimal,
          decimal ? 10 : 16);
        if (!Number.isFinite(codePoint) || codePoint < 0 ||
          codePoint > 0x10ffff) {
          return match;
        }
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return match;
        }
      }
    );
  }

  function cleanCueText(value) {
    return cleanText(decodeEntities(String(value || "")
      .replace(/<br\s*\/?\s*>/gi, " ")
      .replace(/<[^>]*>/g, " ")));
  }

  function parseTimestamp(value) {
    const parts = String(value || "").trim().replace(",", ".").split(":");
    if (parts.length < 2 || parts.length > 3) {
      return Number.NaN;
    }
    const seconds = Number(parts.at(-1));
    const minutes = Number(parts.at(-2));
    const hours = parts.length === 3 ? Number(parts[0]) : 0;
    if (![seconds, minutes, hours].every(Number.isFinite) || seconds < 0 ||
      seconds >= 60 || minutes < 0 || minutes >= 60 || hours < 0) {
      return Number.NaN;
    }
    return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000);
  }

  function parseWebVtt(input) {
    const lines = String(input || "").replace(/^\ufeff/, "")
      .replace(/\r\n?/g, "\n").split("\n");
    const cues = [];
    let index = 0;
    while (index < lines.length) {
      const trimmed = lines[index].trim();
      if (!trimmed || /^WEBVTT(?:\s|$)/i.test(trimmed)) {
        index += 1;
        continue;
      }
      if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(trimmed)) {
        index += 1;
        while (index < lines.length && lines[index].trim()) {
          index += 1;
        }
        continue;
      }
      let timingLine = trimmed;
      if (!timingLine.includes("-->")) {
        index += 1;
        timingLine = String(lines[index] || "").trim();
      }
      const timing = timingLine.match(/^(\d{1,3}:\d{2}(?::\d{2})?[.,]\d{1,3})\s+-->\s+(\d{1,3}:\d{2}(?::\d{2})?[.,]\d{1,3})(.*)$/);
      if (!timing) {
        index += 1;
        continue;
      }
      const startMs = parseTimestamp(timing[1]);
      const endMs = parseTimestamp(timing[2]);
      const lineMatch = timing[3].match(/(?:^|\s)line:([-\d.]+)/);
      const linePosition = lineMatch ? Number(lineMatch[1]) : 0;
      index += 1;
      const payload = [];
      while (index < lines.length && lines[index].trim()) {
        payload.push(lines[index]);
        index += 1;
      }
      const text = cleanCueText(payload.join(" "));
      if (text && Number.isFinite(startMs) && Number.isFinite(endMs) &&
        endMs > startMs) {
        cues.push({ startMs, endMs, text, linePosition });
      }
    }
    cues.sort((left, right) => left.startMs - right.startMs ||
      left.linePosition - right.linePosition || left.endMs - right.endMs);
    const merged = [];
    for (const cue of cues.slice(0, MAX_CUES)) {
      const previous = merged.at(-1);
      if (previous?.startMs === cue.startMs) {
        previous.text = appendText(previous.text, cue.text);
        previous.endMs = Math.max(previous.endMs, cue.endMs);
      } else {
        merged.push({
          index: merged.length,
          startMs: cue.startMs,
          endMs: cue.endMs,
          text: cue.text
        });
      }
    }
    return merged;
  }

  function appendText(left, right) {
    const current = cleanText(left);
    const next = cleanText(right);
    if (!current) {
      return next;
    }
    if (!next || current.toLocaleLowerCase() === next.toLocaleLowerCase()) {
      return current;
    }
    const leftWords = current.split(" ");
    const rightWords = next.split(" ");
    const limit = Math.min(leftWords.length, rightWords.length);
    for (let size = limit; size > 0; size -= 1) {
      if (leftWords.slice(-size).join(" ").toLocaleLowerCase() ===
        rightWords.slice(0, size).join(" ").toLocaleLowerCase()) {
        return cleanText(`${current} ${rightWords.slice(size).join(" ")}`);
      }
    }
    return `${current} ${next}`;
  }

  function alignHumanCues(sourceCues, targetCues) {
    const sources = (Array.isArray(sourceCues) ? sourceCues : [])
      .filter((cue) => cue?.text && cue.endMs > cue.startMs)
      .slice(0, MAX_CUES)
      .map((cue, index) => ({
        index,
        startMs: Number(cue.startMs),
        endMs: Number(cue.endMs),
        text: cleanText(cue.text)
      }));
    const targets = (Array.isArray(targetCues) ? targetCues : [])
      .filter((cue) => cue?.text && cue.endMs > cue.startMs)
      .slice(0, MAX_CUES)
      .map((cue, index) => ({
        index,
        startMs: Number(cue.startMs),
        endMs: Number(cue.endMs),
        text: cleanText(cue.text)
      }))
      .sort((left, right) => left.startMs - right.startMs ||
        left.endMs - right.endMs);
    const assignments = sources.map(() => []);
    let firstCandidate = 0;
    for (const target of targets) {
      while (firstCandidate < sources.length &&
        sources[firstCandidate].endMs <= target.startMs) {
        firstCandidate += 1;
      }
      let bestIndex = -1;
      let bestOverlap = 0;
      const overlaps = [];
      for (let sourceIndex = firstCandidate;
        sourceIndex < sources.length; sourceIndex += 1) {
        const source = sources[sourceIndex];
        if (source.startMs >= target.endMs) {
          break;
        }
        const overlap = Math.max(0,
          Math.min(source.endMs, target.endMs) -
          Math.max(source.startMs, target.startMs));
        if (overlap > 0) {
          overlaps.push([sourceIndex, overlap]);
          if (overlap > bestOverlap) {
            bestOverlap = overlap;
            bestIndex = sourceIndex;
          }
        }
      }
      if (bestIndex < 0) {
        let nearestGap = MAX_ALIGNMENT_GAP_MS + 1;
        for (const sourceIndex of [firstCandidate - 1, firstCandidate]) {
          const source = sources[sourceIndex];
          if (!source) {
            continue;
          }
          const gap = source.endMs < target.startMs ?
            target.startMs - source.endMs : source.startMs > target.endMs ?
              source.startMs - target.endMs : 0;
          if (gap < nearestGap) {
            nearestGap = gap;
            bestIndex = sourceIndex;
          }
        }
        if (nearestGap > MAX_ALIGNMENT_GAP_MS) {
          continue;
        }
      }
      const targetDuration = target.endMs - target.startMs;
      const selected = new Set([bestIndex]);
      for (const [sourceIndex, overlap] of overlaps) {
        if (overlap > 500 || overlap > targetDuration * 0.8) {
          selected.add(sourceIndex);
        }
      }
      for (const sourceIndex of selected) {
        assignments[sourceIndex].push(target);
      }
    }
    return sources.map((source, index) => {
      let targetText = "";
      const seen = new Set();
      for (const target of assignments[index]) {
        const key = target.text.toLocaleLowerCase();
        if (!key || seen.has(key)) {
          continue;
        }
        seen.add(key);
        targetText = appendText(targetText, target.text);
      }
      return {
        index,
        sourceCueIndex: source.index,
        startMs: source.startMs,
        endMs: source.endMs,
        sourceText: source.text,
        targetText
      };
    });
  }

  function cueIndexAtTime(cues, timeMs, toleranceMs = 125) {
    if (!Array.isArray(cues) || !cues.length) {
      return -1;
    }
    const time = Number(timeMs) || 0;
    const tolerance = Math.max(0, Number(toleranceMs) || 0);
    let low = 0;
    let high = cues.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (cues[middle].startMs <= time + tolerance) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    for (let index = Math.min(cues.length - 1, low - 1);
      index >= Math.max(0, low - 24); index -= 1) {
      if (time >= cues[index].startMs - tolerance &&
        time < cues[index].endMs + tolerance) {
        return index;
      }
    }
    return -1;
  }

  function cueIndexAtOrBefore(cues, timeMs) {
    const active = cueIndexAtTime(cues, timeMs);
    if (active >= 0) {
      return active;
    }
    let low = 0;
    let high = Array.isArray(cues) ? cues.length : 0;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (cues[middle].startMs <= timeMs) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return low > 0 ? low - 1 : (cues?.length ? 0 : -1);
  }

  function cueIndexForTimeAction(cues, timeMs, action) {
    const current = cueIndexAtOrBefore(cues, timeMs);
    if (current < 0) {
      return -1;
    }
    if (action === "previous") {
      return Math.max(0, current - 1);
    }
    if (action === "next") {
      return Math.min(cues.length - 1, current + 1);
    }
    return current;
  }

  function languageCode(value) {
    return stringValue(value || "und").replace(/_/g, "-").trim() || "und";
  }

  function baseLanguage(value) {
    return languageCode(value).toLocaleLowerCase().split("-")[0];
  }

  function sameLanguage(left, right) {
    const a = languageCode(left).toLocaleLowerCase();
    const b = languageCode(right).toLocaleLowerCase();
    return a === b || baseLanguage(a) === baseLanguage(b);
  }

  function addAlias(target, value) {
    const alias = stringValue(value).trim();
    if (alias && !target.includes(alias)) {
      target.push(alias);
    }
  }

  function collectUrls(value, result = [], depth = 0, seen = new WeakSet()) {
    if (result.length >= 20 || depth > 6 || value === null ||
      value === undefined) {
      return result;
    }
    if (typeof value === "string") {
      if (/^https?:\/\//i.test(value) && !result.includes(value)) {
        result.push(value);
      }
      return result;
    }
    if (typeof value !== "object" || seen.has(value)) {
      return result;
    }
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) {
        collectUrls(item, result, depth + 1, seen);
      }
      return result;
    }
    for (const item of Object.values(value)) {
      collectUrls(item, result, depth + 1, seen);
    }
    return result;
  }

  function downloadProfile(track) {
    const downloadables = track?.ttDownloadables || track?.downloadables ||
      track?.downloadable || {};
    return downloadables?.[WEBVTT_PROFILE] ||
      downloadables?.webvtt_lssdh_ios8 || null;
  }

  function normalizeTextTrack(track, index = 0) {
    const value = track && typeof track === "object" ? track : {};
    const aliases = [];
    for (const candidate of [
      value.id, value.new_track_id, value.trackId, value.track_id,
      value.downloadableId, value.downloadable_id
    ]) {
      addAlias(aliases, candidate);
    }
    const profile = downloadProfile(value);
    const downloadableId = stringValue(profile?.downloadableId ||
      profile?.downloadable_id || value.downloadableId ||
      value.downloadable_id);
    addAlias(aliases, downloadableId);
    const language = languageCode(value.bcp47 || value.language ||
      value.langCode_N || value.langCode_G || value.languageCode ||
      value.lang || value.locale);
    const rawTrackType = stringValue(value.rawTrackType || value.trackType ||
      value.type || value.kind).toLocaleLowerCase();
    const isNone = Boolean(value.isNoneTrack || value.isNone ||
      /^(?:none|off)$/.test(rawTrackType) ||
      aliases.some((alias) => /^(?:none|off)$/i.test(alias)));
    const isForced = Boolean(value.isForcedNarrative || value.forcedNarrative ||
      value.isForced || /forced/.test(rawTrackType));
    const isClosedCaptions = Boolean(value.isClosedCaptions ||
      /closed|caption|sdh/.test(rawTrackType));
    const kind = isNone ? "off" : isForced ? "forced" :
      isClosedCaptions ? "closedcaptions" : "subtitles";
    const label = cleanText(stringValue(value.languageDescription ||
      value.displayName || value.trackName || value.description || value.name) ||
      language);
    const urls = collectUrls(profile);
    const id = aliases[0] || `${language}|${kind}|${index}`;
    addAlias(aliases, id);
    return {
      id,
      aliases,
      language,
      label,
      kind,
      rawTrackType: rawTrackType || kind,
      isNone,
      isForced,
      isClosedCaptions,
      downloadableId,
      profile: WEBVTT_PROFILE,
      urls,
      hydrated: urls.length > 0
    };
  }

  function normalizeAudioTrack(track, index = 0) {
    const value = track && typeof track === "object" ? track : {};
    const aliases = [];
    for (const candidate of [
      value.id, value.new_track_id, value.trackId, value.track_id,
      value.downloadableId, value.downloadable_id
    ]) {
      addAlias(aliases, candidate);
    }
    const language = languageCode(value.bcp47 || value.language ||
      value.langCode_N || value.langCode_G || value.languageCode ||
      value.lang || value.locale);
    const rawTrackType = stringValue(value.rawTrackType || value.trackType ||
      value.type || value.kind).toLocaleLowerCase();
    const label = cleanText(stringValue(value.languageDescription ||
      value.displayName || value.trackName || value.description || value.name) ||
      language);
    const id = aliases[0] || `${language}|audio|${index}`;
    addAlias(aliases, id);
    const rawStreams = Array.isArray(value.streams) ? value.streams : [];
    const streams = rawStreams.slice(0, 30).map((stream) => ({
      bitrate: Math.max(0, Number(stream?.bitrate) || 0),
      urls: collectUrls(stream)
    })).filter((stream) => stream.bitrate || stream.urls.length);
    return {
      id,
      aliases,
      language,
      label,
      kind: rawTrackType || "audio",
      rawTrackType: rawTrackType || "audio",
      isNative: Boolean(value.isNative),
      isCommentary: /commentary|description/.test(rawTrackType),
      downloadableId: stringValue(value.downloadableId || value.downloadable_id),
      streams
    };
  }

  function ownIdentifier(value) {
    for (const key of [
      "movieId", "movie_id", "videoId", "video_id", "viewableId",
      "viewable_id"
    ]) {
      const candidate = stringValue(value?.[key]);
      if (candidate) {
        return candidate;
      }
    }
    return "";
  }

  function normalizeManifest(node, context = {}) {
    const rawTextTracks = Array.isArray(node?.timedtexttracks) &&
      node.timedtexttracks.length ? node.timedtexttracks :
      Array.isArray(node?.textTracks) ?
        node.textTracks : [];
    const rawAudioTracks = Array.isArray(node?.audio_tracks) &&
      node.audio_tracks.length ? node.audio_tracks :
      Array.isArray(node?.audioTracks) ?
        node.audioTracks : [];
    const movieId = ownIdentifier(node) || context.movieId || "";
    const packageId = stringValue(node?.packageId || node?.package_id ||
      context.packageId);
    return {
      movieId,
      packageId,
      durationMs: Math.max(0, Number(node?.runtime || node?.duration ||
        node?.durationMs) || 0),
      viewableType: stringValue(node?.viewableType || node?.viewable_type),
      title: cleanText(stringValue(node?.title || context.title)),
      textTracks: rawTextTracks.slice(0, MAX_TRACKS)
        .map(normalizeTextTrack),
      audioTracks: rawAudioTracks.slice(0, MAX_TRACKS)
        .map(normalizeAudioTrack)
    };
  }

  function extractManifests(value) {
    const result = [];
    const seen = new WeakSet();
    let visited = 0;
    function scan(node, context, depth) {
      if (!node || typeof node !== "object" || seen.has(node) || depth > 9 ||
        visited > 25_000) {
        return;
      }
      seen.add(node);
      visited += 1;
      const nextContext = {
        movieId: ownIdentifier(node) || context.movieId || "",
        packageId: stringValue(node.packageId || node.package_id) ||
          context.packageId || "",
        title: cleanText(stringValue(node.title)) || context.title || ""
      };
      const hasTextTracks = Array.isArray(node.timedtexttracks) ||
        Array.isArray(node.textTracks);
      const hasAudioTracks = Array.isArray(node.audio_tracks) ||
        Array.isArray(node.audioTracks);
      if (hasTextTracks || hasAudioTracks) {
        const manifest = normalizeManifest(node, nextContext);
        if (manifest.movieId && (manifest.textTracks.length ||
          manifest.audioTracks.length)) {
          result.push(manifest);
        }
      }
      for (const child of Array.isArray(node) ? node : Object.values(node)) {
        scan(child, nextContext, depth + 1);
      }
    }
    scan(value, {}, 0);
    const merged = new Map();
    for (const manifest of result) {
      const current = merged.get(manifest.movieId);
      merged.set(manifest.movieId,
        current ? mergeManifest(current, manifest) : manifest);
    }
    return [...merged.values()];
  }

  function mergeById(previous, next, mergeItem) {
    const values = new Map();
    for (const item of previous || []) {
      values.set(item.id, item);
    }
    for (const item of next || []) {
      const old = values.get(item.id) || [...values.values()].find((candidate) =>
        candidate.aliases?.some((alias) => item.aliases?.includes(alias)));
      if (old) {
        values.delete(old.id);
        const merged = mergeItem(old, item);
        values.set(merged.id, merged);
      } else {
        values.set(item.id, item);
      }
    }
    return [...values.values()];
  }

  function mergeManifest(previous, next) {
    const mergeText = (left, right) => ({
      ...left,
      ...right,
      aliases: [...new Set([...(left.aliases || []), ...(right.aliases || [])])],
      downloadableId: right.downloadableId || left.downloadableId,
      urls: right.urls?.length ? right.urls : left.urls || [],
      hydrated: Boolean(right.urls?.length || left.urls?.length)
    });
    const mergeAudio = (left, right) => ({
      ...left,
      ...right,
      aliases: [...new Set([...(left.aliases || []), ...(right.aliases || [])])],
      downloadableId: right.downloadableId || left.downloadableId,
      streams: right.streams?.length ? right.streams : left.streams || []
    });
    return {
      movieId: next.movieId || previous.movieId,
      packageId: next.packageId || previous.packageId,
      durationMs: next.durationMs || previous.durationMs,
      viewableType: next.viewableType || previous.viewableType,
      title: next.title || previous.title,
      textTracks: mergeById(previous.textTracks, next.textTracks, mergeText),
      audioTracks: mergeById(previous.audioTracks, next.audioTracks, mergeAudio)
    };
  }

  function augmentManifestRequest(value, preferredTextLocale = "") {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
      !value.params || typeof value.params !== "object" ||
      Array.isArray(value.params)) {
      return false;
    }
    const params = value.params;
    const profiles = Array.isArray(params.profiles) ? params.profiles : null;
    const hydrationRequest = Object.hasOwn(params,
      "supportsPartialHydration");
    const languageManifest = Boolean(profiles &&
      Array.isArray(value.languages) && value.languages.length);
    if (!hydrationRequest && !languageManifest) {
      return false;
    }
    params.supportsPartialHydration = true;
    params.showAllSubDubTracks = true;
    if (profiles && !profiles.some((profile) =>
      stringValue(profile?.name || profile?.profile || profile) ===
        WEBVTT_PROFILE)) {
      profiles.push(WEBVTT_PROFILE);
    }
    if (preferredTextLocale) {
      params.preferredTextLocale = preferredTextLocale;
    }
    return true;
  }

  function trackMatches(reference, candidate) {
    if (!reference || !candidate) {
      return false;
    }
    const referenceAliases = reference.aliases || [reference.id];
    const candidateAliases = candidate.aliases || [candidate.id];
    if (referenceAliases.some((alias) => candidateAliases.includes(alias))) {
      return true;
    }
    return sameLanguage(reference.language, candidate.language) &&
      (!reference.rawTrackType || !candidate.rawTrackType ||
        reference.rawTrackType === candidate.rawTrackType);
  }

  function matchTrack(reference, tracks) {
    return (Array.isArray(tracks) ? tracks : []).find((track) =>
      trackMatches(reference, track)) || null;
  }

  function selectHumanTarget(tracks, targetLanguage, sourceTrack = null) {
    const requested = languageCode(targetLanguage);
    const candidates = (Array.isArray(tracks) ? tracks : [])
      .filter((track) => !track.isNone && !track.isForced &&
        sameLanguage(track.language, requested));
    candidates.sort((left, right) => {
      function score(track) {
        let value = 0;
        if (languageCode(track.language).toLocaleLowerCase() ===
          requested.toLocaleLowerCase()) {
          value += 100;
        }
        if (track.kind === "subtitles") {
          value += 30;
        }
        if (track.hydrated) {
          value += 15;
        }
        if (sourceTrack && trackMatches(sourceTrack, track)) {
          value += 5;
        }
        return value;
      }
      return score(right) - score(left);
    });
    return candidates[0] || null;
  }

  function publicTextTrack(track) {
    if (!track) {
      return null;
    }
    const {
      id, language, label, kind, rawTrackType, isNone, isForced,
      isClosedCaptions, downloadableId, hydrated
    } = track;
    return {
      id, language, label, kind, rawTrackType, isNone, isForced,
      isClosedCaptions, downloadableId, hydrated
    };
  }

  function publicAudioTrack(track) {
    if (!track) {
      return null;
    }
    const {
      id, language, label, kind, rawTrackType, isNative, isCommentary,
      downloadableId
    } = track;
    return {
      id, language, label, kind, rawTrackType, isNative, isCommentary,
      downloadableId
    };
  }

  function acceptsSnapshot(current, incoming) {
    const incomingGeneration = Math.max(0, Number(incoming?.generation) || 0);
    const currentGeneration = Math.max(0, Number(current?.generation) || 0);
    const incomingVideoId = String(incoming?.videoId || "");
    const currentVideoId = String(current?.videoId || "");
    if (!currentVideoId && incomingGeneration >= currentGeneration) {
      return true;
    }
    return incomingGeneration > currentGeneration ||
      (incomingGeneration === currentGeneration &&
        incomingVideoId === currentVideoId);
  }

  scope.LLNetflixCore = Object.freeze({
    WEBVTT_PROFILE,
    acceptsSnapshot,
    alignHumanCues,
    augmentManifestRequest,
    baseLanguage,
    cleanText,
    cueIndexAtOrBefore,
    cueIndexAtTime,
    cueIndexForTimeAction,
    extractManifests,
    matchTrack,
    mergeManifest,
    normalizeAudioTrack,
    normalizeTextTrack,
    parseTimestamp,
    parseWebVtt,
    publicAudioTrack,
    publicTextTrack,
    sameLanguage,
    selectHumanTarget,
    trackMatches
  });
})(typeof globalThis === "object" ? globalThis : window);
