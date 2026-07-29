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
    const match = String(value).trim().match(/^(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})$/);
    if (!match) {
      return NaN;
    }
    return ((Number(match[1] || 0) * 3600 + Number(match[2]) * 60 +
      Number(match[3])) * 1000) + Number(match[4]);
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
    cleanText, parseJson3, parseVtt, stableAsrCues, toSrt, toVtt, tableExport
  };
})(typeof globalThis === "object" ? globalThis : window);
