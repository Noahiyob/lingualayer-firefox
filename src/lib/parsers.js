(function (scope) {
  "use strict";

  function cleanText(value) {
    return String(value || "")
      .replace(/\u200b/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function segmentText(segment) {
    return cleanText(segment?.utf8 ?? segment?.text ?? "");
  }

  function stableAsrCues(events) {
    const cues = [];
    let pending = null;
    for (const event of events) {
      const startMs = Number(event.tStartMs || 0);
      const durationMs = Math.max(100, Number(event.dDurationMs || 0));
      const segments = event.segs || [];
      const segmentOffsets = segments.map((segment) => Number(segment.tOffsetMs))
        .filter(Number.isFinite);
      const eventOffsetMs = Number(event.tOffsetMs || 0);
      const segmentOffsetMs = segmentOffsets.length ? Math.min(...segmentOffsets) : 0;
      const segmentConfidences = segments.map((segment) => Number(segment.acAsrConf))
        .filter(Number.isFinite);
      const confidence = segmentConfidences.length ?
        Math.min(...segmentConfidences) : Number(event.acAsrConf ?? 1);
      const text = cleanText(segments.map(segmentText).join(""));
      if (!text) {
        continue;
      }
      const item = {
        startMs: Math.max(0, startMs + eventOffsetMs + segmentOffsetMs),
        endMs: Math.max(startMs + eventOffsetMs + durationMs,
          startMs + eventOffsetMs + segmentOffsetMs + 100),
        text,
        confidence: Number.isFinite(confidence) ? confidence : 1
      };
      const overlaps = (left, right) => {
        const limit = Math.min(left.length, right.length);
        for (let size = limit; size >= 3; size -= 1) {
          if (left.slice(-size).toLocaleLowerCase() ===
            right.slice(0, size).toLocaleLowerCase()) {
            return size;
          }
        }
        return 0;
      };
      const overlap = pending ? overlaps(pending.text, item.text) : 0;
      const progressive = pending && item.startMs <= pending.endMs + 700 &&
        (item.text.startsWith(pending.text) || pending.text.startsWith(item.text) ||
          overlap > 0);
      if (progressive) {
        if (item.text.startsWith(pending.text) && item.text.length >= pending.text.length) {
          pending.text = item.text;
        } else if (!pending.text.startsWith(item.text) && overlap > 0) {
          pending.text = cleanText(`${pending.text}${item.text.slice(overlap)}`);
        }
        pending.endMs = Math.max(pending.endMs, item.endMs);
        pending.confidence = Math.min(pending.confidence, item.confidence);
      } else {
        if (pending) {
          cues.push(pending);
        }
        pending = item;
      }
      if (/[.!?…]["'”’)]?$/.test(pending.text) || pending.endMs - pending.startMs >= 9000) {
        cues.push(pending);
        pending = null;
      }
    }
    if (pending) {
      cues.push(pending);
    }
    return cues;
  }

  function parseJson3(input) {
    const data = typeof input === "string" ? JSON.parse(input) : input;
    const events = Array.isArray(data?.events) ? data.events : [];
    return stableAsrCues(events).map((cue, index) => ({ ...cue, id: `cue-${index}` }));
  }

  function timestampMs(value) {
    const match = String(value).trim()
      .match(/^(?:(\d+):)?(\d{2}):(\d{2})(?:[.,](\d{1,3}))?$/);
    if (!match) {
      return NaN;
    }
    const fraction = String(match[4] || "").padEnd(3, "0");
    return ((Number(match[1] || 0) * 3600 + Number(match[2]) * 60 +
      Number(match[3])) * 1000) + Number(fraction || 0);
  }

  function parseVtt(input) {
    const normalized = String(input || "").replace(/\r/g, "");
    const blocks = normalized.split(/\n{2,}/);
    const cues = [];
    for (const block of blocks) {
      const lines = block.split("\n").filter(Boolean);
      const timingIndex = lines.findIndex((line) => line.includes("-->"));
      if (timingIndex < 0) {
        continue;
      }
      const [start, rawEnd] = lines[timingIndex].split("-->");
      const end = rawEnd.trim().split(/\s+/)[0];
      const startMs = timestampMs(start);
      const endMs = timestampMs(end);
      const text = cleanText(lines.slice(timingIndex + 1).join(" ")
        .replace(/<[^>]+>/g, ""));
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs && text) {
        cues.push({ id: `cue-${cues.length}`, startMs, endMs, text, confidence: 1 });
      }
    }
    return cues;
  }

  function ttmlTimeMs(value, timing = {}) {
    const input = String(value || "").trim();
    if (!input) {
      return NaN;
    }
    const clock = input.match(/^(\d+):(\d{2}):(\d{2})(?:[.,](\d+))?$/);
    if (clock) {
      return ((Number(clock[1]) * 3600 + Number(clock[2]) * 60 +
        Number(clock[3])) * 1000) +
        Number(`0.${clock[4] || "0"}`) * 1000;
    }
    const frameClock = input.match(/^(\d+):(\d{2}):(\d{2}):(\d+)(?:\.(\d+))?$/);
    if (frameClock) {
      const frameRate = Number(timing.frameRate || 30);
      const subFrameRate = Number(timing.subFrameRate || 1);
      const seconds = Number(frameClock[1]) * 3600 + Number(frameClock[2]) * 60 +
        Number(frameClock[3]) + Number(frameClock[4]) / frameRate +
        Number(frameClock[5] || 0) / (frameRate * subFrameRate);
      return seconds * 1000;
    }
    const offset = input.match(/^(\d+(?:\.\d+)?)(h|m|s|ms|f|t)$/);
    if (!offset) {
      return NaN;
    }
    const amount = Number(offset[1]);
    const unit = offset[2];
    if (unit === "h") {
      return amount * 3600000;
    }
    if (unit === "m") {
      return amount * 60000;
    }
    if (unit === "s") {
      return amount * 1000;
    }
    if (unit === "ms") {
      return amount;
    }
    if (unit === "f") {
      return (amount / Number(timing.frameRate || 30)) * 1000;
    }
    return (amount / Number(timing.tickRate || 1)) * 1000;
  }

  function attributeByLocalName(node, name) {
    if (!node?.attributes) {
      return "";
    }
    for (const attribute of Array.from(node.attributes)) {
      if (attribute.localName === name || attribute.name === name ||
        attribute.name.endsWith(`:${name}`)) {
        return attribute.value || "";
      }
    }
    return "";
  }

  function inheritedOffset(node, timing) {
    let offset = 0;
    let current = node?.parentElement || node?.parentNode;
    while (current?.getAttribute) {
      const begin = current.getAttribute("begin");
      const parsed = ttmlTimeMs(begin, timing);
      if (Number.isFinite(parsed)) {
        offset += parsed;
      }
      current = current.parentElement || current.parentNode;
    }
    return offset;
  }

  function ttmlNodeText(node) {
    if (!node) {
      return "";
    }
    if (node.nodeType === 3 || node.nodeType === 4) {
      return node.nodeValue || "";
    }
    if (String(node.localName || node.nodeName || "").toLocaleLowerCase() === "br") {
      return " ";
    }
    return Array.from(node.childNodes || []).map(ttmlNodeText).join("");
  }

  function parseTtml(input, Parser = scope.DOMParser) {
    if (typeof Parser !== "function") {
      const error = new Error("XML_PARSER_UNAVAILABLE");
      error.code = "XML_PARSER_UNAVAILABLE";
      throw error;
    }
    const documentRef = new Parser().parseFromString(String(input || ""), "application/xml");
    if (!documentRef?.documentElement ||
      documentRef.getElementsByTagName("parsererror").length) {
      const error = new Error("INVALID_XML");
      error.code = "INVALID_XML";
      throw error;
    }
    const root = documentRef.documentElement;
    const baseFrameRate = Number(attributeByLocalName(root, "frameRate") || 30);
    const multiplier = attributeByLocalName(root, "frameRateMultiplier")
      .split(/\s+/).map(Number);
    const frameRate = multiplier.length === 2 && multiplier[1] ?
      baseFrameRate * multiplier[0] / multiplier[1] : baseFrameRate;
    const timing = {
      frameRate,
      subFrameRate: Number(attributeByLocalName(root, "subFrameRate") || 1),
      tickRate: Number(attributeByLocalName(root, "tickRate") || frameRate)
    };
    const paragraphs = Array.from(documentRef.getElementsByTagNameNS?.("*", "p") || []);
    const fallbackParagraphs = paragraphs.length ?
      paragraphs : Array.from(documentRef.getElementsByTagName("p"));
    const cues = [];
    for (const paragraph of fallbackParagraphs) {
      const parentOffset = inheritedOffset(paragraph, timing);
      const relativeStart = ttmlTimeMs(paragraph.getAttribute("begin"), timing);
      const relativeEnd = ttmlTimeMs(paragraph.getAttribute("end"), timing);
      const duration = ttmlTimeMs(paragraph.getAttribute("dur"), timing);
      const startMs = parentOffset + (Number.isFinite(relativeStart) ? relativeStart : 0);
      const endMs = Number.isFinite(relativeEnd) ? parentOffset + relativeEnd :
        (Number.isFinite(duration) ? startMs + duration : NaN);
      const text = cleanText(ttmlNodeText(paragraph));
      if (Number.isFinite(startMs) && Number.isFinite(endMs) &&
        endMs > startMs && text) {
        cues.push({
          id: `cue-${cues.length}`,
          startMs: Math.round(startMs),
          endMs: Math.round(endMs),
          text,
          confidence: 1
        });
      }
    }
    return cues;
  }

  function mergeCueSegments(segments) {
    const flattened = segments.flatMap((segment) => Array.isArray(segment) ? segment : []);
    flattened.sort((left, right) => left.startMs - right.startMs ||
      left.endMs - right.endMs);
    const merged = [];
    const exact = new Set();
    for (const cue of flattened) {
      const text = cleanText(cue.originalText ?? cue.text ?? "");
      if (!text || !Number.isFinite(cue.startMs) || !Number.isFinite(cue.endMs) ||
        cue.endMs <= cue.startMs) {
        continue;
      }
      const key = `${Math.round(cue.startMs)}|${Math.round(cue.endMs)}|${text}`;
      if (exact.has(key)) {
        continue;
      }
      exact.add(key);
      const previous = merged.at(-1);
      if (previous && previous.text === text &&
        cue.startMs <= previous.endMs + 50) {
        previous.endMs = Math.max(previous.endMs, Math.round(cue.endMs));
        continue;
      }
      merged.push({
        ...cue,
        id: `cue-${merged.length}`,
        startMs: Math.round(cue.startMs),
        endMs: Math.round(cue.endMs),
        text
      });
    }
    return merged;
  }

  function toSrt(cues) {
    const stamp = (ms, separator) => {
      const hours = Math.floor(ms / 3600000);
      const minutes = Math.floor((ms % 3600000) / 60000);
      const seconds = Math.floor((ms % 60000) / 1000);
      const millis = Math.floor(ms % 1000);
      return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:` +
        `${String(seconds).padStart(2, "0")}${separator}${String(millis).padStart(3, "0")}`;
    };
    return cues.map((cue, index) => `${index + 1}\n${stamp(cue.startMs, ",")} --> ` +
      `${stamp(cue.endMs, ",")}\n${cue.text}`).join("\n\n");
  }

  function toVtt(cues) {
    return `WEBVTT\n\n${toSrt(cues).replace(/,(\d{3})/g, ".$1")}`;
  }

  function tableExport(rows, separator = ",") {
    const quote = (value) => {
      const text = String(value ?? "");
      return separator === "," ?
        `"${text.replace(/"/g, "\"\"")}"` :
        text.replace(/[\t\r\n]+/g, " ");
    };
    return rows.map((row) => row.map(quote).join(separator)).join("\n");
  }

  scope.LLParsers = {
    cleanText,
    parseJson3,
    parseVtt,
    parseTtml,
    ttmlTimeMs,
    mergeCueSegments,
    stableAsrCues,
    toSrt,
    toVtt,
    tableExport
  };
})(typeof globalThis === "object" ? globalThis : window);
