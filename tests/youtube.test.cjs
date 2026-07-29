const test = require("node:test");
const assert = require("node:assert/strict");
const youtube = require("../src/lib/youtube.js");

const manualPayload = JSON.stringify({
  events: [
    { tStartMs: 1000, dDurationMs: 1500, segs: [{ utf8: "Hello world." }] },
    { tStartMs: 2500, dDurationMs: 1000, segs: [{ utf8: "Second cue." }] }
  ]
});

const asrPayload = JSON.stringify({
  events: [
    {
      tStartMs: 1000,
      dDurationMs: 2400,
      segs: [
        { utf8: "This ", tOffsetMs: 0, acAsrConf: 0 },
        { utf8: "works", tOffsetMs: 700, acAsrConf: 0 }
      ]
    },
    {
      tStartMs: 1000,
      dDurationMs: 3000,
      segs: [
        { utf8: "This ", tOffsetMs: 0, acAsrConf: 0 },
        { utf8: "works ", tOffsetMs: 700, acAsrConf: 0 },
        { utf8: "well.", tOffsetMs: 1300, acAsrConf: 0 }
      ]
    }
  ]
});

function descriptor(overrides = {}) {
  return {
    videoId: "video-1",
    trackId: ".en",
    vssId: ".en",
    languageCode: "en",
    name: "English",
    kind: "manual",
    isTranslatable: true,
    ...overrides
  };
}

test("manual json3 preserves official timing", () => {
  const result = youtube.parseJson3(manualPayload, descriptor());
  assert.equal(result.ok, true);
  assert.equal(result.track.cues.length, 2);
  assert.deepEqual(
    result.track.cues.map((cue) => [cue.startMs, cue.endMs, cue.originalText]),
    [
      [1000, 2500, "Hello world."],
      [2500, 3500, "Second cue."]
    ]
  );
});

test("progressive ASR becomes one immutable cue", () => {
  const result = youtube.parseJson3(asrPayload, descriptor({ kind: "asr" }));
  assert.equal(result.ok, true);
  assert.equal(result.track.cues.length, 1);
  assert.equal(result.track.cues[0].originalText, "This works well.");
  assert.equal(Object.isFrozen(result.track.cues[0]), true);
});

test("track policy prefers active, manual and human target", () => {
  const tracks = [
    descriptor({ trackId: "asr", vssId: "a.en", kind: "asr" }),
    descriptor({ trackId: "manual", vssId: ".en", kind: "manual" }),
    descriptor({ trackId: "de", vssId: ".de", languageCode: "de", kind: "manual" })
  ];
  assert.equal(youtube.chooseSourceTrack(tracks, "en").trackId, "manual");
  assert.equal(youtube.chooseSourceTrack(tracks, "auto", "asr").trackId, "asr");
  assert.equal(youtube.chooseTargetTrack(tracks, "de", tracks[1]).mode, "human");
});

test("tlang is selected when no human target exists", () => {
  const source = descriptor();
  const selection = youtube.chooseTargetTrack([source], "de", source);
  assert.equal(selection.mode, "tlang");
  assert.equal(selection.targetLanguage, "de");
});

test("malformed json3 is rejected", () => {
  assert.deepEqual(youtube.parseJson3("{", descriptor()), {
    ok: false,
    error: "parse-error"
  });
});
