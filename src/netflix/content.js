(function () {
  "use strict";

  const runtimeVersion = "1.0.0";
  const protocol = "lingualayer-netflix-v1";
  const PENDING_SAVED_KEY = "lingualayerNetflixPendingSavedPhrase";
  const priorCoordinator = window.__LINGUALAYER_NETFLIX_CONTENT_RUNTIME__;
  priorCoordinator?.dispose?.();

  const core = globalThis.LLNetflixCore;
  const storage = globalThis.LLNetflixStorage;
  const uiFactory = globalThis.LLMinimalUI;
  const providerRegistry = globalThis.LLNetflixProviders?.registry || null;
  if (!core || !storage || !uiFactory) {
    return;
  }

  const MAX_MACHINE_CUE_CACHE_ENTRIES = 24;
  const MACHINE_LANGUAGES = Object.freeze([
    ["ar", "العربية"], ["bg", "Български"], ["ca", "Català"],
    ["zh-Hans", "中文（简体）"], ["zh-Hant", "中文（繁體）"],
    ["hr", "Hrvatski"], ["cs", "Čeština"], ["da", "Dansk"],
    ["nl", "Nederlands"], ["en", "English"], ["et", "Eesti"],
    ["fi", "Suomi"], ["fr", "Français"], ["de", "Deutsch"],
    ["el", "Ελληνικά"], ["he", "עברית"], ["hi", "हिन्दी"],
    ["hu", "Magyar"], ["id", "Bahasa Indonesia"], ["it", "Italiano"],
    ["ja", "日本語"], ["ko", "한국어"], ["lv", "Latviešu"],
    ["lt", "Lietuvių"], ["ms", "Bahasa Melayu"], ["no", "Norsk"],
    ["pl", "Polski"], ["pt-BR", "Português (Brasil)"],
    ["pt-PT", "Português (Portugal)"], ["ro", "Română"],
    ["ru", "Русский"], ["sr", "Српски"], ["sk", "Slovenčina"],
    ["sl", "Slovenščina"], ["es", "Español"], ["sv", "Svenska"],
    ["th", "ไทย"], ["tr", "Türkçe"], ["uk", "Українська"],
    ["vi", "Tiếng Việt"]
  ]);

  const coordinatorId = typeof crypto.randomUUID === "function" ?
    crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
  let coordinatorDisposed = false;
  let activeRuntime = null;
  let routeTimer = 0;

  function isWatchPage() {
    return /^\/watch\/[^/?#]+\/?$/.test(location.pathname);
  }

  function savedOpenReference(value) {
    if (!value || typeof value !== "object" || !value.videoId) {
      return null;
    }
    return {
      videoId: String(value.videoId).slice(0, 80),
      sourceTrackId: String(value.sourceTrackId || "").slice(0, 160),
      targetTrackId: String(value.targetTrackId || "").slice(0, 160),
      targetTrackType: String(value.targetTrackType || "").slice(0, 60),
      targetLanguage: String(value.targetLanguage || "").slice(0, 40),
      audioTrackId: String(value.audioTrackId || "").slice(0, 160),
      startMs: Math.max(0, Math.round(Number(value.startMs) || 0))
    };
  }

  function readPendingSavedOpen() {
    try {
      return savedOpenReference(JSON.parse(
        window.sessionStorage.getItem(PENDING_SAVED_KEY) || "null"
      ));
    } catch {
      return null;
    }
  }

  function writePendingSavedOpen(value) {
    try {
      if (value) {
        window.sessionStorage.setItem(PENDING_SAVED_KEY, JSON.stringify(value));
      } else {
        window.sessionStorage.removeItem(PENDING_SAVED_KEY);
      }
    } catch {
      // Track restoration still works within the current document.
    }
  }

  function startWatchRuntime() {
    if (activeRuntime || coordinatorDisposed) {
      return;
    }

    const instanceId = typeof crypto.randomUUID === "function" ?
      crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
    const validStatuses = new Set(["idle", "loading", "ready", "error"]);
    let disposed = false;
    let channelId = "";
    let pageReady = false;
    let videoId = "";
    let generation = 0;
    let lastSequence = 0;
    let playerReady = false;
    let playbackState = "main-waiting";
    let sourceStatus = "idle";
    let targetStatus = "idle";
    let errorCode = "";
    let tracks = [];
    let audioTracks = [];
    let selectedTrackId = "";
    let selectedAudioTrackId = "";
    let sourceTrack = null;
    let targetTrack = null;
    let humanTargetTrack = null;
    let audioTrack = null;
    let sourceCues = [];
    let targetCues = [];
    let humanTargetCues = [];
    let humanTargetStatus = "idle";
    let pageErrorCode = "";
    let machineTargetCues = [];
    let machineTargetStatus = "idle";
    let machineErrorCode = "";
    let machineProviderId = "";
    let machineRequest = null;
    let machineRequestGeneration = 0;
    const machineCueCache = new Map();
    let displayCues = [];
    let metadata = {};
    let currentCueIndex = -1;
    let pausedCueIndex = -1;
    let savedPhrases = [];
    let wordStatuses = [];
    let storageQueue = Promise.resolve();
    let animationFrame = 0;
    let previousPlaybackTime = 0;
    let displayTimeMs = 0;
    let lastFrameAt = 0;
    let clockTimeMs = 0;
    let clockReceivedAt = 0;
    let clockPlaying = false;
    let clockPaused = true;
    let clockRate = 1;
    let seekGuard = null;
    let preferences = { ...storage.defaults };
    let autoPauseEnabled = preferences.autoPause;
    let audioSelect = null;
    let rateSelect = null;
    let translationSelect = null;
    let translationHint = null;
    let legacyTargetSelect = null;
    let settingsAdapted = false;
    let ccEnabled = false;
    let pendingSavedOpen = readPendingSavedOpen();
    let pendingSavedCommand = "";

    function sendCommand(action, detail = {}) {
      if (disposed || !channelId) {
        return;
      }
      window.postMessage({
        type: "lingualayer-netflix-command",
        protocol,
        channelId,
        action,
        ...detail
      }, "*");
    }

    function isPlaybackBlocked() {
      return !playerReady || playbackState !== "main-ready";
    }

    function setPendingSavedOpen(item, persist = false) {
      pendingSavedOpen = savedOpenReference(item);
      pendingSavedCommand = "";
      if (persist) {
        writePendingSavedOpen(pendingSavedOpen);
      }
      return pendingSavedOpen;
    }

    function clearPendingSavedOpen() {
      pendingSavedOpen = null;
      pendingSavedCommand = "";
      writePendingSavedOpen(null);
    }

    function requestSavedTrack(command, action, detail) {
      if (pendingSavedCommand !== command) {
        pendingSavedCommand = command;
        sendCommand(action, detail);
      }
    }

    function sourceLanguage() {
      return sourceTrack?.language ||
        tracks.find((track) => track.id === selectedTrackId)?.language || "und";
    }

    function translationProvider(preferredId = "") {
      if (!providerRegistry) {
        return null;
      }
      const providers = providerRegistry.describe().filter((provider) =>
        provider.capabilities.includes("translation"));
      return providers.find((provider) => provider.id === preferredId) ||
        providers[0] || null;
    }

    function machineLanguageLabel(language) {
      return MACHINE_LANGUAGES.find(([code]) => code === language)?.[1] ||
        language;
    }

    function machineTargetTrack() {
      const providerId = machineProviderId || translationProvider()?.id ||
        "unconfigured";
      return {
        id: `machine:${providerId}:${preferences.targetLanguage}`.slice(0, 160),
        language: preferences.targetLanguage,
        label: `${machineLanguageLabel(preferences.targetLanguage)} · Maschinell`,
        kind: "machine",
        rawTrackType: "provider",
        isNone: false,
        isForced: false,
        isClosedCaptions: false,
        downloadableId: "",
        hydrated: true
      };
    }

    function usesMachineTranslation() {
      return preferences.translationMode === "machine" || Boolean(
        !humanTargetTrack && humanTargetStatus === "error" &&
        translationProvider()
      );
    }

    function syncEffectiveTranslation() {
      if (usesMachineTranslation()) {
        targetTrack = machineTargetTrack();
        targetCues = machineTargetCues;
        targetStatus = machineTargetStatus;
        errorCode = sourceStatus === "error" ? pageErrorCode : machineErrorCode;
      } else {
        targetTrack = humanTargetTrack;
        targetCues = humanTargetCues;
        targetStatus = humanTargetStatus;
        errorCode = pageErrorCode;
      }
    }

    function cueSignature(cues) {
      let hash = 2166136261;
      for (const cue of cues) {
        const value = `${cue.startMs}:${cue.endMs}:${cue.text}\u0000`;
        for (let index = 0; index < value.length; index += 1) {
          hash ^= value.charCodeAt(index);
          hash = Math.imul(hash, 16777619);
        }
      }
      return `${cues.length}:${(hash >>> 0).toString(16)}`;
    }

    function machineContextKey(providerId) {
      return [
        videoId,
        sourceTrack?.downloadableId || sourceTrack?.id || selectedTrackId,
        audioTrack?.id || selectedAudioTrackId,
        sourceLanguage(),
        preferences.targetLanguage,
        providerId,
        cueSignature(sourceCues)
      ].join("|");
    }

    function cacheMachineCues(key, cues) {
      machineCueCache.delete(key);
      machineCueCache.set(key, cues);
      while (machineCueCache.size > MAX_MACHINE_CUE_CACHE_ENTRIES) {
        machineCueCache.delete(machineCueCache.keys().next().value);
      }
    }

    function normalizeProviderCues(value) {
      const raw = Array.isArray(value) ? value :
        Array.isArray(value?.cues) ? value.cues : [];
      const normalized = raw.slice(0, sourceCues.length).map((item, index) => {
        const text = typeof item === "string" ? item : String(
          item?.text ?? item?.translation ?? item?.translatedText ?? ""
        );
        const requestedIndex = Number(item?.sourceCueIndex ?? item?.index);
        const sourceIndex = Number.isInteger(requestedIndex) &&
          requestedIndex >= 0 && requestedIndex < sourceCues.length ?
          requestedIndex : index;
        const source = sourceCues[sourceIndex];
        if (!source || !text.trim()) {
          return null;
        }
        return {
          index: sourceIndex,
          startMs: source.startMs,
          endMs: source.endMs,
          text
        };
      }).filter(Boolean);
      return normalizeCues(normalized).sort((left, right) =>
        left.startMs - right.startMs || left.endMs - right.endMs);
    }

    function abortMachineRequest() {
      machineRequestGeneration += 1;
      machineRequest?.controller.abort();
      machineRequest = null;
      if (machineTargetStatus === "loading") {
        machineTargetStatus = machineTargetCues.length ? "ready" : "idle";
        machineErrorCode = "";
      }
    }

    function renderTranslationState(refresh = true) {
      syncEffectiveTranslation();
      ui.setStatus(sourceStatus, targetStatus, errorCode);
      updateTranslationOptions();
      if (refresh) {
        refreshDisplayCues(false);
      }
    }

    function ensureMachineTranslation() {
      if (!usesMachineTranslation()) {
        abortMachineRequest();
        return;
      }
      if (isPlaybackBlocked() || sourceStatus !== "ready" || !sourceCues.length) {
        abortMachineRequest();
        renderTranslationState();
        return;
      }
      const provider = translationProvider(machineProviderId);
      if (!provider) {
        abortMachineRequest();
        machineProviderId = "";
        machineTargetCues = [];
        machineTargetStatus = "error";
        machineErrorCode = "Kein Übersetzungsprovider konfiguriert";
        renderTranslationState();
        return;
      }
      machineProviderId = provider.id;
      const key = machineContextKey(provider.id);
      if (machineRequest?.key === key) {
        return;
      }
      if (machineCueCache.has(key)) {
        abortMachineRequest();
        const cached = machineCueCache.get(key);
        machineCueCache.delete(key);
        machineCueCache.set(key, cached);
        machineTargetCues = cached;
        machineTargetStatus = "ready";
        machineErrorCode = "";
        renderTranslationState();
        return;
      }
      abortMachineRequest();
      machineTargetCues = [];
      machineTargetStatus = "loading";
      machineErrorCode = "";
      const controller = new AbortController();
      const requestGeneration = ++machineRequestGeneration;
      machineRequest = { controller, key };
      renderTranslationState();
      const request = {
        platform: "netflix",
        videoId,
        metadata: { ...metadata },
        sourceLanguage: sourceLanguage(),
        targetLanguage: preferences.targetLanguage,
        sourceTrack: sourceTrack ? { ...sourceTrack } : null,
        audioTrack: audioTrack ? { ...audioTrack } : null,
        cues: sourceCues.map((cue, index) => ({
          index,
          startMs: cue.startMs,
          endMs: cue.endMs,
          text: cue.text
        })),
        signal: controller.signal
      };
      providerRegistry.invoke("translation", request, provider.id)
        .then(({ result, providerId }) => {
          if (controller.signal.aborted || disposed ||
            requestGeneration !== machineRequestGeneration ||
            machineRequest?.key !== key || !usesMachineTranslation() ||
            isPlaybackBlocked() || machineContextKey(providerId) !== key) {
            return;
          }
          const cues = normalizeProviderCues(result);
          if (!cues.length) {
            const error = new Error("Provider lieferte keine Übersetzung");
            error.code = "EMPTY_TRANSLATION_RESULT";
            throw error;
          }
          machineRequest = null;
          machineProviderId = providerId;
          machineTargetCues = cues;
          machineTargetStatus = "ready";
          machineErrorCode = "";
          cacheMachineCues(key, cues);
          renderTranslationState();
        }).catch((error) => {
          if (controller.signal.aborted || disposed ||
            requestGeneration !== machineRequestGeneration ||
            machineRequest?.key !== key) {
            return;
          }
          machineRequest = null;
          machineTargetCues = [];
          machineTargetStatus = "error";
          machineErrorCode = String(error?.code ||
            "Maschinelle Übersetzung fehlgeschlagen").slice(0, 120);
          renderTranslationState();
        });
    }

    function currentTitle() {
      return String(metadata.videoTitle || document.title
        .replace(/\s+-\s+Netflix\s*$/i, "") || "Netflix").slice(0, 500);
    }

    function phraseForCue(index) {
      const cue = displayCues[index];
      if (!cue || !videoId) {
        return null;
      }
      const previous = displayCues[index - 1];
      const next = displayCues[index + 1];
      const phrase = {
        videoId,
        packageId: metadata.packageId,
        videoTitle: currentTitle(),
        titleParts: metadata.titleParts,
        seriesTitle: metadata.seriesTitle,
        episodeTitle: metadata.episodeTitle,
        seasonNumber: metadata.seasonNumber,
        episodeNumber: metadata.episodeNumber,
        viewableType: metadata.viewableType,
        sourceLanguage: sourceTrack?.language || "und",
        targetLanguage: targetTrack?.language || preferences.targetLanguage,
        sourceTrackId: sourceTrack?.id || selectedTrackId,
        sourceTrackLabel: sourceTrack?.label || "",
        sourceTrackType: sourceTrack?.kind || "",
        sourceDownloadableId: sourceTrack?.downloadableId || "",
        targetTrackId: targetTrack?.id || "",
        targetTrackLabel: targetTrack?.label || "",
        targetTrackType: targetTrack?.kind || "",
        targetDownloadableId: targetTrack?.downloadableId || "",
        audioTrackId: audioTrack?.id || selectedAudioTrackId,
        audioTrackLanguage: audioTrack?.language || "und",
        audioTrackLabel: audioTrack?.label || "",
        cueIndex: cue.sourceCueIndex ?? cue.index ?? index,
        startMs: cue.startMs,
        endMs: cue.endMs,
        sourceText: cue.sourceText,
        targetText: cue.targetText || "",
        previousSourceText: previous?.sourceText || "",
        nextSourceText: next?.sourceText || "",
        previousTargetText: previous?.targetText || "",
        nextTargetText: next?.targetText || "",
        watchUrl: `https://www.netflix.com/watch/${
          encodeURIComponent(videoId)}?t=${Math.floor(cue.startMs / 1000)}`
      };
      return { ...phrase, id: storage.phraseId(phrase) };
    }

    function decorateDisplayCues(cues) {
      return cues.map((cue) => {
        const identity = {
          videoId,
          sourceTrackId: sourceTrack?.id || selectedTrackId,
          targetTrackId: targetTrack?.id || preferences.targetLanguage,
          targetLanguage: preferences.targetLanguage,
          audioTrackId: audioTrack?.id || selectedAudioTrackId,
          audioTrackLanguage: audioTrack?.language || "und",
          startMs: cue.startMs,
          endMs: cue.endMs
        };
        return { ...cue, savedId: storage.phraseId(identity) };
      });
    }

    function overlayAnchor() {
      const video = [...document.querySelectorAll(".watch-video video, video")]
        .filter((candidate) => candidate.isConnected)
        .sort((left, right) => {
          const leftRect = left.getBoundingClientRect();
          const rightRect = right.getBoundingClientRect();
          return rightRect.width * rightRect.height -
            leftRect.width * leftRect.height;
        })[0];
      const playerView = document.querySelector(".watch-video--player-view") ||
        video?.parentElement;
      if (!video || !playerView) {
        return null;
      }
      return {
        closest() {
          return playerView;
        },
        parentElement: playerView
      };
    }

    function renderCurrentCue() {
      const blocked = isPlaybackBlocked();
      const cue = !blocked && currentCueIndex >= 0 ?
        displayCues[currentCueIndex] : null;
      ui.setActive(currentCueIndex);
      const overlayVisible = ui.renderCaption(
        cue, ccEnabled && !blocked && sourceStatus === "ready"
      );
      uiFactory.syncNativeCaptionVisibility(document, {
        ccEnabled: ccEnabled && !blocked,
        sourceCueCount: sourceCues.length,
        sourceStatus,
        overlayVisible,
        nativeCaptionMode: preferences.nativeCaptionMode
      });
    }

    function estimatedClock(now = performance.now()) {
      if (seekGuard && now < seekGuard.until) {
        return seekGuard.timeMs + (clockPlaying ?
          Math.max(0, now - seekGuard.startedAt) * clockRate : 0);
      }
      if (!clockReceivedAt) {
        return clockTimeMs;
      }
      return clockTimeMs + (clockPlaying ?
        Math.max(0, now - clockReceivedAt) * clockRate : 0);
    }

    function updateClock(message) {
      const receivedAt = performance.now();
      const time = Math.max(0, Number(message.currentTimeMs) || 0);
      if (seekGuard && (Math.abs(time - seekGuard.timeMs) < 650 ||
        receivedAt >= seekGuard.until)) {
        seekGuard = null;
      }
      clockTimeMs = time;
      clockReceivedAt = receivedAt;
      clockPlaying = Boolean(message.playing);
      clockPaused = Boolean(message.paused);
      clockRate = Math.max(0.1, Number(message.playbackRate) || 1);
      if (!lastFrameAt || Math.abs(displayTimeMs - time) > 800) {
        displayTimeMs = time;
        previousPlaybackTime = time;
      }
      if (rateSelect && document.activeElement !== rateSelect) {
        rateSelect.value = String(clockRate);
      }
    }

    function refreshDisplayCues(resetIndex = false) {
      displayCues = decorateDisplayCues(
        core.alignHumanCues(sourceCues, targetCues)
      );
      if (resetIndex || isPlaybackBlocked()) {
        currentCueIndex = -1;
        pausedCueIndex = -1;
      } else {
        currentCueIndex = core.cueIndexAtTime(displayCues, estimatedClock());
      }
      ui.renderTranscript(displayCues);
      ui.setSavedItems(savedPhrases, videoId);
      ui.setWordStatuses(wordStatuses, sourceLanguage());
      renderCurrentCue();
    }

    function seekToCue(index, playAfterSeek = false) {
      if (isPlaybackBlocked()) {
        return;
      }
      const cue = displayCues[index];
      if (!cue) {
        return;
      }
      const now = performance.now();
      seekGuard = { timeMs: cue.startMs, startedAt: now, until: now + 900 };
      displayTimeMs = cue.startMs;
      previousPlaybackTime = cue.startMs;
      pausedCueIndex = -1;
      currentCueIndex = index;
      sendCommand("seek", { timeMs: cue.startMs });
      if (playAfterSeek) {
        sendCommand("play");
      }
      renderCurrentCue();
    }

    function queueStorage(task) {
      storageQueue = storageQueue.then(task, task);
      return storageQueue;
    }

    async function togglePhrase(index) {
      const phrase = phraseForCue(index);
      if (!phrase) {
        return;
      }
      try {
        const result = await queueStorage(() => storage.togglePhrase(phrase));
        if (disposed) {
          return;
        }
        savedPhrases = result.items;
        ui.setSavedItems(savedPhrases, videoId);
      } catch {
        ui.showToast("Satz konnte nicht gespeichert werden");
      }
    }

    async function deleteSaved(id) {
      try {
        savedPhrases = await queueStorage(() => storage.removePhrase(id));
        if (!disposed) {
          ui.setSavedItems(savedPhrases, videoId);
        }
      } catch {
        ui.showToast("Satz konnte nicht gelöscht werden");
      }
    }

    async function copyPhrase(index, mode) {
      const cue = displayCues[index];
      if (!cue) {
        return;
      }
      const text = mode === "source" ? cue.sourceText : mode === "target" ?
        cue.targetText : [cue.sourceText, cue.targetText]
          .filter(Boolean).join("\n");
      if (!text) {
        ui.showToast("Kein Text zum Kopieren");
        return;
      }
      try {
        await navigator.clipboard.writeText(text);
        ui.showToast("Kopiert");
      } catch {
        ui.showToast("Kopieren nicht verfügbar");
      }
    }

    async function setWordStatus(language, word, status) {
      try {
        wordStatuses = await queueStorage(() =>
          storage.setWordStatus(language, word, status));
        if (!disposed) {
          ui.setWordStatuses(wordStatuses, sourceLanguage());
        }
      } catch {
        ui.showToast("Wortstatus konnte nicht gespeichert werden");
      }
    }

    function downloadText(text, type, filename) {
      const blob = new Blob([text], { type });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    }

    function exportPhrases(request) {
      const format = String(request?.format || request || "json");
      const options = request?.options || {};
      const highlightTerms = options.highlightSavedWords ? wordStatuses
        .filter((item) => ["known", "learning"].includes(item.status))
        .map((item) => item.word) : [];
      if (format === "print") {
        const html = storage.printableHtml(savedPhrases, {
          ...options,
          highlightTerms
        });
        const blob = new Blob([html], { type: "text/html;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const printWindow = window.open(url, "_blank");
        if (!printWindow) {
          URL.revokeObjectURL(url);
          downloadText(html, "text/html;charset=utf-8",
            "lingualayer-netflix-phrases.html");
          ui.showToast("HTML-Datei erstellt");
          return;
        }
        printWindow.addEventListener("load", () => {
          URL.revokeObjectURL(url);
          printWindow.focus();
          printWindow.print();
        }, { once: true });
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
        return;
      }
      if (format === "excel") {
        downloadText(storage.excelCsvExport(savedPhrases, options),
          "text/csv;charset=utf-8", "lingualayer-netflix-phrases.csv");
        return;
      }
      downloadText(storage.jsonExport(savedPhrases),
        "application/json;charset=utf-8",
        "lingualayer-netflix-phrases.json");
    }

    function savePreferences() {
      queueStorage(() => storage.saveSettings(preferences)).catch(() =>
        ui.showToast("Einstellungen konnten nicht gespeichert werden"));
    }

    function applyPreferences(partial, persist = false) {
      if (disposed) {
        return;
      }
      const previousTarget = preferences.targetLanguage;
      const previousTranslationMode = preferences.translationMode;
      const previousTargetTrackId = preferences.targetTrackId;
      const previousRate = preferences.playbackRate;
      preferences = storage.normalizeSettings({ ...preferences, ...partial });
      autoPauseEnabled = preferences.autoPause;
      ui.setPreferences(preferences);
      if (rateSelect) {
        rateSelect.value = String(preferences.playbackRate);
      }
      ui.setAutoPause(autoPauseEnabled, ccEnabled && !isPlaybackBlocked());
      const translationChanged = preferences.targetLanguage !== previousTarget ||
        preferences.translationMode !== previousTranslationMode ||
        preferences.targetTrackId !== previousTargetTrackId;
      if (translationChanged) {
        abortMachineRequest();
        targetCues = [];
        if (preferences.translationMode === "machine") {
          machineTargetCues = [];
          machineTargetStatus = "idle";
          machineErrorCode = "";
          sendCommand("setMachineTarget", {
            language: preferences.targetLanguage
          });
        } else {
          humanTargetCues = [];
          humanTargetTrack = null;
          humanTargetStatus = "loading";
          pageErrorCode = "";
          if (preferences.targetTrackId) {
            sendCommand("setTargetTrack", {
              trackId: preferences.targetTrackId,
              language: preferences.targetLanguage
            });
          } else {
            sendCommand("setTargetLanguage", {
              language: preferences.targetLanguage
            });
          }
        }
        renderTranslationState();
        ensureMachineTranslation();
      }
      if (preferences.playbackRate !== previousRate) {
        sendCommand("setPlaybackRate", { value: preferences.playbackRate });
      }
      renderCurrentCue();
      updateTranslationOptions();
      if (persist) {
        savePreferences();
      }
    }

    const ui = uiFactory.create(document, {
      onCueClick(index) {
        seekToCue(index, true);
      },
      onSourceChange(trackId) {
        abortMachineRequest();
        sourceCues = [];
        humanTargetCues = [];
        machineTargetCues = [];
        sourceStatus = "loading";
        humanTargetStatus = "idle";
        machineTargetStatus = "idle";
        ccEnabled = false;
        renderTranslationState();
        sendCommand("setSourceTrack", { trackId });
      },
      onPreferencesChange(partial) {
        applyPreferences(partial, true);
      },
      onTogglePhrase(index) {
        togglePhrase(index);
      },
      onCopyPhrase(index, mode) {
        copyPhrase(index, mode);
      },
      onSavedCueClick(item) {
        setPendingSavedOpen(item);
        restorePendingSavedOpen();
      },
      onDeleteSaved(id) {
        deleteSaved(id);
      },
      onWordStatusChange(language, word, status) {
        setWordStatus(language, word, status);
      },
      onExport(request) {
        exportPhrases(request);
      }
    });

    function replaceRowLabel(control, label) {
      const row = control?.closest?.(".llm-setting-row");
      const labelNode = row?.querySelector?.(":scope > span:first-child");
      if (labelNode) {
        labelNode.textContent = label;
      }
      return row;
    }

    function makeSettingRow(label, control) {
      const row = document.createElement("div");
      row.className = "llm-setting-row llm-netflix-setting";
      const text = document.createElement("span");
      text.textContent = label;
      row.append(text, control);
      return row;
    }

    function adaptSettingsForNetflix() {
      if (settingsAdapted) {
        return;
      }
      const root = document.getElementById("lingualayer-minimal-root");
      const sourceSelect = root?.querySelector(
        "select[aria-label=\"Originalspur\"]"
      );
      legacyTargetSelect = root?.querySelector(
        "select[aria-label=\"Zielsprache\"]"
      );
      if (!root || !sourceSelect || !legacyTargetSelect) {
        return;
      }
      settingsAdapted = true;
      root.classList.add("llm-netflix-root");
      const sourceRow = replaceRowLabel(sourceSelect,
        "Netflix-Untertitelspur");
      const legacyTargetRow = replaceRowLabel(
        legacyTargetSelect, "Übersetzungssprache"
      );
      legacyTargetRow.hidden = true;
      legacyTargetRow.setAttribute("aria-hidden", "true");
      const showTarget = root.querySelector(
        "input[aria-label=\"Übersetzung anzeigen\"]"
      );
      replaceRowLabel(showTarget, "Übersetzung anzeigen");
      const unavailableHuman = root.querySelector(
        "input[aria-label*=\"nicht verfügbar\"]"
      );
      if (unavailableHuman?.closest(".llm-setting-row")) {
        unavailableHuman.closest(".llm-setting-row").hidden = true;
      }
      for (const label of root.querySelectorAll(
        ".llm-export-body .llm-setting-row > span:first-child"
      )) {
        if (label.textContent.includes("Maschinelle")) {
          label.textContent = "Übersetzung einschließen";
        }
      }
      const catalog = [...root.querySelectorAll(".llm-info-link")].find(
        (element) => element.textContent.includes("YouTube")
      );
      if (catalog) {
        catalog.textContent = "Netflix-Wiedergabe";
      }

      audioSelect = document.createElement("select");
      audioSelect.className = "llm-select";
      audioSelect.setAttribute("aria-label", "Netflix-Audiospur");
      audioSelect.addEventListener("change", onAudioChange);
      const audioRow = makeSettingRow("Audiosprache", audioSelect);

      translationSelect = document.createElement("select");
      translationSelect.className = "llm-select llm-netflix-translation-select";
      translationSelect.setAttribute(
        "aria-label", "Netflix-Übersetzungssprache"
      );
      translationSelect.addEventListener("change", onTranslationChange);
      const translationControl = document.createElement("div");
      translationControl.className = "llm-netflix-translation-control";
      translationHint = document.createElement("small");
      translationHint.className = "llm-netflix-provider-hint";
      translationControl.append(translationSelect, translationHint);
      const translationRow = makeSettingRow(
        "Übersetzungssprache", translationControl
      );

      rateSelect = document.createElement("select");
      rateSelect.className = "llm-select";
      rateSelect.setAttribute("aria-label", "Wiedergabegeschwindigkeit");
      for (const rate of [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]) {
        const option = document.createElement("option");
        option.value = String(rate);
        option.textContent = `${rate}×`;
        rateSelect.append(option);
      }
      rateSelect.value = String(preferences.playbackRate);
      rateSelect.addEventListener("change", onRateChange);
      const rateRow = makeSettingRow("Wiedergabegeschwindigkeit", rateSelect);
      sourceRow?.after(audioRow, translationRow, rateRow);
      updateTranslationOptions();
      updateAudioOptions();
    }

    function trackLabel(track) {
      const suffix = track.isNone ? "Aus" : track.isForced ? "Erzwungen" :
        track.isClosedCaptions ? "CC" : "Nicht-CC";
      const original = track.id === selectedTrackId ? " · Original" : "";
      return track.isNone ? "Aus" :
        `${track.label || track.language}${original} · ${suffix}`;
    }

    function humanTranslationLabel(track) {
      const parts = [track.label || track.language];
      if (track.id === selectedTrackId) {
        parts.push("Original");
      }
      parts.push("Menschlich");
      parts.push(track.isClosedCaptions ? "CC" :
        track.isForced ? "Erzwungen" : "Nicht-CC");
      return parts.join(" · ");
    }

    function updateTranslationOptions() {
      if (!translationSelect) {
        return;
      }
      const provider = translationProvider(machineProviderId);
      const humanTracks = tracks.filter((track) => !track.isNone);
      const signature = [
        selectedTrackId,
        preferences.translationMode,
        preferences.targetLanguage,
        preferences.targetTrackId,
        provider?.id || "unconfigured",
        ...humanTracks.map((track) => [
          track.id, track.label, track.language, track.isClosedCaptions,
          track.isForced
        ].join("|"))
      ].join(";");
      if (translationSelect.dataset.netflixSignature !== signature) {
        const fragment = document.createDocumentFragment();
        const humanGroup = document.createElement("optgroup");
        humanGroup.label = "Menschliche Netflix-Spuren";
        for (const track of humanTracks) {
          const option = document.createElement("option");
          option.value = `human:${track.id}`;
          option.textContent = humanTranslationLabel(track);
          humanGroup.append(option);
        }
        fragment.append(humanGroup);
        const machineGroup = document.createElement("optgroup");
        machineGroup.label = provider ?
          `Maschinell · Provider ${provider.id}` :
          "Maschinell · nicht verfügbar (kein Provider)";
        for (const [language, label] of MACHINE_LANGUAGES) {
          const option = document.createElement("option");
          option.value = `machine:${language}`;
          option.textContent = `${label} · Maschinell${provider ? "" :
            " · Nicht verfügbar"}`;
          option.disabled = !provider;
          machineGroup.append(option);
        }
        fragment.append(machineGroup);
        translationSelect.replaceChildren(fragment);
        translationSelect.dataset.netflixSignature = signature;
      }
      const preferredHumanId = tracks.some((track) =>
        track.id === preferences.targetTrackId) ? preferences.targetTrackId : "";
      const humanId = preferredHumanId || humanTargetTrack?.id ||
        tracks.find((track) => !track.isNone &&
          core.sameLanguage(track.language, preferences.targetLanguage))?.id || "";
      translationSelect.value = preferences.translationMode === "machine" ?
        `machine:${preferences.targetLanguage}` : `human:${humanId}`;
      if (translationHint) {
        translationHint.textContent = provider ?
          `Maschinelle Übersetzung verfügbar über ${provider.id}.` :
          "Maschinelle Übersetzung nicht verfügbar: kein Provider konfiguriert.";
        translationHint.dataset.available = String(Boolean(provider));
      }
    }

    function updateAudioOptions() {
      if (!audioSelect) {
        return;
      }
      const signature = audioTracks.map((track) =>
        `${track.id}|${track.label}|${track.kind}`).join(";");
      if (audioSelect.dataset.signature !== signature) {
        const fragment = document.createDocumentFragment();
        for (const track of audioTracks) {
          const option = document.createElement("option");
          option.value = track.id;
          option.textContent = `${track.label || track.language}${
            track.isNative ? " · Original" : ""}${track.isCommentary ?
            " · Audiodeskription/Kommentar" : ""}`;
          fragment.append(option);
        }
        audioSelect.replaceChildren(fragment);
        audioSelect.dataset.signature = signature;
      }
      audioSelect.value = selectedAudioTrackId;
    }

    function onAudioChange() {
      abortMachineRequest();
      machineTargetCues = [];
      machineTargetStatus = "idle";
      machineErrorCode = "";
      renderTranslationState();
      sendCommand("setAudioTrack", { trackId: audioSelect.value });
    }

    function onTranslationChange() {
      const value = String(translationSelect.value || "");
      if (value.startsWith("human:")) {
        const track = tracks.find((candidate) =>
          candidate.id === value.slice("human:".length));
        if (!track) {
          updateTranslationOptions();
          return;
        }
        applyPreferences({
          translationMode: "human",
          targetLanguage: track.language,
          targetTrackId: track.id
        }, true);
        return;
      }
      if (value.startsWith("machine:")) {
        if (!translationProvider()) {
          ui.showToast("Maschinelle Übersetzung ist nicht konfiguriert");
          updateTranslationOptions();
          return;
        }
        applyPreferences({
          translationMode: "machine",
          targetLanguage: value.slice("machine:".length),
          targetTrackId: ""
        }, true);
      }
    }

    function onRateChange() {
      applyPreferences({ playbackRate: Number(rateSelect.value) }, true);
    }

    function normalizeCues(value) {
      return (Array.isArray(value) ? value : []).slice(0, 100_000)
        .map((cue, index) => ({
          index,
          startMs: Math.max(0, Number(cue?.startMs) || 0),
          endMs: Math.max(0, Number(cue?.endMs) || 0),
          text: String(cue?.text || "").slice(0, 20_000)
        })).filter((cue) => cue.text && cue.endMs > cue.startMs);
    }

    function normalizeTextTrack(value) {
      if (!value || typeof value !== "object") {
        return null;
      }
      return {
        id: String(value.id || "").slice(0, 160),
        language: String(value.language || "und").slice(0, 40),
        label: String(value.label || value.language || "").slice(0, 200),
        kind: String(value.kind || "subtitles").slice(0, 60),
        rawTrackType: String(value.rawTrackType || "").slice(0, 60),
        isNone: Boolean(value.isNone),
        isForced: Boolean(value.isForced),
        isClosedCaptions: Boolean(value.isClosedCaptions),
        downloadableId: String(value.downloadableId || "").slice(0, 160),
        hydrated: Boolean(value.hydrated)
      };
    }

    function normalizeAudioTrack(value) {
      if (!value || typeof value !== "object") {
        return null;
      }
      return {
        id: String(value.id || "").slice(0, 160),
        language: String(value.language || "und").slice(0, 40),
        label: String(value.label || value.language || "").slice(0, 200),
        kind: String(value.kind || "audio").slice(0, 60),
        rawTrackType: String(value.rawTrackType || "").slice(0, 60),
        isNative: Boolean(value.isNative),
        isCommentary: Boolean(value.isCommentary),
        downloadableId: String(value.downloadableId || "").slice(0, 160)
      };
    }

    function restorePendingSavedOpen() {
      const item = pendingSavedOpen;
      if (!item || !videoId || item.videoId !== videoId || !playerReady) {
        return;
      }
      if (item.sourceTrackId && selectedTrackId !== item.sourceTrackId) {
        if (tracks.some((track) => track.id === item.sourceTrackId)) {
          requestSavedTrack(`source:${item.sourceTrackId}`, "setSourceTrack", {
            trackId: item.sourceTrackId
          });
        }
        return;
      }
      if (item.audioTrackId && selectedAudioTrackId !== item.audioTrackId) {
        if (audioTracks.some((track) => track.id === item.audioTrackId)) {
          requestSavedTrack(`audio:${item.audioTrackId}`, "setAudioTrack", {
            trackId: item.audioTrackId
          });
        }
        return;
      }
      if (item.targetTrackId && targetTrack?.id !== item.targetTrackId) {
        const machineTarget = item.targetTrackType === "machine" ||
          item.targetTrackId.startsWith("machine:");
        if (machineTarget) {
          const [, savedProviderId] = item.targetTrackId.split(":");
          if (translationProvider(savedProviderId)) {
            machineProviderId = savedProviderId;
          }
          const command = `machine:${item.targetLanguage}`;
          if (pendingSavedCommand !== command) {
            pendingSavedCommand = command;
            applyPreferences({
              translationMode: "machine",
              targetLanguage: item.targetLanguage,
              targetTrackId: ""
            }, true);
          }
        } else if (tracks.some((track) => track.id === item.targetTrackId)) {
          const command = `target:${item.targetTrackId}`;
          if (pendingSavedCommand !== command) {
            pendingSavedCommand = command;
            applyPreferences({
              translationMode: "human",
              targetLanguage: item.targetLanguage,
              targetTrackId: item.targetTrackId
            }, true);
          }
        }
        return;
      }
      pendingSavedCommand = "";
      if (isPlaybackBlocked() || sourceStatus !== "ready" ||
        (item.targetTrackId && targetStatus !== "ready") ||
        !displayCues.length) {
        return;
      }
      const index = core.cueIndexAtOrBefore(displayCues, item.startMs);
      if (index >= 0) {
        clearPendingSavedOpen();
        seekToCue(index, true);
      }
    }

    function acceptState(message) {
      if (!core.acceptsSnapshot({ videoId, generation }, message) ||
        Number(message.sequence) <= lastSequence) {
        return;
      }
      lastSequence = Number(message.sequence) || lastSequence;
      const changedVideo = message.videoId !== videoId ||
        Number(message.generation) !== generation;
      videoId = String(message.videoId || "");
      generation = Math.max(0, Number(message.generation) || 0);
      playerReady = Boolean(message.playerReady);
      playbackState = [
        "main-waiting", "main-stabilizing", "ad-blocked", "main-ready"
      ].includes(message.playbackState) ? message.playbackState : "main-waiting";
      sourceStatus = validStatuses.has(message.sourceStatus) ?
        message.sourceStatus : "error";
      humanTargetStatus = validStatuses.has(message.targetStatus) ?
        message.targetStatus : "error";
      pageErrorCode = String(message.errorCode || "").slice(0, 120);
      tracks = (Array.isArray(message.tracks) ? message.tracks : [])
        .slice(0, 500).map(normalizeTextTrack).filter(Boolean);
      audioTracks = (Array.isArray(message.audioTracks) ?
        message.audioTracks : []).slice(0, 500)
        .map(normalizeAudioTrack).filter(Boolean);
      selectedTrackId = String(message.selectedTrackId || "").slice(0, 160);
      selectedAudioTrackId = String(message.selectedAudioTrackId || "")
        .slice(0, 160);
      sourceTrack = normalizeTextTrack(message.sourceTrack);
      humanTargetTrack = normalizeTextTrack(message.targetTrack);
      audioTrack = normalizeAudioTrack(message.audioTrack);
      sourceCues = normalizeCues(message.sourceCues);
      humanTargetCues = normalizeCues(message.targetCues);
      metadata = message.metadata && typeof message.metadata === "object" ?
        { ...message.metadata } : {};
      ccEnabled = Boolean(message.ccEnabled && sourceTrack &&
        !sourceTrack.isNone && sourceStatus === "ready" && sourceCues.length);
      syncEffectiveTranslation();
      updateClock(message);
      ui.setTracks(tracks.map((track) => ({
        ...track,
        label: trackLabel(track),
        isAsr: false
      })), selectedTrackId);
      ui.setStatus(sourceStatus, targetStatus, errorCode);
      ui.setAutoPause(autoPauseEnabled, ccEnabled && !isPlaybackBlocked());
      adaptSettingsForNetflix();
      updateTranslationOptions();
      updateAudioOptions();
      refreshDisplayCues(changedVideo || currentCueIndex >= displayCues.length);
      ensureMachineTranslation();
      restorePendingSavedOpen();
    }

    function acceptClock(message) {
      if (String(message.videoId || "") !== videoId ||
        Number(message.generation) !== generation) {
        return;
      }
      playerReady = Boolean(message.playerReady);
      playbackState = [
        "main-waiting", "main-stabilizing", "ad-blocked", "main-ready"
      ].includes(message.playbackState) ? message.playbackState : playbackState;
      updateClock(message);
      restorePendingSavedOpen();
    }

    function onPageMessage(event) {
      const message = event.data;
      if (event.source !== window || !message || message.protocol !== protocol) {
        return;
      }
      if (message.type === "lingualayer-netflix-ready" && message.channelId) {
        const changedChannel = channelId !== message.channelId;
        const shouldConnect = changedChannel || !pageReady;
        channelId = String(message.channelId);
        pageReady = true;
        if (changedChannel) {
          lastSequence = 0;
          videoId = "";
          generation = 0;
        }
        if (shouldConnect) {
          sendCommand("connect", {
            targetLanguage: preferences.targetLanguage,
            targetMode: preferences.translationMode,
            targetTrackId: preferences.targetTrackId,
            playbackRate: preferences.playbackRate
          });
        }
        return;
      }
      if (!pageReady || message.channelId !== channelId) {
        return;
      }
      if (message.type === "lingualayer-netflix-state") {
        acceptState(message);
      } else if (message.type === "lingualayer-netflix-clock") {
        acceptClock(message);
      }
    }

    function tick(now) {
      if (disposed) {
        return;
      }
      const blocked = isPlaybackBlocked();
      const anchor = blocked ? null : overlayAnchor();
      const overlayChanged = ui.ensureOverlay(anchor);
      const frameDelta = lastFrameAt ? Math.max(0, now - lastFrameAt) : 0;
      lastFrameAt = now;
      const estimated = estimatedClock(now);
      if (Math.abs(displayTimeMs - estimated) > 400) {
        displayTimeMs = estimated;
      } else {
        displayTimeMs += clockPlaying ? frameDelta * clockRate : 0;
        displayTimeMs += (estimated - displayTimeMs) * 0.05;
      }
      let rendered = false;
      if (blocked || !ccEnabled || !displayCues.length) {
        if (currentCueIndex !== -1) {
          currentCueIndex = -1;
          pausedCueIndex = -1;
          renderCurrentCue();
          rendered = true;
        }
      } else {
        const currentCue = currentCueIndex >= 0 ?
          displayCues[currentCueIndex] : null;
        if (autoPauseEnabled && clockPlaying && currentCue &&
          pausedCueIndex !== currentCueIndex &&
          previousPlaybackTime < currentCue.endMs - 35 &&
          displayTimeMs >= currentCue.endMs - 35 &&
          displayTimeMs <= currentCue.endMs + 600) {
          sendCommand("pause");
          pausedCueIndex = currentCueIndex;
          clockPlaying = false;
          clockPaused = true;
        }
        const nextIndex = core.cueIndexAtTime(displayCues, displayTimeMs);
        if (nextIndex !== currentCueIndex) {
          currentCueIndex = nextIndex;
          renderCurrentCue();
          rendered = true;
        }
      }
      previousPlaybackTime = displayTimeMs;
      if (overlayChanged && !rendered) {
        renderCurrentCue();
      }
      animationFrame = window.requestAnimationFrame(tick);
    }

    function editableTarget(event) {
      return event.composedPath().some((target) => {
        const tag = String(target?.tagName || "").toLocaleLowerCase();
        return ["input", "textarea", "select", "button", "a"].includes(tag) ||
          Boolean(target?.isContentEditable);
      });
    }

    function onKeyDown(event) {
      if (event.defaultPrevented || event.repeat || event.altKey ||
        editableTarget(event)) {
        return;
      }
      const key = event.key.toLocaleLowerCase();
      const blocked = isPlaybackBlocked();
      const liveIndex = !blocked && displayCues.length ?
        core.cueIndexForTimeAction(displayCues, displayTimeMs, "current") : -1;
      if (event.ctrlKey || event.metaKey) {
        if (key === "c" && !event.shiftKey && liveIndex >= 0) {
          copyPhrase(liveIndex, "both");
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }
      if ((key === " " || key === "spacebar") && !blocked) {
        sendCommand(clockPaused ? "play" : "pause");
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      const sizeDirection = key === "+" || key === "=" ? 1 :
        key === "-" ? -1 : 0;
      if (sizeDirection) {
        const subtitleSize = uiFactory.stepCaptionSize(
          preferences.subtitleSize, sizeDirection, "source"
        );
        if (subtitleSize !== preferences.subtitleSize) {
          applyPreferences({ subtitleSize }, true);
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (key === "q" && ccEnabled) {
        applyPreferences({ autoPause: !autoPauseEnabled }, true);
        pausedCueIndex = -1;
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (key === "r" && liveIndex >= 0) {
        togglePhrase(liveIndex);
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      const action = key === "a" ? "previous" : key === "s" ? "current" :
        key === "d" ? "next" : "";
      if (!action || blocked || !displayCues.length) {
        return;
      }
      const index = core.cueIndexForTimeAction(
        displayCues, displayTimeMs, action
      );
      if (index >= 0) {
        seekToCue(index, true);
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }

    function onSavedNavigation(event) {
      const control = event.target?.closest?.("[data-saved-id]");
      if (!control) {
        return;
      }
      const item = savedPhrases.find((entry) => entry.id ===
        control.dataset.savedId);
      if (!item || item.videoId === videoId || !item.watchUrl) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      setPendingSavedOpen(item, true);
      location.assign(item.watchUrl);
    }

    async function loadLocalState() {
      try {
        const [settings, phrases, words] = await Promise.all([
          storage.loadSettings(),
          storage.loadPhrases(),
          storage.loadWordStatuses()
        ]);
        if (disposed) {
          return;
        }
        savedPhrases = phrases;
        wordStatuses = words;
        applyPreferences(settings, false);
        ui.setSavedItems(savedPhrases, videoId);
        ui.setWordStatuses(wordStatuses, sourceLanguage());
        if (pageReady) {
          sendCommand("connect", {
            targetLanguage: preferences.targetLanguage,
            targetMode: preferences.translationMode,
            targetTrackId: preferences.targetTrackId,
            playbackRate: preferences.playbackRate
          });
        }
      } catch {
        if (!disposed) {
          ui.showToast("Lokale Daten konnten nicht geladen werden");
        }
      }
    }

    function dispose() {
      if (disposed) {
        return;
      }
      sendCommand("disconnect");
      abortMachineRequest();
      disposed = true;
      pageReady = false;
      window.cancelAnimationFrame(animationFrame);
      window.removeEventListener("message", onPageMessage);
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("click", onSavedNavigation, true);
      audioSelect?.removeEventListener("change", onAudioChange);
      translationSelect?.removeEventListener("change", onTranslationChange);
      rateSelect?.removeEventListener("change", onRateChange);
      uiFactory.syncNativeCaptionVisibility(document, null);
      ui.destroy();
      if (activeRuntime?.instanceId === instanceId) {
        activeRuntime = null;
      }
    }

    activeRuntime = Object.freeze({ instanceId, dispose });
    window.addEventListener("message", onPageMessage);
    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("click", onSavedNavigation, true);
    ui.mount();
    adaptSettingsForNetflix();
    ui.setPreferences(preferences);
    ui.setAutoPause(autoPauseEnabled, false);
    loadLocalState();
    animationFrame = window.requestAnimationFrame(tick);
  }

  function syncRoute() {
    routeTimer = 0;
    if (coordinatorDisposed) {
      return;
    }
    if (isWatchPage()) {
      startWatchRuntime();
    } else {
      activeRuntime?.dispose();
    }
  }

  function scheduleRouteSync() {
    if (routeTimer) {
      window.clearTimeout(routeTimer);
    }
    routeTimer = window.setTimeout(syncRoute, 0);
  }

  const routePoll = window.setInterval(scheduleRouteSync, 500);

  function disposeCoordinator() {
    if (coordinatorDisposed) {
      return;
    }
    coordinatorDisposed = true;
    window.clearInterval(routePoll);
    if (routeTimer) {
      window.clearTimeout(routeTimer);
      routeTimer = 0;
    }
    activeRuntime?.dispose();
    window.removeEventListener("popstate", scheduleRouteSync);
    window.removeEventListener("pagehide", disposeCoordinator);
    if (window.__LINGUALAYER_NETFLIX_CONTENT_RUNTIME__?.instanceId ===
      coordinatorId) {
      delete window.__LINGUALAYER_NETFLIX_CONTENT_RUNTIME__;
    }
  }

  window.__LINGUALAYER_NETFLIX_CONTENT_RUNTIME__ = Object.freeze({
    version: runtimeVersion,
    instanceId: coordinatorId,
    dispose: disposeCoordinator
  });
  window.addEventListener("popstate", scheduleRouteSync);
  window.addEventListener("pagehide", disposeCoordinator, { once: true });
  syncRoute();
})();
