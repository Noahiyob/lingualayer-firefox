((root, factory) => {
  const core = typeof module === "object" && module.exports
    ? require("./core.js")
    : root?.LinguaLayerCore;
  const api = factory(core);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.LinguaLayerYouTube = Object.freeze(api);
})(typeof globalThis === "object" ? globalThis : undefined, (core) => {
  "use strict";

  const LIMITS = Object.freeze({
    events: 100_000,
    text: 16_000,
    id: 512
  });

  function descriptor(value) {
    if (!value || typeof value !== "object") return null;
    const videoId = String(value.videoId || "").slice(0, LIMITS.id);
    const trackId = String(value.trackId || value.vssId || value.vss_id || "").slice(0, LIMITS.id);
    const languageCode = String(value.languageCode || "und").slice(0, 64);
    if (!videoId || !trackId) return null;
    return Object.freeze({
      videoId,
      trackId,
      vssId: String(value.vssId || value.vss_id || "").slice(0, LIMITS.id),
      languageCode,
      name: String(value.name || languageCode).slice(0, 256),
      kind: value.kind === "asr" ? "asr" : "manual",
      isTranslatable: value.isTranslatable === true
    });
  }

  function eventCandidates(payload) {
    if (!payload || !Array.isArray(payload.events)) return [];
    const candidates = [];
    for (let index = 0; index < payload.events.length && index < LIMITS.events; index += 1) {
      const event = payload.events[index];
      const startMs = Number(event?.tStartMs);
      const durationMs = Number(event?.dDurationMs);
      if (!Array.isArray(event?.segs) ||
          !Number.isSafeInteger(startMs) ||
          !Number.isSafeInteger(durationMs) ||
          startMs < 0 ||
          durationMs <= 0) continue;

      const segments = [];
      let total = 0;
      for (const segment of event.segs) {
        if (!segment || typeof segment.utf8 !== "string") continue;
        const offset = Number(segment.tOffsetMs ?? 0);
        if (!Number.isSafeInteger(offset) || offset < 0) continue;
        total += segment.utf8.length;
        if (total > LIMITS.text) break;
        segments.push({
          text: segment.utf8,
          startMs: startMs + offset,
          hasConfidence: Number.isFinite(Number(segment.acAsrConf))
        });
      }
      const text = core.cleanText(segments.map((segment) => segment.text).join(""));
      if (!text || total > LIMITS.text) continue;
      candidates.push({
        eventIndex: index,
        startMs,
        endMs: startMs + durationMs,
        text,
        segments,
        isAsr: segments.length > 0 && segments.every((segment) => segment.hasConfidence)
      });
    }
    return candidates;
  }

  function words(value) {
    return String(value).trim().split(/\s+/).filter(Boolean);
  }

  function suffixPrefixOverlap(leftText, rightText) {
    const left = words(leftText);
    const right = words(rightText);
    const maximum = Math.min(left.length, right.length, 12);
    for (let size = maximum; size >= 1; size -= 1) {
      const leftSlice = left.slice(left.length - size).join(" ").toLocaleLowerCase();
      const rightSlice = right.slice(0, size).join(" ").toLocaleLowerCase();
      if (leftSlice === rightSlice) return size;
    }
    return 0;
  }

  function stabilizeManual(events) {
    const ordered = events.slice().sort((left, right) =>
      left.startMs - right.startMs || left.eventIndex - right.eventIndex
    );
    return ordered.map((event, index) => {
      const next = ordered[index + 1];
      return {
        ...event,
        endMs: next && event.endMs > next.startMs
          ? Math.max(event.startMs + 1, next.startMs)
          : event.endMs
      };
    });
  }

  function stabilizeAsr(events) {
    const ordered = events
      .filter((event) => event.segments.length)
      .slice()
      .sort((left, right) =>
        left.segments[0].startMs - right.segments[0].startMs ||
        left.eventIndex - right.eventIndex
      );

    const stable = [];
    for (const event of ordered) {
      const first = event.segments[0];
      const last = event.segments.at(-1);
      const candidate = {
        ...event,
        startMs: first.startMs,
        endMs: Math.max(first.startMs + 1, Math.min(event.endMs, last.startMs + 1300))
      };
      const previous = stable.at(-1);
      if (!previous) {
        stable.push(candidate);
        continue;
      }

      const previousText = previous.text.replace(/\s+/g, " ").trim();
      const candidateText = candidate.text.replace(/\s+/g, " ").trim();

      if (candidate.startMs === previous.startMs &&
          (candidateText.startsWith(previousText) || previousText.startsWith(candidateText))) {
        if (candidateText.length >= previousText.length) stable[stable.length - 1] = candidate;
        continue;
      }

      const overlapWords = suffixPrefixOverlap(previousText, candidateText);
      if (candidate.startMs <= previous.endMs && overlapWords > 0) {
        const merged = `${previousText} ${words(candidateText).slice(overlapWords).join(" ")}`.trim();
        stable[stable.length - 1] = {
          ...candidate,
          startMs: previous.startMs,
          text: merged,
          endMs: Math.max(previous.endMs, candidate.endMs)
        };
        continue;
      }

      stable.push(candidate);
    }

    for (let index = 0; index < stable.length; index += 1) {
      const next = stable[index + 1];
      if (next && stable[index].endMs > next.startMs) {
        stable[index].endMs = Math.max(stable[index].startMs + 1, next.startMs);
      }
    }
    return stable;
  }

  function parseJson3(text, rawDescriptor) {
    const track = descriptor(rawDescriptor);
    if (!track || typeof text !== "string" || text.length > 6 * 1024 * 1024) {
      return { ok: false, error: "invalid-input" };
    }

    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      return { ok: false, error: "parse-error" };
    }

    const events = eventCandidates(payload);
    if (!events.length) return { ok: false, error: "no-cues" };

    const isAsr = track.kind === "asr" || events.every((event) => event.isAsr);
    const normalized = (isAsr ? stabilizeAsr(events) : stabilizeManual(events))
      .filter((event) => event.endMs > event.startMs);

    const cues = normalized.map((event, index) => Object.freeze({
      id: `yt:${track.videoId}:${track.trackId}:${index}:${event.startMs}`,
      platform: "youtube",
      mediaId: track.videoId,
      trackId: track.trackId,
      subtitleIndex: index,
      startMs: event.startMs,
      endMs: event.endMs,
      originalText: event.text,
      sourceLanguage: track.languageCode
    }));

    if (!cues.length) return { ok: false, error: "no-cues" };

    return {
      ok: true,
      track: Object.freeze({
        ...track,
        kind: isAsr ? "asr" : "manual",
        cues: Object.freeze(cues)
      })
    };
  }

  function chooseSourceTrack(tracks, preferredLanguage, activeTrackId = "") {
    if (!Array.isArray(tracks) || !tracks.length) return null;
    const active = tracks.find((track) => track.trackId === activeTrackId);
    if (active) return active;
    const language = String(preferredLanguage || "").toLowerCase();
    const matches = language && language !== "auto"
      ? tracks.filter((track) => String(track.languageCode).toLowerCase().startsWith(language))
      : tracks;

    return matches.find((track) => track.kind === "manual") ||
      matches.find((track) => track.kind === "asr") ||
      tracks.find((track) => track.kind === "manual") ||
      tracks[0];
  }

  function chooseTargetTrack(tracks, targetLanguage, sourceTrack) {
    const target = String(targetLanguage || "").toLowerCase().split("-")[0];
    const human = (tracks || []).find((track) =>
      track.trackId !== sourceTrack?.trackId &&
      track.kind === "manual" &&
      String(track.languageCode || "").toLowerCase().split("-")[0] === target
    );
    if (human) return { mode: "human", track: human, targetLanguage: "" };
    if (sourceTrack?.isTranslatable) {
      return { mode: "tlang", track: sourceTrack, targetLanguage };
    }
    return { mode: "provider", track: null, targetLanguage };
  }

  return {
    LIMITS,
    descriptor,
    eventCandidates,
    suffixPrefixOverlap,
    stabilizeManual,
    stabilizeAsr,
    parseJson3,
    chooseSourceTrack,
    chooseTargetTrack
  };
});
