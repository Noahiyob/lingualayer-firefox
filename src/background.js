const translationCache = new Map();
const aiCache = new Map();
const MAX_CACHE_ENTRIES = 1200;

// Firefox-only Netflix timed-text capture. The response bytes are passed through
// unchanged; LinguaLayer only keeps small text subtitle responses in memory.
const NETFLIX_CAPTURE_LIMIT_BYTES = 5 * 1024 * 1024;
const NETFLIX_CAPTURE_BACKLOG_LIMIT = 30;
const netflixCaptureBacklog = new Map();
const netflixCaptureFingerprints = new Map();

installNetflixTimedTextCapture();

function installNetflixTimedTextCapture() {
  if (!browser.webRequest?.filterResponseData) return;
  const filter = {
    urls: [
      "https://*.netflix.com/*",
      "https://*.nflxvideo.net/*",
      "https://*.nflxso.net/*"
    ]
  };
  browser.webRequest.onHeadersReceived.addListener(
    captureNetflixResponse,
    filter,
    ["responseHeaders"]
  );
}

function captureNetflixResponse(details) {
  if (!shouldInspectNetflixResponse(details)) return;

  let stream;
  try {
    stream = browser.webRequest.filterResponseData(details.requestId);
  } catch (error) {
    console.debug("LinguaLayer could not attach Netflix response filter", error);
    return;
  }

  const chunks = [];
  let byteLength = 0;
  let collecting = true;

  stream.ondata = (event) => {
    stream.write(event.data);
    if (!collecting) return;
    byteLength += event.data.byteLength;
    if (byteLength > NETFLIX_CAPTURE_LIMIT_BYTES) {
      collecting = false;
      chunks.length = 0;
      return;
    }
    chunks.push(new Uint8Array(event.data).slice());
  };

  stream.onerror = () => {
    try { stream.disconnect(); } catch (_) {}
  };

  stream.onstop = () => {
    try { stream.close(); } catch (_) {}
    if (!collecting || !chunks.length || details.tabId < 0) return;
    try {
      const bytes = joinByteChunks(chunks, byteLength);
      const text = decodeTimedTextBytes(bytes);
      if (!looksLikeTimedText(text, details.url)) return;
      publishNetflixCapture(details.tabId, {
        url: details.url,
        contentType: getHeaderValue(details.responseHeaders, "content-type"),
        capturedAt: Date.now(),
        text
      });
    } catch (error) {
      console.debug("LinguaLayer Netflix subtitle decoding failed", error);
    }
  };
}

function shouldInspectNetflixResponse(details) {
  if (!details || details.tabId < 0) return false;
  if (["main_frame", "sub_frame", "script", "stylesheet", "image", "font", "websocket"].includes(details.type)) return false;

  const contentType = getHeaderValue(details.responseHeaders, "content-type").toLowerCase();
  const contentLength = Number(getHeaderValue(details.responseHeaders, "content-length") || 0);
  if (contentLength > NETFLIX_CAPTURE_LIMIT_BYTES) return false;

  const url = String(details.url || "").toLowerCase();
  let host = "";
  try { host = new URL(details.url).hostname; } catch (_) {}
  const mediaHost = host.endsWith("nflxvideo.net") || host.endsWith("nflxso.net");
  const urlHint = /(?:subtitle|caption|timedtext|webvtt|ttml|dfxp|imsc|\.vtt(?:$|\?)|\.ttml(?:$|\?)|\.xml(?:$|\?))/.test(url);
  const definiteTextType = /(?:text\/vtt|ttml|application\/xml|text\/xml)/.test(contentType);
  const mediaTextType = mediaHost && /(?:application\/json|text\/plain)/.test(contentType);
  const smallOpaqueMedia = mediaHost && /application\/(?:octet-stream|binary)/.test(contentType) && contentLength > 0 && contentLength <= 1024 * 1024 && details.type !== "media";
  return urlHint || definiteTextType || mediaTextType || smallOpaqueMedia;
}

function getHeaderValue(headers, name) {
  const wanted = String(name).toLowerCase();
  const item = (headers || []).find((header) => String(header.name || "").toLowerCase() === wanted);
  return String(item?.value || "");
}

function joinByteChunks(chunks, total) {
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
}

function decodeTimedTextBytes(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = bytes.slice(2);
    for (let i = 0; i + 1 < swapped.length; i += 2) [swapped[i], swapped[i + 1]] = [swapped[i + 1], swapped[i]];
    return new TextDecoder("utf-16le").decode(swapped);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

function looksLikeTimedText(text, url = "") {
  const sample = String(text || "").trim().slice(0, 120000);
  if (!sample) return false;
  if (/^WEBVTT\b/i.test(sample)) return true;
  if (/<(?:\w+:)?tt\b/i.test(sample) && /<(?:\w+:)?p\b[^>]*(?:begin|end|dur)=/i.test(sample)) return true;
  if (/<(?:\w+:)?p\b[^>]*(?:begin|end|dur)=/i.test(sample) && /(?:ttml|imsc|timedtext)/i.test(`${sample.slice(0, 3000)} ${url}`)) return true;
  if (/"(?:tStartMs|startTimeMs|startMs|begin)"\s*:/.test(sample) && /"(?:dDurationMs|durationMs|endTimeMs|endMs|text|utf8)"\s*:/.test(sample)) return true;
  return false;
}

function publishNetflixCapture(tabId, payload) {
  const fingerprint = `${payload.text.length}:${payload.text.slice(0, 160)}:${payload.text.slice(-160)}`;
  const previous = netflixCaptureFingerprints.get(tabId) || [];
  if (previous.includes(fingerprint)) return;
  previous.push(fingerprint);
  while (previous.length > 80) previous.shift();
  netflixCaptureFingerprints.set(tabId, previous);

  const backlog = netflixCaptureBacklog.get(tabId) || [];
  backlog.push({ ...payload, fingerprint });
  while (backlog.length > NETFLIX_CAPTURE_BACKLOG_LIMIT) backlog.shift();
  netflixCaptureBacklog.set(tabId, backlog);

  browser.tabs.sendMessage(tabId, { type: "netflixSubtitlePayload", payload }).catch(() => {});
}


browser.runtime.onInstalled.addListener(async () => {
  const stored = await browser.storage.local.get(["settings", "vocabulary", "phrases", "sessions"]);
  await browser.storage.local.set({
    settings: { ...LINGUALAYER_DEFAULTS, ...(stored.settings || {}) },
    vocabulary: Array.isArray(stored.vocabulary) ? stored.vocabulary : [],
    phrases: Array.isArray(stored.phrases) ? stored.phrases : [],
    sessions: Array.isArray(stored.sessions) ? stored.sessions : []
  });

  await browser.menus.removeAll().catch(() => {});
  browser.menus.create({
    id: "lingualayer-study-selection",
    title: "Auswahl in LinguaLayer lernen",
    contexts: ["selection"]
  });
});

browser.menus.onClicked.addListener(async (info) => {
  if (info.menuItemId !== "lingualayer-study-selection" || !info.selectionText) return;
  await browser.storage.local.set({ pendingText: String(info.selectionText).trim() });
  await browser.tabs.create({ url: browser.runtime.getURL("studio/index.html#text") });
});

browser.commands.onCommand.addListener(async (command) => {
  if (command === "open-studio") {
    await browser.tabs.create({ url: browser.runtime.getURL("studio/index.html") });
    return;
  }
  if (command === "toggle-lingualayer") {
    const { settings = {} } = await browser.storage.local.get("settings");
    await browser.storage.local.set({
      settings: { ...LINGUALAYER_DEFAULTS, ...settings, enabled: !Boolean(settings.enabled ?? true) }
    });
  }
});

browser.runtime.onMessage.addListener((message, sender) => {
  if (!message || typeof message.type !== "string") return undefined;

  switch (message.type) {
    case "translate":
      return translateText(message);
    case "aiExplain":
      return explainWithAi(message);
    case "aiChat":
      return chatWithAi(message);
    case "ankiPing":
      return ankiRequest("version", {});
    case "ankiAdd":
      return addToAnki(message.item);
    case "downloadText":
      return downloadText(message);
    case "getNetflixSubtitleCaptures":
      return getNetflixSubtitleCaptures(message, sender);
    case "openStudio":
      return browser.tabs.create({ url: browser.runtime.getURL(`studio/index.html${message.hash || ""}`) });
    case "openOptions":
      return browser.runtime.openOptionsPage();
    default:
      return undefined;
  }
});


async function getNetflixSubtitleCaptures(message, sender) {
  const tabId = Number(message?.tabId ?? sender?.tab?.id);
  if (!Number.isInteger(tabId) || tabId < 0) return { ok: false, captures: [] };
  return { ok: true, captures: (netflixCaptureBacklog.get(tabId) || []).map(({ fingerprint, ...payload }) => payload) };
}

async function getSettings() {
  const { settings = {} } = await browser.storage.local.get("settings");
  return { ...LINGUALAYER_DEFAULTS, ...settings };
}

async function translateText(message) {
  const text = String(message.text || "").trim();
  const targetLang = String(message.targetLang || "de").trim();
  const sourceLang = String(message.sourceLang || "auto").trim();
  if (!text) return { ok: true, translation: "", transliteration: "", detectedSource: null };

  const settings = await getSettings();
  const provider = message.provider || settings.translationProvider || "google";
  const key = `${provider}\u0000${sourceLang}\u0000${targetLang}\u0000${text}`;
  if (translationCache.has(key)) return translationCache.get(key);

  const pending = provider === "deepl"
    ? translateDeepL(text, sourceLang, targetLang, settings)
    : translateGoogle(text, sourceLang, targetLang);
  translationCache.set(key, pending);
  trimCache(translationCache);
  return pending;
}

async function translateGoogle(text, sourceLang, targetLang) {
  try {
    const url = new URL("https://translate.googleapis.com/translate_a/single");
    url.searchParams.set("client", "gtx");
    url.searchParams.set("sl", sourceLang || "auto");
    url.searchParams.set("tl", targetLang);
    url.searchParams.append("dt", "t");
    url.searchParams.append("dt", "rm");
    url.searchParams.append("dt", "bd");
    url.searchParams.set("q", text);

    const response = await fetch(url, { credentials: "omit", cache: "no-store" });
    if (!response.ok) throw new Error(`Google Translate: HTTP ${response.status}`);
    const payload = await response.json();
    const chunks = Array.isArray(payload?.[0]) ? payload[0] : [];
    const translation = chunks.map((chunk) => String(chunk?.[0] || "")).join("");
    const transliteration = chunks.map((chunk) => String(chunk?.[3] || "")).join(" ").trim();
    if (!translation) throw new Error("Keine Übersetzung erhalten.");
    return {
      ok: true,
      provider: "google",
      translation,
      transliteration,
      detectedSource: typeof payload?.[2] === "string" ? payload[2] : null
    };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

async function translateDeepL(text, sourceLang, targetLang, settings) {
  try {
    if (!settings.deepLApiKey) throw new Error("In den Einstellungen fehlt der DeepL-API-Schlüssel.");
    const endpoint = settings.deepLPlan === "pro"
      ? "https://api.deepl.com/v2/translate"
      : "https://api-free.deepl.com/v2/translate";
    const body = new URLSearchParams();
    body.set("text", text);
    body.set("target_lang", deepLLanguage(targetLang));
    if (sourceLang && sourceLang !== "auto") body.set("source_lang", deepLLanguage(sourceLang));

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Authorization": `DeepL-Auth-Key ${settings.deepLApiKey}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body
    });
    if (!response.ok) throw new Error(`DeepL: HTTP ${response.status}`);
    const payload = await response.json();
    const item = payload?.translations?.[0];
    if (!item?.text) throw new Error("Keine Übersetzung erhalten.");
    return {
      ok: true,
      provider: "deepl",
      translation: item.text,
      transliteration: "",
      detectedSource: item.detected_source_language?.toLowerCase() || null
    };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

function deepLLanguage(code) {
  const map = { "zh-CN": "ZH-HANS", "zh-TW": "ZH-HANT", pt: "PT-PT", en: "EN-US" };
  return map[code] || String(code || "DE").toUpperCase();
}

async function explainWithAi(message) {
  const text = String(message.text || "").trim();
  const context = String(message.context || "").trim();
  if (!text) return { ok: false, error: "Kein Text ausgewählt." };

  const settings = await getSettings();
  if (!settings.aiEnabled || !settings.openAiApiKey) {
    return { ok: false, error: "AI-Erklärungen sind nicht eingerichtet. Öffne die erweiterten Einstellungen." };
  }

  const targetLang = message.targetLang || settings.nativeLanguage || "de";
  const sourceLang = message.sourceLang || settings.targetLanguage || "auto";
  const key = `${settings.openAiModel}\u0000${sourceLang}\u0000${targetLang}\u0000${text}\u0000${context}`;
  if (aiCache.has(key)) return aiCache.get(key);

  const pending = (async () => {
    try {
      const prompt = [
        `Explain the selected foreign-language expression for a learner whose explanation language is ${targetLang}.`,
        `Source language: ${sourceLang}.`,
        `Expression: ${text}`,
        context ? `Context: ${context}` : "",
        "Give: (1) natural translation, (2) concise grammar breakdown, (3) idiom/register note, (4) transliteration only when useful, (5) two short examples. Do not use markdown tables."
      ].filter(Boolean).join("\n");

      const response = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${settings.openAiApiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: settings.openAiModel || "gpt-5-mini",
          input: prompt,
          max_output_tokens: 700,
          text: { verbosity: "low" }
        })
      });
      if (!response.ok) {
        const details = await response.text().catch(() => "");
        throw new Error(`OpenAI: HTTP ${response.status}${details ? ` – ${details.slice(0, 180)}` : ""}`);
      }
      const payload = await response.json();
      const output = extractResponseText(payload);
      if (!output) throw new Error("Die AI-Antwort enthielt keinen Text.");
      return { ok: true, explanation: output };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  })();

  aiCache.set(key, pending);
  trimCache(aiCache);
  return pending;
}

function extractResponseText(payload) {
  if (typeof payload?.output_text === "string") return payload.output_text.trim();
  const chunks = [];
  for (const item of payload?.output || []) {
    for (const content of item?.content || []) {
      if (typeof content?.text === "string") chunks.push(content.text);
    }
  }
  return chunks.join("\n").trim();
}


async function chatWithAi(message) {
  const settings = await getSettings();
  if (!settings.aiEnabled || !settings.openAiApiKey) {
    return { ok: false, error: "AI-Tutor ist nicht eingerichtet. Öffne die erweiterten Einstellungen." };
  }
  const messages = Array.isArray(message.messages) ? message.messages.slice(-20) : [];
  const transcript = messages.map((item) => `${item.role === "assistant" ? "Tutor" : "Learner"}: ${String(item.content || "")}`).join("\n");
  const prompt = [
    `You are a practical language tutor. The learner studies ${settings.targetLanguage} and wants explanations in ${settings.nativeLanguage}.`,
    "Correct mistakes gently, explain briefly, and keep the conversation moving. When the learner writes in the target language, answer mainly in that language at an accessible level and add a short correction only when useful.",
    message.context ? `Current learning context: ${String(message.context).slice(0, 2500)}` : "",
    transcript
  ].filter(Boolean).join("\n\n");
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${settings.openAiApiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: settings.openAiModel || "gpt-5-mini",
        input: prompt,
        max_output_tokens: 900,
        text: { verbosity: "low" }
      })
    });
    if (!response.ok) {
      const details = await response.text().catch(() => "");
      throw new Error(`OpenAI: HTTP ${response.status}${details ? ` – ${details.slice(0, 180)}` : ""}`);
    }
    const payload = await response.json();
    const reply = extractResponseText(payload);
    if (!reply) throw new Error("Die AI-Antwort enthielt keinen Text.");
    return { ok: true, reply };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

async function addToAnki(item = {}) {
  const settings = await getSettings();
  const word = escapeHtml(item.word || item.phrase || "");
  const translation = escapeHtml(item.translation || "");
  const sentence = escapeHtml(item.sentence || "");
  const source = escapeHtml(item.videoTitle || item.sourceTitle || "");
  const url = String(item.videoUrl || item.sourceUrl || "");
  const time = Number(item.videoTime || 0);
  const sourceLink = url ? `<a href="${escapeHtml(url)}">${source || "Quelle"}</a>${time ? ` · ${formatTime(time)}` : ""}` : source;

  try {
    await ankiRequest("createDeck", { deck: settings.ankiDeck });
    const fields = {};
    fields[settings.ankiFrontField || "Front"] = sentence ? `${word}<br><small>${sentence}</small>` : word;
    fields[settings.ankiBackField || "Back"] = `${translation}${sourceLink ? `<hr><small>${sourceLink}</small>` : ""}`;
    const result = await ankiRequest("addNote", {
      note: {
        deckName: settings.ankiDeck,
        modelName: settings.ankiModel,
        fields,
        options: { allowDuplicate: false },
        tags: ["lingualayer"]
      }
    });
    return { ok: true, noteId: result };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

async function ankiRequest(action, params) {
  const response = await fetch("http://127.0.0.1:8765", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, version: 6, params })
  });
  if (!response.ok) throw new Error(`AnkiConnect: HTTP ${response.status}`);
  const payload = await response.json();
  if (payload.error) throw new Error(payload.error);
  return payload.result;
}

async function downloadText(message) {
  const text = String(message.text || "");
  const mime = String(message.mime || "text/plain;charset=utf-8");
  const filename = sanitizeFilename(message.filename || "lingualayer-export.txt");
  const url = `data:${mime},${encodeURIComponent(text)}`;
  const id = await browser.downloads.download({ url, filename, saveAs: true });
  return { ok: true, downloadId: id };
}

function trimCache(cache) {
  while (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
}

function sanitizeFilename(value) {
  return String(value).replace(/[\\/:*?"<>|]+/g, "-").slice(0, 180);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[char]));
}

function formatTime(seconds) {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}
