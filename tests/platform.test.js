import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const context = vm.createContext({ URL, globalThis: {} });
context.globalThis = context;
vm.runInContext(await readFile("src/lib/core.js", "utf8"), context);
vm.runInContext(await readFile("src/lib/platform.js", "utf8"), context);
const { CueStore, createTrack, createCue } = context.LLPlatform;

test("neutral Track and Cue models retain independent roles and stable timing", () => {
  const track = createTrack({
    id: "source",
    platform: "youtube",
    language: "de_DE",
    label: "Deutsch",
    role: "source",
    kind: "asr",
    translatable: true,
    mediaRef: "video"
  });
  const cue = createCue({
    id: "stable",
    sourceTrackId: "source",
    subtitleIndex: 7,
    startMs: 1000.4,
    endMs: 2000.6,
    originalText: "Hallo",
    translatedText: "Hello",
    transliteration: "Hallo"
  });
  assert.equal(track.language, "de-de");
  assert.equal(track.role, "source");
  assert.equal(cue.id, "stable");
  assert.equal(cue.startMs, 1000);
  assert.equal(cue.endMs, 2001);
  assert.equal(cue.originalText, "Hallo");
  assert.equal(cue.translatedText, "Hello");
});

test("target failure clears only target state and preserves successful source", () => {
  const store = new CueStore(context.LLCore.alignTranslations);
  store.mediaId = "video";
  store.generation = 1;
  const source = createTrack({
    id: "de",
    language: "de",
    role: "source"
  });
  store.setSource(source, [{
    id: "s",
    startMs: 0,
    endMs: 1000,
    text: "Quelle"
  }], 1);
  store.setTargetError("HTTP_403", 1);
  assert.equal(store.sourceTrack.id, "de");
  assert.equal(store.sourceCues.length, 1);
  assert.equal(store.sourceCues[0].text, "Quelle");
  assert.equal(store.targetCues.length, 0);
  assert.equal(store.targetErrorCode, "HTTP_403");
});

test("stale generations cannot overwrite newer source or target state", () => {
  const store = new CueStore(context.LLCore.alignTranslations);
  store.mediaId = "new-video";
  store.generation = 3;
  const accepted = store.setSource({ id: "new" }, [{
    id: "new-cue",
    startMs: 0,
    endMs: 1000,
    text: "new"
  }], 3);
  const stale = store.setTarget({ id: "old-target" }, [{
    id: "old-cue",
    startMs: 0,
    endMs: 1000,
    text: "old"
  }], 2);
  assert.equal(accepted, true);
  assert.equal(stale, false);
  assert.equal(store.targetCues.length, 0);
});

test("readiness never reports ready without source cues", () => {
  assert.equal(context.LLCore.readiness(0, 0), "not-ready");
  assert.equal(context.LLCore.readiness(1, 0), "source-ready");
  assert.equal(context.LLCore.readiness(1, 1), "dual-ready");
});

test("a populated target creates a distinct visible second caption role", () => {
  const roles = context.LLCore.captionRoles(
    { originalText: "Guten Tag" },
    { text: "Good afternoon" },
    "tlang"
  );
  assert.deepEqual(JSON.parse(JSON.stringify(roles)), {
    original: "Guten Tag",
    target: "Good afternoon",
    targetAvailable: true
  });
  const sameLanguage = context.LLCore.captionRoles(
    { originalText: "Hello" },
    null,
    "same-language"
  );
  assert.equal(sameLanguage.original, "Hello");
  assert.equal(sameLanguage.target, "Hello");
});
