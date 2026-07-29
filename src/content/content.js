(() => {
  "use strict";

  const platform = location.hostname.includes("youtube.com") ? "youtube" : "netflix";
  const channel = crypto.randomUUID();
  const PAGE_SOURCE = "lingualayer-page";
  const CONTENT_SOURCE = "lingualayer-content";

  const UI = Object.freeze({
    de: {
      subtitles: "Untertitel",
      saved: "Gespeichert",
      source: "Original",
      target: "Übersetzung",
      previous: "Zurück",
      repeat: "Wiederholen",
      next: "Weiter",
      autoPause: "Auto-Pause",
      upload: "SRT/VTT",
      savePhrase: "Satz speichern",
      noCues: "Noch keine Untertitel geladen.",
      noSaved: "Noch nichts gespeichert.",
      translate: "Übersetzen",
      saveWord: "Wort speichern",
      speak: "Vorlesen",
      close: "Schließen",
      loading: "Lädt",
      ready: "Bereit",
      disabled: "Deaktiviert",
      unavailable: "Keine stabile Untertitelspur verfügbar",
      imported: "importierte Cues",
      panel: "Panel",
      settings: "Einstellungen",
      library: "Bibliothek",
      delete: "Löschen",
      anki: "Anki",
      known: "Bekannt",
      again: "Nochmal"
    },
    en: {
      subtitles: "Subtitles",
      saved: "Saved",
      source: "Original",
      target: "Translation",
      previous: "Previous",
      repeat: "Repeat",
      next: "Next",
      autoPause: "Auto-pause",
      upload: "SRT/VTT",
      savePhrase: "Save phrase",
      noCues: "No subtitles loaded yet.",
      noSaved: "Nothing saved yet.",
      translate: "Translate",
      saveWord: "Save word",
      speak: "Speak",
      close: "Close",
      loading: "Loading",
      ready: "Ready",
      disabled: "Disabled",
      unavailable: "No stable subtitle track available",
      imported: "imported cues",
      panel: "Panel",
      settings: "Settings",
      library: "Library",
      delete: "Delete",
      anki: "Anki",
      known: "Known",
      again: "Again"
    }
  });

  const state = {
    settings: { ...LinguaLayerDefaults },
    bridgeReady: false,
    generation: 0,
    mediaId: "",
    title: "",
    tracks: [],
    sourceTrack: null,
    targetSelection: null,
    lines: [],
    translations: [],
    currentIndex: -1,
    sourceKey: "",
    targetKey: "",
    adapterState: "INITIALIZING",
    fetchStatus: "idle",
    errorCode: "",
    playerFound: false,
    activeTrackId: "",
    video: null,
    host: null,
    root: null,
    overlayOriginal: null,
    overlayTranslation: null,
    transcript: null,
    savedView: null,
    status: null,
    sourceSelect: null,
    targetSelect: null,
    panel: null,
    wordCard: null,
    toast: null,
    activeTab: "subtitles",
    autoPauseCueId: "",
    translatedCueIds: new Set(),
    hideStyle: null
  };

  function tr(key) {
    const lang = state.settings.uiLanguage === "en" ? "en" : "de";
    return UI[lang][key] || key;
  }

  function post(type, payload = {}) {
    window.postMessage({
      source: CONTENT_SOURCE,
      channel,
      type,
      payload
    }, location.origin);
  }

  function injectBridge() {
    const script = document.createElement("script");
    script.dataset.lingualayerChannel = channel;
    script.src = browser.runtime.getURL("page/page-bridge.js");
    script.onload = () => script.remove();
    (document.documentElement || document.head).append(script);
  }

  function textNode(value) {
    return document.createTextNode(String(value ?? ""));
  }

  function button(label, action, title = "") {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = label;
    element.dataset.action = action;
    if (title) element.title = title;
    return element;
  }

  function createUI() {
    if (state.host || !document.documentElement) return;

    const host = document.createElement("div");
    host.id = "lingualayer-host";
    const shadow = host.attachShadow({ mode: "open" });
    const stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = browser.runtime.getURL("content/content.css");

    const root = document.createElement("section");
    root.className = "ll-root";
    root.style.setProperty("--ll-scale", String(state.settings.fontScale || 1));

    const overlay = document.createElement("div");
    overlay.className = "ll-overlay";

    const subtitleBox = document.createElement("div");
    subtitleBox.className = "ll-subtitle-box";
    const original = document.createElement("div");
    original.className = "ll-original";
    original.lang = state.sourceTrack?.languageCode || "";
    const translation = document.createElement("div");
    translation.className = "ll-translation";
    translation.lang = state.settings.targetLanguage;
    subtitleBox.append(original, translation);

    const controls = document.createElement("div");
    controls.className = "ll-mini-controls";
    controls.append(
      button("A", "previous", tr("previous")),
      button("S", "repeat", tr("repeat")),
      button("D", "next", tr("next")),
      button("Q", "autoPause", tr("autoPause")),
      button("☰", "togglePanel", tr("panel"))
    );
    overlay.append(subtitleBox, controls);

    const panel = document.createElement("aside");
    panel.className = "ll-panel";
    panel.hidden = !state.settings.panelOpen;

    const header = document.createElement("div");
    header.className = "ll-header";
    const heading = document.createElement("strong");
    heading.textContent = "LinguaLayer";
    const status = document.createElement("span");
    status.className = "ll-status";
    const closePanel = button("×", "togglePanel", tr("close"));
    header.append(heading, status, closePanel);

    const selectors = document.createElement("div");
    selectors.className = "ll-row";
    const sourceSelect = document.createElement("select");
    sourceSelect.title = tr("source");
    sourceSelect.dataset.action = "sourceTrack";
    const targetSelect = document.createElement("select");
    targetSelect.title = tr("target");
    targetSelect.dataset.action = "targetLanguage";
    populateTargetLanguages(targetSelect);

    const uploadLabel = document.createElement("label");
    uploadLabel.className = "ll-upload";
    uploadLabel.append(textNode(tr("upload")));
    const uploadInput = document.createElement("input");
    uploadInput.type = "file";
    uploadInput.accept = ".srt,.vtt,text/vtt,application/x-subrip";
    uploadInput.dataset.action = "upload";
    uploadLabel.append(uploadInput);
    selectors.append(sourceSelect, targetSelect, uploadLabel);

    const tabs = document.createElement("div");
    tabs.className = "ll-tabs";
    const subtitleTab = button(tr("subtitles"), "tab-subtitles");
    subtitleTab.setAttribute("aria-selected", "true");
    const savedTab = button(tr("saved"), "tab-saved");
    savedTab.setAttribute("aria-selected", "false");
    tabs.append(subtitleTab, savedTab);

    const view = document.createElement("div");
    view.className = "ll-view";
    const transcript = document.createElement("div");
    const saved = document.createElement("div");
    saved.hidden = true;
    view.append(transcript, saved);

    const footer = document.createElement("div");
    footer.className = "ll-footer";
    footer.append(
      button(tr("savePhrase"), "savePhrase"),
      button(tr("library"), "openLibrary"),
      button(tr("settings"), "openSettings")
    );

    panel.append(header, selectors, tabs, view, footer);

    const wordCard = document.createElement("section");
    wordCard.className = "ll-word-card";
    wordCard.hidden = true;

    const toast = document.createElement("div");
    toast.className = "ll-toast";
    toast.hidden = true;

    root.append(overlay, panel, wordCard, toast);
    shadow.append(stylesheet, root);
    document.documentElement.append(host);

    state.host = host;
    state.root = root;
    state.overlayOriginal = original;
    state.overlayTranslation = translation;
    state.transcript = transcript;
    state.savedView = saved;
    state.status = status;
    state.sourceSelect = sourceSelect;
    state.targetSelect = targetSelect;
    state.panel = panel;
    state.wordCard = wordCard;
    state.toast = toast;

    shadow.addEventListener("click", onClick);
    shadow.addEventListener("change", onChange);
    renderAll();
  }

  function populateTargetLanguages(select) {
    const languages = [
      ["de", "Deutsch"], ["en", "English"], ["fr", "Français"],
      ["es", "Español"], ["it", "Italiano"], ["pt", "Português"],
      ["nl", "Nederlands"], ["pl", "Polski"], ["ru", "Русский"],
      ["tr", "Türkçe"], ["ar", "العربية"], ["ja", "日本語"],
      ["ko", "한국어"], ["zh-CN", "中文"]
    ];
    select.replaceChildren();
    for (const [code, label] of languages) {
      const option = document.createElement("option");
      option.value = code;
      option.textContent = `${label} (${code})`;
      select.append(option);
    }
    select.value = state.settings.targetLanguage;
  }

  function updateHideNativeCaptions() {
    state.hideStyle?.remove();
    state.hideStyle = null;
    if (!state.settings.hideNativeCaptions || !state.settings.enabled) return;
    const style = document.createElement("style");
    style.id = "lingualayer-hide-native";
    style.textContent = platform === "youtube"
      ? ".ytp-caption-window-container{display:none!important}"
      : ".player-timedtext,.player-timedtext-text-container{display:none!important}";
    document.documentElement.append(style);
    state.hideStyle = style;
  }

  function onClick(event) {
    const wordElement = event.target.closest("[data-word]");
    if (wordElement) {
      openWordCard(wordElement.dataset.word);
      return;
    }

    const cueElement = event.target.closest("[data-cue-index]");
    if (cueElement) {
      seekToCue(Number(cueElement.dataset.cueIndex));
      return;
    }

    const actionElement = event.target.closest("[data-action]");
    if (!actionElement) return;
    const action = actionElement.dataset.action;
    if (action === "previous") navigate("previous");
    if (action === "repeat") navigate("repeat");
    if (action === "next") navigate("next");
    if (action === "autoPause") toggleAutoPause();
    if (action === "togglePanel") togglePanel();
    if (action === "tab-subtitles") setTab("subtitles");
    if (action === "tab-saved") setTab("saved");
    if (action === "savePhrase") saveCurrentPhrase();
    if (action === "openLibrary") browser.runtime.sendMessage({ type: "openLibrary" });
    if (action === "openSettings") browser.runtime.openOptionsPage();
    if (action === "closeWordCard") state.wordCard.hidden = true;
    if (action === "translateWord") translateWord(actionElement.dataset.word);
    if (action === "speakWord") speak(actionElement.dataset.word);
    if (action === "saveWord") saveWord(actionElement.dataset.word, actionElement.dataset.translation || "");
    if (action === "deleteItem") deleteItem(actionElement.dataset.id);
    if (action === "reviewAgain") reviewItem(actionElement.dataset.id, 1);
    if (action === "reviewKnown") reviewItem(actionElement.dataset.id, 5);
    if (action === "ankiItem") sendItemToAnki(actionElement.dataset.id);

  }

  function onChange(event) {
    if (event.target.dataset.action === "sourceTrack") {
      const track = state.tracks.find((candidate) => candidate.trackId === event.target.value);
      if (track) loadSourceTrack(track);
    }
    if (event.target.dataset.action === "targetLanguage") {
      saveSettings({ targetLanguage: event.target.value }).then(() => {
        state.translations = new Array(state.lines.length).fill("");
        state.translatedCueIds.clear();
        loadTargetTrack();
        renderAll();
      });
    }
    if (event.target.dataset.action === "upload") importSubtitleFile(event.target);
  }

  function setTab(tab) {
    state.activeTab = tab;
    state.transcript.hidden = tab !== "subtitles";
    state.savedView.hidden = tab !== "saved";
    const shadow = state.host.shadowRoot;
    shadow.querySelector('[data-action="tab-subtitles"]')
      .setAttribute("aria-selected", String(tab === "subtitles"));
    shadow.querySelector('[data-action="tab-saved"]')
      .setAttribute("aria-selected", String(tab === "saved"));
    if (tab === "saved") renderSavedItems();
  }

  function togglePanel() {
    state.panel.hidden = !state.panel.hidden;
    saveSettings({ panelOpen: !state.panel.hidden });
  }

  async function saveSettings(patch) {
    state.settings = {
      ...state.settings,
      ...patch
    };
    await browser.runtime.sendMessage({
      type: "saveSettings",
      settings: state.settings
    });
    updateHideNativeCaptions();
  }

  function toggleAutoPause() {
    saveSettings({ autoPause: !state.settings.autoPause });
    showToast(`${tr("autoPause")}: ${state.settings.autoPause ? "ON" : "OFF"}`);
  }

  function renderStatus() {
    if (!state.status) return;
    const cueCount = state.lines.length;
    if (!state.settings.enabled) {
      state.status.textContent = tr("disabled");
      return;
    }
    if (state.errorCode) {
      state.status.textContent = `${tr("unavailable")} · ${state.errorCode}`;
      return;
    }
    if (cueCount) {
      state.status.textContent = `${tr("ready")} · ${cueCount} cues`;
      return;
    }
    state.status.textContent = `${tr("loading")} · ${state.adapterState}`;
  }

  function renderWords(element, text, language = "") {
    element.replaceChildren();
    for (const token of LinguaLayerProduct.tokenize(text, language)) {
      if (!token.isWord) {
        element.append(textNode(token.surface));
        continue;
      }
      const word = document.createElement("button");
      word.type = "button";
      word.className = "ll-word";
      word.dataset.word = token.surface;
      word.textContent = token.surface;
      element.append(word);
    }
  }

  function renderCurrentCue() {
    const cue = state.lines[state.currentIndex];
    if (!cue || !state.settings.enabled) {
      state.overlayOriginal.replaceChildren();
      state.overlayTranslation.textContent = "";
      return;
    }
    renderWords(state.overlayOriginal, cue.originalText, cue.sourceLanguage);
    state.overlayTranslation.textContent = state.settings.showTranslation
      ? state.translations[state.currentIndex] || ""
      : "";
  }

  function renderTranscript() {
    if (!state.transcript) return;
    state.transcript.replaceChildren();
    if (!state.lines.length) {
      const empty = document.createElement("div");
      empty.className = "ll-empty";
      empty.textContent = tr("noCues");
      state.transcript.append(empty);
      return;
    }
    const fragment = document.createDocumentFragment();
    state.lines.forEach((cue, index) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "ll-cue";
      if (index === state.currentIndex) item.classList.add("active");
      item.dataset.cueIndex = String(index);

      const time = document.createElement("span");
      time.className = "ll-time";
      time.textContent = LinguaLayerCore.formatTimestamp(cue.startMs).slice(0, 8);
      const original = document.createElement("span");
      original.textContent = cue.originalText;
      const translation = document.createElement("span");
      translation.className = "ll-cue-translation";
      translation.textContent = state.translations[index] || "";
      item.append(time, document.createElement("br"), original, translation);
      fragment.append(item);
    });
    state.transcript.append(fragment);
  }

  function renderTrackSelectors() {
    if (!state.sourceSelect || !state.targetSelect) return;
    const selectedId = state.sourceTrack?.trackId || "";
    state.sourceSelect.replaceChildren();
    for (const track of state.tracks) {
      const option = document.createElement("option");
      option.value = track.trackId;
      option.textContent = `${track.name} · ${track.kind}`;
      state.sourceSelect.append(option);
    }
    state.sourceSelect.value = selectedId;
    state.targetSelect.value = state.settings.targetLanguage;
  }

  function renderAll() {
    if (!state.root) return;
    renderStatus();
    renderTrackSelectors();
    renderCurrentCue();
    renderTranscript();
  }

  function showToast(message, duration = 2600) {
    if (!state.toast) return;
    state.toast.textContent = message;
    state.toast.hidden = false;
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => {
      if (state.toast) state.toast.hidden = true;
    }, duration);
  }

  function handleMetadata(payload) {
    const mediaId = platform === "youtube"
      ? String(payload.videoId || "")
      : String(payload.mediaId || "");

    state.bridgeReady = true;
    state.adapterState = String(payload.adapterState || "");
    state.playerFound = payload.playerFound === true;
    state.activeTrackId = String(payload.activeTrackId || "");
    state.title = String(payload.title || document.title);
    state.tracks = Array.isArray(payload.tracks) ? payload.tracks : [];

    if (payload.generation !== state.generation || mediaId !== state.mediaId) {
      resetMedia(payload.generation, mediaId);
    }

    if (!state.tracks.length) {
      renderAll();
      return;
    }

    const retained = state.sourceTrack
      ? state.tracks.find((track) => track.trackId === state.sourceTrack.trackId)
      : null;
    const source = retained || (platform === "youtube"
      ? LinguaLayerYouTube.chooseSourceTrack(
          state.tracks,
          state.settings.sourceLanguage,
          state.activeTrackId
        )
      : LinguaLayerNetflix.chooseSourceTrack(
          state.tracks,
          state.settings.sourceLanguage
        ));

    if (source && state.sourceKey !== `${state.generation}:${source.trackId}`) {
      loadSourceTrack(source);
    } else {
      renderAll();
    }
  }

  function resetMedia(generation, mediaId) {
    post("cancel-track", {});
    state.generation = Number(generation) || 0;
    state.mediaId = mediaId;
    state.sourceTrack = null;
    state.targetSelection = null;
    state.lines = [];
    state.translations = [];
    state.currentIndex = -1;
    state.sourceKey = "";
    state.targetKey = "";
    state.fetchStatus = "idle";
    state.errorCode = "";
    state.translatedCueIds.clear();
    state.autoPauseCueId = "";
    renderAll();
  }

  function loadSourceTrack(track) {
    state.sourceTrack = track;
    state.sourceKey = `${state.generation}:${track.trackId}`;
    state.targetKey = "";
    state.lines = [];
    state.translations = [];
    state.currentIndex = -1;
    state.errorCode = "";
    state.fetchStatus = "fetching";
    const type = platform === "youtube" ? "fetch-youtube-track" : "fetch-netflix-track";
    post(type, {
      role: "source",
      generation: state.generation,
      videoId: platform === "youtube" ? state.mediaId : undefined,
      mediaId: platform === "netflix" ? state.mediaId : undefined,
      trackId: track.trackId,
      targetLanguage: ""
    });
    renderAll();
  }

  function loadTargetTrack() {
    if (!state.sourceTrack || !state.lines.length || !state.settings.showTranslation) return;

    const selection = platform === "youtube"
      ? LinguaLayerYouTube.chooseTargetTrack(
          state.tracks,
          state.settings.targetLanguage,
          state.sourceTrack
        )
      : {
          mode: "human",
          track: LinguaLayerNetflix.chooseTargetTrack(
            state.tracks,
            state.settings.targetLanguage,
            state.sourceTrack
          ),
          targetLanguage: ""
        };

    if (!selection.track) {
      state.targetSelection = { mode: "provider", track: null };
      translateActiveCue();
      return;
    }

    state.targetSelection = selection;
    state.targetKey = `${state.generation}:${selection.track.trackId}:${selection.targetLanguage || ""}`;
    const type = platform === "youtube" ? "fetch-youtube-track" : "fetch-netflix-track";
    post(type, {
      role: "target",
      generation: state.generation,
      videoId: platform === "youtube" ? state.mediaId : undefined,
      mediaId: platform === "netflix" ? state.mediaId : undefined,
      trackId: selection.track.trackId,
      targetLanguage: selection.targetLanguage || ""
    });
  }

  function handleTrackBody(payload) {
    if (payload.generation !== state.generation || typeof payload.body !== "string") return;
    const descriptor = state.tracks.find((track) => track.trackId === payload.trackId);
    if (!descriptor) return;

    const parsed = platform === "youtube"
      ? LinguaLayerYouTube.parseJson3(payload.body, descriptor)
      : LinguaLayerNetflix.parseVtt(payload.body, descriptor);

    if (!parsed.ok) {
      state.errorCode = parsed.error;
      renderAll();
      return;
    }

    if (payload.role === "target") {
      const aligned = LinguaLayerCore.alignCues(state.lines, parsed.track.cues);
      state.translations = aligned;
      state.errorCode = "";
      renderAll();
      return;
    }

    state.lines = parsed.track.cues.slice();
    state.translations = new Array(state.lines.length).fill("");
    state.sourceTrack = parsed.track;
    state.fetchStatus = "success";
    state.errorCode = "";
    state.currentIndex = -1;
    renderAll();
    loadTargetTrack();
  }

  function handleTrackError(payload) {
    if (payload.generation !== state.generation) return;
    if (payload.role === "target") {
      state.targetSelection = { mode: "provider", track: null };
      translateActiveCue();
      return;
    }
    state.errorCode = String(payload.errorCode || "fetch-failed").slice(0, 80);
    state.fetchStatus = "failed";
    renderAll();
  }

  function seekToCue(index) {
    const cue = state.lines[index];
    const video = findVideo();
    if (!cue || !video) return;
    video.currentTime = cue.startMs / 1000;
    state.currentIndex = index;
    state.autoPauseCueId = "";
    renderCurrentCue();
    renderTranscript();
    if (video.paused) video.play().catch(() => {});
  }

  function navigate(command) {
    if (!state.lines.length) return;
    const current = Math.max(0, state.currentIndex);
    const target = command === "previous"
      ? Math.max(0, current - 1)
      : command === "next"
        ? Math.min(state.lines.length - 1, current + 1)
        : current;
    seekToCue(target);
  }

  function findVideo() {
    const candidates = [...document.querySelectorAll("video")];
    state.video = candidates.find((video) =>
      video.offsetWidth > 250 &&
      video.offsetHeight > 140
    ) || candidates[0] || null;
    return state.video;
  }

  function syncPlayback() {
    const video = findVideo();
    if (!video || !state.lines.length) return;
    const timeMs = video.currentTime * 1000;
    const index = LinguaLayerCore.cueIndexAt(state.lines, timeMs);

    if (index !== state.currentIndex) {
      state.currentIndex = index;
      state.autoPauseCueId = "";
      renderCurrentCue();
      renderTranscript();
      translateActiveCue();
    }

    const cue = state.lines[index];
    if (state.settings.autoPause &&
        cue &&
        !video.paused &&
        timeMs >= cue.endMs - 90 &&
        state.autoPauseCueId !== cue.id) {
      state.autoPauseCueId = cue.id;
      video.pause();
    }
  }

  async function translateActiveCue() {
    const cue = state.lines[state.currentIndex];
    if (!cue ||
        !state.settings.showTranslation ||
        state.translations[state.currentIndex] ||
        state.translatedCueIds.has(cue.id)) return;

    state.translatedCueIds.add(cue.id);
    const result = await browser.runtime.sendMessage({
      type: "translate",
      text: cue.originalText,
      sourceLang: cue.sourceLanguage || "auto",
      targetLang: state.settings.targetLanguage
    });
    if (result?.ok) {
      state.translations[state.currentIndex] = result.translation;
      renderCurrentCue();
      renderTranscript();
    }
  }

  function openWordCard(word) {
    const cue = state.lines[state.currentIndex];
    if (!word || !cue) return;
    state.wordCard.replaceChildren();

    const heading = document.createElement("strong");
    heading.textContent = word;
    const context = document.createElement("p");
    context.textContent = cue.originalText;
    const translation = document.createElement("p");
    translation.textContent = "";
    translation.dataset.role = "wordTranslation";

    const actions = document.createElement("div");
    actions.className = "ll-card-actions";
    const translateButton = button(tr("translate"), "translateWord");
    translateButton.dataset.word = word;
    const speakButton = button(tr("speak"), "speakWord");
    speakButton.dataset.word = word;
    const saveButton = button(tr("saveWord"), "saveWord");
    saveButton.dataset.word = word;
    const closeButton = button(tr("close"), "closeWordCard");
    actions.append(translateButton, speakButton, saveButton, closeButton);

    state.wordCard.append(heading, context, translation, actions);
    state.wordCard.hidden = false;
  }

  async function translateWord(word) {
    const cue = state.lines[state.currentIndex];
    const result = await browser.runtime.sendMessage({
      type: "translate",
      text: word,
      sourceLang: cue?.sourceLanguage || "auto",
      targetLang: state.settings.targetLanguage
    });
    const translation = state.wordCard.querySelector('[data-role="wordTranslation"]');
    translation.textContent = result?.ok ? result.translation : result?.error || "—";
    const saveButton = state.wordCard.querySelector('[data-action="saveWord"]');
    saveButton.dataset.translation = result?.ok ? result.translation : "";
  }

  function speak(text) {
    if (!("speechSynthesis" in window)) return;
    speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = state.sourceTrack?.languageCode || "";
    speechSynthesis.speak(utterance);
  }

  async function saveWord(word, translation) {
    const cue = state.lines[state.currentIndex];
    const result = await browser.runtime.sendMessage({
      type: "saveItem",
      item: {
        type: "word",
        content: word,
        translation,
        context: cue?.originalText || "",
        language: cue?.sourceLanguage || "und",
        targetLanguage: state.settings.targetLanguage,
        platform,
        mediaId: state.mediaId,
        mediaTitle: state.title,
        mediaUrl: location.href,
        startMs: cue?.startMs || 0
      }
    });
    showToast(result?.ok ? "✓" : result?.error || "Error");
  }

  async function saveCurrentPhrase() {
    const cue = state.lines[state.currentIndex];
    if (!cue) return;
    const result = await browser.runtime.sendMessage({
      type: "saveItem",
      item: {
        type: "phrase",
        content: cue.originalText,
        translation: state.translations[state.currentIndex] || "",
        context: cue.originalText,
        language: cue.sourceLanguage,
        targetLanguage: state.settings.targetLanguage,
        platform,
        mediaId: state.mediaId,
        mediaTitle: state.title,
        mediaUrl: location.href,
        startMs: cue.startMs
      }
    });
    showToast(result?.ok ? "✓" : result?.error || "Error");
  }

  async function renderSavedItems() {
    state.savedView.replaceChildren();
    const result = await browser.runtime.sendMessage({ type: "listItems" });
    const items = result?.ok ? result.items : [];
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "ll-empty";
      empty.textContent = tr("noSaved");
      state.savedView.append(empty);
      return;
    }

    for (const item of items.sort((a, b) => b.updatedAt - a.updatedAt)) {
      const row = document.createElement("article");
      row.className = "ll-saved-item";
      const title = document.createElement("strong");
      title.textContent = item.content;
      const translation = document.createElement("div");
      translation.textContent = item.translation || "";
      const details = document.createElement("small");
      details.textContent = `${item.type} · ${item.language} · ${new Date(item.createdAt).toLocaleDateString()}`;

      const actions = document.createElement("div");
      actions.className = "ll-saved-actions";
      const again = button(tr("again"), "reviewAgain");
      again.dataset.id = item.id;
      const known = button(tr("known"), "reviewKnown");
      known.dataset.id = item.id;
      const anki = button(tr("anki"), "ankiItem");
      anki.dataset.id = item.id;
      const remove = button(tr("delete"), "deleteItem");
      remove.dataset.id = item.id;
      actions.append(again, known, anki, remove);
      row.append(title, translation, details, actions);
      state.savedView.append(row);
    }
  }

  async function deleteItem(id) {
    await browser.runtime.sendMessage({ type: "deleteItem", id });
    renderSavedItems();
  }

  async function reviewItem(id, grade) {
    await browser.runtime.sendMessage({ type: "reviewItem", id, grade });
    renderSavedItems();
  }

  async function sendItemToAnki(id) {
    const result = await browser.runtime.sendMessage({ type: "listItems" });
    const item = result?.items?.find((candidate) => candidate.id === id);
    if (!item) return;
    const response = await browser.runtime.sendMessage({
      type: "ankiAdd",
      item,
      deckName: state.settings.ankiDeck
    });
    if (response?.error === "anki-permission-required") {
      const granted = await browser.permissions.request({
        origins: ["http://127.0.0.1:8765/*"]
      });
      if (granted) return sendItemToAnki(id);
    }
    showToast(response?.ok ? "Anki ✓" : response?.error || "Anki error");
  }

  async function importSubtitleFile(input) {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    if (file.size <= 0 || file.size > 10 * 1024 * 1024 || !/\.(srt|vtt)$/i.test(file.name)) {
      showToast("Only SRT/VTT up to 10 MB");
      return;
    }
    const parsed = LinguaLayerCore.parseSubtitle(await file.text());
    if (!parsed.cues.length) {
      showToast("No valid cues");
      return;
    }
    state.generation += 1;
    state.mediaId = `upload:${file.name}`;
    state.sourceTrack = {
      trackId: state.mediaId,
      languageCode: state.settings.sourceLanguage === "auto" ? "und" : state.settings.sourceLanguage,
      name: file.name,
      kind: "uploaded"
    };
    state.lines = parsed.cues.map((cue, index) => Object.freeze({
      id: `upload:${index}:${Math.round(cue.start * 1000)}`,
      platform: "upload",
      mediaId: state.mediaId,
      trackId: state.mediaId,
      subtitleIndex: index,
      startMs: Math.round(cue.start * 1000),
      endMs: Math.round(cue.end * 1000),
      originalText: cue.text,
      sourceLanguage: state.sourceTrack.languageCode
    }));
    state.translations = new Array(state.lines.length).fill("");
    state.currentIndex = -1;
    state.errorCode = "";
    state.adapterState = "UPLOADED";
    renderAll();
    showToast(`${state.lines.length} ${tr("imported")}`);
  }

  function onWindowMessage(event) {
    if (event.source !== window ||
        event.origin !== location.origin ||
        event.data?.source !== PAGE_SOURCE ||
        event.data?.channel !== channel) return;

    const { type, payload = {} } = event.data;
    if (type === "bridge-ready") state.bridgeReady = true;
    if (type === "youtube-metadata" || type === "netflix-metadata") handleMetadata(payload);
    if (type === "track-status") {
      state.fetchStatus = String(payload.fetchStatus || "fetching");
      renderStatus();
    }
    if (type === "track-body") handleTrackBody(payload);
    if (type === "track-error") handleTrackError(payload);
  }

  function onKeyDown(event) {
    if (!state.settings.enabled) return;
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        event.target instanceof HTMLSelectElement ||
        event.target?.isContentEditable) return;

    const key = event.key.toLowerCase();
    if (!["a", "s", "d", "q"].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === "a") navigate("previous");
    if (key === "s") navigate("repeat");
    if (key === "d") navigate("next");
    if (key === "q") toggleAutoPause();
  }

  browser.runtime.onMessage.addListener((message) => {
    if (message?.type === "getPageStatus") {
      return Promise.resolve({
        ok: true,
        platform,
        status: state.adapterState,
        lines: state.lines.length,
        currentIndex: state.currentIndex,
        selectedTrackIndex: state.sourceTrack
          ? state.tracks.findIndex((track) => track.trackId === state.sourceTrack.trackId)
          : -1,
        tracks: state.tracks,
        youtubeDebug: platform === "youtube" ? {
          playerFound: state.playerFound,
          videoIdMatch: Boolean(state.mediaId),
          adapterState: state.adapterState,
          trackCount: state.tracks.length,
          activeTrackId: state.activeTrackId.slice(0, 24),
          selectedTrackId: String(state.sourceTrack?.trackId || "").slice(0, 24),
          fetchStatus: state.fetchStatus,
          cueCount: state.lines.length,
          errorCode: state.errorCode
        } : null
      });
    }
    return undefined;
  });

  browser.storage.onChanged.addListener(async (changes, area) => {
    if (area !== "local" || !changes.settings) return;
    state.settings = { ...LinguaLayerDefaults, ...(changes.settings.newValue || {}) };
    updateHideNativeCaptions();
    if (state.root) {
      state.root.style.setProperty("--ll-scale", String(state.settings.fontScale || 1));
      state.panel.hidden = !state.settings.panelOpen;
      populateTargetLanguages(state.targetSelect);
      renderAll();
    }
  });

  async function initialize() {
    state.settings = {
      ...LinguaLayerDefaults,
      ...(await browser.runtime.sendMessage({ type: "getSettings" }))
    };
    injectBridge();
    const ready = () => {
      createUI();
      updateHideNativeCaptions();
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", ready, { once: true });
    } else {
      ready();
    }
    window.addEventListener("message", onWindowMessage);
    window.addEventListener("keydown", onKeyDown, true);
    setInterval(syncPlayback, 100);
  }

  initialize().catch((error) => {
    console.error("LinguaLayer initialization failed", error);
  });
})();
