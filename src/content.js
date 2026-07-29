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
  const platform = globalThis.LLPlatform;
  const translation = globalThis.LLTranslation;
  const playerTools = globalThis.LLPlayerController;
  const adapters = globalThis.LLAdapters;
  const i18n = globalThis.LLI18n;

  const cueStore = new platform.CueStore(core.alignTranslations);
  const trackController = new platform.TrackController(core.chooseDualTracks);
  const transcriptController = new platform.TranscriptController(cueStore);
  const genericAdapter = new adapters.GenericHtml5VideoAdapter();
  const exportController = new platform.ExportController(parsers);
  const savedRepository = new platform.SavedItemsRepository(storage.savedItems);
  const reviewController = new platform.ReviewSRSController(storage.sm2);
  const overlayController = new playerTools.PlayerOverlayController();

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
  let selectedTrackId = "";
  let targetLanguage = "en";
  let sourceLanguage = "";
  let sourceCueTrackId = "";
  let activeSourceCue = null;
  let activeTranslation = null;
  let activeIndex = -1;
  let panelOpen = true;
  let currentTab = "subtitles";
  let currentSite = location.hostname.endsWith("netflix.com") ?
    "netflix" : (location.hostname.endsWith("youtube.com") ?
      "youtube" : "generic-html5");
  let mediaContextId = "";
  let mediaSuppressed = false;
  let ccEnabled = currentSite !== "youtube";
  let extensionEnabled = true;
  let onlineTranslation = false;
  let providerName = "google";
  let autoPauseEnabled = false;
  let autoPauseState = { armedCueId: "", pausedCueId: "" };
  let renderScheduled = false;
  let fetchSequence = 0;
  let sourceLoadController = null;
  let pendingTrackLoad = false;
  let lastDockSignature = "";
  let lastNativeRefreshAt = 0;
  let lastNativeActiveTrackId = "";
  let lastAudioLanguage = "";
  let uploadedSourceCues = [];
  let uploadedTargetCues = [];
  let savedItems = [];
  let overlayAnchor = null;
  let uiLocale = "de";

  const pending = new Map();
  const cueCache = new Map();

  function appendWhenReady(node, afterAppend) {
    if (document.documentElement) {
      document.documentElement.append(node);
      afterAppend?.();
    } else {
      document.addEventListener("DOMContentLoaded", () => {
        document.documentElement.append(node);
        afterAppend?.();
      }, { once: true });
    }
  }

  appendWhenReady(bridge, () => {
    document.dispatchEvent(new CustomEvent("lingualayer-bridge-ready"));
  });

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

  const panelHost = element("div");
  panelHost.id = "lingualayer-root";
  const panelShadow = panelHost.attachShadow({ mode: "closed" });
  const panelStyle = element("style");
  panelStyle.textContent = `
    :host { all:initial; color-scheme:light dark; }
    * { box-sizing:border-box; letter-spacing:0; }
    button,select,input { font:inherit; }
    .ll-shell { --bg:#151515; --panel:#242424; --text:#f7f7f7; --muted:#b8b8b8;
      --accent:#6f9ee8; --danger:#ff8d82; --border:#454545;
      font:14px/1.4 system-ui,sans-serif; color:var(--text); }
    .ll-shell.light { --bg:#fff; --panel:#f2f2f2; --text:#202020; --muted:#626262;
      --accent:#285fc7; --danger:#a52626; --border:#cecece; }
    .ll-toggle { position:fixed; z-index:2147483646; right:14px;
      top:calc(var(--ll-header-height,56px) + 10px); border:1px solid var(--border);
      border-radius:7px; padding:8px 11px; background:var(--bg); color:var(--text);
      cursor:pointer; box-shadow:0 4px 16px #0005; }
    .ll-panel { position:fixed; z-index:2147483645;
      top:var(--ll-header-height,56px); right:0;
      width:var(--lingualayer-panel-width,380px);
      min-width:320px; max-width:430px;
      height:calc(100vh - var(--ll-header-height,56px));
      display:flex; flex-direction:column; overflow:hidden;
      background:var(--bg); border-left:1px solid var(--border);
      box-shadow:-6px 0 22px #0005; }
    .ll-shell.overlay .ll-panel { top:auto; bottom:0; width:100vw; min-width:0;
      max-width:none; height:min(58vh,560px); border-left:0;
      border-top:1px solid var(--border); }
    .ll-hidden { display:none !important; }
    .ll-head,.ll-controls,.ll-tabs,.ll-foot { display:flex; gap:7px;
      align-items:center; padding:9px; }
    .ll-foot { flex-wrap:wrap; }
    .ll-head { padding:0 7px; border-bottom:1px solid var(--border); }
    .ll-state { flex:1 1 100%; min-width:0; font-size:12px; color:var(--muted);
      overflow-wrap:anywhere; }
    .ll-state.error { color:var(--danger); }
    .ll-controls { flex-wrap:wrap; border-bottom:1px solid var(--border); }
    .ll-controls select,.ll-controls button,.ll-action,.ll-icon,.ll-file-label {
      min-height:34px; border:1px solid var(--border); border-radius:6px;
      background:var(--panel); color:var(--text); padding:5px 8px; }
    .ll-icon { width:34px; min-width:34px; padding:0; }
    .ll-controls select { min-width:0; max-width:100%; }
    .ll-tabs { flex:1; padding:0; min-width:0; }
    .ll-tabs button { flex:1; min-width:0; border:0;
      border-bottom:2px solid transparent; padding:13px 3px;
      background:transparent; color:var(--muted); cursor:pointer; }
    .ll-tabs button[aria-selected=true] { color:var(--text); border-color:var(--accent); }
    .ll-body { overflow:auto; overscroll-behavior:contain; flex:1; padding:7px;
      scrollbar-gutter:stable; }
    .ll-cue { display:block; width:100%; text-align:left; padding:9px; margin:2px 0;
      border:0; border-radius:6px; background:transparent; color:var(--text);
      cursor:pointer; }
    .ll-cue:hover { background:var(--panel); }
    .ll-cue.active { background:#315dcc33; border-left:3px solid var(--accent); }
    .ll-translation { display:block; margin-top:5px; color:var(--muted); font-size:12px; }
    .ll-time { display:block; font-size:11px; color:var(--muted); }
    .ll-word { display:inline; border:0; background:transparent; color:inherit;
      padding:0 1px; cursor:pointer; border-bottom:1px dotted var(--muted); }
    .ll-word:hover,.ll-word:focus { color:var(--accent); }
    .ll-empty { color:var(--muted); padding:16px 9px; }
    .ll-card { padding:10px; background:var(--panel); border-radius:7px;
      margin-bottom:7px; }
    .ll-card strong { font-size:16px; }
    .ll-row { display:flex; gap:6px; margin-top:8px; flex-wrap:wrap; }
    .ll-tags { color:var(--muted); font-size:12px; }
    .ll-debug { font:11px/1.45 ui-monospace,monospace; white-space:pre-wrap;
      color:var(--muted); border-top:1px solid var(--border); padding:8px;
      max-height:180px; overflow:auto; }
    .ll-file { position:absolute; width:1px; height:1px; overflow:hidden;
      clip:rect(0,0,0,0); }
    :focus-visible { outline:3px solid var(--accent); outline-offset:2px; }
    @media (prefers-reduced-motion:reduce) { * { scroll-behavior:auto !important; } }
  `;
  panelShadow.append(panelStyle);
  appendWhenReady(panelHost);

  const shell = element("div", "ll-shell");
  if (currentSite === "generic-html5") {
    shell.classList.add("ll-hidden");
  }
  const toggle = element("button", "ll-toggle", "LinguaLayer");
  toggle.type = "button";
  toggle.setAttribute("aria-label", "LinguaLayer panel");
  const panel = element("aside", "ll-panel");
  panel.setAttribute("aria-label", "LinguaLayer");
  const header = element("header", "ll-head");
  const tabs = element("nav", "ll-tabs");
  const tabNames = [
    ["subtitles", "Untertitel"],
    ["words", "Wörter"],
    ["saved", "Gespeichert"]
  ];
  for (const [id, label] of tabNames) {
    const button = element("button", "", label);
    button.type = "button";
    button.dataset.tab = id;
    button.setAttribute("aria-selected", String(id === currentTab));
    tabs.append(button);
  }
  const settingsButton = element("button", "ll-action", "⚙");
  settingsButton.type = "button";
  settingsButton.title = "Einstellungen";
  settingsButton.setAttribute("aria-label", "Einstellungen");
  const exportButton = element("button", "ll-action", "⇩");
  exportButton.type = "button";
  exportButton.title = "Export";
  exportButton.setAttribute("aria-label", "Export");
  const closeButton = element("button", "ll-action", "×");
  closeButton.type = "button";
  closeButton.title = "Panel schließen";
  closeButton.setAttribute("aria-label", "Panel einklappen");
  header.append(tabs, settingsButton, exportButton, closeButton);

  const controls = element("div", "ll-controls");
  const stateLabel = element("div", "ll-state", "Adapter wird verbunden …");
  const trackSelect = element("select");
  trackSelect.setAttribute("aria-label", "Originalspur");
  const languageSelect = element("select");
  languageSelect.setAttribute("aria-label", "Zielsprache");
  [
    ["de", "Deutsch"],
    ["en", "English"],
    ["es", "Español"],
    ["fr", "Français"],
    ["it", "Italiano"],
    ["ja", "日本語"]
  ].forEach(([value, label]) => {
    const option = element("option", "", label);
    option.value = value;
    languageSelect.append(option);
  });
  languageSelect.value = targetLanguage;
  const sourceUploadLabel = element("label", "ll-file-label", "Source");
  const sourceUpload = element("input", "ll-file");
  sourceUpload.type = "file";
  sourceUpload.accept = ".srt,.vtt,.ttml,.xml,text/vtt,application/x-subrip,application/ttml+xml";
  sourceUploadLabel.append(sourceUpload);
  const targetUploadLabel = element("label", "ll-file-label", "Target");
  const targetUpload = element("input", "ll-file");
  targetUpload.type = "file";
  targetUpload.accept = sourceUpload.accept;
  targetUploadLabel.append(targetUpload);
  controls.append(
    stateLabel,
    trackSelect,
    languageSelect,
    sourceUploadLabel,
    targetUploadLabel
  );

  const body = element("main", "ll-body");
  const footer = element("footer", "ll-foot");
  const exportFormat = element("select");
  exportFormat.setAttribute("aria-label", "Exportformat");
  [
    ["json", "JSON"],
    ["csv", "CSV"],
    ["tsv", "TSV"],
    ["srt", "SRT"],
    ["vtt", "WebVTT"]
  ].forEach(([value, label]) => {
    const option = element("option", "", label);
    option.value = value;
    exportFormat.append(option);
  });
  const themeButton = element("button", "ll-action", "◐");
  themeButton.type = "button";
  themeButton.title = "Dark/Light";
  themeButton.setAttribute("aria-label", "Dark/Light");
  const ankiButton = element("button", "ll-action", "Anki");
  ankiButton.type = "button";
  const restoreLabel = element("label", "ll-file-label", "Restore");
  const restoreInput = element("input", "ll-file");
  restoreInput.type = "file";
  restoreInput.accept = ".json,application/json";
  restoreLabel.append(restoreInput);
  const debugButton = element("button", "ll-action", "Diagnose");
  debugButton.type = "button";
  const copyDebugButton = element("button", "ll-icon", "⧉");
  copyDebugButton.type = "button";
  copyDebugButton.title = "Diagnose kopieren";
  copyDebugButton.setAttribute("aria-label", copyDebugButton.title);
  footer.append(
    exportFormat,
    themeButton,
    ankiButton,
    restoreLabel,
    debugButton,
    copyDebugButton
  );
  const debugView = element("div", "ll-debug ll-hidden");
  panel.append(header, controls, body, footer, debugView);
  shell.append(toggle, panel);
  panelShadow.append(shell);

  const overlayHost = element("div");
  overlayHost.id = "lingualayer-player-overlay";
  const overlayShadow = overlayHost.attachShadow({ mode: "closed" });
  const overlayStyle = element("style");
  overlayStyle.textContent = `
    :host { all:initial; display:block !important; position:absolute !important;
      left:var(--ll-media-left,0px) !important;
      top:var(--ll-media-top,0px) !important;
      width:var(--ll-media-width,100%) !important;
      height:var(--ll-media-height,100%) !important;
      z-index:60 !important; pointer-events:none !important; overflow:hidden !important; }
    * { box-sizing:border-box; letter-spacing:0; }
    .ll-hidden { display:none !important; }
    .ll-overlay { position:absolute; left:50%; bottom:13%; transform:translateX(-50%);
      width:max-content; max-width:min(900px,88%); text-align:center;
      padding:8px 13px; border-radius:7px; background:#080a0ed9; color:#fff;
      font:600 24px/1.35 system-ui,sans-serif;
      text-shadow:0 1px 2px #000; pointer-events:auto; }
    .ll-original,.ll-target { display:block; overflow-wrap:anywhere; }
    .ll-target { margin-top:4px; font-size:.68em; font-weight:500; color:#e3e6eb; }
    .ll-word { display:inline; border:0; border-bottom:1px dotted #ffffffaa;
      background:transparent; color:inherit; padding:0 1px; font:inherit;
      cursor:pointer; pointer-events:auto; }
    .ll-ap { position:absolute; left:14px; bottom:58px; min-width:42px; min-height:34px;
      border:1px solid #ffffff66; border-radius:6px; padding:6px 9px;
      background:#080a0ed9; color:#fff; font:600 13px/1 system-ui,sans-serif;
      cursor:pointer; pointer-events:auto; }
    .ll-ap[aria-pressed=true] { background:#315dcc; }
    :focus-visible { outline:3px solid #7c9cff; outline-offset:2px; }
  `;
  const overlay = element("div", "ll-overlay ll-hidden");
  overlay.setAttribute("role", "status");
  overlay.setAttribute("aria-live", "polite");
  const apButton = element("button", "ll-ap", "AP");
  apButton.type = "button";
  apButton.setAttribute("aria-label", "Auto-Pause");
  apButton.setAttribute("aria-pressed", "false");
  overlayShadow.append(overlayStyle, overlay, apButton);

  const nativeCaptionStyle = element("style");
  nativeCaptionStyle.textContent =
    ".ytp-caption-window-container{display:none!important}";
  const pageStyle = element("style");
  pageStyle.textContent = `
    html.lingualayer-panel-open ytd-watch-flexy:not([fullscreen]) #secondary {
      display:none !important;
    }
    html.lingualayer-panel-open ytd-watch-flexy:not([fullscreen]) #columns {
      width:calc(100% - var(--lingualayer-panel-width)) !important;
      max-width:calc(100% - var(--lingualayer-panel-width)) !important;
      margin-left:0 !important;
      margin-right:var(--lingualayer-panel-width) !important;
    }
    html.lingualayer-panel-open ytd-watch-flexy:not([fullscreen]) #primary {
      min-width:0 !important;
      width:100% !important;
      max-width:none !important;
    }
    html.lingualayer-panel-open ytd-watch-flexy[theater]:not([fullscreen])
      #player-theater-container {
      width:calc(100vw - var(--lingualayer-panel-width)) !important;
      max-width:calc(100vw - var(--lingualayer-panel-width)) !important;
      margin-left:0 !important;
      margin-right:var(--lingualayer-panel-width) !important;
    }
    .lingualayer-player-anchor { position:relative !important; }
  `;
  appendWhenReady(pageStyle);

  function stateText() {
    if (!debug.bridgeLoaded) {
      return i18n.get("connecting", uiLocale);
    }
    if (debug.isAd) {
      return i18n.get("adPaused", uiLocale);
    }
    if (debug.sourceFetchStatus === "loading") {
      return i18n.get("sourceLoading", uiLocale);
    }
    if (debug.sourceCueCount > 0 && debug.targetFetchStatus === "loading") {
      return `${debug.sourceCueCount} Original · ` +
        i18n.get("translationLoading", uiLocale);
    }
    if (debug.sourceCueCount > 0 && debug.targetCueCount > 0) {
      return `${debug.sourceCueCount} Original · ${debug.targetCueCount} Target`;
    }
    if (debug.sourceCueCount > 0 && debug.targetErrorCode) {
      return `${debug.sourceCueCount} Original · Target: ${debug.targetErrorCode}`;
    }
    if (debug.sourceCueCount > 0) {
      return `${debug.sourceCueCount} Original-Cues`;
    }
    if (debug.sourceErrorCode) {
      return `Source: ${debug.sourceErrorCode}`;
    }
    if (debug.adapterState === "tracks-ready") {
      return i18n.get("tracksDetected", uiLocale);
    }
    if (debug.adapterState === "not-watch") {
      return i18n.get("noPlayback", uiLocale);
    }
    return debug.adapterState || i18n.get("waitingPlayer", uiLocale);
  }

  function applyPanelLocale(value) {
    uiLocale = i18n.locale(value);
    tabs.querySelector("[data-tab='subtitles']").textContent =
      i18n.get("subtitles", uiLocale);
    tabs.querySelector("[data-tab='words']").textContent =
      i18n.get("words", uiLocale);
    tabs.querySelector("[data-tab='saved']").textContent =
      i18n.get("saved", uiLocale);
    settingsButton.title = i18n.get("settings", uiLocale);
    settingsButton.setAttribute("aria-label", settingsButton.title);
    exportButton.title = i18n.get("export", uiLocale);
    exportButton.setAttribute("aria-label", exportButton.title);
    closeButton.title = i18n.get("closePanel", uiLocale);
    closeButton.setAttribute("aria-label", closeButton.title);
    debugButton.textContent = i18n.get("diagnostics", uiLocale);
    copyDebugButton.title = uiLocale === "de" ?
      "Diagnose kopieren" : "Copy diagnostics";
    copyDebugButton.setAttribute("aria-label", copyDebugButton.title);
    sourceUploadLabel.childNodes[0].nodeValue =
      `${i18n.get("source", uiLocale)} `;
    targetUploadLabel.childNodes[0].nodeValue =
      `${i18n.get("target", uiLocale)} `;
    stateLabel.textContent = stateText();
    scheduleRender();
  }

  function setDebug(patch) {
    debug = core.safeDebugPatch(debug, patch);
    debugView.textContent = JSON.stringify(debug, null, 2);
    stateLabel.textContent = stateText();
    stateLabel.classList.toggle("error",
      Boolean(debug.sourceErrorCode || debug.targetErrorCode));
  }

  function send(type, detail = {}) {
    bridge.dispatchEvent(new CustomEvent(requestEvent, {
      detail: JSON.stringify({ type, ...detail })
    }));
  }

  function requestWithId(type, detail = {}, options = {}) {
    const requestId = `${type}-${Date.now().toString(36)}-${++fetchSequence}`;
    const timeoutMs = Math.max(250, Number(options.timeoutMs || 15000));
    let abortHandler = null;
    const promise = new Promise((resolve, reject) => {
      const finish = () => {
        const entry = pending.get(requestId);
        if (entry?.timer) {
          window.clearTimeout(entry.timer);
        }
        if (abortHandler && options.signal) {
          options.signal.removeEventListener("abort", abortHandler);
        }
        pending.delete(requestId);
      };
      const timer = window.setTimeout(() => {
        finish();
        const error = new Error("TIMEOUT");
        error.code = "TIMEOUT";
        reject(error);
      }, timeoutMs);
      pending.set(requestId, {
        timer,
        resolve(value) {
          finish();
          resolve(value);
        }
      });
      if (options.signal) {
        abortHandler = () => {
          send("cancel-request", { requestId });
          finish();
          const error = new Error("ABORTED");
          error.code = "ABORTED";
          reject(error);
        };
        if (options.signal.aborted) {
          abortHandler();
          return;
        }
        options.signal.addEventListener("abort", abortHandler, { once: true });
      }
      send(type, { ...detail, requestId });
    });
    return { requestId, promise };
  }

  function fillTracks() {
    trackSelect.replaceChildren();
    if (!tracks.length) {
      const option = element("option", "", i18n.get("noTrack", uiLocale));
      option.value = "";
      trackSelect.append(option);
      return;
    }
    for (const track of tracks) {
      const suffix = track.kind === "asr" ? " (ASR)" :
        track.kind === "forced" ? " (Forced)" :
          track.kind === "cc" ? " (CC)" : "";
      const option = element("option", "", `${track.name || track.label}${suffix}`);
      option.value = track.id;
      trackSelect.append(option);
    }
    trackSelect.value = selectedTrackId || tracks[0].id;
  }

  function sanitizedTrack(track, index) {
    return {
      id: String(track?.id || "").slice(0, 160),
      index: Number.isInteger(track?.index) ? track.index : index,
      platform: String(track?.platform || currentSite).slice(0, 32),
      languageCode: String(track?.languageCode || track?.language || "").slice(0, 24),
      language: String(track?.language || track?.languageCode || "").slice(0, 24),
      name: String(track?.name || track?.label || "").slice(0, 160),
      label: String(track?.label || track?.name || "").slice(0, 160),
      role: track?.role === "target" ? "target" : "source",
      kind: String(track?.kind || "manual").slice(0, 24),
      isTranslatable: Boolean(track?.isTranslatable ?? track?.translatable),
      translatable: Boolean(track?.translatable ?? track?.isTranslatable),
      source: String(track?.source || "").slice(0, 24)
    };
  }

  function makeError(code, diagnostics = null) {
    const error = new Error(code);
    error.code = code;
    error.diagnostics = diagnostics;
    return error;
  }

  function assertCurrent(generation, mediaId, signal) {
    if (signal?.aborted) {
      throw makeError("ABORTED");
    }
    if (generation !== cueStore.generation || mediaId !== mediaContextId) {
      throw makeError("STALE_REQUEST");
    }
  }

  async function fetchYouTubeCueSet(options) {
    const {
      track, tlang = "", signal, generation, mediaId, mode
    } = options;
    const cacheKey = `${mediaId}|${track.id}|${tlang}`;
    if (cueCache.has(cacheKey)) {
      const cached = cueCache.get(cacheKey);
      return {
        cues: cached.cues,
        diagnostics: {
          ...cached.diagnostics,
          fetchStatus: "cached"
        }
      };
    }
    assertCurrent(generation, mediaId, signal);
    let mainResult;
    try {
      mainResult = await requestWithId("fetch-track", {
        trackId: track.id,
        tlang,
        generation,
        mediaId,
        mode
      }, { signal, timeoutMs: 10000 }).promise;
    } catch (error) {
      const diagnostics = {
        fetchStatus: "failed",
        mainWorldStatus: error.code === "TIMEOUT" ? "timeout" : "unavailable",
        fallbackStatus: "not-started",
        httpStatus: 0,
        bodyBytes: 0,
        parseStatus: "not-started",
        errorCode: error.code || "MAIN_WORLD_UNAVAILABLE",
        potAvailable: false
      };
      throw makeError(diagnostics.errorCode, diagnostics);
    }
    assertCurrent(generation, mediaId, signal);
    let result = mainResult;
    const mainWorldStatus = String(mainResult.mainWorldStatus || "failed");
    const potAvailable = Boolean(mainResult.potAvailable);
    const fallbackUrl = result.fallbackUrl;
    if (!result.ok && fallbackUrl) {
      for (let fallbackAttempt = 1; fallbackAttempt <= 2; fallbackAttempt += 1) {
        assertCurrent(generation, mediaId, signal);
        try {
          result = await ext.runtime.sendMessage({
            type: "fetch-caption",
            url: fallbackUrl
          });
        } catch {
          result = {
            ok: false,
            fallbackStatus: "unavailable",
            httpStatus: 0,
            bodyBytes: 0,
            errorCode: "MAIN_WORLD_UNAVAILABLE"
          };
        }
        assertCurrent(generation, mediaId, signal);
        if (result?.ok || ["HTTP_403", "HTTP_429", "URL_REJECTED",
          "RESPONSE_TOO_LARGE", "ABORTED"].includes(result?.errorCode)) {
          break;
        }
        if (fallbackAttempt < 2) {
          await new Promise((resolve) =>
            window.setTimeout(resolve, fallbackAttempt * 120));
        }
      }
    }
    const diagnostics = {
      fetchStatus: result?.ok ? "success" : "failed",
      mainWorldStatus,
      fallbackStatus: String(result?.fallbackStatus ||
        mainResult.fallbackStatus || "not-started"),
      httpStatus: Number(result?.httpStatus || mainResult.httpStatus || 0),
      bodyBytes: Number(result?.bodyBytes || mainResult.bodyBytes || 0),
      parseStatus: "not-started",
      errorCode: String(result?.errorCode || ""),
      potAvailable
    };
    if (!result?.ok) {
      throw makeError(diagnostics.errorCode || "MAIN_WORLD_UNAVAILABLE", diagnostics);
    }
    let parsed;
    try {
      parsed = parsers.parseJson3(result.text);
    } catch {
      diagnostics.fetchStatus = "failed";
      diagnostics.parseStatus = "invalid";
      diagnostics.errorCode = "INVALID_JSON";
      throw makeError("INVALID_JSON", diagnostics);
    }
    if (!parsed.length) {
      diagnostics.fetchStatus = "failed";
      diagnostics.parseStatus = "empty";
      diagnostics.errorCode = "NO_CUES";
      throw makeError("NO_CUES", diagnostics);
    }
    const cues = parsed.map((cue, index) => platform.createCue({
      ...cue,
      id: `${track.id}:${index}:${cue.startMs}`,
      sourceTrackId: track.id,
      subtitleIndex: index,
      originalText: cue.text
    }, index));
    diagnostics.parseStatus = "success";
    diagnostics.errorCode = "";
    const cached = { cues, diagnostics };
    cueCache.set(cacheKey, cached);
    return cached;
  }

  async function fetchNativeTextCueSet(options) {
    const { track, signal, generation, mediaId } = options;
    assertCurrent(generation, mediaId, signal);
    let result;
    try {
      result = await requestWithId("text-track", {
        site: currentSite,
        index: track.index,
        generation,
        mediaId
      }, { signal, timeoutMs: 8000 }).promise;
    } catch (error) {
      const diagnostics = {
        fetchStatus: "failed",
        mainWorldStatus: error.code === "TIMEOUT" ? "timeout" : "unavailable",
        fallbackStatus: "not-available",
        httpStatus: 0,
        bodyBytes: 0,
        parseStatus: "not-started",
        errorCode: error.code || "TEXT_TRACK_UNAVAILABLE",
        potAvailable: false
      };
      throw makeError(diagnostics.errorCode, diagnostics);
    }
    assertCurrent(generation, mediaId, signal);
    const diagnostics = {
      fetchStatus: result.ok ? "success" : "failed",
      mainWorldStatus: result.ok ? "success" : "failed",
      fallbackStatus: "not-available",
      httpStatus: 0,
      bodyBytes: 0,
      parseStatus: result.ok ? String(result.parseFormat || "texttrack") : "failed",
      errorCode: String(result.errorCode || ""),
      potAvailable: false,
      segmentCount: Number(result.segmentCount || 0)
    };
    if (!result.ok || !Array.isArray(result.cues) || !result.cues.length) {
      throw makeError(diagnostics.errorCode || "TEXT_TRACK_UNAVAILABLE", diagnostics);
    }
    return {
      cues: result.cues.map((cue, index) => platform.createCue({
        ...cue,
        id: `${track.id}:${index}:${cue.startMs}`,
        sourceTrackId: track.id,
        subtitleIndex: index,
        originalText: cue.text
      }, index)),
      diagnostics
    };
  }

  function fetchPlatformCueSet(options) {
    if (currentSite === "youtube") {
      return fetchYouTubeCueSet(options);
    }
    return fetchNativeTextCueSet(options);
  }

  const translationController = new translation.TranslationController({
    fetchTrack: fetchPlatformCueSet,
    maxConcurrency: 3,
    maxAttempts: 3,
    async translateCue({ text, sourceLanguage: source, targetLanguage: target, signal }) {
      if (!onlineTranslation) {
        return { ok: false, errorCode: "PROVIDER_DISABLED" };
      }
      if (signal.aborted) {
        return { ok: false, errorCode: "ABORTED" };
      }
      try {
        return await ext.runtime.sendMessage({
          type: "translate",
          provider: providerName,
          text,
          source,
          target
        });
      } catch {
        return { ok: false, errorCode: "PROVIDER_UNAVAILABLE" };
      }
    },
    retryDelayMs: 120
  });

  function advanceGeneration({ clearSource }) {
    sourceLoadController?.abort();
    sourceLoadController = null;
    translationController.cancel();
    cueStore.generation += 1;
    if (clearSource) {
      cueStore.clear();
      sourceCueTrackId = "";
      activeSourceCue = null;
      activeTranslation = null;
      activeIndex = -1;
    } else {
      cueStore.targetTrack = null;
      cueStore.targetCues = [];
      cueStore.alignedTranslations = cueStore.sourceCues.map((cue) => ({
        sourceCueId: cue.id,
        targetCueId: "",
        text: "",
        startMs: cue.startMs,
        endMs: cue.endMs
      }));
      cueStore.targetErrorCode = "";
      activeTranslation = null;
    }
    setDebug({
      generation: cueStore.generation,
      targetTrackId: "",
      targetMode: "none",
      targetFetchStatus: "idle",
      targetMainWorldStatus: "idle",
      targetFallbackStatus: "idle",
      targetHttpStatus: 0,
      targetBodyBytes: 0,
      targetParseStatus: "idle",
      targetCueCount: 0,
      targetErrorCode: ""
    });
    return cueStore.generation;
  }

  function sourceDebugFrom(diagnostics, track, cueCount) {
    return {
      sourceTrackId: core.redactIdentifier(track?.id),
      sourceLanguage: track?.languageCode || track?.language || "",
      sourceFetchStatus: diagnostics.fetchStatus,
      sourceHttpStatus: diagnostics.httpStatus,
      sourceBodyBytes: diagnostics.bodyBytes,
      sourceParseStatus: diagnostics.parseStatus,
      sourceCueCount: cueCount,
      sourceErrorCode: diagnostics.errorCode || "",
      parseFormat: diagnostics.parseStatus,
      segmentCount: diagnostics.segmentCount || 0
    };
  }

  function targetDebugFrom(diagnostics, track, mode, cueCount) {
    return {
      targetMode: mode,
      targetTrackId: core.redactIdentifier(track?.id),
      targetLanguage,
      targetFetchStatus: diagnostics.fetchStatus,
      targetMainWorldStatus: diagnostics.mainWorldStatus,
      targetFallbackStatus: diagnostics.fallbackStatus,
      targetHttpStatus: diagnostics.httpStatus,
      targetBodyBytes: diagnostics.bodyBytes,
      targetParseStatus: diagnostics.parseStatus,
      targetCueCount: cueCount,
      targetErrorCode: diagnostics.errorCode || "",
      potAvailable: Boolean(diagnostics.potAvailable || debug.potAvailable)
    };
  }

  async function loadTarget(generation, choice) {
    if (!cueStore.isCurrent(generation, mediaContextId) || !cueStore.sourceCues.length) {
      return;
    }
    const initialMode = choice.targetTrack?.translationMode || "provider";
    setDebug({
      targetMode: initialMode,
      targetTrackId: core.redactIdentifier(choice.targetTrack?.id),
      targetLanguage,
      targetFetchStatus: "loading",
      targetMainWorldStatus: "idle",
      targetFallbackStatus: "idle",
      targetHttpStatus: 0,
      targetBodyBytes: 0,
      targetParseStatus: "idle",
      targetCueCount: 0,
      targetErrorCode: ""
    });
    scheduleRender();
    const video = currentVideo();
    const jobKey = `${mediaContextId}|${choice.sourceTrack.id}|${targetLanguage}|` +
      `${cueStore.sourceCues.length}`;
    try {
      const result = await translationController.loadTarget({
        jobKey,
        mediaId: mediaContextId,
        generation,
        sourceTrack: cueStore.sourceTrack,
        sourceCues: cueStore.sourceCues,
        tracks,
        targetLanguage,
        currentTimeMs: Number(video?.currentTime || 0) * 1000,
        onProgress(progress) {
          if (!cueStore.isCurrent(generation, mediaContextId)) {
            return;
          }
          const providerTrack = {
            id: `provider:${targetLanguage}`,
            languageCode: targetLanguage,
            language: targetLanguage,
            role: "target",
            kind: "translated",
            translationMode: "provider",
            sourceTrackId: cueStore.sourceTrack?.id || ""
          };
          cueStore.setTarget(providerTrack, progress.cues, generation);
          setDebug({
            targetMode: "provider",
            targetTrackId: core.redactIdentifier(providerTrack.id),
            targetFetchStatus: "loading",
            targetFallbackStatus: "provider",
            targetParseStatus: "provider",
            targetCueCount: progress.cues.length,
            targetErrorCode: ""
          });
          syncActiveCue();
          scheduleRender();
        }
      });
      if (!cueStore.isCurrent(generation, mediaContextId)) {
        return;
      }
      cueStore.setTarget(result.track, result.cues, generation);
      const tlangFailure = result.errors.find((item) => item.mode === "tlang");
      const diagnostics = {
        ...result.diagnostics,
        mainWorldStatus: result.mode === "provider" ?
          (tlangFailure?.diagnostics?.mainWorldStatus || "failed") :
          result.diagnostics.mainWorldStatus,
        fallbackStatus: result.mode === "provider" ? "provider" :
          result.diagnostics.fallbackStatus,
        httpStatus: result.mode === "provider" ?
          (tlangFailure?.diagnostics?.httpStatus || 0) :
          result.diagnostics.httpStatus,
        bodyBytes: result.mode === "provider" ?
          (tlangFailure?.diagnostics?.bodyBytes || 0) :
          result.diagnostics.bodyBytes,
        potAvailable: result.mode === "provider" ?
          Boolean(tlangFailure?.diagnostics?.potAvailable || debug.potAvailable) :
          Boolean(result.diagnostics.potAvailable),
        errorCode: result.diagnostics.errorCode || ""
      };
      setDebug(targetDebugFrom(
        diagnostics,
        result.track,
        result.mode,
        cueStore.targetCues.length
      ));
    } catch (error) {
      if (!cueStore.isCurrent(generation, mediaContextId) ||
        ["ABORTED", "STALE_REQUEST"].includes(error.code || error.message)) {
        return;
      }
      const trail = Array.isArray(error.errors) ? error.errors : [];
      const tlangFailure = trail.find((item) => item.mode === "tlang");
      const finalMode = trail.at(-1)?.mode || initialMode;
      const diagnostics = error.diagnostics || tlangFailure?.diagnostics || {
        fetchStatus: "failed",
        mainWorldStatus: "failed",
        fallbackStatus: onlineTranslation ? "provider-failed" : "provider-disabled",
        httpStatus: 0,
        bodyBytes: 0,
        parseStatus: "failed",
        errorCode: error.code || error.message || "ALL_TARGET_SOURCES_FAILED",
        potAvailable: debug.potAvailable
      };
      diagnostics.fetchStatus = "failed";
      if (finalMode === "provider") {
        diagnostics.fallbackStatus = onlineTranslation ?
          "provider-failed" : "provider-disabled";
      }
      diagnostics.errorCode = error.code || error.message ||
        diagnostics.errorCode || "ALL_TARGET_SOURCES_FAILED";
      cueStore.setTargetError(diagnostics.errorCode, generation);
      setDebug(targetDebugFrom(
        diagnostics,
        choice.targetTrack,
        finalMode,
        0
      ));
    }
    syncActiveCue();
    updateNativeCaptions();
    scheduleRender();
  }

  async function loadSelectedTracks(options = {}) {
    const choice = trackController.select(selectedTrackId, targetLanguage);
    if (!choice.sourceTrack) {
      if (uploadedSourceCues.length) {
        const generation = advanceGeneration({ clearSource: true });
        const uploadTrack = {
          id: "upload:source",
          platform: currentSite,
          languageCode: sourceLanguage || "und",
          language: sourceLanguage || "und",
          name: "Uploaded source",
          role: "source",
          kind: "uploaded",
          isTranslatable: false
        };
        cueStore.setSource(uploadTrack, uploadedSourceCues, generation);
        sourceCueTrackId = uploadTrack.id;
        setDebug({
          ...sourceDebugFrom({
            fetchStatus: "upload",
            httpStatus: 0,
            bodyBytes: 0,
            parseStatus: "upload",
            errorCode: ""
          }, uploadTrack, cueStore.sourceCues.length)
        });
      } else {
        setDebug({
          sourceTrackId: "",
          sourceFetchStatus: "idle",
          sourceParseStatus: "idle",
          sourceCueCount: 0,
          sourceErrorCode: tracks.length ? "" : (currentSite === "netflix" ?
            "PRIVATE_API_UNAVAILABLE" : "NO_TRACKS")
        });
      }
      scheduleRender();
      return;
    }
    selectedTrackId = choice.sourceTrack.id;
    sourceLanguage = choice.sourceTrack.languageCode || choice.sourceTrack.language || "";
    fillTracks();
    const sourceChanged = cueStore.sourceTrack?.id !== choice.sourceTrack.id;
    const needsSource = sourceChanged || !cueStore.sourceCues.length ||
      options.forceSource;
    if (currentSite === "youtube" && !ccEnabled && needsSource) {
      pendingTrackLoad = true;
      scheduleRender();
      return;
    }
    let generation = cueStore.generation;
    if (needsSource) {
      generation = advanceGeneration({ clearSource: true });
      sourceLoadController = new AbortController();
      setDebug({
        sourceTrackId: core.redactIdentifier(choice.sourceTrack.id),
        sourceLanguage,
        sourceFetchStatus: "loading",
        sourceHttpStatus: 0,
        sourceBodyBytes: 0,
        sourceParseStatus: "idle",
        sourceCueCount: 0,
        sourceErrorCode: ""
      });
      updateNativeCaptions();
      scheduleRender();
      try {
        const loaded = await fetchPlatformCueSet({
          track: choice.sourceTrack,
          sourceTrack: choice.sourceTrack,
          tlang: "",
          mode: "source",
          signal: sourceLoadController.signal,
          generation,
          mediaId: mediaContextId
        });
        assertCurrent(generation, mediaContextId, sourceLoadController.signal);
        cueStore.setSource(choice.sourceTrack, loaded.cues, generation);
        sourceCueTrackId = choice.sourceTrack.id;
        pendingTrackLoad = false;
        setDebug(sourceDebugFrom(
          loaded.diagnostics,
          choice.sourceTrack,
          cueStore.sourceCues.length
        ));
      } catch (error) {
        if (!cueStore.isCurrent(generation, mediaContextId) ||
          ["ABORTED", "STALE_REQUEST"].includes(error.code || error.message)) {
          return;
        }
        const fallbackCues = uploadedSourceCues;
        if (fallbackCues.length) {
          cueStore.setSource(choice.sourceTrack, fallbackCues, generation);
          sourceCueTrackId = choice.sourceTrack.id;
        }
        const diagnostics = error.diagnostics || {
          fetchStatus: fallbackCues.length ? "upload" : "failed",
          httpStatus: 0,
          bodyBytes: 0,
          parseStatus: fallbackCues.length ? "upload" : "failed",
          errorCode: fallbackCues.length ? "" :
            (error.code || error.message || "MAIN_WORLD_UNAVAILABLE")
        };
        if (fallbackCues.length) {
          diagnostics.fetchStatus = "upload";
          diagnostics.parseStatus = "upload";
          diagnostics.errorCode = "";
        }
        setDebug(sourceDebugFrom(
          diagnostics,
          choice.sourceTrack,
          cueStore.sourceCues.length
        ));
      } finally {
        sourceLoadController = null;
      }
    } else if (options.targetChanged) {
      generation = advanceGeneration({ clearSource: false });
    }
    if (!cueStore.sourceCues.length) {
      updateNativeCaptions();
      scheduleRender();
      return;
    }
    if (uploadedTargetCues.length) {
      const targetTrack = {
        id: "upload:target",
        platform: currentSite,
        languageCode: targetLanguage,
        language: targetLanguage,
        role: "target",
        kind: "uploaded",
        translationMode: "uploaded",
        sourceTrackId: choice.sourceTrack.id
      };
      cueStore.setTarget(targetTrack, uploadedTargetCues, generation);
      setDebug(targetDebugFrom({
        fetchStatus: "upload",
        mainWorldStatus: "not-needed",
        fallbackStatus: "upload",
        httpStatus: 0,
        bodyBytes: 0,
        parseStatus: "upload",
        errorCode: ""
      }, targetTrack, "uploaded", cueStore.targetCues.length));
    } else {
      await loadTarget(generation, choice);
    }
    syncActiveCue();
    updateNativeCaptions();
    scheduleRender();
  }

  function contextChanged(nextContext) {
    if (!nextContext || nextContext === mediaContextId) {
      return false;
    }
    mediaContextId = nextContext;
    sourceLoadController?.abort();
    translationController.cancel();
    cueStore.mediaId = nextContext;
    cueStore.generation += 1;
    cueStore.clear();
    sourceCueTrackId = "";
    selectedTrackId = "";
    lastNativeActiveTrackId = "";
    lastAudioLanguage = "";
    activeSourceCue = null;
    activeTranslation = null;
    activeIndex = -1;
    autoPauseState = { armedCueId: "", pausedCueId: "" };
    pendingTrackLoad = false;
    setDebug({
      generation: cueStore.generation,
      mediaId: core.redactIdentifier(nextContext),
      sourceTrackId: "",
      sourceLanguage: "",
      sourceFetchStatus: "idle",
      sourceHttpStatus: 0,
      sourceBodyBytes: 0,
      sourceParseStatus: "idle",
      sourceCueCount: 0,
      sourceErrorCode: "",
      targetMode: "none",
      targetTrackId: "",
      targetFetchStatus: "idle",
      targetMainWorldStatus: "idle",
      targetFallbackStatus: "idle",
      targetHttpStatus: 0,
      targetBodyBytes: 0,
      targetParseStatus: "idle",
      targetCueCount: 0,
      targetErrorCode: ""
    });
    return true;
  }

  async function refreshNativeTracks() {
    if (currentSite === "youtube" || !cueStore.sourceTrack ||
      Date.now() - lastNativeRefreshAt < 5000) {
      return;
    }
    lastNativeRefreshAt = Date.now();
    const generation = cueStore.generation;
    const controller = new AbortController();
    try {
      const source = await fetchNativeTextCueSet({
        track: cueStore.sourceTrack,
        signal: controller.signal,
        generation,
        mediaId: mediaContextId
      });
      if (!cueStore.isCurrent(generation, mediaContextId)) {
        return;
      }
      const mergedSource = parsers.mergeCueSegments([
        cueStore.sourceCues,
        source.cues
      ]);
      if (mergedSource.length !== cueStore.sourceCues.length) {
        cueStore.setSource(cueStore.sourceTrack, mergedSource, generation);
        setDebug({
          sourceCueCount: cueStore.sourceCues.length,
          segmentCount: debug.segmentCount + 1
        });
        if (cueStore.targetTrack?.translationMode === "provider") {
          const choice = trackController.select(selectedTrackId, targetLanguage);
          await loadTarget(generation, choice);
        }
        scheduleRender();
      }
      if (cueStore.targetTrack?.translationMode === "track" &&
        Number.isInteger(cueStore.targetTrack.index) &&
        cueStore.targetTrack.index >= 0) {
        const target = await fetchNativeTextCueSet({
          track: cueStore.targetTrack,
          signal: controller.signal,
          generation,
          mediaId: mediaContextId
        });
        if (!cueStore.isCurrent(generation, mediaContextId)) {
          return;
        }
        const mergedTarget = parsers.mergeCueSegments([
          cueStore.targetCues,
          target.cues
        ]);
        if (mergedTarget.length !== cueStore.targetCues.length) {
          cueStore.setTarget(cueStore.targetTrack, mergedTarget, generation);
          setDebug({
            targetCueCount: cueStore.targetCues.length,
            segmentCount: debug.segmentCount + 1
          });
          scheduleRender();
        }
      }
    } catch {
      // Existing cues remain authoritative when a later segment refresh fails.
    }
  }

  async function handleSnapshot(rawPayload) {
    if (!rawPayload || typeof rawPayload !== "object") {
      return;
    }
    const payload = {
      ...rawPayload,
      tracks: (Array.isArray(rawPayload.tracks) ? rawPayload.tracks : [])
        .slice(0, 100)
        .map(sanitizedTrack)
        .filter((track) => track.id)
    };
    currentSite = String(payload.site || currentSite);
    const supported = !["not-watch", "unsupported-page"].includes(payload.state);
    shell.classList.toggle("ll-hidden", !supported);
    mediaSuppressed = Boolean(payload.suppressed || payload.isAd);
    const previousCc = ccEnabled;
    if (currentSite === "youtube" && typeof payload.ccEnabled === "boolean") {
      ccEnabled = payload.ccEnabled;
    } else if (currentSite !== "youtube") {
      ccEnabled = true;
    }
    const incomingContext = currentSite === "youtube" ?
      String(payload.responseVideoId || payload.urlVideoId || "") :
      String(payload.mediaId || "");
    const changed = contextChanged(incomingContext);
    setDebug({
      playerFound: Boolean(payload.playerFound),
      urlVideoId: String(payload.urlVideoId || ""),
      responseVideoId: String(payload.responseVideoId || ""),
      mediaId: core.redactIdentifier(incomingContext),
      generation: cueStore.generation,
      adapterState: String(payload.state || ""),
      isAd: Boolean(payload.isAd),
      ccEnabled,
      trackCount: payload.tracks.length,
      activeTrackId: core.redactIdentifier(payload.activeTrackId),
      potAvailable: Boolean(payload.potAvailable),
      netflixAdapterState: currentSite === "netflix" ?
        String(payload.state || "") : debug.netflixAdapterState,
      episodeChanged: Boolean(payload.episodeChanged),
      audioLanguage: String(payload.audioLanguage || ""),
      sourceTrackCount: payload.tracks.length,
      targetTrackCount: payload.tracks.filter((track) =>
        track.languageCode === targetLanguage &&
        !["asr", "translated"].includes(track.kind)).length
    });
    syncDocking();
    ensureOverlayMount();
    if (mediaSuppressed) {
      updateNativeCaptions();
      scheduleRender();
      return;
    }
    if (!supported) {
      tracks = [];
      trackController.update([]);
      fillTracks();
      scheduleRender();
      return;
    }
    if (!payload.tracks.length) {
      if (!cueStore.sourceCues.length) {
        const errorCode = payload.state === "waiting-player" ?
          "PLAYER_NOT_FOUND" : currentSite === "netflix" ?
            "PRIVATE_API_UNAVAILABLE" : payload.state === "no-tracks" ?
              "NO_TRACKS" : "TEXT_TRACK_UNAVAILABLE";
        setDebug({
          sourceFetchStatus: "idle",
          sourceErrorCode: errorCode
        });
      }
      fillTracks();
      scheduleRender();
      return;
    }
    tracks = payload.tracks;
    trackController.update(tracks);
    const audioChanged = currentSite === "netflix" &&
      Boolean(payload.audioLanguage) &&
      payload.audioLanguage !== lastAudioLanguage;
    if (payload.audioLanguage) {
      lastAudioLanguage = payload.audioLanguage;
    }
    const nativeActive = tracks.find((track) => track.id === payload.activeTrackId);
    const nativeTrackChanged = Boolean(nativeActive &&
      nativeActive.id !== lastNativeActiveTrackId);
    if (nativeActive) {
      lastNativeActiveTrackId = nativeActive.id;
    }
    const audioTrack = audioChanged ? tracks.find((track) =>
      track.languageCode === payload.audioLanguage &&
      track.kind !== "forced") : null;
    if (audioTrack) {
      selectedTrackId = audioTrack.id;
    } else if (nativeActive && (nativeTrackChanged || !selectedTrackId)) {
      selectedTrackId = nativeActive.id;
    } else if (!tracks.some((track) => track.id === selectedTrackId)) {
      selectedTrackId = tracks[0].id;
    }
    fillTracks();
    setDebug({
      selectedTrackId: core.redactIdentifier(selectedTrackId)
    });
    if (currentSite === "youtube" && !ccEnabled) {
      updateNativeCaptions();
      scheduleRender();
      return;
    }
    const selectedChanged = cueStore.sourceTrack?.id !== selectedTrackId;
    if (changed || selectedChanged || !cueStore.sourceCues.length ||
      sourceCueTrackId !== selectedTrackId ||
      (!previousCc && ccEnabled && pendingTrackLoad)) {
      await loadSelectedTracks({ forceSource: selectedChanged });
    } else {
      await refreshNativeTracks();
      updateNativeCaptions();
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
      return;
    }
    if (message.type === "snapshot") {
      handleSnapshot(message.payload);
    }
  });

  function wordTokens(text) {
    return String(text || "").split(/(\p{L}[\p{L}\p{M}'’-]*)/u);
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
    const time = element("span", "ll-time",
      new Date(cue.startMs).toISOString().slice(14, 19));
    button.append(time);
    appendWords(button, core.cueText(cue));
    const target = cueStore.alignedTranslations[index]?.text;
    if (target || cueStore.targetTrack?.translationMode === "same-language") {
      button.append(element("span", "ll-translation",
        target || core.cueText(cue)));
    }
    return button;
  }

  function renderSubtitles() {
    if ((currentSite === "youtube" && !ccEnabled) || mediaSuppressed) {
      body.append(element("div", "ll-empty",
        mediaSuppressed ? i18n.get("duringAd", uiLocale) :
          i18n.get("ccOff", uiLocale)));
      return;
    }
    if (!cueStore.sourceCues.length) {
      const fallback = currentSite === "netflix" ?
        i18n.get("noNetflixTrack", uiLocale) :
        i18n.get("noSubtitles", uiLocale);
      body.append(element("div", "ll-empty", fallback));
      return;
    }
    const fragment = document.createDocumentFragment();
    cueStore.sourceCues.forEach((cue, index) =>
      fragment.append(cueButton(cue, index)));
    body.append(fragment);
    docking.keepVisible(body, body.querySelector(".active"));
  }

  function renderWords() {
    const counts = new Map();
    cueStore.sourceCues.forEach((cue) =>
      wordTokens(core.cueText(cue)).forEach((token) => {
        if (/^\p{L}/u.test(token)) {
          const key = token.toLocaleLowerCase();
          counts.set(key, (counts.get(key) || 0) + 1);
        }
      }));
    if (!counts.size) {
      body.append(element("div", "ll-empty", i18n.get("noWords", uiLocale)));
      return;
    }
    [...counts.entries()].sort((left, right) => right[1] - left[1])
      .forEach(([word, count]) => {
        const card = element("div", "ll-card");
        const button = element("button", "ll-word", word);
        button.type = "button";
        button.dataset.word = word;
        card.append(button, document.createTextNode(` · ${count}`));
        body.append(card);
      });
  }

  function renderSaved() {
    if (!savedItems.length) {
      body.append(element("div", "ll-empty", i18n.get("noSaved", uiLocale)));
      return;
    }
    [...savedItems].sort((left, right) => (left.dueAt || 0) - (right.dueAt || 0))
      .forEach((item) => {
        const card = element("article", "ll-card");
        card.append(element("strong", "", item.term));
        if (item.translation) {
          card.append(element("div", "", item.translation));
        }
        if (item.transliteration) {
          card.append(element("div", "ll-state", item.transliteration));
        }
        if (item.context) {
          card.append(element("div", "ll-state", item.context));
        }
        if (item.tags?.length || item.learningStatus) {
          card.append(element("div", "ll-tags",
            `${item.learningStatus || "new"}${item.tags?.length ?
              ` · ${item.tags.join(", ")}` : ""}`));
        }
        const row = element("div", "ll-row");
        [
          [i18n.get("again", uiLocale), 1],
          [i18n.get("hard", uiLocale), 3],
          [i18n.get("good", uiLocale), 4],
          [i18n.get("easy", uiLocale), 5]
        ].forEach(([label, quality]) => {
          const button = element("button", "ll-action", label);
          button.type = "button";
          button.dataset.review = String(quality);
          button.dataset.id = item.id;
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
    const canShow = activeSourceCue && extensionEnabled && !mediaSuppressed &&
      (currentSite !== "youtube" || ccEnabled);
    if (canShow) {
      const roles = core.captionRoles(
        activeSourceCue,
        activeTranslation,
        cueStore.targetTrack?.translationMode
      );
      const original = element("div", "ll-original");
      appendWords(original, roles.original);
      const target = element("div", "ll-target",
        roles.target || i18n.get("translationUnavailable", uiLocale));
      overlay.append(original, target);
      overlay.classList.remove("ll-hidden");
    } else {
      overlay.classList.add("ll-hidden");
    }
    apButton.classList.toggle("ll-hidden",
      !debug.playerFound || mediaSuppressed ||
      (currentSite === "youtube" && !core.isYouTubeWatch(location.href)));
    updateNativeCaptions();
  }

  function scheduleRender() {
    if (renderScheduled) {
      return;
    }
    renderScheduled = true;
    window.requestAnimationFrame(render);
  }

  function currentVideo() {
    if (currentSite === "youtube") {
      return document.querySelector("ytd-watch-flexy #movie_player video");
    }
    return genericAdapter.primaryVideo(document);
  }

  function syncActiveCue() {
    const video = currentVideo();
    const active = transcriptController.update(Number(video?.currentTime || 0));
    activeSourceCue = active.sourceCue;
    activeTranslation = active.translation;
    activeIndex = active.index;
  }

  function updateNativeCaptions() {
    const overlayVisible = Boolean(activeSourceCue &&
      !overlay.classList.contains("ll-hidden") && overlayHost.isConnected);
    const hide = currentSite === "youtube" && extensionEnabled &&
      !mediaSuppressed && ccEnabled && cueStore.sourceCues.length > 0 &&
      overlayVisible && debug.sourceFetchStatus !== "failed";
    if (hide) {
      if (!nativeCaptionStyle.isConnected) {
        document.documentElement.append(nativeCaptionStyle);
      }
    } else {
      nativeCaptionStyle.remove();
    }
  }

  function overlayAnchorForSite() {
    if (currentSite === "youtube") {
      return document.querySelector("ytd-watch-flexy #movie_player");
    }
    const video = currentVideo();
    if (!video) {
      return null;
    }
    return video.closest?.(
      ".watch-video, .VideoContainer, [data-uia='video-canvas'], .html5-video-container"
    ) || video.parentElement;
  }

  function ensureOverlayMount() {
    const nextAnchor = overlayAnchorForSite();
    if (!nextAnchor) {
      overlayController.unmount();
      overlayAnchor = null;
      return;
    }
    if (overlayAnchor !== nextAnchor) {
      overlayAnchor = nextAnchor;
      overlayController.mount(overlayAnchor, overlayHost);
    } else {
      overlayController.mount(overlayAnchor, overlayHost);
    }
    const mediaRect = playerTools.relativeMediaRect(overlayAnchor, currentVideo());
    if (mediaRect) {
      overlayHost.style.setProperty("--ll-media-left", `${mediaRect.left}px`);
      overlayHost.style.setProperty("--ll-media-top", `${mediaRect.top}px`);
      overlayHost.style.setProperty("--ll-media-width", `${mediaRect.width}px`);
      overlayHost.style.setProperty("--ll-media-height", `${mediaRect.height}px`);
    } else {
      overlayHost.style.removeProperty("--ll-media-left");
      overlayHost.style.removeProperty("--ll-media-top");
      overlayHost.style.removeProperty("--ll-media-width");
      overlayHost.style.removeProperty("--ll-media-height");
    }
  }

  function syncDocking() {
    const youtubeWatch = currentSite === "youtube" && core.isYouTubeWatch(location.href);
    const fullscreen = Boolean(document.fullscreenElement);
    const measured = youtubeWatch ?
      docking.measureYouTube(document, window) : {
        viewportWidth: window.innerWidth,
        watchWidth: window.innerWidth,
        playerWidth: currentVideo()?.getBoundingClientRect?.().width || 0,
        playerHeight: currentVideo()?.getBoundingClientRect?.().height || 0,
        headerHeight: 0,
        theater: false
      };
    const layout = youtubeWatch ? docking.layoutState({
      open: panelOpen,
      watch: true,
      fullscreen,
      viewportWidth: measured.viewportWidth,
      measuredWatchWidth: measured.watchWidth
    }) : {
      mode: panelOpen && !fullscreen ? "overlay" : fullscreen ? "fullscreen" : "closed",
      panelWidth: panelOpen ? Math.min(430, Math.max(320, window.innerWidth * 0.3)) : 0,
      playerWidth: measured.playerWidth,
      playerHeight: measured.playerHeight,
      active: false
    };
    shell.style.setProperty("--ll-header-height", `${measured.headerHeight || 0}px`);
    shell.classList.toggle("overlay", layout.mode === "overlay");
    panel.classList.toggle("ll-hidden", !panelOpen || fullscreen);
    toggle.classList.toggle("ll-hidden", panelOpen || fullscreen);
    const signature = [
      panelOpen,
      youtubeWatch,
      fullscreen,
      measured.viewportWidth,
      measured.watchWidth,
      measured.theater,
      layout.mode,
      layout.panelWidth
    ].join(":");
    if (signature !== lastDockSignature) {
      lastDockSignature = signature;
      docking.apply(document.documentElement, {
        open: panelOpen,
        watch: youtubeWatch,
        fullscreen,
        viewportWidth: measured.viewportWidth,
        measuredWatchWidth: measured.watchWidth
      });
      if (youtubeWatch) {
        docking.applyYouTubeLayout(document, window, {
          open: panelOpen,
          watch: true,
          fullscreen,
          viewportWidth: measured.viewportWidth,
          measuredWatchWidth: measured.watchWidth
        });
      }
    }
    setDebug({
      windowInnerWidth: window.innerWidth,
      dockMode: layout.mode,
      measuredWatchWidth: measured.watchWidth,
      measuredPlayerWidth: measured.playerWidth,
      measuredPlayerHeight: measured.playerHeight,
      panelWidth: Math.round(layout.panelWidth || 0),
      panelOpen,
      theaterMode: Boolean(measured.theater),
      fullscreen
    });
    ensureOverlayMount();
  }

  function playbackTick() {
    const video = currentVideo();
    const previous = activeSourceCue;
    const active = transcriptController.update(Number(video?.currentTime || 0));
    const transition = core.autoPauseTransition(autoPauseState, {
      enabled: autoPauseEnabled,
      ccEnabled: currentSite === "youtube" ? ccEnabled : true,
      suppressed: mediaSuppressed,
      activeCue: active.sourceCue,
      previousCue: previous,
      timeMs: Number(video?.currentTime || 0) * 1000
    });
    autoPauseState = transition.state;
    if (transition.shouldPause && video) {
      video.pause();
    }
    if (active.sourceCue !== activeSourceCue ||
      active.translation !== activeTranslation) {
      activeSourceCue = active.sourceCue;
      activeTranslation = active.translation;
      activeIndex = active.index;
      updateNativeCaptions();
      scheduleRender();
    }
  }

  document.addEventListener("timeupdate", playbackTick, true);
  document.addEventListener("seeking", () => {
    autoPauseState = core.autoPauseTransition(autoPauseState, { seeking: true }).state;
    playbackTick();
  }, true);

  async function seekCue(cue) {
    if (!cue) {
      return;
    }
    const seekRequestId = `seek-${Date.now().toString(36)}-${fetchSequence + 1}`;
    const request = requestWithId("seek", {
      seconds: cue.startMs / 1000,
      seekRequestId
    }, { timeoutMs: 5000 });
    setDebug({
      lastSeekStatus: "pending",
      lastSeekRequestId: seekRequestId,
      lastSeekTargetMs: cue.startMs,
      lastSeekErrorCode: ""
    });
    autoPauseState = core.autoPauseTransition(autoPauseState, { seeking: true }).state;
    try {
      const result = await request.promise;
      setDebug({
        lastSeekStatus: result.ok ? "success" : "failed",
        lastSeekRequestId: result.seekRequestId || seekRequestId,
        lastSeekTargetMs: cue.startMs,
        lastSeekErrorCode: result.errorCode || ""
      });
      if (result.ok) {
        const index = cueStore.sourceCues.indexOf(cue);
        activeIndex = index;
        activeSourceCue = cue;
        activeTranslation = index >= 0 ?
          cueStore.alignedTranslations[index] || null : null;
        scheduleRender();
      }
    } catch (error) {
      setDebug({
        lastSeekStatus: "failed",
        lastSeekRequestId: seekRequestId,
        lastSeekTargetMs: cue.startMs,
        lastSeekErrorCode: error.code || error.message || "SEEK_FAILED"
      });
    }
  }

  async function seekByAction(action) {
    const video = currentVideo();
    const index = playerTools.cueIndexForAction(
      cueStore.sourceCues,
      activeIndex,
      Number(video?.currentTime || 0) * 1000,
      action
    );
    if (index >= 0) {
      await seekCue(cueStore.sourceCues[index]);
    }
  }

  function speak(term, language) {
    if (!("speechSynthesis" in window)) {
      return;
    }
    const utterance = new SpeechSynthesisUtterance(term);
    utterance.lang = language || navigator.language;
    speechSynthesis.cancel();
    speechSynthesis.speak(utterance);
  }

  async function saveEntry(input) {
    const item = storage.createSavedItem(input);
    await savedRepository.put(item);
    savedItems = await savedRepository.all();
    if (currentTab === "saved") {
      scheduleRender();
    }
    return item;
  }

  async function selectWord(term, includeContext = true) {
    const context = includeContext ? core.cueText(activeSourceCue) : "";
    let translated = "";
    if (onlineTranslation) {
      try {
        const result = await ext.runtime.sendMessage({
          type: "translate",
          provider: providerName,
          text: term,
          source: sourceLanguage,
          target: targetLanguage
        });
        translated = result?.translation || "";
      } catch {
        translated = "";
      }
    }
    await saveEntry({
      kind: "word",
      term,
      translation: translated,
      context,
      sourceLanguage,
      targetLanguage,
      tags: [],
      learningStatus: "new"
    });
    speak(term, sourceLanguage);
  }

  async function saveActivePhrase() {
    const text = core.cueText(activeSourceCue);
    if (!text) {
      return;
    }
    await saveEntry({
      kind: "phrase",
      phrase: text,
      term: text,
      translation: activeTranslation?.text || "",
      context: text,
      sourceLanguage,
      targetLanguage,
      tags: [],
      learningStatus: "new"
    });
  }

  async function exportCurrent() {
    const format = exportFormat.value;
    const rows = [
      ["kind", "term", "translation", "transliteration", "context",
        "sourceLanguage", "targetLanguage", "tags", "learningStatus"],
      ...savedItems.map((item) => [
        item.kind,
        item.term,
        item.translation,
        item.transliteration,
        item.context,
        item.sourceLanguage,
        item.targetLanguage,
        (item.tags || []).join(" "),
        item.learningStatus
      ])
    ];
    const values = {
      json: {
        content: exportController.backup(savedItems),
        mime: "application/json"
      },
      csv: {
        content: exportController.table(rows, "csv"),
        mime: "text/csv"
      },
      tsv: {
        content: exportController.table(rows, "tsv"),
        mime: "text/tab-separated-values"
      },
      srt: {
        content: exportController.cues(cueStore.sourceCues, "srt"),
        mime: "application/x-subrip"
      },
      vtt: {
        content: exportController.cues(cueStore.sourceCues, "vtt"),
        mime: "text/vtt"
      }
    };
    const selected = values[format];
    await ext.runtime.sendMessage({
      type: "download",
      filename: `lingualayer-export.${format}`,
      content: selected.content,
      mime: selected.mime
    });
  }

  async function importSubtitle(file) {
    const text = await file.text();
    const lower = file.name.toLocaleLowerCase();
    return lower.endsWith(".ttml") || lower.endsWith(".xml") ?
      parsers.parseTtml(text) : parsers.parseVtt(text);
  }

  panelShadow.addEventListener("click", async (event) => {
    const target = event.target;
    if (!(target instanceof window.HTMLElement)) {
      return;
    }
    if (target === toggle || target === closeButton) {
      panelOpen = !panelOpen;
      syncDocking();
      return;
    }
    const tabTarget = target.closest?.("[data-tab]");
    const wordTarget = target.closest?.("[data-word]");
    const cueTarget = target.closest?.("[data-cue-index]");
    if (tabTarget) {
      currentTab = tabTarget.dataset.tab;
      tabs.querySelectorAll("button").forEach((button) =>
        button.setAttribute("aria-selected", String(button === tabTarget)));
      scheduleRender();
    } else if (wordTarget) {
      await selectWord(wordTarget.dataset.word, !event.shiftKey);
    } else if (cueTarget) {
      await seekCue(cueStore.sourceCues[Number(cueTarget.dataset.cueIndex)]);
    } else if (target.dataset.review) {
      const item = savedItems.find((entry) => entry.id === target.dataset.id);
      if (item) {
        const reviewed = reviewController.review(
          { ...item, learningStatus: "learning" },
          Number(target.dataset.review)
        );
        await savedRepository.put(reviewed);
        savedItems = await savedRepository.all();
        scheduleRender();
      }
    } else if (target === themeButton) {
      shell.classList.toggle("light");
    } else if (target === settingsButton) {
      await ext.runtime.openOptionsPage();
    } else if (target === debugButton) {
      debugView.classList.toggle("ll-hidden");
    } else if (target === copyDebugButton) {
      debugView.classList.remove("ll-hidden");
      await navigator.clipboard?.writeText(JSON.stringify(debug, null, 2));
    } else if (target === exportButton) {
      await exportCurrent();
    } else if (target === ankiButton) {
      const due = savedItems.filter((item) => (item.dueAt || 0) <= Date.now());
      for (const item of due) {
        await ext.runtime.sendMessage({
          type: "anki",
          action: "addNote",
          params: {
            note: {
              deckName: "LinguaLayer",
              modelName: "Basic",
              fields: {
                Front: item.term,
                Back: `${item.translation || ""}\n${item.context || ""}`
              },
              options: { allowDuplicate: false },
              tags: ["lingualayer", ...(item.tags || [])]
            }
          }
        });
      }
    }
  });

  overlayShadow.addEventListener("click", async (event) => {
    const target = event.target;
    if (!(target instanceof window.HTMLElement)) {
      return;
    }
    const wordTarget = target.closest?.("[data-word]");
    if (target === apButton) {
      autoPauseEnabled = !autoPauseEnabled;
      apButton.setAttribute("aria-pressed", String(autoPauseEnabled));
    } else if (wordTarget) {
      await selectWord(wordTarget.dataset.word, !event.shiftKey);
    }
  });

  trackSelect.addEventListener("change", () => {
    selectedTrackId = trackSelect.value;
    setDebug({ selectedTrackId: core.redactIdentifier(selectedTrackId) });
    loadSelectedTracks({ forceSource: true });
  });

  languageSelect.addEventListener("change", () => {
    targetLanguage = languageSelect.value;
    loadSelectedTracks({ targetChanged: true });
  });

  sourceUpload.addEventListener("change", async () => {
    const file = sourceUpload.files?.[0];
    if (!file) {
      return;
    }
    try {
      uploadedSourceCues = await importSubtitle(file);
      const generation = advanceGeneration({ clearSource: true });
      const track = {
        id: "upload:source",
        platform: currentSite,
        languageCode: sourceLanguage || "und",
        language: sourceLanguage || "und",
        role: "source",
        kind: "uploaded",
        name: file.name,
        isTranslatable: false
      };
      cueStore.setSource(track, uploadedSourceCues, generation);
      sourceCueTrackId = track.id;
      setDebug(sourceDebugFrom({
        fetchStatus: "upload",
        httpStatus: 0,
        bodyBytes: 0,
        parseStatus: "upload",
        errorCode: ""
      }, track, cueStore.sourceCues.length));
      if (uploadedTargetCues.length) {
        const targetTrack = {
          id: "upload:target",
          languageCode: targetLanguage,
          role: "target",
          kind: "uploaded",
          translationMode: "uploaded"
        };
        cueStore.setTarget(targetTrack, uploadedTargetCues, generation);
        setDebug(targetDebugFrom({
          fetchStatus: "upload",
          mainWorldStatus: "not-needed",
          fallbackStatus: "upload",
          httpStatus: 0,
          bodyBytes: 0,
          parseStatus: "upload",
          errorCode: ""
        }, targetTrack, "uploaded", cueStore.targetCues.length));
      } else {
        const choice = {
          sourceTrack: track,
          targetTrack: {
            id: `provider:${targetLanguage}`,
            languageCode: targetLanguage,
            translationMode: "provider"
          }
        };
        await loadTarget(generation, choice);
      }
      syncActiveCue();
      scheduleRender();
    } catch {
      setDebug({ sourceErrorCode: "UPLOAD_INVALID" });
    }
  });

  targetUpload.addEventListener("change", async () => {
    const file = targetUpload.files?.[0];
    if (!file) {
      return;
    }
    try {
      uploadedTargetCues = await importSubtitle(file);
      const generation = advanceGeneration({ clearSource: false });
      const track = {
        id: "upload:target",
        platform: currentSite,
        languageCode: targetLanguage,
        language: targetLanguage,
        role: "target",
        kind: "uploaded",
        translationMode: "uploaded"
      };
      cueStore.setTarget(track, uploadedTargetCues, generation);
      setDebug(targetDebugFrom({
        fetchStatus: "upload",
        mainWorldStatus: "not-needed",
        fallbackStatus: "upload",
        httpStatus: 0,
        bodyBytes: 0,
        parseStatus: "upload",
        errorCode: ""
      }, track, "uploaded", cueStore.targetCues.length));
      syncActiveCue();
      scheduleRender();
    } catch {
      setDebug({ targetErrorCode: "UPLOAD_INVALID" });
    }
  });

  restoreInput.addEventListener("change", async () => {
    const file = restoreInput.files?.[0];
    if (!file) {
      return;
    }
    try {
      const data = JSON.parse(await file.text());
      const values = Array.isArray(data.items) ? data.items :
        (Array.isArray(data.words) ? data.words : null);
      if (!values) {
        throw new Error("INVALID");
      }
      for (const value of values) {
        if (value?.id && (value?.term || value?.phrase)) {
          await savedRepository.put(storage.createSavedItem(value));
        }
      }
      savedItems = await savedRepository.all();
      scheduleRender();
    } catch {
      setDebug({ sourceErrorCode: "RESTORE_INVALID" });
    }
  });

  document.addEventListener("keydown", (event) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName) ||
      event.target?.isContentEditable;
    if (typing || event.altKey) {
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLocaleLowerCase() === "c" &&
      !window.getSelection()?.toString() && activeSourceCue) {
      navigator.clipboard?.writeText(core.cueText(activeSourceCue));
      event.preventDefault();
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      return;
    }
    const action = core.shortcutAction(event.key);
    if (!action) {
      return;
    }
    if (action === "toggle-auto-pause") {
      autoPauseEnabled = !autoPauseEnabled;
      apButton.setAttribute("aria-pressed", String(autoPauseEnabled));
    } else if (action === "save-phrase") {
      saveActivePhrase();
    } else if (cueStore.sourceCues.length) {
      seekByAction(action);
    }
    event.preventDefault();
    event.stopPropagation();
  }, true);

  ext.runtime.onMessage.addListener((message) => {
    if (message?.type !== "get-reader-selection") {
      return undefined;
    }
    return Promise.resolve({
      ok: true,
      text: String(window.getSelection()?.toString() || "").slice(0, 500_000)
    });
  });

  document.addEventListener("fullscreenchange", () => {
    syncDocking();
    ensureOverlayMount();
  });
  window.addEventListener("resize", syncDocking);
  document.addEventListener("yt-navigate-finish", () => {
    lastDockSignature = "";
    syncDocking();
    ensureOverlayMount();
  });

  window.addEventListener("pagehide", () => {
    extensionEnabled = false;
    sourceLoadController?.abort();
    translationController.cancel();
    pending.forEach((entry) => window.clearTimeout(entry.timer));
    pending.clear();
    updateNativeCaptions();
    docking.cleanupLayout(document);
    docking.apply(document.documentElement, {
      open: false,
      watch: false,
      fullscreen: false,
      viewportWidth: window.innerWidth,
      measuredWatchWidth: window.innerWidth
    });
    overlayController.unmount();
    nativeCaptionStyle.remove();
    pageStyle.remove();
    overlayHost.remove();
    bridge.remove();
    panelHost.remove();
  }, { once: true });

  Promise.all([
    savedRepository.all().catch(() => []),
    storage.words.all().catch(() => [])
  ]).then(([current, legacy]) => {
    const byId = new Map();
    [...legacy, ...current].forEach((item) => {
      if (item?.id) {
        byId.set(item.id, storage.createSavedItem(item, item.createdAt || Date.now()));
      }
    });
    savedItems = [...byId.values()];
    scheduleRender();
  });

  ext.storage.local.get({
    onlineTranslation: false,
    translationProvider: "google",
    locale: "de"
  }).then((settings) => {
    onlineTranslation = Boolean(settings.onlineTranslation);
    providerName = String(settings.translationProvider || "google");
    applyPanelLocale(settings.locale);
  }).catch(() => {});

  setDebug({
    contentScriptLoaded: true,
    adapterState: "waiting-bridge",
    targetLanguage,
    ccEnabled
  });
  syncDocking();
  scheduleRender();
})();
