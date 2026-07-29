const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../src/lib/core.js");

test("SRT and WebVTT parse into stable cues", () => {
  const srt = core.parseSubtitle(
    "1\n00:00:01,000 --> 00:00:02,500\n<b>Hello</b>\n\n" +
    "2\n00:00:03,000 --> 00:00:04,000\nWorld\n"
  );
  assert.equal(srt.format, "srt");
  assert.deepEqual(srt.cues, [
    { start: 1, end: 2.5, text: "Hello" },
    { start: 3, end: 4, text: "World" }
  ]);

  const vtt = core.parseSubtitle("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n");
  assert.equal(vtt.format, "vtt");
  assert.equal(vtt.cues[0].text, "Hi");
});

test("cue search is deterministic", () => {
  const cues = [
    { startMs: 1000, endMs: 2000 },
    { startMs: 2000, endMs: 3000 }
  ];
  assert.equal(core.cueIndexAt(cues, 999), -1);
  assert.equal(core.cueIndexAt(cues, 1500), 0);
  assert.equal(core.cueIndexAt(cues, 2000), 1);
});

test("alignment uses time and does not invent text", () => {
  const original = [
    { startMs: 1000, endMs: 2000 },
    { startMs: 4000, endMs: 5000 }
  ];
  const target = [
    { startMs: 1100, endMs: 1900, originalText: "Hallo" }
  ];
  assert.deepEqual(core.alignCues(original, target), ["Hallo", ""]);
});

test("CSV cells neutralize formulas", () => {
  assert.equal(core.safeCsvCell("=1+1"), "\"'=1+1\"");
  assert.equal(core.safeCsvCell("plain"), "\"plain\"");
});

test("exports include both subtitle lines", () => {
  const cues = [{ startMs: 1000, endMs: 2000, originalText: "Hello" }];
  assert.match(core.exportCues(cues, "srt", ["Hallo"]), /Hello\nHallo/);
  assert.match(core.exportCues(cues, "vtt", ["Hallo"]), /^WEBVTT/);
});
