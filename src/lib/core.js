((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.LinguaLayerCore = Object.freeze(api);
})(typeof globalThis === "object" ? globalThis : undefined, () => {
  "use strict";

  const LIMITS = Object.freeze({
    importText: 10 * 1024 * 1024,
    cueCount: 100_000,
    cueText: 16_000,
    messageText: 6 * 1024 * 1024,
    id: 512
  });

  function plain(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  }

  function cleanText(value) {
    return String(value ?? "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]*>/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  }

  function parseClock(value) {
    const normalized = String(value).trim().replace(",", ".");
    const parts = normalized.split(":").map(Number);
    if (parts.some((part) => !Number.isFinite(part))) return NaN;
    let seconds = 0;
    for (const part of parts) seconds = seconds * 60 + part;
    return seconds;
  }

  function normalizeCues(values) {
    const sorted = values
      .filter((cue) =>
        Number.isFinite(cue.start) &&
        Number.isFinite(cue.end) &&
        cue.start >= 0 &&
        cue.end > cue.start &&
        typeof cue.text === "string" &&
        cue.text.trim()
      )
      .slice(0, LIMITS.cueCount)
      .map((cue) => ({
        start: cue.start,
        end: cue.end,
        text: cleanText(cue.text)
      }))
      .sort((left, right) => left.start - right.start || left.end - right.end);

    const result = [];
    for (const cue of sorted) {
      const previous = result.at(-1);
      if (previous && previous.start === cue.start && previous.text === cue.text) {
        previous.end = Math.max(previous.end, cue.end);
      } else {
        result.push(cue);
      }
    }
    return result;
  }

  function parseWebVtt(text) {
    if (typeof text !== "string" || text.length > LIMITS.importText) return [];
    const lines = text.replace(/\r/g, "").split("\n");
    const cues = [];
    let index = 0;
    while (index < lines.length) {
      if (!lines[index].includes("-->")) {
        index += 1;
        continue;
      }
      const match = lines[index].match(
        /((?:\d{2}:)?\d{2}:\d{2}[.,]\d{3})\s*-->\s*((?:\d{2}:)?\d{2}:\d{2}[.,]\d{3})/
      );
      index += 1;
      if (!match) continue;
      const body = [];
      while (index < lines.length && lines[index].trim() !== "") {
        body.push(lines[index]);
        index += 1;
      }
      cues.push({
        start: parseClock(match[1]),
        end: parseClock(match[2]),
        text: body.join("\n")
      });
    }
    return normalizeCues(cues);
  }

  function parseSrt(text) {
    if (typeof text !== "string" || text.length > LIMITS.importText) return [];
    const cues = [];
    for (const block of text.replace(/\r/g, "").split(/\n{2,}/)) {
      const lines = block.split("\n");
      const timingIndex = lines.findIndex((line) => line.includes("-->"));
      if (timingIndex < 0) continue;
      const match = lines[timingIndex].match(
        /((?:\d{2}:)?\d{2}:\d{2}[.,]\d{3})\s*-->\s*((?:\d{2}:)?\d{2}:\d{2}[.,]\d{3})/
      );
      if (!match) continue;
      cues.push({
        start: parseClock(match[1]),
        end: parseClock(match[2]),
        text: lines.slice(timingIndex + 1).join("\n")
      });
    }
    return normalizeCues(cues);
  }

  function parseSubtitle(text) {
    const value = String(text ?? "");
    if (/^\s*WEBVTT\b/i.test(value)) return { format: "vtt", cues: parseWebVtt(value) };
    if (/(?:^|\n)\s*(?:\d+\s*\n)?(?:\d{2}:)?\d{2}:\d{2}[.,]\d{3}\s*-->/.test(value)) {
      return { format: "srt", cues: parseSrt(value) };
    }
    return { format: "unknown", cues: [] };
  }

  function cueIndexAt(cues, timeMs) {
    if (!Array.isArray(cues) || !Number.isFinite(timeMs)) return -1;
    let low = 0;
    let high = cues.length - 1;
    let candidate = -1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (cues[middle].startMs <= timeMs) {
        candidate = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    for (let index = candidate; index >= 0; index -= 1) {
      const cue = cues[index];
      if (cue.startMs <= timeMs && timeMs < cue.endMs) return index;
      if (timeMs - cue.endMs > 10_000) break;
    }
    return -1;
  }

  function alignCues(originals, targets) {
    const source = Array.isArray(originals) ? originals : [];
    const target = Array.isArray(targets) ? targets : [];
    return source.map((cue) => {
      let best = null;
      let bestScore = -Infinity;
      for (const candidate of target) {
        if (candidate.startMs > cue.endMs + 2000) break;
        const overlap = Math.max(
          0,
          Math.min(cue.endMs, candidate.endMs) - Math.max(cue.startMs, candidate.startMs)
        );
        const centerDistance = Math.abs(
          (cue.startMs + cue.endMs) - (candidate.startMs + candidate.endMs)
        );
        const score = overlap > 0 ? overlap * 10 - centerDistance : -centerDistance;
        if (score > bestScore && (overlap > 0 || centerDistance <= 1500)) {
          best = candidate;
          bestScore = score;
        }
      }
      return best?.originalText || "";
    });
  }

  function safeCsvCell(value) {
    let text = String(value ?? "");
    if (/^[=+\-@]/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  }

  function formatTimestamp(ms, separator = ".") {
    const value = Math.max(0, Math.round(ms));
    const hours = Math.floor(value / 3_600_000);
    const minutes = Math.floor((value % 3_600_000) / 60_000);
    const seconds = Math.floor((value % 60_000) / 1000);
    const fraction = value % 1000;
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}${separator}${String(fraction).padStart(3, "0")}`;
  }

  function exportCues(cues, format, translations = []) {
    const rows = Array.isArray(cues) ? cues : [];
    if (format === "srt") {
      return rows.map((cue, index) => {
        const translation = translations[index] ? `\n${translations[index]}` : "";
        return `${index + 1}\n${formatTimestamp(cue.startMs, ",")} --> ${formatTimestamp(cue.endMs, ",")}\n${cue.originalText}${translation}\n`;
      }).join("\n");
    }
    if (format === "vtt") {
      return `WEBVTT\n\n${rows.map((cue, index) => {
        const translation = translations[index] ? `\n${translations[index]}` : "";
        return `${formatTimestamp(cue.startMs)} --> ${formatTimestamp(cue.endMs)}\n${cue.originalText}${translation}\n`;
      }).join("\n")}`;
    }
    const delimiter = format === "tsv" ? "\t" : ",";
    const table = [
      ["start_ms", "end_ms", "original", "translation"],
      ...rows.map((cue, index) => [
        cue.startMs,
        cue.endMs,
        cue.originalText,
        translations[index] || ""
      ])
    ];
    return table.map((row) => row.map(safeCsvCell).join(delimiter)).join("\r\n");
  }

  return {
    LIMITS,
    plain,
    cleanText,
    parseClock,
    parseWebVtt,
    parseSrt,
    parseSubtitle,
    cueIndexAt,
    alignCues,
    safeCsvCell,
    formatTimestamp,
    exportCues
  };
});
