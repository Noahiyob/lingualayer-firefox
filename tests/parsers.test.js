import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { DOMParser } from "@xmldom/xmldom";

const context = vm.createContext({ globalThis: {}, DOMParser });
context.globalThis = context;
vm.runInContext(await readFile("src/lib/parsers.js", "utf8"), context);
const {
  parseJson3,
  parseVtt,
  parseTtml,
  ttmlTimeMs,
  mergeCueSegments,
  stableAsrCues,
  toSrt,
  toVtt,
  tableExport
} =
  context.LLParsers;

test("json3 applies tOffsetMs and keeps acAsrConf", () => {
  const cues = parseJson3({
    events: [{
      tStartMs: 1000,
      dDurationMs: 800,
      tOffsetMs: 250,
      acAsrConf: 0.73,
      segs: [{ utf8: "Hello world." }]
    }]
  });
  assert.equal(cues.length, 1);
  assert.equal(cues[0].startMs, 1250);
  assert.equal(cues[0].endMs, 2050);
  assert.equal(cues[0].confidence, 0.73);
  assert.equal(cues[0].text, "Hello world.");
});

test("json3 honors segment-level tOffsetMs and acAsrConf", () => {
  const cues = parseJson3({
    events: [{
      tStartMs: 4000,
      dDurationMs: 1000,
      segs: [{ utf8: "Offset.", tOffsetMs: 180, acAsrConf: 0.61 }]
    }]
  });
  assert.equal(cues[0].startMs, 4180);
  assert.equal(cues[0].confidence, 0.61);
});

test("progressive ASR windows become one stable full phrase", () => {
  const cues = stableAsrCues([
    { tStartMs: 0, dDurationMs: 900, segs: [{ utf8: "This is" }] },
    { tStartMs: 500, dDurationMs: 1200, segs: [{ utf8: "This is complete." }] }
  ]);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].text, "This is complete.");
  assert.equal(cues[0].endMs, 1700);
});

test("overlapping ASR windows merge without duplicate word fragments", () => {
  const cues = stableAsrCues([
    { tStartMs: 0, dDurationMs: 1200, segs: [{ utf8: "a longer phrase" }] },
    { tStartMs: 700, dDurationMs: 1200, segs: [{ utf8: "phrase ends now." }] }
  ]);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].text, "a longer phrase ends now.");
});

test("WebVTT/SRT timing parser and SRT exporter round-trip cue timing", () => {
  const parsed = parseVtt("WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nHello <i>there</i>");
  assert.deepEqual(JSON.parse(JSON.stringify(parsed)), [{
    id: "cue-0", startMs: 1000, endMs: 2500, text: "Hello there", confidence: 1
  }]);
  assert.match(toSrt(parsed), /00:00:01,000 --> 00:00:02,500/);
  assert.match(toVtt(parsed), /^WEBVTT[\s\S]*00:00:01\.000/);
});

test("CSV and TSV exporters escape data rather than changing columns", () => {
  assert.equal(tableExport([["a,b", "\"quoted\""]], ","), "\"a,b\",\"\"\"quoted\"\"\"");
  assert.equal(tableExport([["a\tb", "line\nbreak"]], "\t"), "a b\tline break");
});

test("TTML/IMSC normalizes frame, tick, parent offsets and line breaks", () => {
  const input = `<?xml version="1.0"?>
    <tt xmlns="http://www.w3.org/ns/ttml"
      xmlns:ttp="http://www.w3.org/ns/ttml#parameter"
      ttp:frameRate="25" ttp:tickRate="1000">
      <body begin="1s"><div>
        <p begin="00:00:01:12" end="00:00:03:00">
          <span>Hello</span><br/>world
        </p>
        <p begin="4000t" dur="1500t">Second cue</p>
      </div></body>
    </tt>`;
  const cues = parseTtml(input);
  assert.deepEqual(JSON.parse(JSON.stringify(cues)), [
    {
      id: "cue-0",
      startMs: 2480,
      endMs: 4000,
      text: "Hello world",
      confidence: 1
    },
    {
      id: "cue-1",
      startMs: 5000,
      endMs: 6500,
      text: "Second cue",
      confidence: 1
    }
  ]);
  assert.equal(ttmlTimeMs("75f", { frameRate: 25 }), 3000);
  assert.equal(ttmlTimeMs("1250ms", {}), 1250);
});

test("segmented subtitle windows merge deterministically without duplicates", () => {
  const merged = mergeCueSegments([
    [
      { startMs: 0, endMs: 1000, text: "First" },
      { startMs: 1000, endMs: 2000, text: "Second" }
    ],
    [
      { startMs: 1000, endMs: 2000, text: "Second" },
      { startMs: 1980, endMs: 3000, text: "Second" },
      { startMs: 3100, endMs: 4000, text: "Third" }
    ]
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(merged.map((cue) => ({
    startMs: cue.startMs,
    endMs: cue.endMs,
    text: cue.text
  })))), [
    { startMs: 0, endMs: 1000, text: "First" },
    { startMs: 1000, endMs: 3000, text: "Second" },
    { startMs: 3100, endMs: 4000, text: "Third" }
  ]);
});
