import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const coreContext = vm.createContext({ globalThis: {} });
coreContext.globalThis = coreContext;
vm.runInContext(await readFile("src/netflix/core.js", "utf8"), coreContext);
const core = coreContext.LLNetflixCore;

test("Netflix WebVTT parsing merges simultaneous positioned cues", () => {
  const cues = core.parseWebVtt(`
WEBVTT

first
00:00:01.000 --> 00:00:03.000 line:20%
<c.yellow>Hello &amp;</c>

second
00:00:01.000 --> 00:00:02.500 line:10%
<v Speaker>goodbye</v>

00:03.500 --> 00:04.700
&#x47;uten&nbsp;Tag
`);

  assert.deepEqual(JSON.parse(JSON.stringify(cues)), [
    {
      index: 0,
      startMs: 1000,
      endMs: 3000,
      text: "goodbye Hello &"
    },
    {
      index: 1,
      startMs: 3500,
      endMs: 4700,
      text: "Guten Tag"
    }
  ]);
});

test("human target alignment supports one target cue across source cues", () => {
  const aligned = core.alignHumanCues([
    { startMs: 0, endMs: 1000, text: "First" },
    { startMs: 1000, endMs: 2000, text: "Second" },
    { startMs: 2100, endMs: 3000, text: "Third" }
  ], [
    { startMs: 300, endMs: 1700, text: "Erster und zweiter" },
    { startMs: 2350, endMs: 2700, text: "Dritter" }
  ]);

  assert.equal(aligned[0].targetText, "Erster und zweiter");
  assert.equal(aligned[1].targetText, "Erster und zweiter");
  assert.equal(aligned[2].targetText, "Dritter");
});

test("human target alignment tolerates gaps up to 250 milliseconds", () => {
  const aligned = core.alignHumanCues([
    { startMs: 0, endMs: 1000, text: "Source" }
  ], [
    { startMs: 1250, endMs: 1800, text: "Near target" },
    { startMs: 2051, endMs: 2500, text: "Distant target" }
  ]);

  assert.equal(aligned[0].targetText, "Near target");
});

test("Netflix manifest requests receive hydration and WebVTT capabilities", () => {
  const request = {
    languages: ["de-DE", "en"],
    params: {
      supportsPartialHydration: false,
      profiles: ["heaac-2-dash"]
    }
  };
  assert.equal(core.augmentManifestRequest(request, "de-DE"), true);
  assert.equal(request.params.supportsPartialHydration, true);
  assert.equal(request.params.showAllSubDubTracks, true);
  assert.equal(request.params.preferredTextLocale, "de-DE");
  assert.equal(request.params.profiles.includes(
    "webvtt-lssdh-ios8"
  ), true);
});

test("Netflix manifest augmentation ignores unrelated configuration", () => {
  const nested = {
    telemetry: { profiles: ["metrics"] },
    payload: {
      params: {
        supportsPartialHydration: false,
        profiles: ["video-profile"]
      }
    }
  };
  const genericParams = { params: { profiles: ["user-profile"] } };

  assert.equal(core.augmentManifestRequest(nested, "de-DE"), false);
  assert.equal(core.augmentManifestRequest(genericParams, "de-DE"), false);
  assert.deepEqual(JSON.parse(JSON.stringify(nested)), {
    telemetry: { profiles: ["metrics"] },
    payload: {
      params: {
        supportsPartialHydration: false,
        profiles: ["video-profile"]
      }
    }
  });
  assert.deepEqual(JSON.parse(JSON.stringify(genericParams)), {
    params: { profiles: ["user-profile"] }
  });
});

test("modern Netflix manifests normalize text, audio and CDN resources", () => {
  const manifests = core.extractManifests({
    result: {
      movieId: 801,
      packageId: 9001,
      viewableType: "episode",
      textTracks: [
        {
          id: "text-de",
          bcp47: "de-DE",
          languageDescription: "Deutsch",
          rawTrackType: "subtitles",
          downloadables: {
            "webvtt-lssdh-ios8": {
              downloadableId: "download-de",
              downloadUrls: {
                primary: "https://cdn.example/de.vtt"
              }
            }
          }
        }
      ],
      audioTracks: [
        {
          id: "audio-de",
          bcp47: "de-DE",
          languageDescription: "Deutsch",
          isNative: true,
          streams: [{
            bitrate: 128000,
            urls: ["https://cdn.example/audio.mp4"]
          }]
        }
      ]
    }
  });

  assert.equal(manifests.length, 1);
  assert.equal(manifests[0].movieId, "801");
  assert.equal(manifests[0].packageId, "9001");
  assert.equal(manifests[0].textTracks[0].hydrated, true);
  assert.deepEqual(
    JSON.parse(JSON.stringify(manifests[0].textTracks[0].urls)),
    ["https://cdn.example/de.vtt"]
  );
  assert.equal(manifests[0].audioTracks[0].isNative, true);
  assert.equal(manifests[0].audioTracks[0].streams[0].bitrate, 128000);
});

test("nested generic IDs never replace the enclosing Netflix movie ID", () => {
  const manifests = core.extractManifests({
    movieId: "801",
    payload: {
      id: "request-1",
      textTracks: [{
        trackId: "text-de",
        language: "de",
        downloadables: {
          "webvtt-lssdh-ios8": {
            downloadUrls: { primary: "https://cdn.example/de.vtt" }
          }
        }
      }]
    }
  });

  assert.equal(manifests.length, 1);
  assert.equal(manifests[0].movieId, "801");
});

test("partial hydration merging preserves an earlier signed resource", () => {
  const hydrated = core.extractManifests({
    movieId: "42",
    timedtexttracks: [{
      new_track_id: "text-en",
      bcp47: "en",
      rawTrackType: "subtitles",
      ttDownloadables: {
        "webvtt-lssdh-ios8": {
          downloadableId: "download-en",
          downloadUrls: { a: "https://cdn.example/en.vtt" }
        }
      }
    }]
  })[0];
  const partial = core.extractManifests({
    movieId: "42",
    timedtexttracks: [{
      new_track_id: "text-en",
      bcp47: "en",
      rawTrackType: "subtitles"
    }]
  })[0];
  const merged = core.mergeManifest(hydrated, partial);

  assert.equal(merged.textTracks[0].hydrated, true);
  assert.equal(merged.textTracks[0].urls[0], "https://cdn.example/en.vtt");
});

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
vm.runInContext(await readFile("src/netflix/storage.js", "utf8"),
  storageContext);
const netflixStorage = storageContext.LLNetflixStorage;

test("Netflix phrase IDs distinguish source, target and audio tracks", () => {
  const phrase = {
    videoId: "81234567",
    sourceTrackId: "source-de",
    targetTrackId: "target-en",
    audioTrackId: "audio-de",
    startMs: 1000,
    endMs: 2000
  };
  const original = netflixStorage.phraseId(phrase);

  assert.notEqual(netflixStorage.phraseId({
    ...phrase, sourceTrackId: "source-en"
  }), original);
  assert.notEqual(netflixStorage.phraseId({
    ...phrase, targetTrackId: "target-fr"
  }), original);
  assert.notEqual(netflixStorage.phraseId({
    ...phrase, audioTrackId: "audio-en"
  }), original);
});

test("Netflix phrases persist complete episode, track and time references", async () => {
  const phrase = {
    videoId: "81234567",
    packageId: "9000",
    videoTitle: "Series · S2:E4 · Episode",
    titleParts: ["Series", "S2:E4", "Episode"],
    seriesTitle: "Series",
    episodeTitle: "Episode",
    seasonNumber: 2,
    episodeNumber: 4,
    sourceLanguage: "de-DE",
    targetLanguage: "en",
    sourceTrackId: "text-de",
    sourceTrackLabel: "Deutsch",
    sourceTrackType: "subtitles",
    sourceDownloadableId: "download-de",
    targetTrackId: "text-en",
    targetTrackLabel: "English",
    targetTrackType: "closedcaptions",
    targetDownloadableId: "download-en",
    audioTrackId: "audio-de",
    audioTrackLanguage: "de-DE",
    audioTrackLabel: "Deutsch",
    cueIndex: 23,
    startMs: 12340,
    endMs: 15100,
    sourceText: "Ein Satz.",
    targetText: "A sentence.",
    previousSourceText: "Davor.",
    nextSourceText: "Danach."
  };
  const result = await netflixStorage.togglePhrase(phrase);
  const saved = result.items[0];

  assert.equal(saved.platform, "netflix");
  assert.equal(saved.seasonNumber, 2);
  assert.equal(saved.episodeNumber, 4);
  assert.equal(saved.sourceTrackId, "text-de");
  assert.equal(saved.targetDownloadableId, "download-en");
  assert.equal(saved.audioTrackId, "audio-de");
  assert.equal(saved.cueIndex, 23);
  assert.match(saved.watchUrl, /\/watch\/81234567\?t=12$/);
  assert.equal(JSON.parse(netflixStorage.jsonExport([saved]))[0].seriesTitle,
    "Series");

  const audioVariant = await netflixStorage.togglePhrase({
    ...phrase,
    audioTrackId: "audio-en",
    audioTrackLanguage: "en",
    audioTrackLabel: "English"
  });
  assert.equal(audioVariant.saved, true);
  assert.equal(audioVariant.items.length, 2);
});

test("provider registry exposes only explicitly registered capabilities", async () => {
  const providerContext = vm.createContext({ globalThis: {} });
  providerContext.globalThis = providerContext;
  vm.runInContext(await readFile("src/netflix/providers.js", "utf8"),
    providerContext);
  const registry = providerContext.LLNetflixProviders.createRegistry();
  assert.deepEqual(JSON.parse(JSON.stringify(
    providerContext.LLNetflixProviders.runtimeStatus
  )), {
    configured: false,
    code: "PROVIDERS_NOT_CONFIGURED",
    capabilities: []
  });

  assert.equal(registry.available("translation"), false);
  await assert.rejects(registry.invoke("translation", {}), (error) =>
    error.code === "PROVIDER_UNAVAILABLE");
  registry.register("local-test", {
    async translateCues(request) {
      return request.cues.map((cue) => ({ ...cue, text: `T:${cue.text}` }));
    }
  });
  providerContext.LLNetflixProviders.registry.register("runtime-test", {
    async translateCues(request) {
      return request.cues;
    }
  });
  assert.deepEqual(JSON.parse(JSON.stringify(
    providerContext.LLNetflixProviders.runtimeStatus
  )), {
    configured: true,
    code: "PROVIDERS_CONFIGURED",
    capabilities: ["translation"]
  });
  const response = await registry.invoke("translation", {
    cues: [{ startMs: 0, endMs: 1000, text: "hello" }]
  });
  assert.equal(response.providerId, "local-test");
  assert.equal(response.result[0].text, "T:hello");
  assert.equal(registry.available("asr"), false);
});
