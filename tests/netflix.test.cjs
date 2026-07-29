const test = require("node:test");
const assert = require("node:assert/strict");
const netflix = require("../src/lib/netflix.js");

const descriptor = {
  mediaId: "movie-1",
  trackId: "de-1",
  languageCode: "de",
  name: "Deutsch",
  kind: "manual"
};

test("Netflix VTT parser merges equal starts", () => {
  const result = netflix.parseVtt(
    "WEBVTT\n\n" +
    "00:00:01.000 --> 00:00:02.000\nLine one\n\n" +
    "00:00:01.000 --> 00:00:02.500\nLine two\n",
    descriptor
  );
  assert.equal(result.ok, true);
  assert.equal(result.track.cues.length, 1);
  assert.equal(result.track.cues[0].originalText, "Line one\nLine two");
  assert.equal(result.track.cues[0].endMs, 2500);
});

test("Netflix track choices follow source and target languages", () => {
  const tracks = [
    { ...descriptor, trackId: "en", languageCode: "en" },
    { ...descriptor, trackId: "de", languageCode: "de" }
  ];
  assert.equal(netflix.chooseSourceTrack(tracks, "en").trackId, "en");
  assert.equal(netflix.chooseTargetTrack(tracks, "de", tracks[0]).trackId, "de");
});
