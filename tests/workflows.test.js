import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { DOMParser } from "@xmldom/xmldom";

const context = vm.createContext({
  URL,
  globalThis: {},
  DOMParser,
  AbortController,
  setTimeout,
  clearTimeout
});
context.globalThis = context;
for (const file of [
  "src/lib/core.js",
  "src/lib/parsers.js",
  "src/lib/storage.js",
  "src/lib/platform.js",
  "src/lib/adapters.js",
  "src/lib/translation.js",
  "src/lib/player-controller.js"
]) {
  vm.runInContext(await readFile(file, "utf8"), context);
}

test("local video workflow loads separate SRT/VTT roles, aligns and navigates", () => {
  const adapter = new context.LLAdapters.LocalMediaAdapter(context.LLParsers);
  const source = adapter.subtitles(
    "1\n00:00:01,000 --> 00:00:02,000\nHallo\n\n" +
    "2\n00:00:03,000 --> 00:00:04,000\nWelt",
    "source.srt"
  );
  const target = adapter.subtitles(
    "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n\n" +
    "00:00:03.000 --> 00:00:04.000\nWorld",
    "target.vtt"
  );
  const store = new context.LLPlatform.CueStore(context.LLCore.alignTranslations);
  store.mediaId = "local-video";
  store.generation = 1;
  store.setSource({ id: "source", languageCode: "de" }, source, 1);
  store.setTarget({
    id: "target",
    languageCode: "en",
    role: "target",
    translationMode: "uploaded"
  }, target, 1);
  assert.equal(store.sourceCues.length, 2);
  assert.equal(store.targetCues.length, 2);
  assert.deepEqual(
    JSON.parse(JSON.stringify(store.alignedTranslations.map((item) => item.text))),
    ["Hello", "World"]
  );
  assert.equal(context.LLPlayerController.cueIndexForAction(
    store.sourceCues, 0, 1500, "next-cue"
  ), 1);
});

test("local provider translation keeps exact source timing and never handles video bytes", async () => {
  const seen = [];
  const controller = new context.LLTranslation.TranslationController({
    translateCue: async ({ text }) => {
      seen.push(text);
      return { ok: true, translation: `EN:${text}` };
    },
    retryDelayMs: 0
  });
  const sourceCues = [
    { id: "a", startMs: 1000, endMs: 2000, text: "Hallo" },
    { id: "b", startMs: 3000, endMs: 4000, text: "Welt" }
  ];
  const result = await controller.loadTarget({
    jobKey: "local|de|en",
    mediaId: "local-video-metadata-only",
    generation: 1,
    sourceTrack: {
      id: "local-source",
      platform: "local-media",
      languageCode: "de",
      isTranslatable: false
    },
    sourceCues,
    tracks: [],
    targetLanguage: "en"
  });
  assert.deepEqual(seen.sort(), ["Hallo", "Welt"]);
  assert.deepEqual(
    JSON.parse(JSON.stringify(result.cues.map((cue) => [
      cue.startMs,
      cue.endMs
    ]))),
    [[1000, 2000], [3000, 4000]]
  );
});

test("reader workflow tokenizes explicit text, saves phrases, reviews and exports", () => {
  const reader = new context.LLAdapters.TextWebsiteReaderAdapter();
  const text = reader.importSelection({
    toString: () => "A deliberately selected phrase."
  });
  assert.equal(reader.tokens(text).filter((token) => token.word).length, 4);
  const saved = context.LLStorage.createSavedItem({
    id: "phrase:1",
    kind: "phrase",
    term: text,
    translation: "Eine bewusst ausgewählte Phrase.",
    context: text,
    sourceLanguage: "en",
    targetLanguage: "de",
    tags: ["reader"],
    learningStatus: "new"
  }, 1000);
  const reviewed = context.LLStorage.sm2(saved, 4, 2000);
  assert.equal(reviewed.repetitions, 1);
  assert.equal(reviewed.intervalDays, 1);
  const exporter = new context.LLPlatform.ExportController(context.LLParsers);
  const backup = JSON.parse(exporter.backup([reviewed]));
  assert.equal(backup.version, 2);
  assert.equal(backup.items[0].tags[0], "reader");
});

test("episode/SPA context replacement and advertisement suppression preserve cache rules", () => {
  const store = new context.LLPlatform.CueStore(context.LLCore.alignTranslations);
  store.begin("episode-1");
  const generation = store.generation;
  store.setSource({ id: "source-1" }, [{
    startMs: 0,
    endMs: 1000,
    text: "Episode one"
  }], generation);
  const suppressed = context.LLCore.autoPauseTransition({
    armedCueId: store.sourceCues[0].id,
    pausedCueId: ""
  }, {
    enabled: true,
    ccEnabled: true,
    suppressed: true,
    activeCue: null,
    previousCue: store.sourceCues[0],
    timeMs: 1000
  });
  assert.equal(suppressed.shouldPause, false);
  assert.equal(store.sourceCues.length, 1);
  store.begin("episode-2");
  assert.equal(store.sourceCues.length, 0);
  assert.notEqual(store.generation, generation);
});
