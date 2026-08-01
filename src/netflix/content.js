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
  if (!core || !storage || !uiFactory) {
    return;
  }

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
    let audioTrack = null;
    let sourceCues = [];
    let targetCues = [];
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
      const previousRate = preferences.playbackRate;
      preferences = storage.normalizeSettings({ ...preferences, ...partial });
      autoPauseEnabled = preferences.autoPause;
      ui.setPreferences(preferences);
      if (rateSelect) {
        rateSelect.value = String(preferences.playbackRate);
      }
      ui.setAutoPause(autoPauseEnabled, ccEnabled && !isPlaybackBlocked());
      if (preferences.targetLanguage !== previousTarget) {
        targetCues = [];
        sendCommand("setTargetLanguage", {
          language: preferences.targetLanguage
        });
        refreshDisplayCues(false);
      }
      if (preferences.playbackRate !== previousRate) {
        sendCommand("setPlaybackRate", { value: preferences.playbackRate });
      }
      renderCurrentCue();
      if (persist) {
        savePreferences();
      }
    }

    const ui = uiFactory.create(document, {
      onCueClick(index) {
        seekToCue(index, true);
      },
      onSourceChange(trackId) {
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
      const targetSelect = root?.querySelector(
        "select[aria-label=\"Zielsprache\"]"
      );
      if (!root || !sourceSelect || !targetSelect) {
        return;
      }
      settingsAdapted = true;
      root.classList.add("llm-netflix-root");
      const sourceRow = replaceRowLabel(sourceSelect,
        "Netflix-Untertitelspur");
      replaceRowLabel(targetSelect, "Menschliche Zielspur");
      const showTarget = root.querySelector(
        "input[aria-label=\"Übersetzung anzeigen\"]"
      );
      replaceRowLabel(showTarget, "Menschliche Übersetzung anzeigen");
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
          label.textContent = "Menschliche Übersetzung einschließen";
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
      const audioRow = makeSettingRow("Netflix-Audiospur", audioSelect);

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
      sourceRow?.after(audioRow, rateRow);
      updateTargetOptions(targetSelect);
      updateAudioOptions();
    }

    function trackLabel(track) {
      const suffix = track.isNone ? "Aus" : track.isForced ? "Forced" :
        track.isClosedCaptions ? "CC" : "Untertitel";
      return track.isNone ? "Aus" : `${track.label || track.language} · ${suffix}`;
    }

    function updateTargetOptions(targetSelect = document.querySelector(
      "#lingualayer-minimal-root select[aria-label=\"Zielsprache\"]"
    )) {
      if (!targetSelect) {
        return;
      }
      const byLanguage = new Map();
      for (const track of tracks) {
        if (!track.isNone && !track.isForced && !byLanguage.has(track.language)) {
          byLanguage.set(track.language, track);
        }
      }
      if (!byLanguage.has(preferences.targetLanguage)) {
        byLanguage.set(preferences.targetLanguage, {
          language: preferences.targetLanguage,
          label: preferences.targetLanguage
        });
      }
      const signature = [...byLanguage].map(([language, track]) =>
        `${language}|${track.label}`).join(";");
      if (targetSelect.dataset.netflixSignature !== signature) {
        const fragment = document.createDocumentFragment();
        for (const [language, track] of byLanguage) {
          const option = document.createElement("option");
          option.value = language;
          option.textContent = `${track.label || language} (${language})`;
          fragment.append(option);
        }
        targetSelect.replaceChildren(fragment);
        targetSelect.dataset.netflixSignature = signature;
      }
      targetSelect.value = preferences.targetLanguage;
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
            track.isCommentary ? " · Audiodeskription/Kommentar" : ""}`;
          fragment.append(option);
        }
        audioSelect.replaceChildren(fragment);
        audioSelect.dataset.signature = signature;
      }
      audioSelect.value = selectedAudioTrackId;
    }

    function onAudioChange() {
      sendCommand("setAudioTrack", { trackId: audioSelect.value });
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
      if (item.targetLanguage &&
        preferences.targetLanguage !== item.targetLanguage) {
        const command = `language:${item.targetLanguage}`;
        if (pendingSavedCommand !== command) {
          pendingSavedCommand = command;
          applyPreferences({ targetLanguage: item.targetLanguage }, true);
        }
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
        if (tracks.some((track) => track.id === item.targetTrackId)) {
          requestSavedTrack(`target:${item.targetTrackId}`, "setTargetTrack", {
            trackId: item.targetTrackId,
            language: item.targetLanguage
          });
        }
        return;
      }
      pendingSavedCommand = "";
      if (isPlaybackBlocked() || sourceStatus !== "ready" ||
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
      playbackState = ["main-waiting", "ad-blocked", "main-ready"].includes(
        message.playbackState
      ) ? message.playbackState : "main-waiting";
      sourceStatus = validStatuses.has(message.sourceStatus) ?
        message.sourceStatus : "error";
      targetStatus = validStatuses.has(message.targetStatus) ?
        message.targetStatus : "error";
      errorCode = String(message.errorCode || "").slice(0, 120);
      tracks = (Array.isArray(message.tracks) ? message.tracks : [])
        .slice(0, 500).map(normalizeTextTrack).filter(Boolean);
      audioTracks = (Array.isArray(message.audioTracks) ?
        message.audioTracks : []).slice(0, 500)
        .map(normalizeAudioTrack).filter(Boolean);
      selectedTrackId = String(message.selectedTrackId || "").slice(0, 160);
      selectedAudioTrackId = String(message.selectedAudioTrackId || "")
        .slice(0, 160);
      sourceTrack = normalizeTextTrack(message.sourceTrack);
      targetTrack = normalizeTextTrack(message.targetTrack);
      audioTrack = normalizeAudioTrack(message.audioTrack);
      sourceCues = normalizeCues(message.sourceCues);
      targetCues = normalizeCues(message.targetCues);
      metadata = message.metadata && typeof message.metadata === "object" ?
        { ...message.metadata } : {};
      ccEnabled = Boolean(message.ccEnabled && sourceTrack &&
        !sourceTrack.isNone && sourceStatus === "ready" && sourceCues.length);
      updateClock(message);
      ui.setTracks(tracks.map((track) => ({
        ...track,
        label: trackLabel(track),
        isAsr: false
      })), selectedTrackId);
      ui.setStatus(sourceStatus, targetStatus, errorCode);
      ui.setAutoPause(autoPauseEnabled, ccEnabled && !isPlaybackBlocked());
      adaptSettingsForNetflix();
      updateTargetOptions();
      updateAudioOptions();
      refreshDisplayCues(changedVideo || currentCueIndex >= displayCues.length);
      restorePendingSavedOpen();
    }

    function acceptClock(message) {
      if (String(message.videoId || "") !== videoId ||
        Number(message.generation) !== generation) {
        return;
      }
      playerReady = Boolean(message.playerReady);
      playbackState = ["main-waiting", "ad-blocked", "main-ready"].includes(
        message.playbackState
      ) ? message.playbackState : playbackState;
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
      disposed = true;
      pageReady = false;
      window.cancelAnimationFrame(animationFrame);
      window.removeEventListener("message", onPageMessage);
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("click", onSavedNavigation, true);
      audioSelect?.removeEventListener("change", onAudioChange);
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
