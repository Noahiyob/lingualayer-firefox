import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const context = vm.createContext({ globalThis: {} });
context.globalThis = context;
vm.runInContext(await readFile("src/lib/parsers.js", "utf8"), context);
const { parseJson3, parseVtt, stableAsrCues, toSrt, toVtt, tableExport } =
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
