((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.LinguaLayerProduct = Object.freeze(api);
})(typeof globalThis === "object" ? globalThis : undefined, () => {
  "use strict";

  function tokenize(value, language = "") {
    const input = String(value ?? "");
    const parts = input.match(/[\p{L}\p{M}\p{N}'’\-]+|\s+|[^\s\p{L}\p{M}\p{N}'’\-]+/gu) || [];
    let offset = 0;
    return parts.map((surface) => {
      const start = offset;
      offset += surface.length;
      const isWord = /^[\p{L}\p{M}\p{N}'’\-]+$/u.test(surface);
      return Object.freeze({
        surface,
        start,
        end: offset,
        isWord,
        normalized: isWord ? surface.normalize("NFKC").toLocaleLowerCase(language || undefined) : ""
      });
    });
  }

  function initialReview(now = Date.now()) {
    return Object.freeze({
      repetitions: 0,
      intervalDays: 0,
      ease: 2.5,
      dueAt: now,
      lastReviewedAt: 0
    });
  }

  function scheduleReview(previous, grade, now = Date.now()) {
    const state = previous && typeof previous === "object" ? previous : initialReview(now);
    const quality = Math.max(0, Math.min(5, Math.round(Number(grade) || 0)));
    let repetitions = Math.max(0, Number(state.repetitions) || 0);
    let intervalDays = Math.max(0, Number(state.intervalDays) || 0);
    let ease = Math.max(1.3, Number(state.ease) || 2.5);

    if (quality < 3) {
      repetitions = 0;
      intervalDays = quality === 0 ? 0.007 : 1;
    } else {
      repetitions += 1;
      intervalDays = repetitions === 1
        ? 1
        : repetitions === 2
          ? 6
          : Math.max(1, Math.round(intervalDays * ease));
      ease = Math.max(1.3, ease + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02)));
    }

    return Object.freeze({
      repetitions,
      intervalDays,
      ease: Math.round(ease * 1000) / 1000,
      dueAt: now + Math.round(intervalDays * 86_400_000),
      lastReviewedAt: now
    });
  }

  function createSavedItem(value) {
    const type = value?.type === "phrase" ? "phrase" : "word";
    const content = String(value?.content || "").trim().slice(0, 16_000);
    if (!content) return null;
    const now = Date.now();
    const id = String(value?.id || (
      typeof crypto === "object" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${now}-${Math.random().toString(16).slice(2)}`
    )).slice(0, 512);

    return Object.freeze({
      id,
      type,
      content,
      translation: String(value.translation || "").trim().slice(0, 16_000),
      context: String(value.context || "").trim().slice(0, 16_000),
      language: String(value.language || "und").slice(0, 64),
      targetLanguage: String(value.targetLanguage || "").slice(0, 64),
      platform: String(value.platform || "unknown").slice(0, 32),
      mediaId: String(value.mediaId || "").slice(0, 512),
      mediaTitle: String(value.mediaTitle || "").slice(0, 1000),
      mediaUrl: String(value.mediaUrl || "").slice(0, 4000),
      startMs: Math.max(0, Number(value.startMs) || 0),
      tags: Array.isArray(value.tags)
        ? [...new Set(value.tags.map((tag) => String(tag).trim().slice(0, 64)).filter(Boolean))].slice(0, 32)
        : [],
      stage: ["known", "learning", "skipped"].includes(value.stage) ? value.stage : "learning",
      review: value.review && typeof value.review === "object" ? value.review : initialReview(now),
      createdAt: Number(value.createdAt) || now,
      updatedAt: now
    });
  }

  return {
    tokenize,
    initialReview,
    scheduleReview,
    createSavedItem
  };
});
