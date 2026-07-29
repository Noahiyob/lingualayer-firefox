import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const context = vm.createContext({ URL, globalThis: {} });
context.globalThis = context;
vm.runInContext(await readFile("src/lib/core.js", "utf8"), context);
const {
  chooseDualTracks, alignTranslations, autoPauseTransition, shortcutAction
} = context.LLCore;

const source = {
  id: "en", languageCode: "en", kind: "", isTranslatable: true
};
const humanGerman = {
  id: "de", languageCode: "de", kind: "", isTranslatable: true
};

test("source remains independent when a human target track exists", () => {
  const result = chooseDualTracks([source, humanGerman], "en", "de");
  assert.equal(result.sourceTrack.id, "en");
  assert.equal(result.targetTrack.id, "de");
  assert.equal(result.targetTrack.translationMode, "track");
});

test("YouTube tlang is selected before any provider fallback", () => {
  const result = chooseDualTracks([source], "en", "de");
  assert.equal(result.sourceTrack.id, "en");
  assert.equal(result.targetTrack.translationMode, "tlang");
  assert.equal(result.targetTrack.sourceTrackId, "en");
  assert.equal(result.targetTrack.tlang, "de");
});

test("identical source and target language still yields two track roles", () => {
  const result = chooseDualTracks([source], "en", "en");
  assert.equal(result.sourceTrack.id, "en");
  assert.notEqual(result.targetTrack.id, result.sourceTrack.id);
  assert.equal(result.targetTrack.role, "target");
  assert.equal(result.targetTrack.translationMode, "same-language");
});

test("translations align by maximum time overlap", () => {
  const aligned = alignTranslations(
    [
      { id: "s1", startMs: 0, endMs: 1000, text: "one" },
      { id: "s2", startMs: 1000, endMs: 2200, text: "two" }
    ],
    [
      { id: "t1", startMs: 100, endMs: 900, text: "eins" },
      { id: "t2", startMs: 900, endMs: 2300, text: "zwei" }
    ]
  );
  assert.deepEqual(JSON.parse(JSON.stringify(aligned.map((item) => item.targetCueId))),
    ["t1", "t2"]);
});

test("auto-pause fires exactly once per cue and resets on seek", () => {
  const cue = { id: "c1", startMs: 0, endMs: 1000 };
  let state = { armedCueId: "", pausedCueId: "" };
  state = autoPauseTransition(state, {
    enabled: true, ccEnabled: true, suppressed: false,
    activeCue: cue, previousCue: null, timeMs: 500
  }).state;
  const ended = autoPauseTransition(state, {
    enabled: true, ccEnabled: true, suppressed: false,
    activeCue: null, previousCue: cue, timeMs: 1000
  });
  assert.equal(ended.shouldPause, true);
  const repeated = autoPauseTransition(ended.state, {
    enabled: true, ccEnabled: true, suppressed: false,
    activeCue: null, previousCue: cue, timeMs: 1100
  });
  assert.equal(repeated.shouldPause, false);
  const reset = autoPauseTransition(repeated.state, { seeking: true });
  assert.equal(reset.state.pausedCueId, "");
});

test("auto-pause still fires when the next cue starts without a gap", () => {
  const first = { id: "c1", startMs: 0, endMs: 1000 };
  const second = { id: "c2", startMs: 1000, endMs: 2000 };
  const result = autoPauseTransition({
    armedCueId: "c1", pausedCueId: ""
  }, {
    enabled: true, ccEnabled: true, suppressed: false,
    activeCue: second, previousCue: first, timeMs: 1000
  });
  assert.equal(result.shouldPause, true);
  assert.equal(result.state.armedCueId, "c2");
  assert.equal(result.state.pausedCueId, "c1");
});

test("auto-pause is suppressed by CC-off and advertising", () => {
  const cue = { id: "c1", startMs: 0, endMs: 1000 };
  const state = { armedCueId: "c1", pausedCueId: "" };
  assert.equal(autoPauseTransition(state, {
    enabled: true, ccEnabled: false, suppressed: false,
    activeCue: null, previousCue: cue, timeMs: 1000
  }).shouldPause, false);
  assert.equal(autoPauseTransition(state, {
    enabled: true, ccEnabled: true, suppressed: true,
    activeCue: null, previousCue: cue, timeMs: 1000
  }).shouldPause, false);
});

test("Q toggles auto-pause while YouTube-native shortcuts remain untouched", () => {
  assert.equal(shortcutAction("a"), "previous-cue");
  assert.equal(shortcutAction("s"), "repeat-cue");
  assert.equal(shortcutAction("d"), "next-cue");
  assert.equal(shortcutAction("q"), "toggle-auto-pause");
  assert.equal(shortcutAction("c"), "");
  assert.equal(shortcutAction("t"), "");
  assert.equal(shortcutAction("f"), "");
  assert.equal(shortcutAction("k"), "");
  assert.equal(shortcutAction("j"), "");
  assert.equal(shortcutAction("l"), "");
  assert.equal(shortcutAction("m"), "");
});
