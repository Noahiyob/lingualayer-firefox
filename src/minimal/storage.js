(function (scope) {
  "use strict";

  const PHRASES_KEY = "lingualayerMinimalPhrases";
  const SETTINGS_KEY = "lingualayerMinimalSettings";
  const WORDS_KEY = "lingualayerMinimalWords";
  const phraseFields = [
    "id",
    "videoId",
    "videoTitle",
    "sourceLanguage",
    "targetLanguage",
    "startMs",
    "endMs",
    "sourceText",
    "targetText",
    "createdAt"
  ];
  const defaults = Object.freeze({
    targetLanguage: "en",
    subtitleSize: 24,
    targetSubtitleSize: 18,
    autoPause: false,
    panelWidth: 380,
    showSource: true,
    showTarget: true,
    nativeCaptionMode: "overlay",
    subtitleBackgroundOpacity: 86,
    highlightVocabulary: true
  });

  function localArea() {
    const extension = scope.browser || scope.chrome;
    return extension?.storage?.local || null;
  }

  function shortText(value, limit) {
    return String(value || "").slice(0, limit);
  }

  function phraseId(value) {
    return [
      shortText(value?.videoId, 80),
      Math.max(0, Math.round(Number(value?.startMs) || 0)),
      Math.max(0, Math.round(Number(value?.endMs) || 0)),
      shortText(value?.sourceLanguage, 24),
      shortText(value?.targetLanguage, 24)
    ].join("|");
  }

  function normalizePhrase(value) {
    const startMs = Math.max(0, Math.round(Number(value?.startMs) || 0));
    const endMs = Math.max(startMs + 1,
      Math.round(Number(value?.endMs) || startMs + 1));
    const phrase = {
      id: shortText(value?.id || phraseId(value), 220),
      videoId: shortText(value?.videoId, 80),
      videoTitle: shortText(value?.videoTitle, 500),
      sourceLanguage: shortText(value?.sourceLanguage || "und", 24),
      targetLanguage: shortText(value?.targetLanguage || "und", 24),
      startMs,
      endMs,
      sourceText: shortText(value?.sourceText, 20_000),
      targetText: shortText(value?.targetText, 20_000),
      createdAt: shortText(value?.createdAt || new Date().toISOString(), 40)
    };
    return phrase.id && phrase.sourceText ? phrase : null;
  }

  async function loadPhrases() {
    const area = localArea();
    if (!area) {
      return [];
    }
    const stored = await area.get(PHRASES_KEY);
    return (Array.isArray(stored?.[PHRASES_KEY]) ? stored[PHRASES_KEY] : [])
      .slice(0, 5000)
      .map(normalizePhrase)
      .filter(Boolean);
  }

  async function storePhrases(items) {
    const area = localArea();
    const normalized = items.slice(0, 5000).map(normalizePhrase).filter(Boolean);
    if (area) {
      await area.set({ [PHRASES_KEY]: normalized });
    }
    return normalized;
  }

  async function togglePhrase(value) {
    const phrase = normalizePhrase(value);
    if (!phrase) {
      return { saved: false, items: await loadPhrases() };
    }
    const items = await loadPhrases();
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
      .replace(/^[^\p{L}\p{M}]+|[^\p{L}\p{M}'-]+$/gu, "")
      .trim();
  }

  function wordId(language, word) {
    return `${shortText(language || "und", 24)}|${normalizeWord(word)}`;
  }

  function normalizeWordStatus(value) {
    const language = shortText(value?.language || "und", 24);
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
      .slice(0, 10_000)
      .map(normalizeWordStatus)
      .filter(Boolean);
  }

  async function setWordStatus(language, word, status) {
    const area = localArea();
    const items = await loadWordStatuses();
    const id = wordId(language, word);
    const nextStatus = ["known", "learning"].includes(status) ?
      status : "suggested";
    const remaining = items.filter((item) => item.id !== id);
    if (nextStatus !== "suggested") {
      remaining.unshift(normalizeWordStatus({
        language,
        word,
        status: nextStatus
      }));
    }
    const normalized = remaining.filter(Boolean).slice(0, 10_000);
    if (area) {
      await area.set({ [WORDS_KEY]: normalized });
    }
    return normalized;
  }

  function steppedSize(value, minimum, maximum, fallback) {
    const numeric = Number(value);
    const resolved = Number.isFinite(numeric) ? numeric : fallback;
    const stepped = Math.round(resolved / 2) * 2;
    return Math.min(maximum, Math.max(minimum, stepped));
  }

  function normalizeSettings(value = {}) {
    const targetLanguage = /^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$/.test(
      String(value.targetLanguage || "")
    ) ? String(value.targetLanguage) : defaults.targetLanguage;
    return {
      targetLanguage,
      subtitleSize: steppedSize(
        value.subtitleSize, 16, 42, defaults.subtitleSize
      ),
      targetSubtitleSize: steppedSize(
        value.targetSubtitleSize, 14, 40, defaults.targetSubtitleSize
      ),
      autoPause: Boolean(value.autoPause),
      panelWidth: Math.min(420, Math.max(340,
        Math.round(Number(value.panelWidth) || defaults.panelWidth))),
      showSource: value.showSource !== false,
      showTarget: value.showTarget !== false,
      nativeCaptionMode: ["show", "overlay"].includes(
        value.nativeCaptionMode
      ) ? value.nativeCaptionMode : defaults.nativeCaptionMode,
      subtitleBackgroundOpacity: Math.min(95, Math.max(0,
        Number.isFinite(Number(value.subtitleBackgroundOpacity)) ?
          Math.round(Number(value.subtitleBackgroundOpacity)) :
          defaults.subtitleBackgroundOpacity)),
      highlightVocabulary: value.highlightVocabulary !== false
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
    return JSON.stringify(items.map(normalizePhrase).filter(Boolean), null, 2);
  }

  function csvCell(value) {
    return `"${String(value ?? "").replace(/"/g, "\"\"")}"`;
  }

  function csvExport(items) {
    const rows = [phraseFields.join(",")];
    for (const item of items.map(normalizePhrase).filter(Boolean)) {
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
    return String(value ?? "").split(/([\p{L}\p{M}]+(?:['-][\p{L}\p{M}]+)*)/gu)
      .map((part) => selected.has(normalizeWord(part)) ?
        `<mark>${htmlEscape(part)}</mark>` : htmlEscape(part))
      .join("");
  }

  function printableHtml(items, value = {}) {
    const options = exportOptions(value);
    const phrases = items.map(normalizePhrase).filter(Boolean);
    const rows = phrases.map((item) => {
      const timestamp = options.includeTimestamps ?
        `<td>${htmlEscape(Math.round(item.startMs / 1000))}s</td>` : "";
      const translation = options.includeTranslation ?
        `<td>${htmlEscape(item.targetText)}</td>` : "";
      return `<tr>${timestamp}<td>${highlightedHtml(
        item.sourceText, options.highlightTerms
      )}</td>` +
        `${translation}<td>${htmlEscape(item.videoTitle)}</td></tr>`;
    }).join("");
    const timestampHeader = options.includeTimestamps ? "<th>Zeit</th>" : "";
    const translationHeader = options.includeTranslation ?
      "<th>\u00DCbersetzung</th>" : "";
    return "<!doctype html><html lang=\"de\"><head><meta charset=\"utf-8\">" +
      "<title>LinguaLayer Export</title><style>body{font:14px system-ui;" +
      "margin:28px;color:#171717}table{width:100%;border-collapse:collapse}" +
      "th,td{padding:8px;border:1px solid #bbb;text-align:left;vertical-align:top}" +
      "th{background:#eee}@media print{body{margin:0}}</style></head><body>" +
      `<h1>Gespeicherte S\u00E4tze</h1><table><thead><tr>${timestampHeader}` +
      `<th>Original</th>${translationHeader}<th>Video</th></tr></thead>` +
      `<tbody>${rows}</tbody></table></body></html>`;
  }

  function excelCsvExport(items, value = {}) {
    const options = exportOptions(value);
    const fields = [
      ...(options.includeTimestamps ? ["startMs", "endMs"] : []),
      "sourceText",
      ...(options.includeTranslation ? ["targetText"] : []),
      "videoTitle",
      "sourceLanguage",
      "targetLanguage"
    ];
    const rows = [fields.join(",")];
    for (const item of items.map(normalizePhrase).filter(Boolean)) {
      rows.push(fields.map((field) => csvCell(item[field])).join(","));
    }
    return `\uFEFF${rows.join("\r\n")}\r\n`;
  }

  scope.LLMinimalStorage = {
    csvExport,
    defaults,
    excelCsvExport,
    printableHtml,
    jsonExport,
    loadPhrases,
    loadSettings,
    loadWordStatuses,
    normalizePhrase,
    normalizeSettings,
    normalizeWord,
    phraseId,
    removePhrase,
    saveSettings,
    setWordStatus,
    togglePhrase
  };
})(typeof globalThis === "object" ? globalThis : window);
