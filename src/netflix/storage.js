(function (scope) {
  "use strict";

  const PHRASES_KEY = "lingualayerNetflixPhrases";
  const SETTINGS_KEY = "lingualayerNetflixSettings";
  const WORDS_KEY = "lingualayerNetflixWords";
  const phraseFields = [
    "id",
    "platform",
    "videoId",
    "packageId",
    "videoTitle",
    "seriesTitle",
    "episodeTitle",
    "seasonNumber",
    "episodeNumber",
    "sourceLanguage",
    "targetLanguage",
    "sourceTrackId",
    "sourceTrackLabel",
    "sourceTrackType",
    "targetTrackId",
    "targetTrackLabel",
    "targetTrackType",
    "audioTrackId",
    "audioTrackLanguage",
    "audioTrackLabel",
    "cueIndex",
    "startMs",
    "endMs",
    "sourceText",
    "targetText",
    "previousSourceText",
    "nextSourceText",
    "previousTargetText",
    "nextTargetText",
    "watchUrl",
    "createdAt"
  ];
  const defaults = Object.freeze({
    targetLanguage: "en",
    translationMode: "human",
    targetTrackId: "",
    subtitleSize: 24,
    targetSubtitleSize: 18,
    autoPause: false,
    panelWidth: 380,
    showSource: true,
    showTarget: true,
    nativeCaptionMode: "overlay",
    subtitleBackgroundOpacity: 86,
    highlightVocabulary: true,
    playbackRate: 1
  });

  function localArea() {
    const extension = scope.browser || scope.chrome;
    return extension?.storage?.local || null;
  }

  function shortText(value, limit) {
    return String(value ?? "").slice(0, limit);
  }

  function shortOptionalNumber(value) {
    if (value === null || value === undefined || value === "") {
      return null;
    }
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? Math.round(number) : null;
  }

  function phraseId(value) {
    const sourceTrack = value?.sourceTrackId || value?.sourceDownloadableId ||
      value?.sourceLanguage;
    const targetTrack = value?.targetTrackId || value?.targetDownloadableId ||
      value?.targetLanguage;
    const audioTrack = value?.audioTrackId || value?.audioTrackLanguage;
    return [
      "netflix",
      shortText(value?.videoId, 80),
      shortText(sourceTrack, 160),
      shortText(targetTrack, 160),
      shortText(audioTrack, 160),
      Math.max(0, Math.round(Number(value?.startMs) || 0)),
      Math.max(0, Math.round(Number(value?.endMs) || 0))
    ].join("|");
  }

  function normalizePhrase(value) {
    const startMs = Math.max(0, Math.round(Number(value?.startMs) || 0));
    const endMs = Math.max(startMs + 1,
      Math.round(Number(value?.endMs) || startMs + 1));
    const videoId = shortText(value?.videoId, 80);
    const watchUrl = /^https:\/\/www\.netflix\.com\/watch\//.test(
      String(value?.watchUrl || "")
    ) ? shortText(value.watchUrl, 500) : videoId ?
      `https://www.netflix.com/watch/${encodeURIComponent(videoId)}?t=${
        Math.floor(startMs / 1000)}` : "";
    const phrase = {
      platform: "netflix",
      videoId,
      packageId: shortText(value?.packageId, 80),
      videoTitle: shortText(value?.videoTitle, 500),
      titleParts: (Array.isArray(value?.titleParts) ? value.titleParts : [])
        .slice(0, 12).map((part) => shortText(part, 200)).filter(Boolean),
      seriesTitle: shortText(value?.seriesTitle, 300),
      episodeTitle: shortText(value?.episodeTitle, 300),
      seasonNumber: shortOptionalNumber(value?.seasonNumber),
      episodeNumber: shortOptionalNumber(value?.episodeNumber),
      viewableType: shortText(value?.viewableType, 40),
      sourceLanguage: shortText(value?.sourceLanguage || "und", 40),
      targetLanguage: shortText(value?.targetLanguage || "und", 40),
      sourceTrackId: shortText(value?.sourceTrackId, 160),
      sourceTrackLabel: shortText(value?.sourceTrackLabel, 200),
      sourceTrackType: shortText(value?.sourceTrackType, 60),
      sourceDownloadableId: shortText(value?.sourceDownloadableId, 160),
      targetTrackId: shortText(value?.targetTrackId, 160),
      targetTrackLabel: shortText(value?.targetTrackLabel, 200),
      targetTrackType: shortText(value?.targetTrackType, 60),
      targetDownloadableId: shortText(value?.targetDownloadableId, 160),
      audioTrackId: shortText(value?.audioTrackId, 160),
      audioTrackLanguage: shortText(value?.audioTrackLanguage || "und", 40),
      audioTrackLabel: shortText(value?.audioTrackLabel, 200),
      cueIndex: Math.max(0, Math.round(Number(value?.cueIndex) || 0)),
      startMs,
      endMs,
      sourceText: shortText(value?.sourceText, 20_000),
      targetText: shortText(value?.targetText, 20_000),
      previousSourceText: shortText(value?.previousSourceText, 20_000),
      nextSourceText: shortText(value?.nextSourceText, 20_000),
      previousTargetText: shortText(value?.previousTargetText, 20_000),
      nextTargetText: shortText(value?.nextTargetText, 20_000),
      watchUrl,
      createdAt: shortText(value?.createdAt || new Date().toISOString(), 40)
    };
    phrase.id = shortText(phraseId(phrase), 500);
    return phrase.id && phrase.videoId && phrase.sourceText ? phrase : null;
  }

  function normalizePhrases(items) {
    const normalized = [];
    const seen = new Set();
    for (const value of (Array.isArray(items) ? items : []).slice(0, 5000)) {
      const phrase = normalizePhrase(value);
      if (phrase && !seen.has(phrase.id)) {
        seen.add(phrase.id);
        normalized.push(phrase);
      }
    }
    return normalized;
  }

  async function loadPhrases() {
    const area = localArea();
    if (!area) {
      return [];
    }
    const stored = await area.get(PHRASES_KEY);
    return normalizePhrases(stored?.[PHRASES_KEY]);
  }

  async function storePhrases(items) {
    const normalized = normalizePhrases(items);
    const area = localArea();
    if (area) {
      await area.set({ [PHRASES_KEY]: normalized });
    }
    return normalized;
  }

  async function togglePhrase(value) {
    const phrase = normalizePhrase(value);
    const items = await loadPhrases();
    if (!phrase) {
      return { saved: false, items };
    }
    const index = items.findIndex((item) => item.id === phrase.id);
    if (index >= 0) {
      items.splice(index, 1);
      return { saved: false, items: await storePhrases(items) };
    }
    items.unshift(phrase);
    return { saved: true, items: await storePhrases(items) };
  }

  async function removePhrase(id) {
    const items = await loadPhrases();
    return storePhrases(items.filter((item) => item.id !== id));
  }

  function normalizeWord(value) {
    return shortText(value, 80).normalize("NFKC").toLocaleLowerCase()
      .replace(/^[^\p{L}\p{M}]+|[^\p{L}\p{M}'-]+$/gu, "").trim();
  }

  function wordId(language, word) {
    return `${shortText(language || "und", 40)}|${normalizeWord(word)}`;
  }

  function normalizeWordStatus(value) {
    const language = shortText(value?.language || "und", 40);
    const word = normalizeWord(value?.word);
    const status = ["known", "learning"].includes(value?.status) ?
      value.status : "suggested";
    if (!word || status === "suggested") {
      return null;
    }
    return {
      id: wordId(language, word),
      language,
      word,
      status,
      updatedAt: shortText(value?.updatedAt || new Date().toISOString(), 40)
    };
  }

  async function loadWordStatuses() {
    const area = localArea();
    if (!area) {
      return [];
    }
    const stored = await area.get(WORDS_KEY);
    return (Array.isArray(stored?.[WORDS_KEY]) ? stored[WORDS_KEY] : [])
      .slice(0, 10_000).map(normalizeWordStatus).filter(Boolean);
  }

  async function setWordStatus(language, word, status) {
    const items = await loadWordStatuses();
    const id = wordId(language, word);
    const remaining = items.filter((item) => item.id !== id);
    if (["known", "learning"].includes(status)) {
      remaining.unshift(normalizeWordStatus({ language, word, status }));
    }
    const normalized = remaining.filter(Boolean).slice(0, 10_000);
    const area = localArea();
    if (area) {
      await area.set({ [WORDS_KEY]: normalized });
    }
    return normalized;
  }

  function steppedSize(value, minimum, maximum, fallback) {
    const numeric = Number(value);
    const resolved = Number.isFinite(numeric) ? numeric : fallback;
    return Math.min(maximum, Math.max(minimum,
      Math.round(resolved / 2) * 2));
  }

  function normalizeSettings(value = {}) {
    const candidateLanguage = String(value.targetLanguage || "");
    const targetLanguage = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/.test(
      candidateLanguage
    ) ? candidateLanguage : defaults.targetLanguage;
    const rate = Number(value.playbackRate);
    return {
      targetLanguage,
      translationMode: value.translationMode === "machine" ?
        "machine" : "human",
      targetTrackId: shortText(value.targetTrackId, 160),
      subtitleSize: steppedSize(value.subtitleSize, 16, 42,
        defaults.subtitleSize),
      targetSubtitleSize: steppedSize(value.targetSubtitleSize, 14, 40,
        defaults.targetSubtitleSize),
      autoPause: Boolean(value.autoPause),
      panelWidth: Math.min(420, Math.max(340,
        Math.round(Number(value.panelWidth) || defaults.panelWidth))),
      showSource: value.showSource !== false,
      showTarget: value.showTarget !== false,
      nativeCaptionMode: ["show", "overlay"].includes(value.nativeCaptionMode) ?
        value.nativeCaptionMode : defaults.nativeCaptionMode,
      subtitleBackgroundOpacity: Math.min(95, Math.max(0,
        Number.isFinite(Number(value.subtitleBackgroundOpacity)) ?
          Math.round(Number(value.subtitleBackgroundOpacity)) :
          defaults.subtitleBackgroundOpacity)),
      highlightVocabulary: value.highlightVocabulary !== false,
      playbackRate: Number.isFinite(rate) ?
        Math.min(2, Math.max(0.5, Math.round(rate * 20) / 20)) :
        defaults.playbackRate
    };
  }

  async function loadSettings() {
    const area = localArea();
    if (!area) {
      return { ...defaults };
    }
    const stored = await area.get(SETTINGS_KEY);
    return normalizeSettings(stored?.[SETTINGS_KEY]);
  }

  async function saveSettings(value) {
    const settings = normalizeSettings(value);
    const area = localArea();
    if (area) {
      await area.set({ [SETTINGS_KEY]: settings });
    }
    return settings;
  }

  function jsonExport(items) {
    return JSON.stringify((Array.isArray(items) ? items : [])
      .map(normalizePhrase).filter(Boolean), null, 2);
  }

  function csvCell(value) {
    return `"${String(value ?? "").replace(/"/g, "\"\"")}"`;
  }

  function csvExport(items) {
    const rows = [phraseFields.join(",")];
    for (const item of (Array.isArray(items) ? items : [])
      .map(normalizePhrase).filter(Boolean)) {
      rows.push(phraseFields.map((field) => csvCell(item[field])).join(","));
    }
    return `${rows.join("\r\n")}\r\n`;
  }

  function htmlEscape(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "\"": "&quot;",
      "'": "&#39;"
    })[character]);
  }

  function exportOptions(value = {}) {
    return {
      includeTranslation: value.includeTranslation !== false,
      includeTimestamps: value.includeTimestamps !== false,
      highlightTerms: (Array.isArray(value.highlightTerms) ?
        value.highlightTerms : []).map(normalizeWord).filter(Boolean)
    };
  }

  function highlightedHtml(value, terms) {
    const selected = new Set(terms);
    return String(value ?? "").split(
      /([\p{L}\p{M}]+(?:['-][\p{L}\p{M}]+)*)/gu
    ).map((part) => selected.has(normalizeWord(part)) ?
      `<mark>${htmlEscape(part)}</mark>` : htmlEscape(part)).join("");
  }

  function displayTitle(item) {
    return [item.seriesTitle, item.episodeTitle].filter(Boolean).join(" · ") ||
      item.videoTitle || "Netflix";
  }

  function printableHtml(items, value = {}) {
    const options = exportOptions(value);
    const rows = (Array.isArray(items) ? items : [])
      .map(normalizePhrase).filter(Boolean).map((item) => {
        const timestamp = options.includeTimestamps ?
          `<td>${htmlEscape(Math.round(item.startMs / 1000))}s</td>` : "";
        const translation = options.includeTranslation ?
          `<td>${htmlEscape(item.targetText)}</td>` : "";
        return `<tr>${timestamp}<td>${highlightedHtml(
          item.sourceText, options.highlightTerms
        )}</td>${translation}<td>${htmlEscape(displayTitle(item))}</td></tr>`;
      }).join("");
    const timestampHeader = options.includeTimestamps ? "<th>Zeit</th>" : "";
    const translationHeader = options.includeTranslation ?
      "<th>Übersetzung</th>" : "";
    return "<!doctype html><html lang=\"de\"><head><meta charset=\"utf-8\">" +
      "<title>LinguaLayer Netflix Export</title><style>body{font:14px system-ui;" +
      "margin:28px;color:#171717}table{width:100%;border-collapse:collapse}" +
      "th,td{padding:8px;border:1px solid #bbb;text-align:left;vertical-align:top}" +
      "th{background:#eee}@media print{body{margin:0}}</style></head><body>" +
      `<h1>Gespeicherte Netflix-Sätze</h1><table><thead><tr>${
        timestampHeader}<th>Original</th>${translationHeader}<th>Titel</th>` +
      `</tr></thead><tbody>${rows}</tbody></table></body></html>`;
  }

  function excelCsvExport(items, value = {}) {
    const options = exportOptions(value);
    const fields = [
      "videoId", "seriesTitle", "episodeTitle",
      ...(options.includeTimestamps ? ["startMs", "endMs"] : []),
      "sourceText",
      ...(options.includeTranslation ? ["targetText"] : []),
      "sourceLanguage", "targetLanguage", "sourceTrackLabel",
      "targetTrackLabel", "audioTrackLabel", "watchUrl"
    ];
    const rows = [fields.join(",")];
    for (const item of (Array.isArray(items) ? items : [])
      .map(normalizePhrase).filter(Boolean)) {
      rows.push(fields.map((field) => csvCell(item[field])).join(","));
    }
    return `\uFEFF${rows.join("\r\n")}\r\n`;
  }

  const api = Object.freeze({
    csvExport,
    defaults,
    excelCsvExport,
    jsonExport,
    loadPhrases,
    loadSettings,
    loadWordStatuses,
    normalizePhrase,
    normalizeSettings,
    normalizeWord,
    phraseId,
    printableHtml,
    removePhrase,
    saveSettings,
    setWordStatus,
    togglePhrase
  });
  scope.LLNetflixStorage = api;
  scope.LLMinimalStorage = api;
})(typeof globalThis === "object" ? globalThis : window);
