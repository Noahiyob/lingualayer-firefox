(function (scope) {
  "use strict";

  function normalizedLanguage(value) {
    return String(value || "").trim().replace(/_/g, "-").toLocaleLowerCase();
  }

  function createTrack(input = {}) {
    const language = normalizedLanguage(input.language || input.languageCode);
    return Object.freeze({
      id: String(input.id || ""),
      platform: String(input.platform || "unknown"),
      language,
      languageCode: language,
      label: String(input.label || input.name || language || "Track"),
      name: String(input.name || input.label || language || "Track"),
      role: input.role === "target" ? "target" : "source",
      kind: String(input.kind || "manual"),
      translatable: Boolean(input.translatable ?? input.isTranslatable),
      isTranslatable: Boolean(input.isTranslatable ?? input.translatable),
      mediaRef: String(input.mediaRef || ""),
      index: Number.isInteger(input.index) ? input.index : -1,
      source: String(input.source || ""),
      translationMode: String(input.translationMode || ""),
      sourceTrackId: String(input.sourceTrackId || ""),
      tlang: String(input.tlang || "")
    });
  }

  function createCue(input = {}, index = 0) {
    const startMs = Math.max(0, Math.round(Number(input.startMs) || 0));
    const endMs = Math.max(startMs + 1, Math.round(Number(input.endMs) || startMs + 1));
    const originalText = String(input.originalText ?? input.text ?? "").trim();
    return Object.freeze({
      id: String(input.id || `${input.sourceTrackId || "track"}:${index}:${startMs}`),
      sourceTrackId: String(input.sourceTrackId || ""),
      subtitleIndex: Number.isInteger(input.subtitleIndex) ? input.subtitleIndex : index,
      startMs,
      endMs,
      originalText,
      text: originalText,
      translatedText: String(input.translatedText || ""),
      transliteration: String(input.transliteration || ""),
      tokenAnnotations: Array.isArray(input.tokenAnnotations) ?
        input.tokenAnnotations.slice(0, 500) : [],
      confidence: Number.isFinite(input.confidence) ? input.confidence : 1
    });
  }

  class PlatformAdapter {
    constructor(platform) {
      this.platform = platform;
      this.state = "idle";
    }

    supports(_locationValue) {
      return false;
    }

    snapshot() {
      return { platform: this.platform, state: this.state, tracks: [] };
    }
  }

  class CueStore {
    constructor(alignTranslations) {
      this.alignTranslations = alignTranslations;
      this.generation = 0;
      this.mediaId = "";
      this.sourceTrack = null;
      this.sourceCues = [];
      this.targetTrack = null;
      this.targetCues = [];
      this.alignedTranslations = [];
      this.targetErrorCode = "";
    }

    begin(mediaId) {
      if (mediaId !== this.mediaId) {
        this.generation += 1;
        this.mediaId = mediaId;
        this.clear();
      }
      return this.generation;
    }

    replaceGeneration(mediaId) {
      this.generation += 1;
      this.mediaId = mediaId;
      this.clear();
      return this.generation;
    }

    clear() {
      this.sourceTrack = null;
      this.sourceCues = [];
      this.targetTrack = null;
      this.targetCues = [];
      this.alignedTranslations = [];
      this.targetErrorCode = "";
    }

    isCurrent(generation, mediaId = this.mediaId) {
      return generation === this.generation && mediaId === this.mediaId;
    }

    setSource(track, cues, generation = this.generation) {
      if (!this.isCurrent(generation)) {
        return false;
      }
      this.sourceTrack = track;
      this.sourceCues = cues.map((cue, index) => createCue({
        ...cue,
        sourceTrackId: track?.id || cue.sourceTrackId
      }, index));
      this.realign();
      return true;
    }

    setTarget(track, cues, generation = this.generation) {
      if (!this.isCurrent(generation)) {
        return false;
      }
      this.targetTrack = track;
      this.targetCues = cues.map((cue, index) => createCue({
        ...cue,
        sourceTrackId: track?.id || cue.sourceTrackId
      }, index));
      this.targetErrorCode = "";
      this.realign();
      return true;
    }

    setTargetError(errorCode, generation = this.generation) {
      if (!this.isCurrent(generation)) {
        return false;
      }
      this.targetCues = [];
      this.alignedTranslations = this.sourceCues.map((cue) => ({
        sourceCueId: cue.id,
        targetCueId: "",
        text: "",
        startMs: cue.startMs,
        endMs: cue.endMs
      }));
      this.targetErrorCode = String(errorCode || "ALL_TARGET_SOURCES_FAILED");
      return true;
    }

    realign() {
      this.alignedTranslations = this.alignTranslations ?
        this.alignTranslations(this.sourceCues, this.targetCues) : [];
    }

    activeAt(seconds) {
      const timeMs = Math.max(0, Number(seconds || 0) * 1000);
      const index = this.sourceCues.findIndex((cue) =>
        timeMs >= cue.startMs && timeMs < cue.endMs);
      return {
        index,
        sourceCue: index >= 0 ? this.sourceCues[index] : null,
        translation: index >= 0 ? this.alignedTranslations[index] || null : null
      };
    }
  }

  class TrackController {
    constructor(selectDualTracks) {
      this.selectDualTracks = selectDualTracks;
      this.tracks = [];
      this.sourceTrackId = "";
      this.targetLanguage = "";
    }

    update(tracks) {
      this.tracks = Array.isArray(tracks) ? tracks : [];
      if (!this.tracks.some((track) => track.id === this.sourceTrackId)) {
        this.sourceTrackId = "";
      }
    }

    select(sourceTrackId, targetLanguage) {
      this.sourceTrackId = sourceTrackId || this.sourceTrackId;
      this.targetLanguage = normalizedLanguage(targetLanguage);
      return this.selectDualTracks(this.tracks, this.sourceTrackId, this.targetLanguage);
    }
  }

  class TranscriptController {
    constructor(cueStore) {
      this.cueStore = cueStore;
      this.activeIndex = -1;
    }

    update(seconds) {
      const active = this.cueStore.activeAt(seconds);
      this.activeIndex = active.index;
      return active;
    }

    cueAt(index) {
      return this.cueStore.sourceCues[index] || null;
    }
  }

  class DictionaryController {
    constructor({ translate, speak, save }) {
      this.translate = translate;
      this.speak = speak;
      this.save = save;
    }

    async lookupAndSave(entry) {
      const translation = this.translate ? await this.translate(entry) : "";
      const saved = { ...entry, translation: translation || entry.translation || "" };
      if (this.save) {
        await this.save(saved);
      }
      if (this.speak) {
        this.speak(entry.term, entry.sourceLanguage);
      }
      return saved;
    }
  }

  class SavedItemsRepository {
    constructor(storageAdapter) {
      this.storage = storageAdapter;
    }

    all() {
      return this.storage.all();
    }

    put(item) {
      return this.storage.put(item);
    }

    remove(id) {
      return this.storage.remove(id);
    }
  }

  class ExportController {
    constructor(parsers) {
      this.parsers = parsers;
    }

    cues(cues, format) {
      if (format === "vtt") {
        return this.parsers.toVtt(cues);
      }
      return this.parsers.toSrt(cues);
    }

    table(rows, format) {
      return this.parsers.tableExport(rows, format === "tsv" ? "\t" : ",");
    }

    backup(items) {
      return JSON.stringify({ version: 2, exportedAt: Date.now(), items }, null, 2);
    }
  }

  class ReviewSRSController {
    constructor(schedule) {
      this.schedule = schedule;
    }

    review(item, quality, now = Date.now()) {
      return this.schedule(item, quality, now);
    }
  }

  scope.LLPlatform = {
    normalizedLanguage,
    createTrack,
    createCue,
    PlatformAdapter,
    CueStore,
    TrackController,
    TranscriptController,
    DictionaryController,
    SavedItemsRepository,
    ExportController,
    ReviewSRSController
  };
})(typeof globalThis === "object" ? globalThis : window);
