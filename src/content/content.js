(() => {
  if (window.__LINGUALAYER_STUDIO_LOADED__) return;
  window.__LINGUALAYER_STUDIO_LOADED__ = true;

  const PLATFORM = detectPlatform();
  const state = {
    settings: { ...LINGUALAYER_DEFAULTS },
    platform: PLATFORM,
    video: null,
    container: null,
    root: null,
    overlay: null,
    originalLine: null,
    translationLine: null,
    transliterationLine: null,
    toolbar: null,
    panel: null,
    panelList: null,
    panelSearch: null,
    trackSelect: null,
    wordCard: null,
    toast: null,
    lines: [],
    currentIndex: -1,
    previousIndex: -1,
    currentTranslationRequest: 0,
    tracks: [],
    selectedTrackIndex: -1,
    captionObserver: null,
    url: location.href,
    autoPauseTimer: 0,
    autoPauseWaiting: false,
    suppressAutoPauseUntil: 0,
    manualTranslationVisible: false,
    vocabulary: [],
    vocabularyMap: new Map(),
    frequencyMap: new Map(),
    lastFallbackText: "",
    lastFallbackStart: 0,
    status: "initializing",
    session: null,
    sessionTimer: 0,
    seenLineIds: new Set(),
    netflixPayloadFingerprints: new Set(),
    netflixSourceUrls: new Map(),
    pendingNetflixPayloads: [],
    domReadyTimer: 0
  };

  init().catch((error) => console.error("LinguaLayer initialization failed", error));

  async function init() {
    const saved = await browser.storage.local.get(["settings", "vocabulary"]);
    state.settings = { ...LINGUALAYER_DEFAULTS, ...(saved.settings || {}) };
    state.vocabulary = Array.isArray(saved.vocabulary) ? saved.vocabulary : [];
    rebuildVocabularyMap();
    startSession();

    browser.storage.onChanged.addListener(onStorageChanged);
    browser.runtime.onMessage.addListener(onRuntimeMessage);
    window.addEventListener("message", onWindowMessage);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("click", onDocumentClick, true);
    document.addEventListener("contextmenu", onContextMenu, true);
    window.addEventListener("beforeunload", persistSession);

    if (PLATFORM === "youtube" || PLATFORM === "netflix") injectPageBridge();
    if (PLATFORM === "netflix") setTimeout(requestNetflixBacklog, 250);

    setInterval(tick, 650);
    tick();
    state.sessionTimer = window.setInterval(persistSession, 30000);
  }

  function tick() {
    if (location.href !== state.url) handleNavigation();
    ensureVideoAndUi();
    if (state.video && state.lines.length) syncCurrentLine();
  }

  function detectPlatform() {
    const host = location.hostname;
    if (host.includes("youtube.com")) return "youtube";
    if (host.includes("netflix.com")) return "netflix";
    if (host.includes("disneyplus.com")) return "disney";
    if (host.includes("primevideo.com") || host.includes("amazon.")) return "prime";
    return "generic";
  }

  function injectPageBridge() {
    if (document.getElementById("lingualayer-page-bridge")) return;
    const script = document.createElement("script");
    script.id = "lingualayer-page-bridge";
    script.src = browser.runtime.getURL("content/page-bridge.js");
    script.onload = () => script.remove();
    (document.head || document.documentElement).append(script);
    if (PLATFORM === "youtube") requestYouTubeData();
  }

  function requestYouTubeData() {
    window.postMessage({ source: "lingualayer-content", type: "request-youtube-player-data" }, "*");
  }

  function onWindowMessage(event) {
    if (event.source !== window || event.data?.source !== "lingualayer-page-bridge") return;
    if (event.data.type === "youtube-player-data") receiveYouTubeData(event.data.payload);
    if (event.data.type === "netflix-subtitle-payload" && PLATFORM === "netflix") receiveNetflixSubtitlePayload(event.data.payload);
  }

  async function requestNetflixBacklog() {
    try {
      const response = await browser.runtime.sendMessage({ type: "getNetflixSubtitleCaptures" });
      for (const capture of response?.captures || []) receiveNetflixSubtitlePayload(capture);
    } catch (_) {}
  }

  async function receiveYouTubeData(payload) {
    const tracks = Array.isArray(payload?.tracks) ? payload.tracks.filter((track) => track.baseUrl) : [];
    if (!tracks.length) {
      state.status = "live-captions-only";
      installCaptionObserver();
      renderStatus();
      return;
    }

    state.tracks = tracks;
    populateTrackSelect();
    const preferred = selectBestTrack(tracks);
    if (preferred !== state.selectedTrackIndex || !state.lines.length) {
      await loadYouTubeTrack(preferred);
    }
  }

  function selectBestTrack(tracks) {
    const preference = state.settings.sourceTrackLanguage;
    if (preference && preference !== "auto") {
      const exact = tracks.findIndex((track) => languageMatches(track.languageCode, preference));
      if (exact >= 0) return exact;
    }
    const manual = tracks.findIndex((track) => track.kind !== "asr");
    return manual >= 0 ? manual : 0;
  }

  async function loadYouTubeTrack(index) {
    const track = state.tracks[index];
    if (!track) return;
    state.status = "loading-transcript";
    state.selectedTrackIndex = index;
    if (state.trackSelect) state.trackSelect.value = String(index);
    renderStatus();

    try {
      const original = await fetchYouTubeTranscript(track.baseUrl);
      let translated = [];
      const native = state.settings.nativeLanguage;
      const shouldUseYouTubeTranslation =
        state.settings.showTranslation &&
        state.settings.translationMode === "youtube-first" &&
        track.isTranslatable &&
        native &&
        !languageMatches(track.languageCode, native);

      if (shouldUseYouTubeTranslation) {
        translated = await fetchYouTubeTranscript(track.baseUrl, native).catch(() => []);
      }

      state.captionObserver?.disconnect();
      state.captionObserver = null;
      state.lastFallbackText = "";
      state.lines = original.slice(0, state.settings.maxTranscriptHistory).map((line, position) => ({
        ...line,
        id: `yt-${position}-${Math.round(line.start * 1000)}`,
        sourceLang: track.languageCode,
        translation: matchTranslatedLine(line, translated),
        transliteration: "",
        platform: "youtube-full"
      }));
      state.currentIndex = -1;
      state.previousIndex = -1;
      rebuildFrequencyMap();
      state.status = "full-transcript";
      renderTranscript();
      syncCurrentLine(true);
    } catch (error) {
      console.warn("LinguaLayer transcript loading failed; falling back to visible captions", error);
      state.status = "live-captions-only";
      installCaptionObserver();
      renderStatus();
      showToast("Vollständiges YouTube-Transkript nicht verfügbar – Live-Modus aktiv.");
    }
  }

  async function fetchYouTubeTranscript(baseUrl, translationLanguage = "") {
    const url = new URL(baseUrl);
    url.searchParams.set("fmt", "json3");
    if (translationLanguage) url.searchParams.set("tlang", translationLanguage);
    const response = await fetch(url.toString(), { credentials: "include", cache: "no-store" });
    if (!response.ok) throw new Error(`Transcript HTTP ${response.status}`);
    const payload = await response.json();
    const lines = [];
    for (const event of payload.events || []) {
      const text = (event.segs || []).map((segment) => segment.utf8 || "").join("").replace(/\s+/g, " ").trim();
      if (!text) continue;
      const start = Number(event.tStartMs || 0) / 1000;
      const duration = Math.max(0.1, Number(event.dDurationMs || 0) / 1000);
      const last = lines.at(-1);
      if (last && last.text === text && Math.abs(last.end - start) < 0.15) {
        last.end = start + duration;
      } else {
        lines.push({ start, end: start + duration, text });
      }
    }
    return lines;
  }

  function matchTranslatedLine(source, translated) {
    if (!translated.length) return "";
    let best = null;
    let bestDistance = Infinity;
    for (const candidate of translated) {
      const distance = Math.abs(candidate.start - source.start);
      if (distance < bestDistance) {
        best = candidate;
        bestDistance = distance;
      }
      if (candidate.start > source.end + 1.5) break;
    }
    return bestDistance <= 1.25 ? best.text : "";
  }


  function receiveNetflixSubtitlePayload(payload) {
    if (PLATFORM !== "netflix" || !payload?.text) return;
    const fingerprint = `${payload.text.length}:${payload.text.slice(0, 120)}:${payload.text.slice(-120)}`;
    if (!state.video) {
      if (!state.pendingNetflixPayloads.some((item) => item.fingerprint === fingerprint)) {
        state.pendingNetflixPayloads.push({ fingerprint, payload });
        while (state.pendingNetflixPayloads.length > 30) state.pendingNetflixPayloads.shift();
      }
      return;
    }
    if (state.netflixPayloadFingerprints.has(fingerprint)) return;
    state.netflixPayloadFingerprints.add(fingerprint);
    while (state.netflixPayloadFingerprints.size > 120) {
      state.netflixPayloadFingerprints.delete(state.netflixPayloadFingerprints.values().next().value);
    }

    const parsed = parseSubtitlePayload(payload);
    if (!parsed.cues.length) return;
    const offset = inferNetflixCueOffset(parsed.cues);
    const sourceLang = parsed.language || state.settings.targetLanguage || "auto";
    const incoming = parsed.cues.map((cue, position) => ({
      start: Math.max(0, cue.start + offset),
      end: Math.max(cue.start + offset + 0.08, cue.end + offset),
      text: cue.text,
      translation: "",
      transliteration: "",
      sourceLang,
      platform: "netflix-network",
      sourceUrl: payload.url || "",
      id: `nf-${Math.round((cue.start + offset) * 1000)}-${position}-${hashString(cue.text)}`
    }));

    mergeNetflixCues(incoming, payload, parsed);
  }

  function parseSubtitlePayload(payload) {
    const text = String(payload.text || "").replace(/^\uFEFF/, "").trim();
    if (!text) return { cues: [], language: "", format: "unknown" };
    if (/^WEBVTT\b/i.test(text)) return parseWebVtt(text);
    if (/<(?:\w+:)?tt\b/i.test(text) || /<(?:\w+:)?p\b[^>]*(?:begin|end|dur)=/i.test(text)) return parseTtml(text);
    if (/^[\[{]/.test(text)) return parseJsonTimedText(text);
    return { cues: [], language: "", format: "unknown" };
  }

  function parseWebVtt(text) {
    const cues = [];
    const blocks = text.replace(/\r/g, "").split(/\n{2,}/);
    for (const block of blocks) {
      const lines = block.split("\n").map((line) => line.trimEnd());
      if (!lines.length || /^(?:WEBVTT|NOTE|STYLE|REGION)\b/.test(lines[0].trim())) continue;
      const timingIndex = lines.findIndex((line) => /-->/.test(line));
      if (timingIndex < 0) continue;
      const match = lines[timingIndex].match(/((?:\d{2}:)?\d{2}:\d{2}[.,]\d{3})\s*-->\s*((?:\d{2}:)?\d{2}:\d{2}[.,]\d{3})/);
      if (!match) continue;
      const start = parseClockTime(match[1]);
      const end = parseClockTime(match[2]);
      const cueText = cleanCaptionMarkup(lines.slice(timingIndex + 1).join("\n"));
      if (Number.isFinite(start) && Number.isFinite(end) && end > start && cueText) cues.push({ start, end, text: cueText });
    }
    return { cues: dedupeParsedCues(cues), language: "", format: "webvtt" };
  }

  function parseTtml(text) {
    try {
      const documentXml = new DOMParser().parseFromString(text, "application/xml");
      if (documentXml.querySelector("parsererror")) return { cues: [], language: "", format: "ttml" };
      const root = documentXml.documentElement;
      const frameRate = Number(attributeByLocalName(root, "frameRate") || 30);
      const subFrameRate = Number(attributeByLocalName(root, "subFrameRate") || 1);
      const tickRate = Number(attributeByLocalName(root, "tickRate") || 0) || frameRate * subFrameRate;
      const languageNode = [...documentXml.getElementsByTagName("*")].find((node) => node.hasAttribute?.("xml:lang") || node.hasAttribute?.("lang"));
      const language = root.getAttribute("xml:lang") || root.getAttribute("lang") || languageNode?.getAttribute("xml:lang") || languageNode?.getAttribute("lang") || "";
      const context = { frameRate, subFrameRate, tickRate };
      const nodes = [...documentXml.getElementsByTagNameNS("*", "p")];
      const cues = [];
      for (const node of nodes) {
        const begin = parseTtmlTime(node.getAttribute("begin"), context);
        let end = parseTtmlTime(node.getAttribute("end"), context);
        const duration = parseTtmlTime(node.getAttribute("dur"), context);
        if (!Number.isFinite(end) && Number.isFinite(begin) && Number.isFinite(duration)) end = begin + duration;
        const cueText = cleanCaptionText(readTtmlNodeText(node));
        if (Number.isFinite(begin) && Number.isFinite(end) && end > begin && cueText) cues.push({ start: begin, end, text: cueText });
      }
      cues.sort((a, b) => a.start - b.start || a.end - b.end);
      for (let index = 0; index < cues.length; index += 1) {
        if (!Number.isFinite(cues[index].end) && cues[index + 1]) cues[index].end = cues[index + 1].start;
      }
      return { cues: dedupeParsedCues(cues), language, format: "ttml" };
    } catch (_) {
      return { cues: [], language: "", format: "ttml" };
    }
  }

  function parseJsonTimedText(text) {
    try {
      const payload = JSON.parse(text);
      const cues = [];
      const languages = new Set();
      const seen = new Set();

      const visit = (value, depth = 0) => {
        if (!value || depth > 12 || typeof value !== "object" || seen.has(value)) return;
        seen.add(value);
        if (Array.isArray(value)) {
          for (const item of value) visit(item, depth + 1);
          return;
        }

        const cue = jsonObjectToCue(value);
        if (cue) cues.push(cue);
        const lang = value.language || value.languageCode || value.lang || value.locale;
        if (typeof lang === "string" && lang.length <= 20) languages.add(lang);
        for (const child of Object.values(value)) visit(child, depth + 1);
      };
      visit(payload);
      return { cues: dedupeParsedCues(cues), language: [...languages][0] || "", format: "json" };
    } catch (_) {
      return { cues: [], language: "", format: "json" };
    }
  }

  function jsonObjectToCue(value) {
    const startField = firstOwnField(value, ["tStartMs", "startTimeMs", "startMs", "beginMs", "start", "begin"]);
    const endField = firstOwnField(value, ["endTimeMs", "endMs", "end"]);
    const durationField = firstOwnField(value, ["dDurationMs", "durationMs", "durMs", "duration", "dur"]);
    if (!startField) return null;

    const start = parseJsonTime(startField.key, startField.value);
    let end = endField ? parseJsonTime(endField.key, endField.value) : NaN;
    const duration = durationField ? parseJsonTime(durationField.key, durationField.value) : NaN;
    if (!Number.isFinite(end) && Number.isFinite(duration)) end = start + duration;

    let cueText = "";
    if (typeof value.text === "string") cueText = value.text;
    else if (typeof value.utf8 === "string") cueText = value.utf8;
    else if (typeof value.caption === "string") cueText = value.caption;
    else if (typeof value.payload === "string") cueText = value.payload;
    else if (Array.isArray(value.segs)) cueText = value.segs.map((segment) => segment?.utf8 || segment?.text || "").join("");

    cueText = cleanCaptionMarkup(cueText);
    return Number.isFinite(start) && Number.isFinite(end) && end > start && cueText ? { start, end, text: cueText } : null;
  }

  function firstOwnField(object, names) {
    for (const key of names) if (Object.prototype.hasOwnProperty.call(object, key)) return { key, value: object[key] };
    return null;
  }

  function parseJsonTime(key, value) {
    if (typeof value === "string") return parseTtmlTime(value, { frameRate: 30, subFrameRate: 1, tickRate: 30 });
    const number = Number(value);
    if (!Number.isFinite(number)) return NaN;
    return /Ms$/.test(key) || /^tStartMs$/.test(key) ? number / 1000 : number;
  }

  function parseClockTime(value) {
    const normalized = String(value || "").replace(",", ".");
    const parts = normalized.split(":").map(Number);
    if (parts.some((part) => !Number.isFinite(part))) return NaN;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return NaN;
  }

  function parseTtmlTime(value, context) {
    if (value == null || value === "") return NaN;
    const raw = String(value).trim();
    let match = raw.match(/^(\d+):(\d{2}):(\d{2})(?:[.,](\d+))?$/);
    if (match) return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(`0.${match[4] || 0}`);
    match = raw.match(/^(\d+):(\d{2}):(\d{2}):(\d+)(?:\.(\d+))?$/);
    if (match) {
      const frames = Number(match[4]) + Number(`0.${match[5] || 0}`) / Math.max(1, context.subFrameRate || 1);
      return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + frames / Math.max(1, context.frameRate || 30);
    }
    match = raw.match(/^(-?\d+(?:\.\d+)?)(h|m|s|ms|f|t)$/i);
    if (!match) return Number.isFinite(Number(raw)) ? Number(raw) : NaN;
    const amount = Number(match[1]);
    const unit = match[2].toLowerCase();
    if (unit === "h") return amount * 3600;
    if (unit === "m") return amount * 60;
    if (unit === "s") return amount;
    if (unit === "ms") return amount / 1000;
    if (unit === "f") return amount / Math.max(1, context.frameRate || 30);
    if (unit === "t") return amount / Math.max(1, context.tickRate || 1);
    return NaN;
  }

  function attributeByLocalName(node, localName) {
    for (const attribute of node?.attributes || []) if (attribute.localName === localName || attribute.name === localName) return attribute.value;
    return "";
  }

  function readTtmlNodeText(node) {
    let result = "";
    for (const child of node.childNodes || []) {
      if (child.nodeType === Node.TEXT_NODE) result += child.nodeValue || "";
      else if (child.nodeType === Node.ELEMENT_NODE && child.localName === "br") result += "\n";
      else if (child.nodeType === Node.ELEMENT_NODE) result += readTtmlNodeText(child);
    }
    return result;
  }

  function cleanCaptionMarkup(value) {
    const markup = String(value || "").replace(/<br\s*\/?\s*>/gi, "\n");
    const parsed = new DOMParser().parseFromString(markup, "text/html");
    return cleanCaptionText(parsed.body?.textContent || "");
  }

  function cleanCaptionText(value) {
    return String(value || "")
      .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function dedupeParsedCues(cues) {
    const unique = [];
    const seen = new Set();
    for (const cue of cues.sort((a, b) => a.start - b.start || a.end - b.end)) {
      const key = `${Math.round(cue.start * 100)}:${Math.round(cue.end * 100)}:${normalizeCaptionForMatch(cue.text)}`;
      if (!cue.text || seen.has(key)) continue;
      seen.add(key);
      unique.push(cue);
    }
    return unique;
  }

  function inferNetflixCueOffset(cues) {
    if (!state.video || !cues.length) return 0;
    const existingByText = new Map();
    for (const line of state.lines) {
      const key = normalizeCaptionForMatch(line.text);
      if (key && !existingByText.has(key)) existingByText.set(key, line.start);
    }
    const offsets = [];
    for (const cue of cues) {
      const existingStart = existingByText.get(normalizeCaptionForMatch(cue.text));
      if (Number.isFinite(existingStart)) offsets.push(existingStart - cue.start);
    }
    if (offsets.length) return median(offsets);

    const currentTime = Number(state.video.currentTime || 0);
    if (cues.some((cue) => currentTime >= cue.start - 2 && currentTime <= cue.end + 2)) return 0;
    const visible = normalizeCaptionForMatch(extractVisibleCaption());
    if (visible) {
      const match = cues.find((cue) => {
        const text = normalizeCaptionForMatch(cue.text);
        return text === visible || (text.length > 8 && (text.includes(visible) || visible.includes(text)));
      });
      if (match) return currentTime - ((match.start + match.end) / 2);
    }
    return 0;
  }

  function mergeNetflixCues(incoming, payload, parsed) {
    if (!incoming.length) return;
    const merged = [...state.lines];
    for (const cue of incoming) {
      const normalized = normalizeCaptionForMatch(cue.text);
      const duplicateIndex = merged.findIndex((line) => {
        if (normalizeCaptionForMatch(line.text) !== normalized) return false;
        return Math.abs(line.start - cue.start) < 0.6 || (line.start <= cue.end && cue.start <= line.end);
      });
      if (duplicateIndex >= 0) {
        const existing = merged[duplicateIndex];
        if (existing.platform !== "netflix-network") merged[duplicateIndex] = { ...cue, translation: existing.translation || "" };
        else {
          existing.start = Math.min(existing.start, cue.start);
          existing.end = Math.max(existing.end, cue.end);
        }
      } else merged.push(cue);
    }

    merged.sort((a, b) => a.start - b.start || a.end - b.end);
    state.lines = merged.slice(-state.settings.maxTranscriptHistory);
    state.status = "netflix-network";
    const sourceKey = parsed.language || parsed.format;
    state.netflixSourceUrls.set(sourceKey, { url: payload.url || "", language: parsed.language || "", format: parsed.format });
    state.tracks = [...state.netflixSourceUrls.values()].map((source, index) => ({
      index,
      name: `Netflix ${source.language || source.format.toUpperCase()}`,
      languageCode: source.language || "",
      kind: "network"
    }));
    state.selectedTrackIndex = state.tracks.length ? 0 : -1;
    rebuildFrequencyMap();
    populateTrackSelect();
    renderTranscript();
    if (state.video) syncCurrentLine(true);
    renderStatus();
  }

  function normalizeCaptionForMatch(value) {
    return cleanCaptionText(value).toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }

  function median(values) {
    const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (!sorted.length) return 0;
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  function hashString(value) {
    let hash = 2166136261;
    for (const char of String(value || "")) {
      hash ^= char.codePointAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function ensureVideoAndUi() {
    const video = findMainVideo();
    if (!video) return;
    const container = findPlayerContainer(video);
    if (!container) return;

    const changed = state.video !== video || state.container !== container || !state.root?.isConnected;
    if (changed) {
      detachUi();
      state.video = video;
      state.container = container;
      mountUi();
      bindVideoEvents();
      if (PLATFORM === "netflix" && state.pendingNetflixPayloads.length) {
        const pending = state.pendingNetflixPayloads.splice(0);
        for (const item of pending) receiveNetflixSubtitlePayload(item.payload);
      }
      if (PLATFORM !== "youtube" || !state.lines.length) installCaptionObserver();
      if (PLATFORM === "youtube") requestYouTubeData();
    }
    applySettings();
  }

  function findMainVideo() {
    const videos = [...document.querySelectorAll("video")].filter((video) => video.isConnected);
    if (!videos.length) return null;
    return videos.sort((a, b) => (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight))[0];
  }

  function findPlayerContainer(video) {
    if (PLATFORM === "youtube") return document.querySelector("#movie_player") || video.parentElement;
    if (PLATFORM === "netflix") return video.closest(".watch-video") || video.closest("[data-uia='video-canvas']")?.parentElement || video.parentElement;
    if (PLATFORM === "disney") return video.closest("[class*='btm-media-player']") || video.parentElement?.parentElement || video.parentElement;
    if (PLATFORM === "prime") return video.closest("[class*='webPlayerSDKContainer']") || video.closest("[class*='player']") || video.parentElement;
    return video.parentElement;
  }

  function mountUi() {
    if (!state.container) return;
    const computed = getComputedStyle(state.container);
    if (computed.position === "static") state.container.style.position = "relative";

    const root = document.createElement("section");
    root.id = "lingualayer-studio-root";
    root.dataset.platform = PLATFORM;
    root.setAttribute("aria-label", "LinguaLayer Studio");

    const overlay = document.createElement("div");
    overlay.className = "ll-overlay";

    const toolbar = buildToolbar();
    const original = document.createElement("div");
    original.className = "ll-line ll-original";
    original.setAttribute("lang", "");
    const transliteration = document.createElement("div");
    transliteration.className = "ll-line ll-transliteration";
    const translation = document.createElement("div");
    translation.className = "ll-line ll-translation";
    overlay.append(toolbar, original, transliteration, translation);

    const panel = buildTranscriptPanel();
    const wordCard = document.createElement("aside");
    wordCard.className = "ll-word-card";
    wordCard.hidden = true;
    const toast = document.createElement("div");
    toast.className = "ll-toast";
    toast.hidden = true;

    root.append(overlay, panel, wordCard, toast);
    state.container.append(root);
    state.root = root;
    state.overlay = overlay;
    state.toolbar = toolbar;
    state.originalLine = original;
    state.transliterationLine = transliteration;
    state.translationLine = translation;
    state.panel = panel;
    state.wordCard = wordCard;
    state.toast = toast;

    populateTrackSelect();
    renderTranscript();
    renderCurrentLine();
  }

  function buildToolbar() {
    const toolbar = document.createElement("div");
    toolbar.className = "ll-toolbar";
    const buttons = [
      ["previous", "A", "Vorherige Zeile", "◀"],
      ["replay", "S", "Aktuelle Zeile wiederholen", "↺"],
      ["togglePlay", "Q", "Wiedergabe/Pause", "▶︎/Ⅱ"],
      ["next", "D", "Nächste Zeile", "▶"],
      ["savePhrase", "R", "Satz speichern", "★"],
      ["speak", "G", "Satz vorlesen", "🔊"],
      ["shadow", "", "Ausspracheaufnahme", "🎙"],
      ["toggleTranslation", "T", "Übersetzung ein-/ausblenden", "Ü"],
      ["togglePanel", "L", "Transkript öffnen/schließen", "☰"]
    ];
    for (const [command, hotkey, title, label] of buttons) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.command = command;
      button.title = hotkey ? `${title} (${hotkey})` : title;
      button.setAttribute("aria-label", title);
      button.textContent = label;
      toolbar.append(button);
    }
    const speed = document.createElement("select");
    speed.className = "ll-speed";
    speed.title = "Wiedergabegeschwindigkeit";
    for (const rate of [0.5, 0.65, 0.75, 0.85, 1, 1.15, 1.25, 1.5, 1.75, 2]) {
      const option = document.createElement("option");
      option.value = String(rate);
      option.textContent = `${rate}×`;
      speed.append(option);
    }
    speed.value = String(state.settings.playbackRate || 1);
    speed.addEventListener("change", () => {
      state.settings.playbackRate = Number(speed.value);
      if (state.video) state.video.playbackRate = state.settings.playbackRate;
      saveSettings();
    });
    toolbar.append(speed);
    return toolbar;
  }

  function buildTranscriptPanel() {
    const panel = document.createElement("aside");
    panel.className = "ll-panel";
    const header = document.createElement("div");
    header.className = "ll-panel-header";
    const title = document.createElement("strong");
    title.textContent = "Transkript";
    const status = document.createElement("span");
    status.className = "ll-status";
    status.dataset.role = "status";
    const close = document.createElement("button");
    close.type = "button";
    close.dataset.command = "togglePanel";
    close.textContent = "×";
    close.setAttribute("aria-label", "Transkript schließen");
    header.append(title, status, close);

    const controls = document.createElement("div");
    controls.className = "ll-panel-controls";
    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = "Im Transkript suchen …";
    search.addEventListener("input", renderTranscript);
    const trackSelect = document.createElement("select");
    trackSelect.title = "Untertitelspur";
    trackSelect.addEventListener("change", () => {
      if (PLATFORM === "youtube") loadYouTubeTrack(Number(trackSelect.value));
    });
    controls.append(search, trackSelect);

    const actions = document.createElement("div");
    actions.className = "ll-panel-actions";
    for (const [command, label] of [["exportSrt", "SRT"], ["exportVtt", "VTT"], ["exportTranscriptCsv", "CSV"], ["openStudio", "Studio"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.command = command;
      button.textContent = label;
      actions.append(button);
    }

    const list = document.createElement("div");
    list.className = "ll-transcript-list";
    panel.append(header, controls, actions, list);
    state.panelList = list;
    state.panelSearch = search;
    state.trackSelect = trackSelect;
    return panel;
  }

  function bindVideoEvents() {
    if (!state.video) return;
    state.video.addEventListener("timeupdate", syncCurrentLine);
    state.video.addEventListener("seeking", () => {
      state.suppressAutoPauseUntil = performance.now() + 800;
      clearAutoPause();
    });
    state.video.addEventListener("seeked", () => {
      syncCurrentLine(true);
      scheduleAutoPause();
    });
    state.video.addEventListener("play", scheduleAutoPause);
    state.video.addEventListener("pause", clearAutoPause);
    state.video.addEventListener("ratechange", scheduleAutoPause);
    state.video.playbackRate = Number(state.settings.playbackRate || 1);
  }

  function installCaptionObserver() {
    if (!state.container || state.captionObserver) return;
    state.captionObserver = new MutationObserver(readVisibleCaption);
    state.captionObserver.observe(state.container, { subtree: true, childList: true, characterData: true });
    readVisibleCaption();
  }

  function readVisibleCaption() {
    if (!state.settings.enabled || !state.video) return;
    const text = extractVisibleCaption();
    if (!text || text === state.lastFallbackText) return;
    const now = state.video.currentTime || 0;
    const previous = state.lines.at(-1);
    if (previous && previous.platform !== "youtube-full") previous.end = Math.max(previous.start + 0.2, now);
    const line = {
      id: `${PLATFORM}-${Date.now()}-${Math.round(now * 10)}`,
      start: now,
      end: now + 4,
      text,
      translation: "",
      transliteration: "",
      sourceLang: state.settings.targetLanguage,
      platform: `${PLATFORM}-live`
    };
    state.lines.push(line);
    if (state.lines.length > state.settings.maxTranscriptHistory) state.lines.shift();
    state.lastFallbackText = text;
    state.lastFallbackStart = now;
    state.currentIndex = state.lines.length - 1;
    rebuildFrequencyMap();
    renderCurrentLine();
    appendTranscriptLine(line, state.currentIndex);
    requestTranslationForLine(line, state.currentIndex);
    scheduleAutoPause();
  }

  function extractVisibleCaption() {
    const selectors = {
      youtube: [".ytp-caption-segment"],
      netflix: [".player-timedtext-text-container span", "[data-uia='player-subtitle'] span", "[data-uia='player-subtitle']"],
      disney: ["[class*='subtitle'] span", "[class*='captions'] span", "[class*='subtitle']"],
      prime: [".atvwebplayersdk-captions-text", "[class*='captionsText']", "[class*='caption'] span"]
    }[PLATFORM] || ["[class*='caption']", "[class*='subtitle']"];

    for (const selector of selectors) {
      const elements = [...state.container.querySelectorAll(selector)].filter(isVisibleElement);
      const text = [...new Set(elements.map((element) => element.textContent?.trim()).filter(Boolean))]
        .join(" ").replace(/\s+/g, " ").trim();
      if (text && text.length <= 500) return text;
    }
    return "";
  }

  function isVisibleElement(element) {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
  }

  function syncCurrentLine(force = false) {
    if (!state.video || !state.lines.length) return;
    const time = state.video.currentTime + 0.03;
    const index = findLineIndex(time);
    if (index < 0 || (!force && index === state.currentIndex)) return;
    state.previousIndex = state.currentIndex;
    state.currentIndex = index;
    const line = state.lines[index];
    state.seenLineIds.add(line.id);
    renderCurrentLine();
    highlightTranscriptIndex(index);
    requestTranslationForLine(line, index);
    scheduleAutoPause();
  }

  function findLineIndex(time) {
    let low = 0;
    let high = state.lines.length - 1;
    let result = -1;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const line = state.lines[mid];
      if (time < line.start) high = mid - 1;
      else {
        result = mid;
        low = mid + 1;
      }
    }
    if (result >= 0 && time <= state.lines[result].end + 0.35) return result;
    return result;
  }

  function renderCurrentLine() {
    if (!state.root) return;
    const line = state.lines[state.currentIndex];
    state.root.hidden = !state.settings.enabled;
    state.originalLine.hidden = !state.settings.showOriginal;
    state.translationLine.hidden = !state.settings.showTranslation;
    state.transliterationLine.hidden = !state.settings.showTransliteration;
    state.overlay.style.setProperty("--ll-bottom", `${Math.max(8, Math.min(94, state.settings.overlayPosition))}%`);
    state.overlay.style.setProperty("--ll-original-scale", String(state.settings.originalFontScale || 1));
    state.overlay.style.setProperty("--ll-translation-scale", String(state.settings.translationFontScale || 0.88));
    state.root.classList.toggle("ll-panel-open", Boolean(state.settings.panelOpen));
    state.root.classList.toggle("ll-panel-left", state.settings.panelSide === "left");
    state.root.dataset.revealMode = state.settings.revealMode;
    state.root.classList.toggle("ll-manual-revealed", state.manualTranslationVisible);

    renderWords(state.originalLine, line?.text || "");
    state.translationLine.textContent = line?.translation || (line?.text && state.settings.showTranslation ? "Übersetze …" : "");
    state.transliterationLine.textContent = line?.transliteration || "";
    renderStatus();
  }

  function renderWords(container, text) {
    container.replaceChildren();
    if (!text) return;
    const tokens = tokenize(text);
    for (const token of tokens) {
      if (!isWord(token)) {
        container.append(document.createTextNode(token));
        continue;
      }
      const normalized = normalizeWord(token);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ll-word";
      button.dataset.word = token;
      button.dataset.normalized = normalized;
      button.textContent = token;
      const saved = state.vocabularyMap.get(normalized);
      if (saved && state.settings.highlightSavedWords) {
        button.classList.add("ll-saved-word");
        button.dataset.stage = String(saved.stage || 0);
      }
      if (state.settings.frequencyHighlighting) {
        const count = state.frequencyMap.get(normalized) || 1;
        button.dataset.frequency = frequencyBand(count);
        button.title = `${token} · ${count}× im Transkript`;
      }
      container.append(button);
    }
  }

  function renderTranscript() {
    if (!state.panelList) return;
    const query = normalizeWord(state.panelSearch?.value || "");
    state.panelList.replaceChildren();
    const fragment = document.createDocumentFragment();
    let shown = 0;
    state.lines.forEach((line, index) => {
      if (query && !normalizeWord(`${line.text} ${line.translation}`).includes(query)) return;
      if (shown >= 1500) return;
      fragment.append(createTranscriptRow(line, index));
      shown += 1;
    });
    if (!shown) {
      const empty = document.createElement("div");
      empty.className = "ll-empty";
      empty.textContent = state.lines.length ? "Keine Treffer." : "Noch keine Untertitel erfasst.";
      fragment.append(empty);
    }
    state.panelList.append(fragment);
    highlightTranscriptIndex(state.currentIndex);
    renderStatus();
  }

  function appendTranscriptLine(line, index) {
    if (!state.panelList) return;
    state.panelList.append(createTranscriptRow(line, index));
    if (state.panelList.children.length > 1500) state.panelList.firstElementChild?.remove();
    highlightTranscriptIndex(index);
  }

  function createTranscriptRow(line, index) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "ll-transcript-row";
    row.dataset.index = String(index);
    const time = document.createElement("span");
    time.className = "ll-transcript-time";
    time.textContent = formatTime(line.start);
    const body = document.createElement("span");
    body.className = "ll-transcript-body";
    const original = document.createElement("span");
    original.className = "ll-transcript-original";
    original.textContent = line.text;
    const translation = document.createElement("span");
    translation.className = "ll-transcript-translation";
    translation.textContent = line.translation || "";
    body.append(original, translation);
    row.append(time, body);
    return row;
  }

  function highlightTranscriptIndex(index) {
    if (!state.panelList) return;
    state.panelList.querySelector(".ll-current")?.classList.remove("ll-current");
    const row = state.panelList.querySelector(`[data-index="${index}"]`);
    if (!row) return;
    row.classList.add("ll-current");
    if (state.settings.panelOpen) row.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  async function requestTranslationForLine(line, index) {
    if (!line || !state.settings.showTranslation || line.translation) return;
    const requestId = ++state.currentTranslationRequest;
    const result = await browser.runtime.sendMessage({
      type: "translate",
      text: line.text,
      sourceLang: line.sourceLang || state.settings.targetLanguage,
      targetLang: state.settings.nativeLanguage,
      provider: state.settings.translationProvider
    });
    if (!result?.ok) {
      if (index === state.currentIndex) {
        state.translationLine.textContent = `Übersetzung fehlgeschlagen: ${result?.error || "unbekannter Fehler"}`;
      }
      return;
    }
    line.translation = result.translation;
    line.transliteration = result.transliteration || "";
    const row = state.panelList?.querySelector(`[data-index="${index}"] .ll-transcript-translation`);
    if (row) row.textContent = line.translation;
    if (index === state.currentIndex && requestId <= state.currentTranslationRequest) renderCurrentLine();
  }

  function scheduleAutoPause() {
    clearAutoPause();
    if (!state.settings.autoPause || !state.video || state.video.paused) return;
    if (performance.now() < state.suppressAutoPauseUntil) return;
    const line = state.lines[state.currentIndex];
    if (!line) return;
    const remaining = Math.max(0, line.end - state.video.currentTime);
    const delay = remaining * 1000 / Math.max(0.25, state.video.playbackRate) + Number(state.settings.autoPauseDelayMs || 0);
    state.autoPauseTimer = window.setTimeout(() => {
      if (!state.video || state.video.paused) return;
      state.video.pause();
      state.autoPauseWaiting = true;
      showToast("Zeile beendet · Q oder D zum Fortsetzen");
    }, Math.max(40, delay));
  }

  function clearAutoPause() {
    if (state.autoPauseTimer) window.clearTimeout(state.autoPauseTimer);
    state.autoPauseTimer = 0;
  }

  async function showWordCard(word, anchor) {
    const cleanWord = String(word || "").trim();
    if (!cleanWord || !state.wordCard) return;
    if (state.settings.clickPausesVideo && state.video && !state.video.paused) state.video.pause();
    const normalized = normalizeWord(cleanWord);
    const existing = state.vocabularyMap.get(normalized);
    const line = state.lines[state.currentIndex];
    state.wordCard.hidden = false;
    state.wordCard.replaceChildren();

    const header = document.createElement("div");
    header.className = "ll-card-header";
    const title = document.createElement("strong");
    title.textContent = cleanWord;
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.dataset.command = "closeWordCard";
    header.append(title, close);

    const translation = document.createElement("div");
    translation.className = "ll-card-translation";
    translation.textContent = existing?.translation || "Übersetze …";
    const transliteration = document.createElement("div");
    transliteration.className = "ll-card-transliteration";
    transliteration.textContent = existing?.transliteration || "";
    const context = document.createElement("div");
    context.className = "ll-card-context";
    context.textContent = line?.text || "";

    const stages = document.createElement("div");
    stages.className = "ll-stage-row";
    for (let stage = 0; stage <= 5; stage += 1) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.stage = String(stage);
      button.dataset.cardWord = cleanWord;
      button.textContent = stage === 0 ? "Neu" : String(stage);
      button.title = stage === 5 ? "Beherrscht" : `Lernstufe ${stage}`;
      button.classList.toggle("active", Number(existing?.stage || 0) === stage);
      stages.append(button);
    }

    const actions = document.createElement("div");
    actions.className = "ll-card-actions";
    for (const [command, label] of [["saveWord", existing ? "Aktualisieren" : "Speichern"], ["speakWord", "Vorlesen"], ["aiWord", "AI erklären"], ["ankiWord", "Anki"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.command = command;
      button.dataset.cardWord = cleanWord;
      button.textContent = label;
      actions.append(button);
    }
    const aiBox = document.createElement("div");
    aiBox.className = "ll-ai-box";
    aiBox.hidden = true;
    state.wordCard.append(header, translation, transliteration, context, stages, actions, aiBox);
    positionWordCard(anchor);

    if (!existing?.translation) {
      const result = await browser.runtime.sendMessage({
        type: "translate",
        text: cleanWord,
        sourceLang: line?.sourceLang || state.settings.targetLanguage,
        targetLang: state.settings.nativeLanguage,
        provider: state.settings.translationProvider
      });
      translation.textContent = result?.ok ? result.translation : `Fehler: ${result?.error || "Übersetzung fehlgeschlagen"}`;
      transliteration.textContent = result?.transliteration || "";
      state.wordCard.dataset.translation = result?.ok ? result.translation : "";
      state.wordCard.dataset.transliteration = result?.transliteration || "";
    } else {
      state.wordCard.dataset.translation = existing.translation;
      state.wordCard.dataset.transliteration = existing.transliteration || "";
    }
    state.wordCard.dataset.word = cleanWord;
  }

  function positionWordCard(anchor) {
    const rootRect = state.root.getBoundingClientRect();
    const rect = anchor.getBoundingClientRect();
    const left = Math.max(12, Math.min(rootRect.width - 340, rect.left - rootRect.left - 80));
    const top = Math.max(12, rect.top - rootRect.top - 300);
    state.wordCard.style.left = `${left}px`;
    state.wordCard.style.top = `${top}px`;
  }

  async function saveWord(word, stageOverride = null) {
    const cleanWord = String(word || "").trim();
    const normalized = normalizeWord(cleanWord);
    if (!normalized) return;
    const line = state.lines[state.currentIndex];
    const existing = state.vocabularyMap.get(normalized);
    const translation = state.wordCard?.dataset.translation || existing?.translation || "";
    const transliteration = state.wordCard?.dataset.transliteration || existing?.transliteration || "";
    const now = new Date().toISOString();
    const item = {
      ...(existing || {}),
      key: existing?.key || `${normalized}\u0000${state.settings.nativeLanguage}`,
      word: cleanWord,
      normalized,
      translation,
      transliteration,
      sentence: line?.text || "",
      sentenceTranslation: line?.translation || "",
      sourceLang: line?.sourceLang || state.settings.targetLanguage,
      targetLang: state.settings.nativeLanguage,
      videoTitle: currentTitle(),
      videoUrl: location.href,
      videoTime: line?.start ?? state.video?.currentTime ?? 0,
      platform: PLATFORM,
      stage: stageOverride == null ? Number(existing?.stage || 1) : Number(stageOverride),
      savedAt: existing?.savedAt || now,
      updatedAt: now,
      review: existing?.review || { dueAt: now, intervalDays: 0, ease: 2.5, reps: 0, lapses: 0 }
    };
    const filtered = state.vocabulary.filter((entry) => entry.key !== item.key);
    state.vocabulary = [item, ...filtered].slice(0, state.settings.maxVocabulary);
    await browser.storage.local.set({ vocabulary: state.vocabulary });
    rebuildVocabularyMap();
    state.session.wordsSaved += existing ? 0 : 1;
    renderCurrentLine();
    showToast(stageOverride == null ? "Wort gespeichert" : `Lernstufe ${stageOverride} gespeichert`);
    return item;
  }

  async function savePhrase() {
    const line = state.lines[state.currentIndex];
    if (!line) return;
    if (!line.translation) await requestTranslationForLine(line, state.currentIndex);
    const { phrases = [] } = await browser.storage.local.get("phrases");
    const key = `${location.href.split("&t=")[0]}\u0000${Math.round(line.start * 10)}`;
    const item = {
      key,
      phrase: line.text,
      translation: line.translation || "",
      sourceLang: line.sourceLang || state.settings.targetLanguage,
      targetLang: state.settings.nativeLanguage,
      videoTitle: currentTitle(),
      videoUrl: location.href,
      videoTime: line.start,
      platform: PLATFORM,
      stage: 1,
      savedAt: new Date().toISOString(),
      review: { dueAt: new Date().toISOString(), intervalDays: 0, ease: 2.5, reps: 0, lapses: 0 }
    };
    const next = [item, ...phrases.filter((entry) => entry.key !== key)].slice(0, 5000);
    await browser.storage.local.set({ phrases: next });
    state.session.phrasesSaved += 1;
    showToast("Satz gespeichert");
  }

  async function aiExplainWord(word) {
    const line = state.lines[state.currentIndex];
    const box = state.wordCard?.querySelector(".ll-ai-box");
    if (!box) return;
    box.hidden = false;
    box.textContent = "AI analysiert …";
    const result = await browser.runtime.sendMessage({
      type: "aiExplain",
      text: word,
      context: line?.text || "",
      sourceLang: line?.sourceLang || state.settings.targetLanguage,
      targetLang: state.settings.nativeLanguage
    });
    box.textContent = result?.ok ? result.explanation : result?.error || "AI-Erklärung fehlgeschlagen.";
  }

  async function sendWordToAnki(word) {
    const normalized = normalizeWord(word);
    const item = state.vocabularyMap.get(normalized) || await saveWord(word);
    const result = await browser.runtime.sendMessage({ type: "ankiAdd", item });
    showToast(result?.ok ? "Zu Anki gesendet" : `Anki: ${result?.error || "Fehler"}`);
  }

  function speak(text, language = "") {
    if (!text || !("speechSynthesis" in window)) {
      showToast("Sprachausgabe ist in diesem Browser nicht verfügbar.");
      return;
    }
    speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = normalizeSpeechLanguage(language || state.lines[state.currentIndex]?.sourceLang || state.settings.targetLanguage);
    utterance.rate = Math.min(1, Math.max(0.55, state.video?.playbackRate || 0.9));
    speechSynthesis.speak(utterance);
  }

  function startShadowing() {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const line = state.lines[state.currentIndex];
    if (!Recognition || !line) {
      showToast("Firefox stellt hier keine verlässliche Spracherkennung bereit. Vorlesen funktioniert trotzdem.");
      return;
    }
    const recognition = new Recognition();
    recognition.lang = normalizeSpeechLanguage(line.sourceLang || state.settings.targetLanguage);
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    showToast("Sprich jetzt …");
    recognition.onresult = (event) => {
      const heard = event.results?.[0]?.[0]?.transcript || "";
      const score = similarity(normalizeWord(line.text), normalizeWord(heard));
      showToast(`Erkannt: “${heard}” · Ähnlichkeit ${Math.round(score * 100)} %`, 5500);
    };
    recognition.onerror = (event) => showToast(`Spracherkennung: ${event.error || "Fehler"}`);
    recognition.start();
  }

  function executeCommand(command, element = null) {
    switch (command) {
      case "previous": return seekToIndex(Math.max(0, state.currentIndex - 1), true);
      case "replay": return seekToIndex(state.currentIndex, true);
      case "togglePlay": return togglePlay();
      case "next": return seekToIndex(Math.min(state.lines.length - 1, state.currentIndex + 1), true);
      case "savePhrase": return savePhrase();
      case "speak": return speak(state.lines[state.currentIndex]?.text || "", state.lines[state.currentIndex]?.sourceLang);
      case "shadow": return startShadowing();
      case "toggleTranslation": return toggleTranslationReveal();
      case "togglePanel": return togglePanel();
      case "exportSrt": return exportTranscript("srt");
      case "exportVtt": return exportTranscript("vtt");
      case "exportTranscriptCsv": return exportTranscript("csv");
      case "openStudio": return browser.runtime.sendMessage({ type: "openStudio" });
      case "closeWordCard": state.wordCard.hidden = true; return;
      case "saveWord": return saveWord(element?.dataset.cardWord || state.wordCard?.dataset.word);
      case "speakWord": return speak(element?.dataset.cardWord || state.wordCard?.dataset.word, state.lines[state.currentIndex]?.sourceLang);
      case "aiWord": return aiExplainWord(element?.dataset.cardWord || state.wordCard?.dataset.word);
      case "ankiWord": return sendWordToAnki(element?.dataset.cardWord || state.wordCard?.dataset.word);
      default: return undefined;
    }
  }

  function onDocumentClick(event) {
    const commandButton = event.target.closest?.("[data-command]");
    if (commandButton && state.root?.contains(commandButton)) {
      event.preventDefault();
      event.stopPropagation();
      executeCommand(commandButton.dataset.command, commandButton);
      return;
    }

    const stageButton = event.target.closest?.(".ll-stage-row [data-stage]");
    if (stageButton && state.wordCard?.contains(stageButton)) {
      event.preventDefault();
      saveWord(stageButton.dataset.cardWord, Number(stageButton.dataset.stage));
      state.wordCard.querySelectorAll(".ll-stage-row button").forEach((button) => button.classList.toggle("active", button === stageButton));
      return;
    }

    const wordButton = event.target.closest?.(".ll-word");
    if (wordButton && state.root?.contains(wordButton)) {
      event.preventDefault();
      event.stopPropagation();
      showWordCard(wordButton.dataset.word, wordButton);
      return;
    }

    const transcriptRow = event.target.closest?.(".ll-transcript-row");
    if (transcriptRow && state.panel?.contains(transcriptRow)) {
      event.preventDefault();
      seekToIndex(Number(transcriptRow.dataset.index), false);
      return;
    }

    if (state.wordCard && !state.wordCard.hidden && !state.wordCard.contains(event.target)) state.wordCard.hidden = true;
  }

  function onContextMenu(event) {
    const wordButton = event.target.closest?.(".ll-word");
    if (!wordButton || !state.root?.contains(wordButton)) return;
    event.preventDefault();
    saveWord(wordButton.dataset.word);
  }

  function onKeyDown(event) {
    if (!state.settings.enabled || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || target?.isContentEditable) return;
    const map = { a: "previous", s: "replay", d: "next", q: "togglePlay", r: "savePhrase", g: "speak", t: "toggleTranslation", l: "togglePanel" };
    const command = map[event.key.toLowerCase()];
    if (!command) return;
    event.preventDefault();
    event.stopPropagation();
    executeCommand(command);
  }

  function onRuntimeMessage(message) {
    if (!message || typeof message.type !== "string") return undefined;
    if (message.type === "getPageStatus") {
      return Promise.resolve({
        ok: true,
        platform: PLATFORM,
        title: currentTitle(),
        hasVideo: Boolean(state.video),
        status: state.status,
        lines: state.lines.length,
        currentIndex: state.currentIndex,
        tracks: state.tracks.map((track, index) => ({ index, name: track.name, languageCode: track.languageCode, kind: track.kind })),
        selectedTrackIndex: state.selectedTrackIndex
      });
    }
    if (message.type === "netflixSubtitlePayload" && PLATFORM === "netflix") {
      receiveNetflixSubtitlePayload(message.payload);
      return Promise.resolve({ ok: true });
    }
    if (message.type === "pageCommand") {
      executeCommand(message.command);
      return Promise.resolve({ ok: true });
    }
    if (message.type === "reloadTranscript" && PLATFORM === "youtube") {
      requestYouTubeData();
      return Promise.resolve({ ok: true });
    }
    return undefined;
  }

  function togglePlay() {
    if (!state.video) return;
    if (state.video.paused) {
      state.autoPauseWaiting = false;
      state.suppressAutoPauseUntil = performance.now() + 500;
      state.video.play().catch(() => {});
    } else state.video.pause();
  }

  function seekToIndex(index, autoplay) {
    const line = state.lines[index];
    if (!state.video || !line) return;
    state.currentIndex = index;
    state.suppressAutoPauseUntil = performance.now() + 900;
    state.autoPauseWaiting = false;
    state.video.currentTime = Math.max(0, line.start + 0.015);
    renderCurrentLine();
    highlightTranscriptIndex(index);
    if (autoplay) state.video.play().catch(() => {});
  }

  function toggleTranslationReveal() {
    if (state.settings.revealMode === "always") {
      state.settings.showTranslation = !state.settings.showTranslation;
      saveSettings();
    } else {
      state.manualTranslationVisible = !state.manualTranslationVisible;
      renderCurrentLine();
    }
  }

  function togglePanel() {
    state.settings.panelOpen = !state.settings.panelOpen;
    saveSettings();
    renderCurrentLine();
  }

  async function exportTranscript(format) {
    if (!state.lines.length) return showToast("Kein Transkript vorhanden.");
    const title = currentTitle();
    let text = "";
    let extension = format;
    let mime = "text/plain;charset=utf-8";
    if (format === "srt") {
      text = state.lines.map((line, index) => `${index + 1}\n${formatTimestamp(line.start, ",")} --> ${formatTimestamp(line.end, ",")}\n${line.text}${line.translation ? `\n${line.translation}` : ""}\n`).join("\n");
    } else if (format === "vtt") {
      text = `WEBVTT\n\n${state.lines.map((line) => `${formatTimestamp(line.start, ".")} --> ${formatTimestamp(line.end, ".")}\n${line.text}${line.translation ? `\n${line.translation}` : ""}\n`).join("\n")}`;
      mime = "text/vtt;charset=utf-8";
    } else {
      text = [["start", "end", "original", "translation"], ...state.lines.map((line) => [line.start, line.end, line.text, line.translation])]
        .map((row) => row.map(csvCell).join(",")).join("\r\n");
      extension = "csv";
      mime = "text/csv;charset=utf-8";
    }
    await browser.runtime.sendMessage({ type: "downloadText", filename: `${title}.${extension}`, text, mime });
  }

  function populateTrackSelect() {
    if (!state.trackSelect) return;
    state.trackSelect.replaceChildren();
    if (!state.tracks.length) {
      const option = document.createElement("option");
      option.textContent = "Live-Untertitel";
      option.value = "-1";
      state.trackSelect.append(option);
      state.trackSelect.disabled = true;
      return;
    }
    state.trackSelect.disabled = PLATFORM !== "youtube";
    state.tracks.forEach((track, index) => {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = `${track.name}${track.kind === "asr" ? " (automatisch)" : ""}`;
      state.trackSelect.append(option);
    });
    state.trackSelect.value = String(state.selectedTrackIndex >= 0 ? state.selectedTrackIndex : selectBestTrack(state.tracks));
  }

  function renderStatus() {
    const status = state.panel?.querySelector("[data-role='status']");
    if (!status) return;
    const labels = {
      initializing: "Start …",
      "loading-transcript": "Lädt …",
      "full-transcript": `${state.lines.length} Zeilen`,
      "netflix-network": `${state.lines.length} Netflix-Zeilen`,
      "live-captions-only": "Live-Modus"
    };
    status.textContent = labels[state.status] || `${state.lines.length} Zeilen`;
  }

  function applySettings() {
    if (!state.root) return;
    state.root.hidden = !state.settings.enabled;
    state.root.classList.toggle("ll-hide-native", Boolean(state.settings.hideNativeCaptions));
    state.root.classList.toggle("ll-panel-open", Boolean(state.settings.panelOpen));
    state.root.classList.toggle("ll-panel-left", state.settings.panelSide === "left");
    if (state.video && state.video.playbackRate !== Number(state.settings.playbackRate)) state.video.playbackRate = Number(state.settings.playbackRate || 1);
    toggleNativeCaptions();
    renderCurrentLine();
  }

  function toggleNativeCaptions() {
    if (!state.container) return;
    state.container.classList.toggle("lingualayer-hide-native-captions", Boolean(state.settings.enabled && state.settings.hideNativeCaptions));
  }

  async function onStorageChanged(changes, areaName) {
    if (areaName !== "local") return;
    if (changes.settings) {
      const previous = state.settings;
      state.settings = { ...LINGUALAYER_DEFAULTS, ...(changes.settings.newValue || {}) };
      applySettings();
      if (PLATFORM === "youtube" && (
        previous.nativeLanguage !== state.settings.nativeLanguage ||
        previous.sourceTrackLanguage !== state.settings.sourceTrackLanguage ||
        previous.translationMode !== state.settings.translationMode
      )) {
        if (state.tracks.length) loadYouTubeTrack(selectBestTrack(state.tracks));
        else requestYouTubeData();
      }
    }
    if (changes.vocabulary) {
      state.vocabulary = Array.isArray(changes.vocabulary.newValue) ? changes.vocabulary.newValue : [];
      rebuildVocabularyMap();
      renderCurrentLine();
    }
  }

  async function saveSettings() {
    await browser.storage.local.set({ settings: { ...state.settings } });
  }

  function rebuildVocabularyMap() {
    state.vocabularyMap = new Map();
    for (const item of state.vocabulary) {
      const normalized = item.normalized || normalizeWord(item.word || "");
      if (normalized) state.vocabularyMap.set(normalized, item);
    }
  }

  function rebuildFrequencyMap() {
    state.frequencyMap = new Map();
    for (const line of state.lines) {
      for (const token of tokenize(line.text)) {
        if (!isWord(token)) continue;
        const normalized = normalizeWord(token);
        state.frequencyMap.set(normalized, (state.frequencyMap.get(normalized) || 0) + 1);
      }
    }
  }

  function frequencyBand(count) {
    if (count >= 12) return "very-common";
    if (count >= 5) return "common";
    if (count >= 2) return "uncommon";
    return "rare";
  }

  function handleNavigation() {
    persistSession();
    state.url = location.href;
    clearAutoPause();
    state.lines = [];
    state.tracks = [];
    state.selectedTrackIndex = -1;
    state.currentIndex = -1;
    state.previousIndex = -1;
    state.lastFallbackText = "";
    state.netflixPayloadFingerprints.clear();
    state.netflixSourceUrls.clear();
    state.pendingNetflixPayloads = [];
    state.status = "initializing";
    state.captionObserver?.disconnect();
    state.captionObserver = null;
    detachUi();
    startSession();
    if (PLATFORM === "youtube") setTimeout(requestYouTubeData, 700);
    if (PLATFORM === "netflix") setTimeout(requestNetflixBacklog, 300);
  }

  function detachUi() {
    state.captionObserver?.disconnect();
    state.captionObserver = null;
    if (state.container) state.container.classList.remove("lingualayer-hide-native-captions");
    state.root?.remove();
    state.root = null;
    state.overlay = null;
    state.originalLine = null;
    state.translationLine = null;
    state.transliterationLine = null;
    state.toolbar = null;
    state.panel = null;
    state.panelList = null;
    state.panelSearch = null;
    state.trackSelect = null;
    state.wordCard = null;
    state.toast = null;
    state.video = null;
    state.container = null;
  }

  function startSession() {
    state.session = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      platform: PLATFORM,
      title: currentTitle(),
      url: location.href,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      activeSeconds: 0,
      linesSeen: 0,
      wordsSaved: 0,
      phrasesSaved: 0
    };
    state.seenLineIds.clear();
  }

  async function persistSession() {
    if (!state.session) return;
    const elapsed = Math.max(0, (Date.now() - new Date(state.session.startedAt).getTime()) / 1000);
    state.session.activeSeconds = Math.round(elapsed);
    state.session.linesSeen = state.seenLineIds.size;
    state.session.updatedAt = new Date().toISOString();
    state.session.title = currentTitle();
    const { sessions = [] } = await browser.storage.local.get("sessions");
    const next = [state.session, ...sessions.filter((item) => item.id !== state.session.id)].slice(0, 500);
    await browser.storage.local.set({ sessions: next });
  }

  function showToast(message, duration = 2600) {
    if (!state.toast) return;
    state.toast.textContent = message;
    state.toast.hidden = false;
    clearTimeout(state.toast._timer);
    state.toast._timer = setTimeout(() => { if (state.toast) state.toast.hidden = true; }, duration);
  }

  function tokenize(text) {
    return String(text || "").match(/[\p{L}\p{M}\p{N}'’\-]+|\s+|[^\s\p{L}\p{M}\p{N}'’\-]+/gu) || [];
  }

  function isWord(token) {
    return /^[\p{L}\p{M}\p{N}'’\-]+$/u.test(token);
  }

  function normalizeWord(value) {
    return String(value || "").normalize("NFKC").toLocaleLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  }

  function languageMatches(a, b) {
    const left = String(a || "").toLowerCase();
    const right = String(b || "").toLowerCase();
    return left === right || left.split("-")[0] === right.split("-")[0];
  }

  function normalizeSpeechLanguage(code) {
    const map = { "zh-CN": "zh-CN", "zh-TW": "zh-TW", auto: document.documentElement.lang || "en-US" };
    return map[code] || code || "en-US";
  }

  function similarity(a, b) {
    if (!a && !b) return 1;
    if (!a || !b) return 0;
    const distance = levenshtein(a, b);
    return 1 - distance / Math.max(a.length, b.length);
  }

  function levenshtein(a, b) {
    const matrix = Array.from({ length: b.length + 1 }, (_, row) => [row]);
    for (let column = 0; column <= a.length; column += 1) matrix[0][column] = column;
    for (let row = 1; row <= b.length; row += 1) {
      for (let column = 1; column <= a.length; column += 1) {
        matrix[row][column] = b[row - 1] === a[column - 1]
          ? matrix[row - 1][column - 1]
          : Math.min(matrix[row - 1][column - 1], matrix[row][column - 1], matrix[row - 1][column]) + 1;
      }
    }
    return matrix[b.length][a.length];
  }

  function currentTitle() {
    return document.title.replace(/\s*[-|]\s*(YouTube|Netflix|Prime Video|Disney\+)\s*$/i, "").trim() || "Video";
  }

  function formatTime(seconds) {
    const value = Math.max(0, Math.floor(Number(seconds || 0)));
    const hours = Math.floor(value / 3600);
    const minutes = Math.floor((value % 3600) / 60);
    const rest = value % 60;
    return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}` : `${minutes}:${String(rest).padStart(2, "0")}`;
  }

  function formatTimestamp(seconds, separator) {
    const milliseconds = Math.max(0, Math.round(Number(seconds || 0) * 1000));
    const hours = Math.floor(milliseconds / 3600000);
    const minutes = Math.floor((milliseconds % 3600000) / 60000);
    const secs = Math.floor((milliseconds % 60000) / 1000);
    const ms = milliseconds % 1000;
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}${separator}${String(ms).padStart(3, "0")}`;
  }

  function csvCell(value) {
    return `"${String(value ?? "").replaceAll('"', '""')}"`;
  }
})();
