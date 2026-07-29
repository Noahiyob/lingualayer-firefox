(function (scope) {
  "use strict";

  function normalizeCueText(value) {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    return typeof text.normalize === "function" ?
      text.normalize("NFKC").toLocaleLowerCase() : text.toLocaleLowerCase();
  }

  function errorCode(error, fallback = "PROVIDER_UNAVAILABLE") {
    return String(error?.code || error?.message || fallback).slice(0, 96);
  }

  function targetCacheKey(sourceLanguage, targetLanguage, text) {
    return `${String(sourceLanguage || "").toLocaleLowerCase()}|` +
      `${String(targetLanguage || "").toLocaleLowerCase()}|${normalizeCueText(text)}`;
  }

  function currentCuePriority(cues, currentTimeMs) {
    if (!cues.length) {
      return [];
    }
    let current = cues.findIndex((cue) =>
      currentTimeMs >= cue.startMs && currentTimeMs < cue.endMs);
    if (current < 0) {
      current = cues.findIndex((cue) => cue.startMs >= currentTimeMs);
    }
    if (current < 0) {
      current = cues.length - 1;
    }
    const order = [];
    const seen = new Set();
    for (const index of [current, current + 1, current - 1]) {
      if (index >= 0 && index < cues.length && !seen.has(index)) {
        seen.add(index);
        order.push(index);
      }
    }
    for (let index = 0; index < cues.length; index += 1) {
      if (!seen.has(index)) {
        order.push(index);
      }
    }
    return order;
  }

  function sameLanguageTarget(sourceTrack, sourceCues, targetLanguage) {
    return {
      mode: "same-language",
      track: {
        ...sourceTrack,
        id: `${sourceTrack.id}:same-language:${targetLanguage}`,
        languageCode: targetLanguage,
        language: targetLanguage,
        role: "target",
        kind: "translated",
        translationMode: "same-language",
        sourceTrackId: sourceTrack.id
      },
      cues: sourceCues.map((cue, index) => ({
        ...cue,
        id: `same-language:${index}:${cue.startMs}`,
        sourceTrackId: sourceTrack.id,
        originalText: cue.originalText ?? cue.text ?? "",
        text: cue.originalText ?? cue.text ?? "",
        translatedText: cue.originalText ?? cue.text ?? ""
      })),
      diagnostics: {
        fetchStatus: "success",
        mainWorldStatus: "not-needed",
        fallbackStatus: "not-needed",
        httpStatus: 0,
        bodyBytes: 0,
        parseStatus: "same-language",
        errorCode: ""
      },
      errors: []
    };
  }

  class TranslationController {
    constructor(options = {}) {
      this.fetchTrack = options.fetchTrack;
      this.translateCue = options.translateCue;
      this.maxConcurrency = Math.max(1, Math.min(3, options.maxConcurrency || 3));
      this.maxAttempts = Math.max(1, Math.min(3, options.maxAttempts || 3));
      this.retryDelayMs = Math.max(0, Number(options.retryDelayMs ?? 100));
      this.cache = options.cache || new Map();
      this.active = null;
      this.jobs = new Map();
    }

    cancel() {
      this.active?.controller.abort();
      this.active = null;
    }

    loadTarget(options) {
      const key = String(options.jobKey || `${options.mediaId}|${options.sourceTrack?.id}|` +
        `${options.targetLanguage}`);
      if (this.jobs.has(key)) {
        return this.jobs.get(key);
      }
      if (this.active?.key !== key) {
        this.cancel();
      }
      const controller = new AbortController();
      this.active = { key, controller };
      const promise = this.#run({ ...options, signal: controller.signal })
        .finally(() => {
          this.jobs.delete(key);
          if (this.active?.key === key) {
            this.active = null;
          }
        });
      this.jobs.set(key, promise);
      return promise;
    }

    async #run(options) {
      const {
        sourceTrack, sourceCues, tracks, targetLanguage, signal
      } = options;
      if (!sourceTrack || !sourceCues?.length) {
        const error = new Error("NO_CUES");
        error.code = "NO_CUES";
        throw error;
      }
      if (sourceTrack.languageCode === targetLanguage ||
        sourceTrack.language === targetLanguage) {
        return sameLanguageTarget(sourceTrack, sourceCues, targetLanguage);
      }
      const errors = [];
      const humanTarget = (tracks || []).find((track) =>
        track.id !== sourceTrack.id &&
        (track.languageCode === targetLanguage || track.language === targetLanguage) &&
        !["asr", "translated"].includes(String(track.kind || "")));
      if (humanTarget && this.fetchTrack) {
        try {
          const loaded = await this.fetchTrack({
            track: humanTarget,
            sourceTrack,
            tlang: "",
            mode: "track",
            signal,
            generation: options.generation,
            mediaId: options.mediaId
          });
          return {
            mode: "track",
            track: { ...humanTarget, role: "target", translationMode: "track" },
            cues: loaded.cues,
            diagnostics: loaded.diagnostics,
            errors
          };
        } catch (error) {
          if (signal.aborted) {
            throw this.#aborted();
          }
          errors.push({ mode: "track", errorCode: errorCode(error) });
        }
      }
      if (sourceTrack.isTranslatable && this.fetchTrack) {
        try {
          const loaded = await this.fetchTrack({
            track: sourceTrack,
            sourceTrack,
            tlang: targetLanguage,
            mode: "tlang",
            signal,
            generation: options.generation,
            mediaId: options.mediaId
          });
          return {
            mode: "tlang",
            track: {
              ...sourceTrack,
              id: `${sourceTrack.id}:tlang:${targetLanguage}`,
              languageCode: targetLanguage,
              language: targetLanguage,
              role: "target",
              kind: "translated",
              translationMode: "tlang",
              sourceTrackId: sourceTrack.id
            },
            cues: loaded.cues,
            diagnostics: loaded.diagnostics,
            errors
          };
        } catch (error) {
          if (signal.aborted) {
            throw this.#aborted();
          }
          errors.push({
            mode: "tlang",
            errorCode: errorCode(error),
            diagnostics: error.diagnostics || null
          });
        }
      }
      if (!this.translateCue) {
        const failure = new Error(this.#finalError(errors));
        failure.code = failure.message;
        failure.errors = errors;
        throw failure;
      }
      try {
        const provider = await this.#provider({
          ...options,
          sourceLanguage: sourceTrack.languageCode || sourceTrack.language || ""
        });
        return {
          mode: "provider",
          track: {
            id: `provider:${targetLanguage}`,
            platform: sourceTrack.platform,
            languageCode: targetLanguage,
            language: targetLanguage,
            label: targetLanguage,
            name: targetLanguage,
            role: "target",
            kind: "translated",
            translationMode: "provider",
            sourceTrackId: sourceTrack.id
          },
          cues: provider.cues,
          diagnostics: provider.diagnostics,
          errors: errors.concat(provider.errors)
        };
      } catch (error) {
        if (signal.aborted) {
          throw this.#aborted();
        }
        errors.push({ mode: "provider", errorCode: errorCode(error) });
        const failure = new Error(this.#finalError(errors));
        failure.code = failure.message;
        failure.errors = errors;
        throw failure;
      }
    }

    async #provider(options) {
      const {
        sourceCues, sourceLanguage, targetLanguage, currentTimeMs = 0,
        signal, onProgress
      } = options;
      const order = currentCuePriority(sourceCues, currentTimeMs);
      const results = new Array(sourceCues.length);
      const failures = [];
      let cursor = 0;
      let rateLimited = false;
      let terminalProviderCode = "";

      const worker = async () => {
        while (cursor < order.length && !signal.aborted && !terminalProviderCode) {
          const index = order[cursor];
          cursor += 1;
          const cue = sourceCues[index];
          const text = cue.originalText ?? cue.text ?? "";
          const key = targetCacheKey(sourceLanguage, targetLanguage, text);
          let translation = this.cache.get(key) || "";
          let lastCode = "";
          for (let attempt = 1; !translation && attempt <= this.maxAttempts; attempt += 1) {
            if (signal.aborted) {
              throw this.#aborted();
            }
            try {
              const value = await this.translateCue({
                text,
                sourceLanguage,
                targetLanguage,
                signal,
                attempt
              });
              if (typeof value === "string") {
                translation = value;
              } else if (value?.ok) {
                translation = String(value.translation || "");
              } else {
                lastCode = String(value?.errorCode || "PROVIDER_INVALID_RESPONSE");
              }
            } catch (error) {
              lastCode = errorCode(error);
            }
            if (!translation && ["PROVIDER_DISABLED", "PROVIDER_HTTP_403",
              "PROVIDER_HTTP_429"].includes(lastCode)) {
              rateLimited = lastCode === "PROVIDER_HTTP_429";
              terminalProviderCode = lastCode;
              break;
            }
            if (!translation && attempt < this.maxAttempts && this.retryDelayMs) {
              await new Promise((resolve) =>
                setTimeout(resolve, this.retryDelayMs * attempt));
            }
          }
          if (translation) {
            this.cache.set(key, translation);
            results[index] = {
              id: `provider:${index}:${cue.startMs}`,
              sourceTrackId: cue.sourceTrackId,
              subtitleIndex: cue.subtitleIndex ?? index,
              startMs: cue.startMs,
              endMs: cue.endMs,
              originalText: translation,
              text: translation,
              translatedText: translation,
              transliteration: ""
            };
            onProgress?.({
              completed: results.filter(Boolean).length,
              total: sourceCues.length,
              cues: results.filter(Boolean)
            });
          } else {
            failures.push({ index, errorCode: lastCode || "PROVIDER_INVALID_RESPONSE" });
          }
        }
      };

      await Promise.all(Array.from(
        { length: Math.min(this.maxConcurrency, order.length) },
        () => worker()
      ));
      if (signal.aborted) {
        throw this.#aborted();
      }
      const cues = results.filter(Boolean);
      if (!cues.length) {
        const failure = new Error(terminalProviderCode ||
          failures[0]?.errorCode ||
          (rateLimited ? "PROVIDER_HTTP_429" : "PROVIDER_UNAVAILABLE"));
        failure.code = failure.message;
        throw failure;
      }
      return {
        cues,
        errors: failures,
        diagnostics: {
          fetchStatus: failures.length ? "partial" : "success",
          mainWorldStatus: "failed",
          fallbackStatus: "provider",
          httpStatus: 0,
          bodyBytes: 0,
          parseStatus: "provider",
          errorCode: failures[0]?.errorCode || ""
        }
      };
    }

    #finalError(errors) {
      const meaningful = errors.map((item) => item.errorCode)
        .filter((code) => code && code !== "PROVIDER_DISABLED");
      return meaningful.at(-1) || errors.at(-1)?.errorCode ||
        "ALL_TARGET_SOURCES_FAILED";
    }

    #aborted() {
      const error = new Error("ABORTED");
      error.code = "ABORTED";
      return error;
    }
  }

  scope.LLTranslation = {
    TranslationController,
    normalizeCueText,
    targetCacheKey,
    currentCuePriority,
    sameLanguageTarget
  };
})(typeof globalThis === "object" ? globalThis : window);
