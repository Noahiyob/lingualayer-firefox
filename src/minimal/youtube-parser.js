(function (scope) {
  "use strict";

  function cleanText(value) {
    return String(value || "")
      .replace(/\u200b/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, "\"")
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, " ")
      .trim();
  }

  function overlapWords(left, right) {
    const leftWords = cleanText(left).split(" ").filter(Boolean);
    const rightWords = cleanText(right).split(" ").filter(Boolean);
    const limit = Math.min(leftWords.length, rightWords.length);
    for (let size = limit; size > 0; size -= 1) {
      const suffix = leftWords.slice(-size).join(" ").toLocaleLowerCase();
      const prefix = rightWords.slice(0, size).join(" ").toLocaleLowerCase();
      if (suffix === prefix) {
        return size;
      }
    }
    return 0;
  }

  function isWholeTextPrefix(prefix, text) {
    const normalizedPrefix = cleanText(prefix).toLocaleLowerCase();
    const normalizedText = cleanText(text).toLocaleLowerCase();
    return Boolean(normalizedPrefix) && (normalizedText === normalizedPrefix ||
      normalizedText.startsWith(`${normalizedPrefix} `));
  }

  function progressiveText(left, right) {
    const a = cleanText(left);
    const b = cleanText(right);
    const lowerA = a.toLocaleLowerCase();
    const lowerB = b.toLocaleLowerCase();
    if (!a) {
      return b;
    }
    if (!b || lowerA === lowerB || isWholeTextPrefix(b, a)) {
      return a;
    }
    if (isWholeTextPrefix(a, b)) {
      return b;
    }
    const overlap = overlapWords(a, b);
    if (!overlap) {
      return "";
    }
    return `${a} ${b.split(" ").slice(overlap).join(" ")}`.trim();
  }

  function parseEvent(event) {
    const segments = Array.isArray(event?.segs) ? event.segs : [];
    const text = cleanText(segments.map((segment) => segment?.utf8 || "").join(""));
    if (!text) {
      return null;
    }
    const offsets = segments
      .map((segment) => Number(segment?.tOffsetMs))
      .filter((value) => Number.isFinite(value) && value >= 0);
    const baseStart = Math.max(0, Number(event?.tStartMs) || 0);
    const startMs = baseStart + (offsets.length ? Math.min(...offsets) : 0);
    const durationMs = Math.max(1, Number(event?.dDurationMs) || 2000);
    const hasConfidence = (value) => value !== null && value !== undefined &&
      Number.isFinite(Number(value));
    const isAsr = hasConfidence(event?.acAsrConf) ||
      segments.some((segment) => hasConfidence(segment?.acAsrConf));
    return {
      startMs,
      endMs: Math.max(startMs + 1, baseStart + durationMs),
      text,
      isAsr
    };
  }

  function mergeProgressiveAsr(events) {
    const merged = [];
    for (const cue of events) {
      const previous = merged.at(-1);
      if (previous && previous.isAsr && cue.isAsr &&
        cue.startMs <= previous.endMs + 250) {
        const text = progressiveText(previous.text, cue.text);
        if (text) {
          previous.startMs = Math.min(previous.startMs, cue.startMs);
          previous.endMs = Math.max(previous.endMs, cue.endMs);
          previous.text = text;
          continue;
        }
      }
      merged.push({ ...cue });
    }
    return merged;
  }

  function parseJson3(input) {
    const value = typeof input === "string" ? JSON.parse(input) : input;
    const events = Array.isArray(value?.events) ? value.events : [];
    const parsed = events.map(parseEvent).filter(Boolean)
      .sort((left, right) => left.startMs - right.startMs ||
        left.endMs - right.endMs);
    return mergeProgressiveAsr(parsed).map((cue, index) => ({
      index,
      startMs: cue.startMs,
      endMs: cue.endMs,
      text: cue.text
    }));
  }

  function cueIndexAtTime(cues, timeMs) {
    let low = 0;
    let high = cues.length - 1;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const cue = cues[middle];
      if (timeMs < cue.startMs) {
        high = middle - 1;
      } else if (timeMs >= cue.endMs) {
        low = middle + 1;
      } else {
        return middle;
      }
    }
    return -1;
  }

  function nearestCueIndex(cues, timeMs) {
    if (!cues.length) {
      return -1;
    }
    const active = cueIndexAtTime(cues, timeMs);
    if (active >= 0) {
      return active;
    }
    let low = 0;
    let high = cues.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (cues[middle].startMs < timeMs) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    if (low === 0) {
      return 0;
    }
    if (low >= cues.length) {
      return cues.length - 1;
    }
    return timeMs - cues[low - 1].startMs <=
      cues[low].startMs - timeMs ? low - 1 : low;
  }

  function cueIndexForAction(cues, currentIndex, timeMs, action) {
    if (!cues.length) {
      return -1;
    }
    const base = currentIndex >= 0 && currentIndex < cues.length ?
      currentIndex : nearestCueIndex(cues, timeMs);
    if (action === "previous") {
      return Math.max(0, base - 1);
    }
    if (action === "next") {
      return Math.min(cues.length - 1, base + 1);
    }
    return base;
  }

  function targetCueForSource(sourceCue, targetCues) {
    if (!sourceCue) {
      return null;
    }
    let best = null;
    let bestOverlap = 0;
    for (const targetCue of targetCues) {
      const overlap = Math.min(sourceCue.endMs, targetCue.endMs) -
        Math.max(sourceCue.startMs, targetCue.startMs);
      if (overlap > bestOverlap) {
        best = targetCue;
        bestOverlap = overlap;
      }
    }
    return best;
  }

  function wordCount(text) {
    return cleanText(text).split(" ").filter(Boolean).length;
  }

  function appendPhraseText(left, right) {
    const a = cleanText(left);
    const b = cleanText(right);
    if (!a) {
      return b;
    }
    if (!b) {
      return a;
    }
    const lowerA = a.toLocaleLowerCase();
    const lowerB = b.toLocaleLowerCase();
    if (lowerA === lowerB || isWholeTextPrefix(b, a)) {
      return a;
    }
    if (isWholeTextPrefix(a, b)) {
      return b;
    }
    const overlap = overlapWords(a, b);
    if (overlap) {
      return `${a} ${b.split(" ").slice(overlap).join(" ")}`.trim();
    }
    return `${a} ${b}`;
  }

  function endsSentence(text) {
    return /[.!?]["')\]]*$/.test(cleanText(text));
  }

  function startsSpeaker(text) {
    return /^(?:-{1,2}|>>|\[[^\]]{1,32}\]|[\p{Lu}][\p{L}\p{M} .'-]{1,24}:)\s*/u
      .test(cleanText(text));
  }

  function shouldSplitDisplayCue(group, nextCue) {
    const gapMs = nextCue.startMs - group.endMs;
    const combinedText = appendPhraseText(group.text, nextCue.text);
    if (gapMs > 400 || nextCue.endMs - group.startMs > 6500 ||
      combinedText.length > 90 || wordCount(combinedText) > 16) {
      return true;
    }
    if (endsSentence(group.lastText) || startsSpeaker(nextCue.text)) {
      return true;
    }
    return gapMs >= 300 && wordCount(group.text) >= 5;
  }

  function composeTargetText(displayCue, targetCues) {
    const overlapping = targetCues.filter((cue) =>
      cue.endMs > displayCue.startMs && cue.startMs < displayCue.endMs)
      .sort((left, right) => left.startMs - right.startMs ||
        left.endMs - right.endMs);
    const seen = new Set();
    let text = "";
    for (const cue of overlapping) {
      const next = cleanText(cue.text);
      const key = next.toLocaleLowerCase();
      if (!next || seen.has(key)) {
        continue;
      }
      seen.add(key);
      text = appendPhraseText(text, next);
    }
    return text;
  }

  function createDisplayCues(sourceCues, targetCues = []) {
    const groups = [];
    let group = null;
    for (const cue of sourceCues) {
      if (!cue?.text || cue.endMs <= cue.startMs) {
        continue;
      }
      if (!group || shouldSplitDisplayCue(group, cue)) {
        if (group) {
          groups.push(group);
        }
        group = {
          startMs: cue.startMs,
          endMs: cue.endMs,
          text: cleanText(cue.text),
          lastText: cue.text
        };
        continue;
      }
      group.endMs = Math.max(group.endMs, cue.endMs);
      group.text = appendPhraseText(group.text, cue.text);
      group.lastText = cue.text;
    }
    if (group) {
      groups.push(group);
    }
    return groups.map((cue, index) => ({
      index,
      startMs: cue.startMs,
      endMs: cue.endMs,
      text: cue.text,
      targetText: composeTargetText(cue, targetCues)
    }));
  }

  function cueIndexAtOrBefore(cues, timeMs) {
    if (!cues.length) {
      return -1;
    }
    const active = cueIndexAtTime(cues, timeMs);
    if (active >= 0) {
      return active;
    }
    let low = 0;
    let high = cues.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (cues[middle].startMs <= timeMs) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return Math.max(0, low - 1);
  }

  function cueIndexForTimeAction(cues, timeMs, action) {
    const current = cueIndexAtOrBefore(cues, timeMs);
    if (current < 0) {
      return -1;
    }
    if (action === "previous") {
      return Math.max(0, current - 1);
    }
    if (action === "next") {
      return Math.min(cues.length - 1, current + 1);
    }
    return current;
  }

  function acceptsSnapshot(current, incoming) {
    const incomingGeneration = Number(incoming?.generation) || 0;
    const currentGeneration = Number(current?.generation) || 0;
    const incomingVideoId = String(incoming?.videoId || "");
    const currentVideoId = String(current?.videoId || "");
    if (!currentVideoId && incomingGeneration >= currentGeneration) {
      return true;
    }
    return incomingGeneration > currentGeneration ||
      (incomingGeneration === currentGeneration &&
        incomingVideoId === currentVideoId);
  }

  scope.LLMinimalYouTubeParser = {
    acceptsSnapshot,
    cleanText,
    composeTargetText,
    createDisplayCues,
    cueIndexAtOrBefore,
    cueIndexAtTime,
    cueIndexForAction,
    cueIndexForTimeAction,
    parseJson3,
    targetCueForSource
  };
})(typeof globalThis === "object" ? globalThis : window);
