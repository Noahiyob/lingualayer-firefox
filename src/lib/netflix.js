((root, factory) => {
  const core = typeof module === "object" && module.exports
    ? require("./core.js")
    : root?.LinguaLayerCore;
  const api = factory(core);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.LinguaLayerNetflix = Object.freeze(api);
})(typeof globalThis === "object" ? globalThis : undefined, (core) => {
  "use strict";

  function descriptor(value) {
    if (!value || typeof value !== "object") return null;
    const mediaId = String(value.mediaId || "").slice(0, 512);
    const trackId = String(value.trackId || "").slice(0, 512);
    if (!mediaId || !trackId) return null;
    return Object.freeze({
      mediaId,
      trackId,
      languageCode: String(value.languageCode || "und").slice(0, 64),
      name: String(value.name || value.languageCode || "Track").slice(0, 256),
      kind: ["manual", "forced", "cc"].includes(value.kind) ? value.kind : "manual"
    });
  }

  function parseVtt(text, rawDescriptor) {
    const track = descriptor(rawDescriptor);
    if (!track) return { ok: false, error: "invalid-track" };
    const values = core.parseWebVtt(text);
    if (!values.length) return { ok: false, error: "no-cues" };

    const grouped = [];
    for (const value of values) {
      const startMs = Math.round(value.start * 1000);
      const endMs = Math.round(value.end * 1000);
      const previous = grouped.at(-1);
      if (previous && previous.startMs === startMs) {
        previous.originalText = `${previous.originalText}\n${value.text}`.trim();
        previous.endMs = Math.max(previous.endMs, endMs);
      } else {
        grouped.push({
          startMs,
          endMs,
          originalText: value.text
        });
      }
    }

    const cues = grouped.map((cue, index) => Object.freeze({
      id: `nf:${track.mediaId}:${track.trackId}:${index}:${cue.startMs}`,
      platform: "netflix",
      mediaId: track.mediaId,
      trackId: track.trackId,
      subtitleIndex: index,
      startMs: cue.startMs,
      endMs: cue.endMs,
      originalText: cue.originalText,
      sourceLanguage: track.languageCode
    }));

    return {
      ok: true,
      track: Object.freeze({
        ...track,
        cues: Object.freeze(cues)
      })
    };
  }

  function chooseSourceTrack(tracks, preferredLanguage, audioLanguage = "") {
    if (!Array.isArray(tracks) || !tracks.length) return null;
    const preferred = String(preferredLanguage || "").toLowerCase().split("-")[0];
    const audio = String(audioLanguage || "").toLowerCase().split("-")[0];
    const wanted = preferred && preferred !== "auto" ? preferred : audio;
    const matches = wanted
      ? tracks.filter((track) => String(track.languageCode).toLowerCase().split("-")[0] === wanted)
      : tracks;

    return matches.find((track) => track.kind === "manual") ||
      matches.find((track) => track.kind === "cc") ||
      tracks.find((track) => track.kind === "manual") ||
      tracks[0];
  }

  function chooseTargetTrack(tracks, targetLanguage, sourceTrack) {
    const target = String(targetLanguage || "").toLowerCase().split("-")[0];
    return (tracks || []).find((track) =>
      track.trackId !== sourceTrack?.trackId &&
      String(track.languageCode || "").toLowerCase().split("-")[0] === target &&
      track.kind !== "forced"
    ) || null;
  }

  return {
    descriptor,
    parseVtt,
    chooseSourceTrack,
    chooseTargetTrack
  };
});
