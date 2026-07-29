(function () {
  "use strict";

  if (window.__LINGUALAYER_CONTENT__) {
    return;
  }
  window.__LINGUALAYER_CONTENT__ = true;

  const ext = globalThis.browser || globalThis.chrome;
  const core = globalThis.LLCore;
  const parsers = globalThis.LLParsers;
  const storage = globalThis.LLStorage;
  const docking = globalThis.LLDocking;
  const channel = Array.from(crypto.getRandomValues(new Uint8Array(16)),
    (byte) => byte.toString(16).padStart(2, "0")).join("");
  const bridge = document.createElement("span");
  bridge.dataset.llBridge = channel;
  bridge.hidden = true;
  bridge.setAttribute("aria-hidden", "true");
  const requestEvent = `ll-request-${channel}`;
  const responseEvent = `ll-response-${channel}`;
  let debug = core.initialDebug();
  let tracks = [];
  let sourceTrack = null;
  let sourceCueTrackId = "";
  let sourceCues = [];
  let targetTrack = null;
  let targetCues = [];
  let alignedTranslations = [];
  let selectedTrackId = "";
  let targetLanguage = "de";
  let sourceLanguage = "";
  let activeSourceCue = null;
  let activeTranslation = null;
  let activeIndex = -1;
  let panelOpen = true;
  let currentTab = "subtitles";
  let lastSnapshotKey = "";
  let fetchSequence = 0;
  let renderScheduled = false;
  let words = [];
  let uploadedCues = [];
  let youtubeCcEnabled = true;
  let extensionEnabled = true;
  let mediaSuppressed = false;
  let currentSite = location.hostname.endsWith("netflix.com") ? "netflix" : "youtube";
  let onlineTranslation = true;
  let autoPauseEnabled = false;
  let autoPauseState = { armedCueId: "", pausedCueId: "" };
  const cueCache = new Map();
  let captionContextId = "";
  let pendingTrackLoad = false;
  let lastDockSignature = "";
  const pending = new Map();

  function appendWhenReady(node) {
    if (document.documentElement) {
      document.documentElement.append(node);
    } else {
      document.addEventListener("DOMContentLoaded", () =>
        document.documentElement.append(node), { once: true });
    }
  }
  appendWhenReady(bridge);

  const host = document.createElement("div");
  host.id = "lingualayer-root";
  const shadow = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = `
    :host { all: initial; color-scheme: light dark; }
    * { box-sizing: border-box; }
    button, select, input { font: inherit; }
    .ll-shell { --bg:#11151d; --panel:#1b2230; --text:#f7f9fc; --muted:#aeb8ca;
      --accent:#7c9cff; --border:#344054; font:14px/1.4 system-ui,sans-serif; color:var(--text); }
    .ll-shell.light { --bg:#fff; --panel:#f7f8fb; --text:#172033; --muted:#5e6a7f;
      --accent:#315dcc; --border:#ccd3df; }
    .ll-toggle { position:fixed; z-index:2147483646; right:14px; top:66px; border:1px solid var(--border);
      border-radius:999px; padding:8px 12px; background:var(--bg); color:var(--text); cursor:pointer;
      box-shadow:0 4px 20px #0005; }
    .ll-panel { position:fixed; z-index:2147483645; top:56px; right:0;
      width:var(--lingualayer-panel-width,clamp(360px,30vw,430px));
      height:calc(100vh - 56px); display:flex;
      flex-direction:column; overflow:hidden; background:var(--bg);
      border-left:1px solid var(--border); box-shadow:-8px 0 28px #0005; }
    .ll-hidden { display:none !important; }
    .ll-head,.ll-controls,.ll-tabs,.ll-foot { display:flex; gap:8px; align-items:center; padding:10px; }
    .ll-head { padding:0 8px; border-bottom:1px solid var(--border); }
    .ll-brand { font-weight:750; letter-spacing:.2px; }
    .ll-state { font-size:12px; color:var(--muted); }
    .ll-controls { flex-wrap:wrap; border-bottom:1px solid var(--border); }
    .ll-controls select,.ll-controls button,.ll-action { min-height:34px; border:1px solid var(--border);
      border-radius:8px; background:var(--panel); color:var(--text); padding:5px 8px; }
    .ll-tabs { flex:1; padding:0; }
    .ll-tabs button { flex:1; border:0; border-bottom:2px solid transparent; padding:14px 4px;
      background:transparent; color:var(--muted); cursor:pointer; }
    .ll-tabs button[aria-selected=true] { color:var(--text); border-color:var(--accent); }
    .ll-body { overflow:auto; flex:1; padding:8px; scrollbar-gutter:stable; }
    .ll-cue { display:block; width:100%; text-align:left; padding:9px; margin:2px 0; border:0;
      border-radius:8px; background:transparent; color:var(--text); cursor:pointer; }
    .ll-cue:hover { background:var(--panel); }
    .ll-cue.active { background:#6d4aff33; border-left:3px solid #9b7cff; }
    .ll-translation { display:block; margin-top:5px; color:var(--muted); font-size:12px; }
    .ll-time { display:block; font-size:11px; color:var(--muted); }
    .ll-word { display:inline; border:0; background:transparent; color:inherit; padding:0 1px;
      cursor:pointer; border-bottom:1px dotted var(--muted); }
    .ll-word:hover,.ll-word:focus { color:var(--accent); }
    .ll-overlay { position:fixed; z-index:2147483644;
      left:calc(var(--ll-player-left, 0px) + var(--ll-player-width, 100vw) / 2);
      top:calc(var(--ll-player-top, 0px) + var(--ll-player-height, 100vh) - 132px);
      transform:translateX(-50%);
      max-width:min(900px,86vw); text-align:center; padding:9px 14px; border-radius:10px;
      background:#080a0ed9; color:#fff; font:600 clamp(18px,2.4vw,32px)/1.35 system-ui,sans-serif;
      text-shadow:0 1px 2px #000; pointer-events:auto; }
    .ll-overlay .ll-word { color:#fff; }
    .ll-overlay-original { display:block; }
    .ll-overlay-translation { display:block; margin-top:5px; font-size:.68em; font-weight:500; color:#ddd; }
    .ll-ap { position:fixed; z-index:2147483646;
      left:calc(var(--ll-player-left, 0px) + 18px);
      top:calc(var(--ll-player-top, 0px) + var(--ll-player-height, 100vh) - 96px);
      border:1px solid #ffffff66;
      border-radius:7px; padding:7px 10px; background:#080a0ed9; color:#fff; cursor:pointer; }
    .ll-ap[aria-pressed=true] { background:#6d4aff; }
    .ll-empty { color:var(--muted); padding:18px 10px; }
    .ll-card { padding:10px; background:var(--panel); border-radius:9px; margin-bottom:8px; }
    .ll-card strong { font-size:17px; }
    .ll-row { display:flex; gap:6px; margin-top:8px; flex-wrap:wrap; }
    .ll-debug { font:11px/1.45 ui-monospace,monospace; white-space:pre-wrap; color:var(--muted);
      border-top:1px solid var(--border); padding:8px; max-height:130px; overflow:auto; }
    .ll-file { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0,0,0,0); }
    :focus-visible { outline:3px solid var(--accent); outline-offset:2px; }
    @media (prefers-reduced-motion:reduce) { * { scroll-behavior:auto !important; } }
    @media (max-width:900px) {
      .ll-panel { top:auto; bottom:0; width:100vw; height:min(58vh,560px); border-left:0;
        border-top:1px solid var(--border); }
      .ll-overlay { left:50%; top:auto; bottom:16px; }
      .ll-ap { top:auto; bottom:calc(min(58vh,560px) + 14px); }
    }
  `;
  shadow.append(style);
  appendWhenReady(host);

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (text !== undefined) {
      node.textContent = text;
    }
    return node;
  }

  const shell = element("div", "ll-shell");
  const toggle = element("button", "ll-toggle", "LinguaLayer");
  toggle.type = "button";
  toggle.setAttribute("aria-label", "LinguaLayer panel");
  const panel = element("aside", "ll-panel");
  panel.setAttribute("aria-label", "LinguaLayer");
  const overlay = element("div", "ll-overlay ll-hidden");
  overlay.setAttribute("role", "status");
  overlay.setAttribute("aria-live", "polite");
  const apButton = element("button", "ll-ap", "AP");
  apButton.type = "button";
  apButton.setAttribute("aria-label", "Auto-Pause");
  apButton.setAttribute("aria-pressed", "false");
  const header = element("header", "ll-head");
  const brandWrap = element("div");
  brandWrap.append(element("div", "ll-brand", "LinguaLayer"));
  const stateLabel = element("div", "ll-state", "Startet …");
  brandWrap.append(stateLabel);
  const close = element("button", "ll-action", "×");
  close.type = "button";
  close.setAttribute("aria-label", "Panel einklappen");
  header.append(brandWrap, close);
  const controls = element("div", "ll-controls");
  const trackSelect = element("select");
  trackSelect.setAttribute("aria-label", "Untertitelspur");
  const languageSelect = element("select");
  languageSelect.setAttribute("aria-label", "Zielsprache");
  [["de", "Deutsch"], ["en", "English"], ["es", "Español"], ["fr", "Français"],
    ["it", "Italiano"], ["ja", "日本語"]].forEach(([value, label]) => {
    const option = element("option", "", label);
    option.value = value;
    languageSelect.append(option);
  });
  languageSelect.value = targetLanguage;
  const theme = element("button", "", "◐");
  theme.type = "button";
  theme.title = "Dark/Light";
  const settingsButton = element("button", "ll-action", "⚙");
  settingsButton.type = "button";
  settingsButton.setAttribute("aria-label", "Einstellungen");
  const uploadLabel = element("label", "ll-action", "SRT/VTT");
  const upload = element("input", "ll-file");
  upload.type = "file";
  upload.accept = ".srt,.vtt,text/vtt,application/x-subrip";
  uploadLabel.append(upload);
  controls.append(trackSelect, languageSelect, uploadLabel, theme);
  const tabs = element("nav", "ll-tabs");
  const tabNames = [["subtitles", "Untertitel"], ["words", "Wörter"], ["saved", "Gespeichert"]];
  for (const [id, label] of tabNames) {
    const button = element("button", "", label);
    button.type = "button";
    button.dataset.tab = id;
    button.setAttribute("aria-selected", String(id === currentTab));
    tabs.append(button);
  }
  const body = element("main", "ll-body");
  const footer = element("footer", "ll-foot");
  const exportButton = element("button", "ll-action", "⇩");
  exportButton.setAttribute("aria-label", "Export");
  const exportFormat = element("select");
  exportFormat.setAttribute("aria-label", "Exportformat");
  [["json", "JSON"], ["csv", "CSV"], ["tsv", "TSV"], ["srt", "SRT"],
    ["vtt", "WebVTT"]].forEach(([value, label]) => {
    const option = element("option", "", label);
    option.value = value;
    exportFormat.append(option);
  });
  const ankiButton = element("button", "ll-action", "Anki");
  const restoreLabel = element("label", "ll-action", "Restore");
  const restoreInput = element("input", "ll-file");
  restoreInput.type = "file";
  restoreInput.accept = ".json,application/json";
  restoreLabel.append(restoreInput);
  const debugButton = element("button", "ll-action", "Diagnose");
  footer.append(exportFormat, exportButton, ankiButton, restoreLabel, debugButton);
  const debugView = element("div", "ll-debug ll-hidden");
  header.replaceChildren(tabs, settingsButton, exportButton, close);
  controls.prepend(stateLabel);
  footer.replaceChildren(exportFormat, theme, ankiButton, restoreLabel, debugButton);
  panel.append(header, controls, body, footer, debugView);
  shell.append(toggle, panel, overlay, apButton);
  shadow.append(shell);

  function setDebug(patch) {
    debug = core.safeDebugPatch(debug, patch);
    debugView.textContent = JSON.stringify(debug, null, 2);
    stateLabel.textContent = stateText();
  }

  function stateText() {
    if (debug.errorCode) {
      return `Fehler: ${debug.errorCode}`;
    }
    if (!debug.bridgeLoaded) {
      return "Adapter wird verbunden …";
    }
    if (debug.adapterState === "not-watch") {
      return "Auf einer normalen /watch-Seite verfügbar";
    }
    if (debug.fetchStatus === "loading") {
      return "Untertitel werden geladen …";
    }
    if (debug.cueCount > 0) {
      return `${debug.cueCount} Cues`;
    }
    return debug.adapterState || "Bereit";
  }

  function send(type, detail = {}) {
    bridge.dispatchEvent(new CustomEvent(requestEvent, {
      detail: JSON.stringify({ type, ...detail })
    }));
  }

  function request(type, detail = {}) {
    const requestId = `${Date.now().toString(36)}-${++fetchSequence}`;
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        pending.delete(requestId);
        reject(new Error("TIMEOUT"));
      }, 15000);
      pending.set(requestId, {
        resolve(value) {
          window.clearTimeout(timer);
          resolve(value);
        }
      });
      send(type, { ...detail, requestId });
    });
  }

  function fillTracks() {
    trackSelect.replaceChildren();
    if (!tracks.length) {
      const option = element("option", "", "Keine Spur");
      option.value = "";
      trackSelect.append(option);
      return;
    }
    for (const track of tracks) {
      const suffix = track.kind === "asr" ? " (ASR)" : "";
      const option = element("option", "", `${track.name}${suffix}`);
      option.value = track.id;
      trackSelect.append(option);
    }
    trackSelect.value = selectedTrackId || tracks[0].id;
  }

  async function fetchCueSet(trackId, tlang = "") {
    const key = `${captionContextId}|${trackId}|${tlang}`;
    if (cueCache.has(key)) {
      return cueCache.get(key);
    }
    let result = await request("fetch-track", { trackId, tlang });
    if (!result.ok && result.fallbackUrl) {
      result = await ext.runtime.sendMessage({
        type: "fetch-caption",
        url: result.fallbackUrl
      });
    }
    if (!result?.ok) {
      throw new Error(result?.errorCode || "FETCH_FAILED");
    }
    const parsed = parsers.parseJson3(result.text);
    if (!parsed.length) {
      throw new Error("EMPTY_CAPTIONS");
    }
    cueCache.set(key, parsed);
    return parsed;
  }

  async function loadTrack(_force = false) {
    const choice = core.chooseDualTracks(tracks, selectedTrackId, targetLanguage);
    if (!choice.sourceTrack) {
      sourceTrack = null;
      targetTrack = null;
      sourceCues = uploadedCues;
      targetCues = uploadedCues;
      alignedTranslations = core.alignTranslations(sourceCues, targetCues);
      setDebug({
        selectedTrackId: "",
        fetchStatus: "idle",
        cueCount: sourceCues.length,
        errorCode: sourceCues.length ? "" : core.ERROR_CODES.NO_TRACKS
      });
      scheduleRender();
      return;
    }
    const previousSourceId = sourceTrack?.id || "";
    sourceTrack = choice.sourceTrack;
    targetTrack = choice.targetTrack;
    selectedTrackId = sourceTrack.id;
    sourceLanguage = sourceTrack.languageCode;
    fillTracks();
    setDebug({ selectedTrackId, errorCode: "" });
    if (!youtubeCcEnabled) {
      pendingTrackLoad = true;
      updateNativeCaptions();
      scheduleRender();
      return;
    }
    if (previousSourceId !== sourceTrack.id) {
      sourceCues = [];
      targetCues = [];
      alignedTranslations = [];
      activeSourceCue = null;
      activeTranslation = null;
    }
    setDebug({ fetchStatus: "loading", cueCount: sourceCues.length });
    updateNativeCaptions();
    scheduleRender();
    try {
      sourceCues = await fetchCueSet(sourceTrack.id);
      sourceCueTrackId = sourceTrack.id;
      try {
        if (targetTrack.translationMode === "track") {
          targetCues = targetTrack.id === sourceTrack.id ?
            sourceCues : await fetchCueSet(targetTrack.id);
        } else if (targetTrack.translationMode === "tlang") {
          targetCues = await fetchCueSet(sourceTrack.id, targetTrack.tlang);
        } else {
          targetCues = [];
        }
      } catch {
        targetCues = [];
      }
      alignedTranslations = core.alignTranslations(sourceCues, targetCues);
      setDebug({
        fetchStatus: "success",
        cueCount: sourceCues.length,
        errorCode: ""
      });
      pendingTrackLoad = false;
    } catch (error) {
      sourceCues = uploadedCues;
      sourceCueTrackId = sourceCues.length ? sourceTrack.id : "";
      targetCues = uploadedCues;
      alignedTranslations = core.alignTranslations(sourceCues, targetCues);
      setDebug({
        fetchStatus: "failed",
        cueCount: sourceCues.length,
        errorCode: sourceCues.length ? "" :
          (error.message === "EMPTY_CAPTIONS" ? core.ERROR_CODES.EMPTY_CAPTIONS :
            core.ERROR_CODES.FETCH_FAILED)
      });
    }
    updateNativeCaptions();
    scheduleRender();
  }

  async function handleSnapshot(payload) {
    if (!payload || typeof payload !== "object") {
      return;
    }
    payload = {
      ...payload,
      tracks: (Array.isArray(payload.tracks) ? payload.tracks : []).slice(0, 100)
        .map((track, index) => ({
          id: String(track?.id || "").slice(0, 160),
          index: Number.isInteger(track?.index) ? track.index : index,
          languageCode: String(track?.languageCode || "").slice(0, 24),
          name: String(track?.name || "").slice(0, 160),
          kind: String(track?.kind || "").slice(0, 24),
          isTranslatable: Boolean(track?.isTranslatable),
          vssId: String(track?.vssId || "").slice(0, 160),
          vss_id: String(track?.vss_id || "").slice(0, 160),
          source: String(track?.source || "").slice(0, 24)
        })).filter((track) => track.id)
    };
    currentSite = payload.site || currentSite;
    shell.classList.toggle("ll-hidden", payload.state === "not-watch");
    const snapshotKey = `${payload.site}:${payload.urlVideoId || ""}:` +
      `${payload.responseVideoId || ""}:${payload.mediaId || ""}:` +
      `${(payload.tracks || []).map((track) => track.id).join(",")}`;
    const previousCc = youtubeCcEnabled;
    const previousSuppressed = mediaSuppressed;
    mediaSuppressed = Boolean(payload.suppressed);
    syncDocking();
    if (payload.site === "youtube" && typeof payload.ccEnabled === "boolean") {
      youtubeCcEnabled = payload.ccEnabled;
    }
    const incomingContextId = payload.site === "youtube" ?
      (payload.responseVideoId || payload.urlVideoId || "") :
      (payload.mediaId || "");
    if (incomingContextId && captionContextId &&
      incomingContextId !== captionContextId) {
      sourceTrack = null;
      targetTrack = null;
      sourceCues = [];
      targetCues = [];
      alignedTranslations = [];
      sourceCueTrackId = "";
      activeSourceCue = null;
      activeTranslation = null;
      autoPauseState = { armedCueId: "", pausedCueId: "" };
    }
    if (incomingContextId) {
      captionContextId = incomingContextId;
    }
    setDebug({
      playerFound: Boolean(payload.playerFound),
      urlVideoId: payload.urlVideoId || "",
      responseVideoId: payload.responseVideoId || "",
      adapterState: payload.state || "",
      trackCount: payload.tracks?.length || 0,
      activeTrackId: payload.activeTrackId || "",
      errorCode: payload.state === "not-watch" ? core.ERROR_CODES.NOT_WATCH :
        payload.state === "private-api-unavailable" ?
          core.ERROR_CODES.PRIVATE_API_UNAVAILABLE : ""
    });
    if (mediaSuppressed) {
      updateNativeCaptions();
      scheduleRender();
      return;
    }
    const nativeActiveChanged = payload.activeTrackId &&
      payload.activeTrackId !== selectedTrackId;
    if (nativeActiveChanged) {
      selectedTrackId = payload.activeTrackId;
    }
    if (snapshotKey === lastSnapshotKey && !nativeActiveChanged) {
      if (previousCc !== youtubeCcEnabled || previousSuppressed !== mediaSuppressed) {
        updateNativeCaptions();
        scheduleRender();
        if (!previousCc && youtubeCcEnabled &&
          (pendingTrackLoad || !sourceCues.length ||
            sourceCueTrackId !== selectedTrackId)) {
          await loadTrack(true);
        }
      }
      return;
    }
    lastSnapshotKey = snapshotKey;
    tracks = payload.tracks || [];
    if (!tracks.some((track) => track.id === selectedTrackId)) {
      selectedTrackId = "";
    }
    fillTracks();
    if (payload.site === "youtube" && payload.state === "ready") {
      if (nativeActiveChanged || !sourceCues.length ||
        sourceCueTrackId !== selectedTrackId) {
        await loadTrack(true);
      } else {
        updateNativeCaptions();
        scheduleRender();
      }
    } else if (payload.site === "netflix" && tracks.length) {
      selectedTrackId = selectedTrackId || tracks[0].id;
      fillTracks();
      try {
        const selected = tracks.find((track) => track.id === selectedTrackId) || tracks[0];
        const result = await request("netflix-track", { index: selected.index });
        sourceTrack = selected;
        sourceCues = result.ok ? result.cues : uploadedCues;
        sourceCueTrackId = selected.id;
        targetCues = uploadedCues.length ? uploadedCues : sourceCues;
        alignedTranslations = core.alignTranslations(sourceCues, targetCues);
        setDebug({
          selectedTrackId,
          fetchStatus: result.ok ? "success" : "failed",
          cueCount: sourceCues.length,
          errorCode: result.ok ? "" : core.ERROR_CODES.PRIVATE_API_UNAVAILABLE
        });
      } catch {
        setDebug({ fetchStatus: "failed", errorCode: core.ERROR_CODES.PRIVATE_API_UNAVAILABLE });
      }
      scheduleRender();
    }
  }

  bridge.addEventListener(responseEvent, (event) => {
    let message = null;
    try {
      message = JSON.parse(event.detail);
    } catch {
      return;
    }
    if (!message?.type) {
      return;
    }
    if (message.type === "bridge-ready") {
      setDebug({ bridgeLoaded: true, adapterState: "connected" });
      send("snapshot");
      return;
    }
    const requestId = message.payload?.requestId;
    if (requestId && pending.has(requestId)) {
      pending.get(requestId).resolve(message.payload);
      pending.delete(requestId);
      return;
    }
    if (message.type === "snapshot") {
      handleSnapshot(message.payload);
    }
  });

  function wordTokens(text) {
    return String(text).split(/(\p{L}[\p{L}\p{M}'’-]*)/u);
  }

  function appendWords(container, text) {
    for (const token of wordTokens(text)) {
      if (/^\p{L}/u.test(token)) {
        const button = element("button", "ll-word", token);
        button.type = "button";
        button.dataset.word = token;
        container.append(button);
      } else {
        container.append(document.createTextNode(token));
      }
    }
  }

  function cueButton(cue, index) {
    const button = element("button", `ll-cue${index === activeIndex ? " active" : ""}`);
    button.type = "button";
    button.dataset.cueIndex = String(index);
    const time = element("span", "ll-time", new Date(cue.startMs).toISOString().slice(14, 19));
    button.append(time);
    appendWords(button, cue.text);
    const translation = alignedTranslations[index]?.text;
    if (translation || targetTrack?.languageCode === sourceTrack?.languageCode) {
      button.append(element("span", "ll-translation", translation || cue.text));
    }
    return button;
  }

  function renderSubtitles() {
    if ((location.hostname.endsWith("youtube.com") && !youtubeCcEnabled) ||
      mediaSuppressed) {
      body.append(element("div", "ll-empty",
        mediaSuppressed ? "Während Werbung ausgeblendet." :
          "YouTube-Untertitel sind ausgeschaltet. Cues bleiben gespeichert."));
      return;
    }
    if (!sourceCues.length) {
      body.append(element("div", "ll-empty",
        debug.errorCode === core.ERROR_CODES.PRIVATE_API_UNAVAILABLE ?
          "Netflix stellt hier keine zugängliche offizielle Textspur bereit. Bitte SRT oder WebVTT laden." :
          "Noch keine Untertitel geladen. Native Untertitel bleiben sichtbar."));
      return;
    }
    const fragment = document.createDocumentFragment();
    sourceCues.forEach((cue, index) => fragment.append(cueButton(cue, index)));
    body.append(fragment);
    const current = body.querySelector(".active");
    docking.keepVisible(body, current);
  }

  function renderWords() {
    const counts = new Map();
    sourceCues.forEach((cue) => wordTokens(cue.text).forEach((token) => {
      if (/^\p{L}/u.test(token)) {
        const key = token.toLocaleLowerCase();
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }));
    if (!counts.size) {
      body.append(element("div", "ll-empty", "Keine Wörter verfügbar."));
      return;
    }
    [...counts.entries()].sort((a, b) => b[1] - a[1]).forEach(([word, count]) => {
      const card = element("div", "ll-card");
      const button = element("button", "ll-word", word);
      button.type = "button";
      button.dataset.word = word;
      card.append(button, document.createTextNode(` · ${count}`));
      body.append(card);
    });
  }

  async function renderSaved() {
    if (!words.length) {
      body.append(element("div", "ll-empty", "Noch keine gespeicherten Wörter."));
      return;
    }
    words.sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0)).forEach((word) => {
      const card = element("article", "ll-card");
      card.append(element("strong", "", word.term));
      if (word.translation) {
        card.append(element("div", "", word.translation));
      }
      if (word.context) {
        card.append(element("div", "ll-state", word.context));
      }
      const row = element("div", "ll-row");
      [["Nochmal", 1], ["Schwer", 3], ["Gut", 4], ["Leicht", 5]].forEach(([label, q]) => {
        const button = element("button", "ll-action", label);
        button.type = "button";
        button.dataset.review = String(q);
        button.dataset.id = word.id;
        row.append(button);
      });
      card.append(row);
      body.append(card);
    });
  }

  function render() {
    renderScheduled = false;
    body.replaceChildren();
    if (currentTab === "subtitles") {
      renderSubtitles();
    } else if (currentTab === "words") {
      renderWords();
    } else {
      renderSaved();
    }
    overlay.replaceChildren();
    if (activeSourceCue && extensionEnabled && !mediaSuppressed &&
      (!location.hostname.endsWith("youtube.com") || youtubeCcEnabled)) {
      const original = element("div", "ll-overlay-original");
      appendWords(original, activeSourceCue.text);
      const translationText = activeTranslation?.text ||
        (targetTrack?.languageCode === sourceTrack?.languageCode ?
          activeSourceCue.text : "Übersetzung nicht verfügbar");
      const translation = element("div", "ll-overlay-translation", translationText);
      overlay.append(original, translation);
      overlay.classList.remove("ll-hidden");
    } else {
      overlay.classList.add("ll-hidden");
    }
    updateNativeCaptions();
    syncOverlayPosition();
  }

  function scheduleRender() {
    if (renderScheduled) {
      return;
    }
    renderScheduled = true;
    window.requestAnimationFrame(render);
  }

  const nativeStyle = document.createElement("style");
  nativeStyle.textContent = ".ytp-caption-window-container{display:none!important}";
  const dockingStyle = document.createElement("style");
  dockingStyle.textContent = `
    @media (min-width: 901px) {
      html.lingualayer-panel-open ytd-watch-flexy:not([fullscreen]) #secondary {
        display: none !important;
      }
    }
  `;
  appendWhenReady(dockingStyle);

  function syncOverlayPosition() {
    const rect = docking.playerRect(document);
    if (!rect) {
      shell.style.removeProperty("--ll-player-left");
      shell.style.removeProperty("--ll-player-top");
      shell.style.removeProperty("--ll-player-width");
      shell.style.removeProperty("--ll-player-height");
      return;
    }
    shell.style.setProperty("--ll-player-left", `${rect.left}px`);
    shell.style.setProperty("--ll-player-top", `${rect.top}px`);
    shell.style.setProperty("--ll-player-width", `${rect.width}px`);
    shell.style.setProperty("--ll-player-height", `${rect.height}px`);
  }

  function syncDocking() {
    const watch = currentSite === "youtube" && core.isYouTubeWatch(location.href);
    const fullscreen = Boolean(document.fullscreenElement);
    const viewportWidth = window.innerWidth;
    panel.classList.toggle("ll-hidden", !panelOpen || fullscreen);
    toggle.classList.toggle("ll-hidden", panelOpen || fullscreen);
    apButton.classList.toggle("ll-hidden", !watch || mediaSuppressed);
    const signature = `${panelOpen}:${watch}:${fullscreen}:${viewportWidth}`;
    if (signature === lastDockSignature) {
      syncOverlayPosition();
      return;
    }
    lastDockSignature = signature;
    docking.apply(document.documentElement, {
      open: panelOpen,
      watch,
      fullscreen,
      viewportWidth,
      width: docking.PANEL_WIDTH
    });
    docking.applyYouTubeLayout(document, window, {
      open: panelOpen,
      watch,
      fullscreen,
      viewportWidth
    });
    window.requestAnimationFrame(syncOverlayPosition);
  }

  function updateNativeCaptions() {
    const overlayVisible = Boolean(activeSourceCue && !overlay.classList.contains("ll-hidden"));
    const hide = extensionEnabled && !mediaSuppressed && youtubeCcEnabled &&
      sourceCues.length > 0 && overlayVisible && debug.fetchStatus !== "failed";
    if (hide) {
      if (!nativeStyle.isConnected) {
        document.documentElement.append(nativeStyle);
      }
    } else {
      nativeStyle.remove();
    }
  }

  function playbackTick() {
    const video = document.querySelector("#movie_player video, video");
    const previous = activeSourceCue;
    const next = video ? core.activeCueAt(sourceCues, video.currentTime) : null;
    const nextIndex = next ? sourceCues.indexOf(next) : -1;
    const translation = next ?
      alignedTranslations.find((item) => item.sourceCueId === next.id) || null : null;
    const autoPause = core.autoPauseTransition(autoPauseState, {
      enabled: autoPauseEnabled,
      ccEnabled: youtubeCcEnabled,
      suppressed: mediaSuppressed,
      activeCue: next,
      previousCue: previous,
      timeMs: video ? video.currentTime * 1000 : 0
    });
    autoPauseState = autoPause.state;
    if (autoPause.shouldPause && video) {
      video.pause();
    }
    if (next !== activeSourceCue || translation !== activeTranslation) {
      activeSourceCue = next;
      activeTranslation = translation;
      activeIndex = nextIndex;
      updateNativeCaptions();
      scheduleRender();
    }
  }
  document.addEventListener("timeupdate", playbackTick, true);
  document.addEventListener("seeking", () => {
    autoPauseState = core.autoPauseTransition(autoPauseState, { seeking: true }).state;
    playbackTick();
  }, true);

  async function selectWord(term) {
    const context = activeSourceCue?.text || "";
    const id = `${sourceLanguage || "und"}:${term.toLocaleLowerCase()}`;
    let translation = "";
    try {
      if (!onlineTranslation) {
        throw new Error("PROVIDER_DISABLED");
      }
      const response = await ext.runtime.sendMessage({
        type: "translate", text: term, source: sourceLanguage, target: targetLanguage
      });
      translation = response?.translation || "";
    } catch {
      translation = "";
    }
    const card = {
      id, term, translation, context, sourceLanguage, targetLanguage,
      createdAt: Date.now(), updatedAt: Date.now(), dueAt: Date.now(),
      repetitions: 0, intervalDays: 0, easeFactor: 2.5
    };
    await storage.words.put(card);
    words = await storage.words.all();
    if (currentTab === "saved") {
      scheduleRender();
    }
    if ("speechSynthesis" in window) {
      const utterance = new SpeechSynthesisUtterance(term);
      utterance.lang = sourceLanguage || navigator.language;
      speechSynthesis.cancel();
      speechSynthesis.speak(utterance);
    }
  }

  shell.addEventListener("click", async (event) => {
    const target = event.target;
    if (!(target instanceof window.HTMLElement)) {
      return;
    }
    if (target === toggle || target === close) {
      panelOpen = !panelOpen;
      syncDocking();
      return;
    }
    if (target.dataset.tab) {
      currentTab = target.dataset.tab;
      tabs.querySelectorAll("button").forEach((button) =>
        button.setAttribute("aria-selected", String(button === target)));
      scheduleRender();
    } else if (target.dataset.cueIndex) {
      const cue = sourceCues[Number(target.dataset.cueIndex)];
      send("seek", { seconds: cue.startMs / 1000 });
    } else if (target.dataset.word) {
      await selectWord(target.dataset.word);
    } else if (target.dataset.review) {
      const word = words.find((item) => item.id === target.dataset.id);
      if (word) {
        await storage.words.put(storage.sm2(word, Number(target.dataset.review)));
        words = await storage.words.all();
        scheduleRender();
      }
    } else if (target === theme) {
      shell.classList.toggle("light");
    } else if (target === settingsButton) {
      await ext.runtime.openOptionsPage();
    } else if (target === debugButton) {
      debugView.classList.toggle("ll-hidden");
    } else if (target === exportButton) {
      const format = exportFormat.value;
      const rows = [["term", "translation", "context", "sourceLanguage", "targetLanguage"],
        ...words.map((word) => [word.term, word.translation, word.context,
          word.sourceLanguage, word.targetLanguage])];
      const exports = {
        json: {
          content: JSON.stringify({ version: 1, exportedAt: Date.now(), words }, null, 2),
          mime: "application/json"
        },
        csv: { content: parsers.tableExport(rows, ","), mime: "text/csv" },
        tsv: { content: parsers.tableExport(rows, "\t"), mime: "text/tab-separated-values" },
        srt: { content: parsers.toSrt(sourceCues), mime: "application/x-subrip" },
        vtt: { content: parsers.toVtt(sourceCues), mime: "text/vtt" }
      };
      const selected = exports[format];
      await ext.runtime.sendMessage({
        type: "download", filename: `lingualayer-export.${format}`,
        content: selected.content, mime: selected.mime
      });
    } else if (target === ankiButton) {
      const due = words.filter((word) => (word.dueAt || 0) <= Date.now());
      for (const word of due) {
        await ext.runtime.sendMessage({
          type: "anki",
          action: "addNote",
          params: {
            note: {
              deckName: "LinguaLayer",
              modelName: "Basic",
              fields: {
                Front: word.term,
                Back: `${word.translation || ""}\n${word.context || ""}`
              },
              options: { allowDuplicate: false },
              tags: ["lingualayer"]
            }
          }
        });
      }
    } else if (target === apButton) {
      autoPauseEnabled = !autoPauseEnabled;
      apButton.setAttribute("aria-pressed", String(autoPauseEnabled));
    }
  });

  trackSelect.addEventListener("change", () => {
    selectedTrackId = trackSelect.value;
    if (currentSite === "netflix") {
      const track = tracks.find((item) => item.id === selectedTrackId);
      if (track) {
        request("netflix-track", { index: track.index }).then((result) => {
          if (!result.ok) {
            throw new Error("PRIVATE_API_UNAVAILABLE");
          }
          sourceTrack = track;
          sourceCues = result.cues;
          sourceCueTrackId = track.id;
          targetCues = uploadedCues.length ? uploadedCues : sourceCues;
          alignedTranslations = core.alignTranslations(sourceCues, targetCues);
          setDebug({
            selectedTrackId,
            fetchStatus: "success",
            cueCount: sourceCues.length,
            errorCode: ""
          });
          scheduleRender();
        }).catch(() => setDebug({
          fetchStatus: "failed",
          errorCode: core.ERROR_CODES.PRIVATE_API_UNAVAILABLE
        }));
      }
    } else {
      loadTrack(true);
    }
  });
  languageSelect.addEventListener("change", () => {
    targetLanguage = languageSelect.value;
    loadTrack(true);
  });
  upload.addEventListener("change", async () => {
    const file = upload.files?.[0];
    if (!file) {
      return;
    }
    const text = await file.text();
    try {
      uploadedCues = parsers.parseVtt(text);
      if (sourceCues.length) {
        targetCues = uploadedCues;
      } else {
        sourceCues = uploadedCues;
        targetCues = uploadedCues;
        sourceCueTrackId = "upload";
      }
      alignedTranslations = core.alignTranslations(sourceCues, targetCues);
      setDebug({
        cueCount: sourceCues.length,
        fetchStatus: "upload",
        errorCode: sourceCues.length ? "" : "UPLOAD_EMPTY"
      });
      scheduleRender();
    } catch {
      setDebug({ errorCode: "UPLOAD_INVALID" });
    }
  });
  restoreInput.addEventListener("change", async () => {
    const file = restoreInput.files?.[0];
    if (!file) {
      return;
    }
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.words)) {
        throw new Error("INVALID");
      }
      for (const word of data.words) {
        if (word?.id && word?.term) {
          await storage.words.put(word);
        }
      }
      words = await storage.words.all();
      scheduleRender();
    } catch {
      setDebug({ errorCode: "RESTORE_INVALID" });
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey ||
      /^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName) ||
      event.target?.isContentEditable) {
      return;
    }
    const key = event.key.toLowerCase();
    const action = core.shortcutAction(key);
    if (!action) {
      return;
    }
    if (action === "toggle-auto-pause") {
      autoPauseEnabled = !autoPauseEnabled;
      apButton.setAttribute("aria-pressed", String(autoPauseEnabled));
    } else if (sourceCues.length) {
      const offset = action === "previous-cue" ? -1 :
        action === "next-cue" ? 1 : 0;
      const index = Math.max(0, Math.min(sourceCues.length - 1,
        (activeIndex >= 0 ? activeIndex : 0) + offset));
      send("seek", { seconds: sourceCues[index].startMs / 1000 });
    }
    event.preventDefault();
    event.stopPropagation();
  }, true);

  window.addEventListener("pagehide", () => {
    extensionEnabled = false;
    updateNativeCaptions();
    docking.cleanupLayout(document);
    docking.apply(document.documentElement, {
      open: false, watch: false, fullscreen: false, viewportWidth: window.innerWidth, width: ""
    });
    dockingStyle.remove();
    bridge.remove();
    host.remove();
  }, { once: true });

  document.addEventListener("fullscreenchange", () => {
    const fullscreen = document.fullscreenElement;
    const target = fullscreen instanceof HTMLVideoElement ?
      fullscreen.parentElement : (fullscreen || document.documentElement);
    if (host.parentNode !== target) {
      target.append(host);
    }
    syncDocking();
  });
  window.addEventListener("resize", () => {
    syncDocking();
  });

  storage.words.all().then((result) => {
    words = result || [];
    scheduleRender();
  }).catch(() => {});
  ext.storage.local.get({ onlineTranslation: true }).then((settings) => {
    onlineTranslation = Boolean(settings.onlineTranslation);
  }).catch(() => {});
  setDebug({ contentScriptLoaded: true, adapterState: "waiting-bridge" });
  syncDocking();
  scheduleRender();
})();
