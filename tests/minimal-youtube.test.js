import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const context = vm.createContext({ globalThis: {} });
context.globalThis = context;
vm.runInContext(
  await readFile("src/minimal/youtube-parser.js", "utf8"),
  context
);
const parser = context.LLMinimalYouTubeParser;
vm.runInContext(
  await readFile("src/minimal/ui.js", "utf8"),
  context
);
const uiLogic = context.LLMinimalUI;

const stored = {};
const storageContext = vm.createContext({
  globalThis: {},
  browser: {
    storage: {
      local: {
        async get(key) {
          return { [key]: stored[key] };
        },
        async set(value) {
          Object.assign(stored, JSON.parse(JSON.stringify(value)));
        }
      }
    }
  }
});
storageContext.globalThis = storageContext;
vm.runInContext(
  await readFile("src/minimal/storage.js", "utf8"),
  storageContext
);
const storage = storageContext.LLMinimalStorage;

test("target recovery uses a nonterminal user-facing status", () => {
  assert.equal(uiLogic.captionStatusText(
    "ready", "loading", "TARGET_RETRY_PENDING"
  ), "Original bereit, \u00DCbersetzung wird sp\u00E4ter erneut versucht");
});

test("minimal JSON3 parser reads manual caption events", () => {
  const cues = parser.parseJson3({
    events: [
      {
        tStartMs: 1000,
        dDurationMs: 1800,
        segs: [{ utf8: "Guten " }, { utf8: "Tag" }]
      },
      { tStartMs: 3000, dDurationMs: 900, segs: [{ utf8: "   " }] },
      {
        tStartMs: 4000,
        dDurationMs: 1200,
        segs: [{ utf8: "Weiter", tOffsetMs: 100 }]
      }
    ]
  });

  assert.deepEqual(JSON.parse(JSON.stringify(cues)), [
    { index: 0, startMs: 1000, endMs: 2800, text: "Guten Tag" },
    { index: 1, startMs: 4100, endMs: 5200, text: "Weiter" }
  ]);
});

test("minimal JSON3 parser merges progressive ASR fragments", () => {
  const cues = parser.parseJson3({
    events: [
      {
        tStartMs: 0,
        dDurationMs: 1000,
        segs: [{ utf8: "hello", acAsrConf: 0.8 }]
      },
      {
        tStartMs: 0,
        dDurationMs: 1200,
        segs: [{ utf8: "hello world", acAsrConf: 0.9 }]
      },
      {
        tStartMs: 900,
        dDurationMs: 1200,
        segs: [{ utf8: "world again", acAsrConf: 0.85 }]
      }
    ]
  });

  assert.deepEqual(JSON.parse(JSON.stringify(cues)), [
    { index: 0, startMs: 0, endMs: 2100, text: "hello world again" }
  ]);
});

test("text merging never drops arbitrary contained fragments", () => {
  const display = parser.createDisplayCues([
    { startMs: 0, endMs: 500, text: "I" },
    { startMs: 550, endMs: 1500, text: "This is a test" },
    { startMs: 1600, endMs: 2000, text: "a" },
    { startMs: 2050, endMs: 2900, text: "have time." }
  ], []);
  assert.equal(display[0].text, "I This is a test a have time.");

  const asr = parser.parseJson3({
    events: [
      {
        tStartMs: 0,
        dDurationMs: 900,
        segs: [{ utf8: "I", acAsrConf: 0.9 }]
      },
      {
        tStartMs: 100,
        dDurationMs: 1000,
        segs: [{ utf8: "This is a test", acAsrConf: 0.9 }]
      }
    ]
  });
  assert.deepEqual(
    JSON.parse(JSON.stringify(asr.map((cue) => cue.text))),
    ["I", "This is a test"]
  );
});

test("minimal stale rule rejects old video generations", () => {
  const current = { videoId: "new-video", generation: 4 };
  assert.equal(parser.acceptsSnapshot(current, {
    videoId: "old-video",
    generation: 3
  }), false);
  assert.equal(parser.acceptsSnapshot(current, {
    videoId: "old-video",
    generation: 4
  }), false);
  assert.equal(parser.acceptsSnapshot(current, {
    videoId: "newer-video",
    generation: 5
  }), true);
});

test("minimal source and target cues remain separate", () => {
  const source = [
    { index: 0, startMs: 0, endMs: 1500, text: "Guten Morgen" }
  ];
  const target = [
    { index: 0, startMs: 0, endMs: 1500, text: "Good morning" }
  ];
  const aligned = parser.targetCueForSource(source[0], target);

  assert.equal(source[0].text, "Guten Morgen");
  assert.equal(aligned.text, "Good morning");
  assert.notEqual(aligned, source[0]);
});

test("display cues group short source fragments and compose target text", () => {
  const display = parser.createDisplayCues([
    { startMs: 0, endMs: 900, text: "This is" },
    { startMs: 1050, endMs: 1900, text: "a readable" },
    { startMs: 2000, endMs: 2800, text: "phrase." },
    { startMs: 2900, endMs: 3600, text: "Next sentence" }
  ], [
    { startMs: 0, endMs: 1500, text: "Das ist eine" },
    { startMs: 1400, endMs: 2800, text: "eine lesbare Phrase." },
    { startMs: 1400, endMs: 2800, text: "eine lesbare Phrase." },
    { startMs: 2900, endMs: 3600, text: "Naechster Satz" }
  ]);

  assert.deepEqual(JSON.parse(JSON.stringify(display)), [
    {
      index: 0,
      startMs: 0,
      endMs: 2800,
      text: "This is a readable phrase.",
      targetText: "Das ist eine lesbare Phrase."
    },
    {
      index: 1,
      startMs: 2900,
      endMs: 3600,
      text: "Next sentence",
      targetText: "Naechster Satz"
    }
  ]);
});

test("a target cue is assigned to only one neighboring source display cue", () => {
  const paired = uiLogic.pairDisplayCues([
    { startMs: 0, endMs: 1000, text: "First source" },
    { startMs: 1000, endMs: 2000, text: "Second source" }
  ], [
    { startMs: 800, endMs: 1300, text: "One target" }
  ]);

  assert.deepEqual(JSON.parse(JSON.stringify(paired)), [
    {
      index: 0,
      startMs: 0,
      endMs: 1000,
      sourceText: "First source",
      targetText: ""
    },
    {
      index: 1,
      startMs: 1000,
      endMs: 2000,
      sourceText: "Second source",
      targetText: "One target"
    }
  ]);
});

test("differently segmented target cues stay ordered with source display cues", () => {
  const sourceDisplayCues = parser.createDisplayCues([
    { startMs: 0, endMs: 700, text: "First complete" },
    { startMs: 750, endMs: 2000, text: "phrase." },
    { startMs: 2100, endMs: 2800, text: "Second complete" },
    { startMs: 2850, endMs: 4000, text: "phrase." }
  ], []);
  const paired = uiLogic.pairDisplayCues(sourceDisplayCues, [
    { startMs: 2200, endMs: 3900, text: "Zweiter Teil." },
    { startMs: 0, endMs: 700, text: "Erster" },
    { startMs: 700, endMs: 1900, text: "Teil." },
    { startMs: 2250, endMs: 3800, text: "  zweiter   teil. " }
  ]);

  assert.equal(paired[0].targetText, "Erster Teil.");
  assert.equal(paired[1].targetText, "Zweiter Teil.");
});

test("target alignment accepts a timing gap of up to 250 milliseconds", () => {
  const paired = uiLogic.pairDisplayCues([
    { startMs: 1000, endMs: 2000, text: "Source" }
  ], [
    { startMs: 730, endMs: 760, text: "Target" }
  ]);

  assert.equal(paired[0].targetText, "Target");
  assert.equal(uiLogic.pairDisplayCues([
    { startMs: 1000, endMs: 2000, text: "Source" }
  ], [
    { startMs: 700, endMs: 740, text: "Too early" }
  ])[0].targetText, "");
});

test("native captions hide only for a visible ready LinguaLayer cue", () => {
  const classes = new Set();
  const documentRef = {
    documentElement: {
      classList: {
        toggle(name, force) {
          if (force) {
            classes.add(name);
          } else {
            classes.delete(name);
          }
        }
      }
    }
  };
  const ready = {
    ccEnabled: true,
    sourceStatus: "ready",
    sourceCueCount: 12,
    overlayVisible: true
  };

  assert.equal(uiLogic.syncNativeCaptionVisibility(documentRef, ready), true);
  assert.equal(classes.has("llm-native-captions-hidden"), true);
  for (const state of [
    { ...ready, ccEnabled: false },
    { ...ready, sourceStatus: "error" },
    { ...ready, sourceCueCount: 0 },
    { ...ready, overlayVisible: false }
  ]) {
    assert.equal(uiLogic.syncNativeCaptionVisibility(documentRef, state), false);
    assert.equal(classes.has("llm-native-captions-hidden"), false);
  }
  assert.equal(uiLogic.syncNativeCaptionVisibility(documentRef, {
    ...ready,
    nativeCaptionMode: "show"
  }), false);
  assert.equal(classes.has("llm-native-captions-hidden"), false);
});

const navigationCues = [
  { startMs: 0, endMs: 1000 },
  { startMs: 1200, endMs: 2200 },
  { startMs: 2500, endMs: 3500 },
  { startMs: 3700, endMs: 4600 }
];

test("two consecutive D presses advance by two display cues", () => {
  const video = { currentTime: 0.5 };
  let index = parser.cueIndexForTimeAction(
    navigationCues, video.currentTime * 1000, "next"
  );
  video.currentTime = navigationCues[index].startMs / 1000;
  index = parser.cueIndexForTimeAction(
    navigationCues, video.currentTime * 1000, "next"
  );
  video.currentTime = navigationCues[index].startMs / 1000;

  assert.equal(index, 2);
  assert.equal(video.currentTime, 2.5);
});

test("S always resolves the currently audible display cue start", () => {
  const index = parser.cueIndexForTimeAction(
    navigationCues, 1750, "current"
  );
  assert.equal(navigationCues[index].startMs, 1200);
});

test("A resolves the previous display cue", () => {
  const index = parser.cueIndexForTimeAction(
    navigationCues, 2800, "previous"
  );
  assert.equal(navigationCues[index].startMs, 1200);
});

test("navigation between display cues uses the last cue before current time", () => {
  assert.equal(parser.cueIndexForTimeAction(
    navigationCues, 1100, "current"
  ), 0);
  assert.equal(parser.cueIndexForTimeAction(
    navigationCues, 1100, "next"
  ), 1);
});

test("navigation clamps at the first and last display cue", () => {
  assert.equal(parser.cueIndexForTimeAction(
    navigationCues, 100, "previous"
  ), 0);
  assert.equal(parser.cueIndexForTimeAction(
    navigationCues, 4400, "next"
  ), navigationCues.length - 1);
});

test("local phrase storage toggles the exact visible phrase", async () => {
  const phrase = {
    videoId: "video-1",
    videoTitle: "Test video",
    sourceLanguage: "en",
    targetLanguage: "de",
    startMs: 1200,
    endMs: 3400,
    sourceText: "A complete visible phrase.",
    targetText: "Eine vollstaendige sichtbare Phrase."
  };
  const saved = await storage.togglePhrase(phrase);
  assert.equal(saved.saved, true);
  assert.equal(saved.items.length, 1);
  assert.equal(saved.items[0].id, storage.phraseId(phrase));

  const removed = await storage.togglePhrase(phrase);
  assert.equal(removed.saved, false);
  assert.equal(removed.items.length, 0);
});

test("caption plus and minus steps persist source and target sizes", async () => {
  const sourceSize = uiLogic.stepCaptionSize(24, 1, "source");
  const targetSize = uiLogic.stepCaptionSize(20, -1, "target");
  assert.equal(sourceSize, 26);
  assert.equal(targetSize, 18);
  assert.equal(uiLogic.stepCaptionSize(42, 1, "source"), 42);
  assert.equal(uiLogic.stepCaptionSize(14, -1, "target"), 14);

  await storage.saveSettings({
    ...storage.defaults,
    subtitleSize: sourceSize,
    targetSubtitleSize: targetSize
  });
  const loaded = await storage.loadSettings();
  assert.equal(loaded.subtitleSize, 26);
  assert.equal(loaded.targetSubtitleSize, 18);
});

test("caption display preferences persist native mode and zero opacity", async () => {
  await storage.saveSettings({
    ...storage.defaults,
    nativeCaptionMode: "show",
    subtitleBackgroundOpacity: 0,
    highlightVocabulary: false
  });
  const loaded = await storage.loadSettings();

  assert.equal(loaded.nativeCaptionMode, "show");
  assert.equal(loaded.subtitleBackgroundOpacity, 0);
  assert.equal(loaded.highlightVocabulary, false);
});

test("word statuses persist known and learning states and reset to suggested", async () => {
  let statuses = await storage.setWordStatus("de", "H\u00E4user", "learning");
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].word, "h\u00E4user");
  assert.equal(statuses[0].status, "learning");

  statuses = await storage.setWordStatus("de", "H\u00E4user", "known");
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].status, "known");

  statuses = await storage.setWordStatus("de", "H\u00E4user", "suggested");
  assert.equal(statuses.length, 0);
});

test("JSON and CSV exports contain only normalized saved phrase fields", () => {
  const phrase = storage.normalizePhrase({
    videoId: "video-2",
    videoTitle: "Comma, quote \" test",
    sourceLanguage: "de",
    targetLanguage: "fr",
    startMs: 500,
    endMs: 1500,
    sourceText: "Guten Tag",
    targetText: "Bonjour"
  });
  const json = JSON.parse(storage.jsonExport([phrase]));
  const csv = storage.csvExport([phrase]);

  assert.equal(json[0].sourceText, "Guten Tag");
  assert.match(csv, /"Comma, quote "" test"/);
  assert.match(csv, /"Bonjour"/);
});

test("print and Excel exports honor translation and timestamp options", () => {
  const phrase = storage.normalizePhrase({
    videoId: "video-3",
    videoTitle: "Export video",
    sourceLanguage: "de",
    targetLanguage: "en",
    startMs: 1500,
    endMs: 3200,
    sourceText: "Ein wichtiger Satz",
    targetText: "An important sentence"
  });
  const html = storage.printableHtml([phrase], {
    includeTranslation: false,
    includeTimestamps: false,
    highlightTerms: ["wichtiger"]
  });
  const excel = storage.excelCsvExport([phrase], {
    includeTranslation: false,
    includeTimestamps: false
  });

  assert.match(html, /<mark>wichtiger<\/mark>/);
  assert.doesNotMatch(html, /An important sentence/);
  assert.doesNotMatch(excel, /targetText/);
  assert.doesNotMatch(excel, /startMs/);
});
