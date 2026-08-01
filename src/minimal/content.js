(function () {
  "use strict";

  if (window.top !== window) {
    return;
  }

  const previousContentRuntime =
    window.__LINGUALAYER_MINIMAL_CONTENT_RUNTIME__;
  if (previousContentRuntime &&
    typeof previousContentRuntime.dispose === "function") {
    previousContentRuntime.dispose();
  }

  const runtimeVersion = "1.2.0";
  const randomId = () => Array.from(
    crypto.getRandomValues(new Uint8Array(16)),
    (value) => value.toString(16).padStart(2, "0")
  ).join("");
  const coordinatorInstanceId = randomId();
  let activeRuntime = null;
  let routeTimer = 0;
  let coordinatorDisposed = false;

  function isWatchPage() {
    return location.pathname === "/watch" &&
      Boolean(new URL(location.href).searchParams.get("v"));
  }

  function startWatchRuntime() {
    if (coordinatorDisposed || activeRuntime || !isWatchPage()) {
      return;
    }

  const ext = globalThis.browser || globalThis.chrome;
  const parser = globalThis.LLMinimalYouTubeParser;
  const storage = globalThis.LLMinimalStorage;
  const uiFactory = globalThis.LLMinimalUI;
  const instanceId = coordinatorInstanceId;
  const nonce = randomId();
  const validStatuses = new Set(["idle", "loading", "ready", "error"]);

  let videoId = "";
  let generation = 0;
  let sourceCues = [];
  let targetCues = [];
  let displayCues = [];
  let currentCueIndex = -1;
  let errorCode = "";
  let sourceStatus = "idle";
  let targetStatus = "idle";
  let tracks = [];
  let selectedTrackId = "";
  let savedPhrases = [];
  let wordStatuses = [];
  let preferences = storage.normalizeSettings({});
  let autoPauseEnabled = preferences.autoPause;
  let pausedCueIndex = -1;
  let ccEnabled = false;
  let playbackState = "main-waiting";
  let playbackBlocked = true;
  let animationFrame = 0;
  let pageRuntimeReady = false;
  let storageQueue = Promise.resolve();
  let disposed = false;
  let watchRuntime = null;
  const injectedScripts = new Set();

  function sendCommand(detail, allowBeforeReady = false) {
    if (disposed || (!pageRuntimeReady && !allowBeforeReady)) {
      return;
    }
    window.postMessage({
      nonce,
      instanceId,
      type: "lingualayer-minimal-command",
      ...detail
    }, "*");
  }

  function currentVideo() {
    const moviePlayer = document.querySelector("#movie_player");
    if (!moviePlayer || moviePlayer.closest?.("ytd-miniplayer") ||
      moviePlayer.classList?.contains("ytp-player-minimized")) {
      return null;
    }
    const video = moviePlayer.querySelector?.("video.html5-main-video") ||
      moviePlayer.querySelector?.("video") || null;
    if (!video || (typeof moviePlayer.contains === "function" &&
      !moviePlayer.contains(video)) || video.closest?.("ytd-miniplayer")) {
      return null;
    }
    return video;
  }

  function isPlaybackBlocked() {
    const moviePlayer = document.querySelector("#movie_player");
    return Boolean(playbackBlocked ||
      moviePlayer?.classList?.contains("ad-showing") ||
      moviePlayer?.classList?.contains("ad-interrupting"));
  }

  function sourceLanguage() {
    return tracks.find((track) => track.id === selectedTrackId)?.language || "und";
  }

  function currentVideoTitle() {
    const heading = document.querySelector(
      "ytd-watch-metadata h1 yt-formatted-string, ytd-watch-metadata h1"
    )?.textContent?.trim();
    return (heading || document.title.replace(/\s+-\s+YouTube\s*$/, "")).slice(0, 500);
  }

  function phraseForCue(cue) {
    if (!cue) {
      return null;
    }
    const phrase = {
      videoId,
      videoTitle: currentVideoTitle(),
      sourceLanguage: sourceLanguage(),
      targetLanguage: preferences.targetLanguage,
      startMs: cue.startMs,
      endMs: cue.endMs,
      sourceText: cue.sourceText,
      targetText: cue.targetText || ""
    };
    return { ...phrase, id: storage.phraseId(phrase) };
  }

  function decorateDisplayCues(cues) {
    const identity = {
      videoId,
      sourceLanguage: sourceLanguage(),
      targetLanguage: preferences.targetLanguage
    };
    return cues.map((cue) => {
      const savedId = storage.phraseId({
        ...identity,
        startMs: cue.startMs,
        endMs: cue.endMs
      });
      return { ...cue, savedId };
    });
  }

  function renderCurrentCue() {
    const blocked = isPlaybackBlocked();
    const cue = !blocked && currentCueIndex >= 0 ?
      displayCues[currentCueIndex] : null;
    ui.setActive(currentCueIndex);
    const overlayVisible = ui.renderCaption(
      cue, ccEnabled && !blocked
    );
    uiFactory.syncNativeCaptionVisibility(document, {
      ccEnabled: ccEnabled && !blocked,
      sourceCueCount: sourceCues.length,
      sourceStatus,
      overlayVisible,
      nativeCaptionMode: preferences.nativeCaptionMode
    });
  }

  function refreshDisplayCues(resetIndex = false) {
    const video = isPlaybackBlocked() ? null : currentVideo();
    const sourceDisplayCues = parser.createDisplayCues(sourceCues, []);
    displayCues = decorateDisplayCues(
      uiFactory.pairDisplayCues(sourceDisplayCues, targetCues)
    );
    if (resetIndex) {
      currentCueIndex = -1;
      pausedCueIndex = -1;
    } else if (video) {
      currentCueIndex = parser.cueIndexAtTime(
        displayCues, video.currentTime * 1000
      );
    }
    ui.renderTranscript(displayCues);
    ui.setSavedItems(savedPhrases, videoId);
    ui.setWordStatuses(wordStatuses, sourceLanguage());
    renderCurrentCue();
  }

  function playVideo(video) {
    try {
      const result = video.play();
      result?.catch?.(() => {});
    } catch {
      // Playback can remain blocked until the user interacts with YouTube.
    }
  }

  function seekToCue(index, playAfterSeek = false) {
    if (isPlaybackBlocked()) {
      return;
    }
    const cue = displayCues[index];
    const video = currentVideo();
    if (!cue || !video) {
      return;
    }
    video.currentTime = cue.startMs / 1000;
    pausedCueIndex = -1;
    currentCueIndex = index;
    renderCurrentCue();
    if (playAfterSeek) {
      playVideo(video);
    }
  }

  function queueStorage(task) {
    storageQueue = storageQueue.then(task, task);
    return storageQueue;
  }

  async function togglePhrase(index) {
    const phrase = phraseForCue(displayCues[index]);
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
      const items = await queueStorage(() => storage.removePhrase(id));
      if (disposed) {
        return;
      }
      savedPhrases = items;
      ui.setSavedItems(savedPhrases, videoId);
    } catch {
      ui.showToast("Satz konnte nicht gel\u00F6scht werden");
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
      ui.showToast("Kopieren nicht verf\u00FCgbar");
    }
  }

  async function setWordStatus(language, word, status) {
    try {
      const items = await queueStorage(() =>
        storage.setWordStatus(language, word, status));
      if (disposed) {
        return;
      }
      wordStatuses = items;
      ui.setWordStatuses(wordStatuses, sourceLanguage());
    } catch {
      ui.showToast("Wortstatus konnte nicht gespeichert werden");
    }
  }

  function downloadText(text, type, filename) {
    const blob = new Blob([text], {
      type
    });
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
      .filter((item) => item.status === "known" || item.status === "learning")
      .map((item) => item.word) : [];
    if (format === "print") {
      const html = storage.printableHtml(savedPhrases, {
        ...options,
        highlightTerms
      });
      const printBlob = new Blob([html], { type: "text/html;charset=utf-8" });
      const printUrl = URL.createObjectURL(printBlob);
      const printWindow = window.open(printUrl, "_blank");
      if (!printWindow) {
        URL.revokeObjectURL(printUrl);
        downloadText(
          html,
          "text/html;charset=utf-8",
          "lingualayer-phrases.html"
        );
        ui.showToast("HTML-Datei erstellt");
        return;
      }
      printWindow.addEventListener("load", () => {
        URL.revokeObjectURL(printUrl);
        printWindow.focus();
        printWindow.print();
      }, { once: true });
      window.setTimeout(() => URL.revokeObjectURL(printUrl), 60_000);
      return;
    }
    if (format === "excel") {
      downloadText(
        storage.excelCsvExport(savedPhrases, options),
        "text/csv;charset=utf-8",
        "lingualayer-phrases.csv"
      );
      return;
    }
    downloadText(
      storage.jsonExport(savedPhrases),
      "application/json;charset=utf-8",
      "lingualayer-phrases.json"
    );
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
    preferences = storage.normalizeSettings({ ...preferences, ...partial });
    autoPauseEnabled = preferences.autoPause;
    ui.setPreferences(preferences);
    ui.setAutoPause(autoPauseEnabled, ccEnabled && !isPlaybackBlocked());
    renderCurrentCue();
    if (preferences.targetLanguage !== previousTarget) {
      targetCues = [];
    }
    if (pageRuntimeReady && preferences.targetLanguage !== previousTarget) {
      sendCommand({ targetLanguage: preferences.targetLanguage });
    }
    if (preferences.targetLanguage !== previousTarget) {
      refreshDisplayCues(false);
    }
    if (persist) {
      savePreferences();
    }
  }

  const ui = uiFactory.create(document, {
    onCueClick(index) {
      seekToCue(index, true);
    },
    onSourceChange(sourceTrackId) {
      sendCommand({ sourceTrackId });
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
      if (isPlaybackBlocked()) {
        return;
      }
      const video = currentVideo();
      if (!video) {
        return;
      }
      video.currentTime = item.startMs / 1000;
      currentCueIndex = parser.cueIndexAtOrBefore(displayCues, item.startMs);
      pausedCueIndex = -1;
      renderCurrentCue();
      playVideo(video);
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

  function normalizeCues(value) {
    return (Array.isArray(value) ? value : []).slice(0, 100_000)
      .map((cue, index) => ({
        index,
        startMs: Math.max(0, Number(cue?.startMs) || 0),
        endMs: Math.max(0, Number(cue?.endMs) || 0),
        text: String(cue?.text || "").slice(0, 20_000)
      }))
      .filter((cue) => cue.text && cue.endMs > cue.startMs);
  }

  function normalizeTracks(value) {
    return (Array.isArray(value) ? value : []).slice(0, 100).map((track) => ({
      id: String(track?.id || "").slice(0, 160),
      language: String(track?.language || "und").slice(0, 24),
      label: String(track?.label || track?.language || "").slice(0, 120),
      kind: String(track?.kind || "manual").slice(0, 24),
      isAsr: Boolean(track?.isAsr)
    })).filter((track) => track.id);
  }

  function acceptPageState(message) {
    if (!parser.acceptsSnapshot({ videoId, generation }, message)) {
      return;
    }
    const changedVideo = message.videoId !== videoId ||
      Number(message.generation) !== generation;
    const nextPlaybackState = [
      "main-waiting", "ad-blocked", "main-stabilizing", "main-ready"
    ].includes(message.playbackState) ? message.playbackState :
      (message.isAd ? "ad-blocked" : "main-ready");
    const nextPlaybackBlocked = Boolean(message.adBlocked) ||
      nextPlaybackState !== "main-ready";
    const playbackChanged = nextPlaybackState !== playbackState ||
      nextPlaybackBlocked !== playbackBlocked;
    videoId = String(message.videoId || "");
    generation = Math.max(0, Number(message.generation) || 0);
    tracks = normalizeTracks(message.tracks);
    selectedTrackId = String(message.selectedTrackId || "").slice(0, 160);
    sourceCues = normalizeCues(message.sourceCues);
    targetCues = normalizeCues(message.targetCues);
    sourceStatus = validStatuses.has(message.sourceStatus) ?
      message.sourceStatus : "error";
    targetStatus = validStatuses.has(message.targetStatus) ?
      message.targetStatus : "error";
    errorCode = String(message.errorCode || "").slice(0, 96);
    playbackState = nextPlaybackState;
    playbackBlocked = nextPlaybackBlocked;
    ui.setTracks(tracks, selectedTrackId);
    ui.setStatus(sourceStatus, targetStatus, errorCode);
    ui.setAutoPause(autoPauseEnabled, ccEnabled && !isPlaybackBlocked());
    refreshDisplayCues(changedVideo || playbackChanged ||
      currentCueIndex >= displayCues.length);
  }

  function onPageMessage(event) {
    const message = event.data;
    if (event.source !== window || !message || message.nonce !== nonce ||
      message.instanceId !== instanceId) {
      return;
    }
    if (message.type === "lingualayer-minimal-ready") {
      if (!pageRuntimeReady) {
        pageRuntimeReady = true;
        sendCommand({ targetLanguage: preferences.targetLanguage });
      }
      return;
    }
    if (!pageRuntimeReady || message.type !== "lingualayer-minimal-state") {
      return;
    }
    acceptPageState(message);
  }

  window.addEventListener("message", onPageMessage);

  function nativeCcEnabled() {
    const pressed = document.querySelector(".ytp-subtitles-button")
      ?.getAttribute("aria-pressed");
    if (pressed === "true") {
      return true;
    }
    const nativeCaption = document.querySelector(
      ".ytp-caption-window-container"
    );
    if (nativeCaption?.textContent?.trim() &&
      nativeCaption.getClientRects?.().length) {
      return true;
    }
    if (pressed === "false") {
      return false;
    }
    return ccEnabled;
  }

  function tick() {
    if (disposed) {
      return;
    }
    const blocked = isPlaybackBlocked();
    const video = blocked ? null : currentVideo();
    const overlayChanged = ui.ensureOverlay(video);
    let rendered = false;
    const nextCcEnabled = nativeCcEnabled();
    if (nextCcEnabled !== ccEnabled) {
      ccEnabled = nextCcEnabled;
      pausedCueIndex = -1;
      ui.setAutoPause(autoPauseEnabled, ccEnabled && !blocked);
      if (!ccEnabled) {
        currentCueIndex = -1;
      }
      renderCurrentCue();
      rendered = true;
    }
    if (blocked) {
      if (currentCueIndex !== -1) {
        currentCueIndex = -1;
        pausedCueIndex = -1;
        renderCurrentCue();
        rendered = true;
      }
    } else if (video && ccEnabled && displayCues.length) {
      const timeMs = video.currentTime * 1000;
      const currentCue = currentCueIndex >= 0 ?
        displayCues[currentCueIndex] : null;
      if (autoPauseEnabled && currentCue &&
        pausedCueIndex !== currentCueIndex &&
        timeMs >= currentCue.endMs - 35 &&
        timeMs <= currentCue.endMs + 180) {
        video.pause();
        pausedCueIndex = currentCueIndex;
      }
      const nextIndex = parser.cueIndexAtTime(displayCues, timeMs);
      if (nextIndex !== currentCueIndex) {
        currentCueIndex = nextIndex;
        renderCurrentCue();
        rendered = true;
      }
    }
    if (overlayChanged && !rendered) {
      renderCurrentCue();
    }
    if (!disposed) {
      animationFrame = window.requestAnimationFrame(tick);
    }
  }

  function editableTarget(event) {
    return event.composedPath().some((target) => {
      const tag = String(target?.tagName || "").toLocaleLowerCase();
      return ["input", "textarea", "select"].includes(tag) ||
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
    const video = blocked ? null : currentVideo();
    const liveIndex = !blocked && video && displayCues.length ?
      parser.cueIndexForTimeAction(
        displayCues, video.currentTime * 1000, "current"
      ) : -1;
    if (event.ctrlKey || event.metaKey) {
      if (key === "c" && !event.shiftKey && liveIndex >= 0) {
        copyPhrase(liveIndex, "both");
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (blocked && ["a", "s", "d", "r"].includes(key)) {
      return;
    }
    const sizeDirection = key === "+" || key === "=" ? 1 : key === "-" ? -1 : 0;
    if (sizeDirection) {
      const subtitleSize = uiFactory.stepCaptionSize(
        preferences.subtitleSize, sizeDirection, "source"
      );
      if (subtitleSize !== preferences.subtitleSize) {
        applyPreferences({ subtitleSize }, true);
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (key === "q") {
      if (ccEnabled) {
        applyPreferences({ autoPause: !autoPauseEnabled }, true);
        pausedCueIndex = -1;
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (key === "r" && liveIndex >= 0) {
      togglePhrase(liveIndex);
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const action = key === "a" ? "previous" :
      key === "s" ? "current" : key === "d" ? "next" : "";
    if (!action || !video || !displayCues.length) {
      return;
    }
    const index = parser.cueIndexForTimeAction(
      displayCues,
      video.currentTime * 1000,
      action
    );
    if (index >= 0) {
      seekToCue(index, true);
      event.preventDefault();
      event.stopPropagation();
    }
  }

  window.addEventListener("keydown", onKeyDown, true);

  function inject(path, onLoad, onError) {
    const scriptNode = document.createElement("script");
    scriptNode.src = ext.runtime.getURL(path);
    scriptNode.dataset.llNonce = nonce;
    scriptNode.dataset.llInstanceId = instanceId;
    injectedScripts.add(scriptNode);
    scriptNode.addEventListener("load", () => {
      injectedScripts.delete(scriptNode);
      scriptNode.remove();
      if (!disposed) {
        onLoad?.();
      }
    }, { once: true });
    scriptNode.addEventListener("error", () => {
      injectedScripts.delete(scriptNode);
      scriptNode.remove();
      if (!disposed) {
        onError?.();
      }
    }, { once: true });
    document.documentElement.append(scriptNode);
  }

  function injectPageRuntime() {
    inject("minimal/youtube-parser.js", () => {
      inject("minimal/page.js", null, () =>
        ui.setStatus("error", "idle", "PAGE_SCRIPT_UNAVAILABLE"));
    }, () => ui.setStatus("error", "idle", "PARSER_UNAVAILABLE"));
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
    sendCommand({ dispose: true }, true);
    disposed = true;
    pageRuntimeReady = false;
    window.cancelAnimationFrame(animationFrame);
    animationFrame = 0;
    window.removeEventListener("message", onPageMessage);
    window.removeEventListener("keydown", onKeyDown, true);
    for (const scriptNode of injectedScripts) {
      scriptNode.remove();
    }
    injectedScripts.clear();
    uiFactory.syncNativeCaptionVisibility(document, null);
    ui.destroy();
    if (activeRuntime === watchRuntime) {
      activeRuntime = null;
    }
  }

  watchRuntime = Object.freeze({
    version: runtimeVersion,
    instanceId,
    dispose
  });
  activeRuntime = watchRuntime;
  ui.mount();
  ui.setPreferences(preferences);
  ui.setAutoPause(autoPauseEnabled, false);
  loadLocalState();
  injectPageRuntime();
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

  function disposeCoordinator() {
    if (coordinatorDisposed) {
      return;
    }
    coordinatorDisposed = true;
    if (routeTimer) {
      window.clearTimeout(routeTimer);
      routeTimer = 0;
    }
    activeRuntime?.dispose();
    document.removeEventListener("yt-navigate-start", scheduleRouteSync);
    document.removeEventListener("yt-navigate-finish", scheduleRouteSync);
    window.removeEventListener("pagehide", disposeCoordinator);
    if (window.__LINGUALAYER_MINIMAL_CONTENT_RUNTIME__?.instanceId ===
      coordinatorInstanceId) {
      delete window.__LINGUALAYER_MINIMAL_CONTENT_RUNTIME__;
    }
  }

  window.__LINGUALAYER_MINIMAL_CONTENT_RUNTIME__ = Object.freeze({
    version: runtimeVersion,
    instanceId: coordinatorInstanceId,
    dispose: disposeCoordinator
  });
  document.addEventListener("yt-navigate-start", scheduleRouteSync);
  document.addEventListener("yt-navigate-finish", scheduleRouteSync);
  window.addEventListener("pagehide", disposeCoordinator, { once: true });
  syncRoute();
})();
